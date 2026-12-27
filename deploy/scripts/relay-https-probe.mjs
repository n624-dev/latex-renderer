import { request } from "node:https";
import { isIP } from "node:net";
import { URL } from "node:url";
import { join } from "node:path";
import { controlled } from "./server-setup-preflight.mjs";

const metadataPath = "/.well-known/oauth-protected-resource/mcp";

function hasBearerMetadata(header, expected) {
  if (
    typeof header !== "string" ||
    header.length > 16384 ||
    /[^\t -~\x80-\xff]/.test(header)
  )
    return false;
  let position = 0;
  function take(pattern) {
    pattern.lastIndex = position;
    const match = pattern.exec(header);
    if (!match) return null;
    position = pattern.lastIndex;
    return match[0];
  }

  const token = /[!#$%&'*+.^_`|~0-9A-Za-z-]+/y;
  const quoted = /"(?:[^"\\]|\\.)*"/y;
  const whitespace = /[ \t]*/y;
  let scheme = null;
  let found = false;
  do {
    take(whitespace);
    let name = take(token);
    if (!name) return false;
    const space = take(whitespace);
    // After a comma, only a name followed by '=' continues the current challenge.
    if (header[position] !== "=") {
      scheme = null;
      if (position === header.length || header[position] === ",") continue;
      if (!space) return false;
      // A token68 credential cannot have trailing parameters.
      const credential = take(/[A-Za-z0-9._~+/-]+=*(?=[ \t]*(?:,|$))/y);
      if (credential) {
        if (/^resource_metadata=/i.test(credential)) return false;
        take(whitespace);
        continue;
      }
      scheme = name.toLowerCase();
      name = take(token);
      take(whitespace);
    }
    if (!scheme || !name || !take(/=/y)) return false;
    take(whitespace);
    const value = take(quoted) ?? take(token);
    if (!value) return false;
    if (scheme === "bearer" && name.toLowerCase() === "resource_metadata") {
      if (found || value !== '"' + expected + '"') return false;
      found = true;
    }
    take(whitespace);
  } while (take(/,/y));
  return found && position === header.length;
}

// Use the gateway's public-address and certificate checks. A single request
// never follows a redirect or uses a URL supplied by a response.
async function get(url, signal) {
  const path = join(
    import.meta.dirname,
    "../../packages/shared/dist/public-https.js",
  );
  if ((await controlled(path)) !== path) throw new Error();
  const { pinPublicHttps } = await import(path);
  const endpoint = await pinPublicHttps(url, url.origin, signal);
  if (!endpoint) throw new Error();
  return new Promise((resolve, reject) => {
    request(
      {
        ...endpoint,
        signal,
        headers: { Host: url.host, Accept: "application/json" },
      },
      (response) => {
        const chunks = [];
        let length = 0;
        response.on("error", reject);
        response.on("data", (chunk) => {
          length += chunk.length;
          if (length > 16384) response.destroy(new Error());
          else chunks.push(chunk);
        });
        response.on("end", () =>
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    )
      .on("error", reject)
      .end();
  });
}

export async function probeRelayHttps(value, read = get) {
  const url = URL.parse(value);
  const invalid = { origin: null, reachable: false, issue: "relayOrigin" };
  if (
    !url ||
    url.protocol !== "https:" ||
    url.port ||
    ![
      url.origin,
      url.origin + "/",
      "https://" + url.hostname + ":443",
      "https://" + url.hostname + ":443/",
    ].includes(value) ||
    isIP(url.hostname.replace(/^\[|\]$/g, "")) ||
    /(?:^|\.)(localhost|local)\.?$/i.test(url.hostname) ||
    url.hostname
      .split(".")
      .some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
  )
    return invalid;
  const { origin } = url;
  const signal = globalThis.AbortSignal.timeout(6000);
  const [mcp, metadata] = await Promise.allSettled(
    ["/mcp", metadataPath].map((path) => read(new URL(path, origin), signal)),
  );
  let issue = null;
  if (mcp.status === "rejected" && metadata.status === "rejected")
    issue = "relayUnavailable";
  else if (
    mcp.status === "rejected" ||
    mcp.value.status !== 401 ||
    !hasBearerMetadata(
      mcp.value.headers["www-authenticate"],
      origin + metadataPath,
    )
  )
    issue = "relayMcp";
  else {
    try {
      if (
        metadata.status === "rejected" ||
        metadata.value.status !== 200 ||
        metadata.value.headers["content-type"]?.split(";")[0]?.trim() !==
          "application/json"
      )
        throw new Error();
      const data = JSON.parse(metadata.value.body);
      if (
        data.resource !== origin + "/mcp" ||
        !Array.isArray(data.authorization_servers) ||
        data.authorization_servers.length !== 1 ||
        data.authorization_servers[0] !== origin
      )
        throw new Error();
    } catch {
      issue = "relayMetadata";
    }
  }
  return { origin, reachable: !issue, issue };
}
