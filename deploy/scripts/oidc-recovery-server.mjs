import fs from "node:fs";
import { createServer } from "node:net";
import { clearTimeout, setTimeout } from "node:timers";
import { URLSearchParams } from "node:url";
import { applicationRuntimeGroup, sameInode } from "./mutation-lock.mjs";
import {
  createOidcRecoveryInteraction,
  OIDC_RECOVERY_QUERY_LIMIT,
  recoveryCookieName,
} from "../../packages/auth/dist/oidc-recovery.js";
import {
  readRecoveryFrame,
  recoveryConnectionLimit,
  recoveryEndpoint,
  recoverySocketFailure,
} from "../../packages/auth/dist/oidc-recovery-ipc.js";

function dispatch(browser, fields) {
  const [op, proof, cookie, code, issuerField] = fields;
  if (op === "pair" && fields.length === 2 && /^[\w-]{43}$/u.test(proof)) {
    const start = browser.pair("pairing=" + proof);
    if (start) return `paired\n${start.authorizationUrl}\n${start.setCookie}\n`;
  }
  if (op === "callback" && (fields.length === 4 || fields.length === 5)) {
    const name = recoveryCookieName(proof);
    if (name && /^[\w-]{43}$/u.test(cookie) && /^[!-~]{0,4096}$/u.test(code)) {
      const query = new URLSearchParams({ state: proof, code });
      if (issuerField !== undefined) {
        if (!issuerField.startsWith("iss=")) return "rejected\n";
        // Re-escape the field as data, including literal '+' and '%' bytes.
        query.set("iss", issuerField.slice(4));
      }
      // Encoding both fields can expand a bounded frame beyond the query
      // limit. Spend that attempt without a code, never by dropping iss.
      const encoded = query.toString();
      const search =
        encoded.length <= OIDC_RECOVERY_QUERY_LIMIT
          ? encoded
          : "state=" + proof;
      if (browser.callback(search, name + "=" + cookie)) return "received\n";
    }
  }
  return "rejected\n";
}

function prepare(endpoint) {
  const { directory, uid, gid } = endpoint;
  endpoint.parent();
  try {
    fs.mkdirSync(directory, 0o700);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    return endpoint.folder();
  }
  fs.chownSync(directory, uid, gid);
  fs.chmodSync(directory, 0o710);
  return endpoint.folder();
}

export function listenForRecovery(endpoint, respond, cancel, ready) {
  const { directory, path, uid, gid } = endpoint;
  const base = prepare(endpoint);
  const peers = new Set();
  let check,
    closing = false;
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    peers.add(socket);
    socket.once("close", () => peers.delete(socket));
    readRecoveryFrame(socket, "request", (fields) => {
      if (closing || !check) return socket.destroy();
      try {
        check();
      } catch {
        cancel();
        return socket.destroy();
      }
      socket.end(respond(fields));
    });
  });
  server.maxConnections = recoveryConnectionLimit;
  server.on("error", cancel);

  // Node unlinks the bound name on close. Bind inside a private throwaway
  // directory and publish an exclusive hard link, never the bound name.
  const stage = fs.mkdtempSync(directory + "/b");
  const privateDir = fs.lstatSync(stage, { bigint: true });
  const bound = stage + "/s";
  let staged = true;
  function removeStage() {
    if (!staged) return;
    if (
      endpoint.folder() !== base ||
      !sameInode(privateDir, fs.lstatSync(stage, { bigint: true }))
    )
      throw recoverySocketFailure();
    fs.rmdirSync(stage);
    staged = false;
  }
  try {
    if (
      !privateDir.isDirectory() ||
      privateDir.uid !== BigInt(uid) ||
      (privateDir.mode & 0o7777n) !== 0o700n ||
      Buffer.byteLength(bound) > 107
    )
      throw recoverySocketFailure();
    server.listen({ path: bound, backlog: recoveryConnectionLimit }, () => {
      if (closing) return;
      try {
        if (endpoint.folder() !== base) throw recoverySocketFailure();
        const socket = fs.lstatSync(bound, { bigint: true });
        if (
          !socket.isSocket() ||
          socket.uid !== BigInt(uid) ||
          socket.nlink !== 1n
        )
          throw recoverySocketFailure();
        fs.chownSync(bound, uid, gid);
        fs.chmodSync(bound, 0o660);
        fs.linkSync(bound, path);
        fs.unlinkSync(bound);
        const guard = endpoint.guard();
        const published = guard();
        if (published.base !== base || !sameInode(socket, published))
          throw recoverySocketFailure();
        check = guard;
        removeStage();
        void Promise.resolve(ready()).catch(cancel);
      } catch {
        cancel();
      }
    });
  } catch {
    removeStage();
    throw recoverySocketFailure();
  }
  return async () => {
    closing = true;
    const closed = new Promise((resolve) => server.close(() => resolve()));
    for (const peer of peers) {
      // Let the terminal acknowledgement drain under its existing deadline.
      if (!peer.writableEnded) peer.destroy();
    }
    await closed;
    removeStage();
    if (check) {
      check();
      fs.unlinkSync(path);
    }
  };
}

// Called only by a future holder of the host mutation lock. No listener is
// created at import, and the local notification never receives browser data.
export function createOidcRecoveryServer(notify, fixture) {
  let started = false;
  return async function interact(authorizationUrl, signal, review) {
    if (started) throw recoverySocketFailure();
    started = true;
    let close, timer;
    try {
      const run = createOidcRecoveryInteraction((pairing, browser, cancel) => {
        if (!fixture && process.geteuid() !== 0) throw recoverySocketFailure();
        const endpoint = fixture ?? recoveryEndpoint(applicationRuntimeGroup());
        const left = review.remainingMs();
        if (!(left > 0 && left <= 300_000)) throw recoverySocketFailure();
        timer = setTimeout(cancel, left);
        close = listenForRecovery(
          endpoint,
          (fields) => dispatch(browser, fields),
          cancel,
          () => {
            if (signal.aborted || !(review.remainingMs() > 0)) return cancel();
            return notify(pairing, cancel);
          },
        );
      });
      let reply;
      try {
        reply = await run(authorizationUrl, signal, review);
      } finally {
        clearTimeout(timer);
        await close?.();
      }
      if (signal.aborted || !(review.remainingMs() > 0))
        throw recoverySocketFailure();
      return reply;
    } catch {
      throw recoverySocketFailure();
    }
  };
}
