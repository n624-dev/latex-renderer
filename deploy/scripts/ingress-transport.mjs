import { networkInterfaces } from "node:os";
import { isIP } from "node:net";
import { URL } from "node:url";

export function verifyIngressInterface(review, interfaces) {
  if (review === null || review.mode === "cloudflare") return;
  if (["0.0.0.0", "::"].includes(review.listenAddress)) return;
  const expected = new URL(
    `http://${review.listenAddress.includes(":") ? `[${review.listenAddress}]` : review.listenAddress}/`,
  ).hostname;
  const found = Object.values(interfaces ?? networkInterfaces())
    .flat()
    .some(
      (item) =>
        item &&
        new URL(
          `http://${item.address.includes(":") ? `[${item.address.split("%")[0]}]` : item.address}/`,
        ).hostname === expected,
    );
  if (!found)
    throw new Error(
      "Selected ingress interface address is not assigned on this host",
    );
}

export const ingressTlsClientOptions = Object.freeze({
  minVersion: "TLSv1.2",
  rejectUnauthorized: true,
});

export function ingressTlsHost(url) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  return { host, servername: isIP(host) ? undefined : host };
}

// Single request with a caller-owned deadline. Never follows redirects.
export function boundedIngressRequest(
  send,
  options,
  failure,
  { body, raw = false, mark = undefined } = {},
) {
  const { signal } = options;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    mark?.("send");
    const call = send(options);
    let done = false;
    const fail = (reason) => {
      if (done) return;
      done = true;
      mark?.(signal.aborted ? "abort" : reason);
      signal.removeEventListener("abort", abort);
      call.destroy();
      reject(new Error(failure));
    };
    const abort = () => fail("abort");
    call.on("error", () => fail("call-error"));
    signal.addEventListener("abort", abort, { once: true });
    call.on("upgrade", (_response, socket) => {
      socket.destroy();
      fail("upgrade");
    });
    call.on("response", (response) => {
      let size = 0;
      const chunks = [];
      response.on("error", () => fail("body-error"));
      response.on("aborted", () => fail("body-aborted"));
      response.on("data", (chunk) => {
        if (done) return;
        size += chunk.length;
        if (size > 16384) fail("oversize");
        else chunks.push(chunk);
      });
      response.on("end", () => {
        if (done) return;
        if (!response.complete) return fail("incomplete");
        if (response.rawTrailers.length) return fail("trailers");
        if (signal.aborted) return abort();
        done = true;
        signal.removeEventListener("abort", abort);
        const bytes = Buffer.concat(chunks);
        resolve({
          status: response.statusCode,
          headers: response.headersDistinct,
          body: raw ? bytes : bytes.toString("utf8"),
        });
      });
    });
    try {
      if (signal.aborted) abort();
      else if (body === undefined) call.end();
      else call.end(body);
    } catch {
      fail("end-error");
    }
  });
}
