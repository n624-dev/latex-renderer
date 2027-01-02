// Runs as a checked host module. Only these in-memory sockets may answer.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { endianness } from "node:os";
import { URL } from "node:url";

const generationSha256 = "b".repeat(64);
const ip = endianness() === "LE" ? "0100007F" : "7F000001";
const endpoint = (port) =>
  ip + ":" + port.toString(16).toUpperCase().padStart(4, "0");

export function transport(
  review,
  bridge,
  fault,
  historical = false,
  candidate = false,
) {
  const origin = new URL(review.publicOrigin);
  const backend = !bridge && review.tlsProvider === "automatic";
  const host = bridge ? review.listenAddress : "127.0.0.1";
  const port = backend ? 3180 : Number(origin.port || 443);
  const sockets = [],
    requests = [];
  let peer = 51000;
  let diagnostic = 0;
  function socket(event) {
    const stream = Object.assign(new EventEmitter(), {
      localAddress: host,
      remoteAddress: host,
      remotePort: port,
      localPort: peer,
      authorized: fault !== "tls",
      destroyed: false,
      destroy() {
        this.destroyed = true;
      },
    });
    sockets.push(stream);
    globalThis.queueMicrotask(() => stream.emit(event));
    return stream;
  }
  const io = {
    interfaces: () =>
      fault === "interface" ? undefined : { local: [{ address: host }] },
    connect(options) {
      assert.deepEqual(
        [options.host, options.localAddress, options.port],
        [host, host, port],
      );
      peer++;
      return socket("connect");
    },
    tlsConnect(options) {
      assert(!backend);
      assert.equal(options.socket, sockets.at(-1));
      assert.equal(options.host, origin.hostname);
      assert.equal(options.servername, origin.hostname);
      assert.equal(options.rejectUnauthorized, true);
      assert.equal(options.minVersion, "TLSv1.2");
      return socket("secureConnect");
    },
    request({ createConnection, method, path, headers, maxHeaderSize }) {
      const peerHeader = headers["X-Latex-Renderer-Lan-Peer"];
      if (!candidate) {
        assert.equal(createConnection(), sockets.at(-1));
        assert.equal(method, "GET");
        assert.equal(headers.Authorization, undefined);
        assert.equal(peerHeader, backend ? review.listenAddress : undefined);
      }
      assert.equal(maxHeaderSize, 16384);
      assert.equal(headers.Connection, "close");
      requests.push(path);
      const wrong = headers.Host === "wrong.invalid";
      if (!wrong) assert.equal(headers.Host, origin.host);
      const id = headers["X-Request-Id"];
      const status =
        candidate && backend && peerHeader !== review.listenAddress
          ? 403
          : candidate && headers.Authorization && ++diagnostic === 22
            ? 429
            : wrong
              ? 421
              : id
                ? 401
                : path.startsWith("/mcp/")
                  ? 404
                  : 200;
      const fields = {};
      let body = '{"status":"ok"}';
      if (status === 401 || status === 200)
        fields["content-type"] = ["application/json"];
      if (status === 429) {
        fields["strict-transport-security"] = ["max-age=63072000"];
        fields.server = ["nginx"];
        fields["content-type"] = ["text/html"];
        body =
          "<title>429 Too Many Requests</title><h1>429 Too Many Requests</h1>";
      } else if (id) {
        fields["x-request-id"] = [id];
        fields["x-latex-renderer-standalone-gateway"] = [
          createHash("sha256")
            .update(method + " " + (fault === "marker" ? "/" : path))
            .digest("hex"),
        ];
        if (fault === "forwarded")
          fields["x-latex-renderer-gateway-forwarded"] = ["1"];
        body = JSON.stringify({
          error: {
            code: "UNAUTHORIZED",
            message: "Bearer API key is required",
            requestId: id,
          },
        });
      } else if (wrong && bridge) {
        fields["content-type"] = ["text/plain; charset=utf-8"];
        body = fault === "denial" ? "other" : "LAN HTTPS origin mismatch\n";
      } else if (status !== 200) {
        fields["strict-transport-security"] = ["max-age=63072000"];
        body = `<title>${status} denied</title>`;
        if (wrong && !historical && !candidate) {
          const challenge = headers["X-Latex-Renderer-Template"];
          assert.match(challenge, /^[a-f0-9]{64}:[a-f0-9]{32}$/);
          if (fault !== "echo")
            fields["x-latex-renderer-template"] = [challenge.slice(65)];
        }
      }
      const call = Object.assign(new EventEmitter(), {
        destroy() {},
        end() {
          const response = Object.assign(new EventEmitter(), {
            statusCode: status,
            headersDistinct: fields,
            rawTrailers: [],
            complete: true,
          });
          call.emit("response", response);
          response.emit(
            "data",
            Buffer.from(fault === "oversize" ? "x".repeat(16385) : body),
          );
          response.emit("end");
        },
      });
      return call;
    },
    routeWorker: () => ({ uid: 901, worker: 123, generationSha256 }),
    pause: assert.fail,
    proc: {
      openSync(path) {
        assert.equal(path, "/proc/net/tcp");
        return 9;
      },
      closeSync() {},
      readSync(_fd, buffer, offset) {
        return offset
          ? 0
          : buffer.write(
              `header\n0: ${endpoint(port)} ${endpoint(peer)} 01 queue timer retry 901 0 789\n`,
            );
      },
      readdirSync: () => ["3"],
      readlinkSync: () => (fault === "owner" ? "socket:[123]" : "socket:[789]"),
    },
  };
  return { io, sockets, requests, peer: () => peer };
}

