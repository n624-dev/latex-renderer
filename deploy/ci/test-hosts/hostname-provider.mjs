// Runs only inside the disposable guest, as the application user. The runner
// receives four single-use login tickets and a shutdown ticket by private pipe.
import assert from "node:assert/strict";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:https";
import { isIPv4 } from "node:net";
import { URL, URLSearchParams } from "node:url";

const issuer = "https://issuer.renderer.test:9443";
const clientId = "hostname-review";
const callback = (name) =>
  "https://" + name + ".renderer.test:8443/auth/oidc/callback";
const random = () => randomBytes(32).toString("base64url");
const encode = (value) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

export function provider(secret, now = Date.now) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const key = {
    ...publicKey.export({ format: "jwk" }),
    kid: random(),
    alg: "ES256",
    use: "sig",
  };
  const tickets = Array.from({ length: 4 }, random);
  const basic =
    "Basic " + Buffer.from(clientId + ":" + secret).toString("base64");
  let index = 0,
    pending;
  return {
    tickets,
    metadata: {
      issuer,
      authorization_endpoint: issuer + "/authorize",
      token_endpoint: issuer + "/token",
      jwks_uri: issuer + "/keys",
      response_types_supported: ["code"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["client_secret_basic"],
    },
    keys: [key],
    authorize(query, authorization) {
      assert(
        !pending &&
          index < tickets.length &&
          authorization === "Bearer " + tickets[index],
      );
      const redirect = callback(index === 3 ? "before" : "after");
      assert(
        query.size === 8 &&
          query.get("client_id") === clientId &&
          query.get("response_type") === "code" &&
          query.get("redirect_uri") === redirect &&
          query.get("scope") === "openid profile email" &&
          query.get("code_challenge_method") === "S256",
      );
      for (const key of ["state", "nonce", "code_challenge"])
        assert(/^[\w-]{43}$/.test(query.get(key)));
      const code = random();
      pending = {
        code,
        redirect,
        nonce: query.get("nonce"),
        challenge: query.get("code_challenge"),
        expires: now() + 30000,
      };
      return (
        redirect +
        "?" +
        new URLSearchParams({ code, state: query.get("state") })
      );
    },
    exchange(fields, authorization) {
      const flow = pending;
      pending = undefined;
      assert(
        flow &&
          now() < flow.expires &&
          authorization === basic &&
          fields.size === 5 &&
          fields.get("grant_type") === "authorization_code" &&
          fields.get("client_id") === clientId &&
          fields.get("redirect_uri") === flow.redirect &&
          fields.get("code") === flow.code &&
          createHash("sha256")
            .update(fields.get("code_verifier"))
            .digest("base64url") === flow.challenge,
      );
      const iat = Math.floor(now() / 1000);
      const claims = {
        iss: issuer,
        aud: clientId,
        sub: index === 0 ? "other" : "primary",
        nonce: flow.nonce,
        iat,
        exp: iat + 600,
      };
      const data =
        encode({ alg: key.alg, kid: key.kid, typ: "JWT" }) +
        "." +
        encode(claims);
      const signature = sign("sha256", Buffer.from(data), {
        key: privateKey,
        dsaEncoding: "ieee-p1363",
      });
      index++;
      return { id_token: data + "." + signature.toString("base64url") };
    },
    complete: () => index === tickets.length && !pending,
  };
}

let startup = "guest";
function startupFailure() {
  process.stdout.write(JSON.stringify({ failed: startup }) + "\n");
  process.exitCode = 1;
}

function serve(address, client) {
  assert(
    process.getuid() !== 0 &&
      process.cwd() === realpathSync("/opt/latex-renderer/current"),
  );
  assert(
    isIPv4(address) &&
      isIPv4(client) &&
      address !== client &&
      lstatSync("/.dockerenv").isFile(),
  );
  startup = "marker";
  for (const file of [
    "/run/hostname-acceptance.json",
    "/etc/latex-renderer-ci-host.json",
  ]) {
    const info = lstatSync(file);
    assert(info.uid === 0 && info.isFile() && (info.mode & 0o777) === 0o600);
  }
  const read = (name) =>
    readFileSync("/etc/latex-renderer/secrets/" + name, "utf8");
  startup = "secret";
  const secret = read("oidc-client-secret");
  assert(/^[\w-]{43}$/.test(secret));
  startup = "signing";
  const login = provider(secret),
    stop = random();
  startup = "tls";
  const server = createServer(
    {
      key: read("https-key.pem"),
      cert: read("https-cert.pem"),
      requestTimeout: 10000,
    },
    async (req, res) => {
      try {
        assert(
          req.headers.host === "issuer.renderer.test:9443" &&
            req.socket.servername === "issuer.renderer.test",
        );
        const browser = req.socket.remoteAddress === client;
        assert(browser || req.socket.remoteAddress === address);
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Connection", "close");
        const auth = req.headers.authorization;
        if (
          browser &&
          req.method === "GET" &&
          req.url.startsWith("/authorize?")
        ) {
          const location = login.authorize(
            new URL(req.url, issuer).searchParams,
            auth,
          );
          return res.writeHead(303, { Location: location }).end();
        }
        if (
          browser &&
          req.method === "POST" &&
          req.url === "/close" &&
          auth === "Bearer " + stop
        ) {
          res.writeHead(login.complete() ? 204 : 409).end();
          server.close();
          return;
        }
        assert(!browser);
        const json = (value) =>
          res
            .writeHead(200, { "Content-Type": "application/json" })
            .end(JSON.stringify(value));
        if (
          req.method === "GET" &&
          req.url === "/.well-known/openid-configuration"
        )
          return json(login.metadata);
        if (req.method === "GET" && req.url === "/keys")
          return json({ keys: login.keys });
        assert(
          req.method === "POST" &&
            req.url === "/token" &&
            req.headers["content-type"] === "application/x-www-form-urlencoded",
        );
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          assert(body.length <= 4096);
        }
        return json(login.exchange(new URLSearchParams(body), auth));
      } catch {
        res.writeHead(403).end();
      }
    },
  );
  startup = "listen";
  server.once("error", startupFailure);
  server.listen(9443, address, () => {
    server.off("error", startupFailure);
    process.stdout.write(
      JSON.stringify({ tickets: login.tickets, stop }) + "\n",
    );
  });
  globalThis.setTimeout(() => process.exit(1), 35 * 60 * 1000).unref();
}

if (process.argv[1] === "-") {
  try {
    serve(...process.argv.slice(2));
  } catch {
    startupFailure();
  }
}