export async function exercise(checks, automatic, { custom, journal, files }) {
  const review = automatic ? journal.ingress : custom;
  assert(Object.isFrozen(checks));
  assert.throws(
    () => checks.verifyServingRoutes(automatic ? custom : journal.ingress),
    /Denied/,
  );
  const interfaces = { local: [{ address: review.listenAddress }] };
  checks.verifyIngressInterface(review, interfaces);
  assert.throws(() => checks.verifyIngressInterface(review, {}));
  for (const fault of [
    "",
    "owner",
    "interface",
    "marker",
    "forwarded",
    "echo",
    "oversize",
    ...(automatic ? [] : ["tls"]),
  ]) {
    const { io, sockets, requests } = transport(review, false, fault);
    const proof = checks.verifyServingRoutes(review, "1.13.0", io);
    if (fault) {
      await assert.rejects(proof);
      assert.equal(
        requests.length,
        { marker: 2, forwarded: 2, echo: 3, oversize: 1 }[fault] ?? 0,
      );
    } else {
      assert.deepEqual(await proof, {
        generationSha256,
        routesVerified: true,
        templateVerified: true,
      });
      assert.deepEqual(requests, [
        "/api/v1/health",
        "/api/v1/fonts",
        "/api/v1/health",
        "/mcp/relay/local-operation",
      ]);
      assert.equal(sockets.length, automatic ? 4 : 8);
    }
    assert(sockets.every((socket) => socket.destroyed));
  }
  if (!automatic) {
    assert.equal(checks.checkLanBridge, undefined);
    return;
  }
  const invocation = "c".repeat(32);
  for (const fault of [
    "",
    "interface",
    "startup",
    "accepted",
    "tls",
    "denial",
  ]) {
    const { io, sockets, requests } = transport(review, true, fault);
    const proof = checks.checkLanBridge(review, undefined, {
      ...io,
      identity: () => ({ uid: 900, gid: 901 }),
      installed: () => files["/etc/latex-renderer/lan-https-client.json"],
      running: () => ({ pid: 125, invocation, inode: "222" }),
      startup: () =>
        fault === "startup"
          ? null
          : { pid: 125, invocation, configSha256: journal.tlsSha256 },
      accepted: () => (fault === "accepted" ? null : "333"),
    });
    if (fault) {
      await assert.rejects(proof, /Public LAN bridge unverified/);
      assert.equal(requests.length, fault === "denial" ? 2 : 0);
      if (fault === "accepted") assert.equal(sockets.length, 1);
    } else {
      assert.deepEqual(await proof, { coverage: "verified" });
      assert.deepEqual(requests, ["/api/v1/health", "/api/v1/health"]);
    }
    assert(sockets.every((socket) => socket.destroyed));
  }
}
