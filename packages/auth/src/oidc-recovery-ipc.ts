import { lstatSync, realpathSync, type BigIntStats } from "node:fs";
import type { Socket } from "node:net";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";

export const recoveryConnectionLimit = 8;
export const recoverySocketFailure = () =>
  new Error("OIDC recovery unavailable");

function identity(info: BigIntStats) {
  return [info.dev, info.ino, info.ctimeNs].join(":");
}

// Production has no path override. Tests supply a private directory as the
// trusted root of an isolated filesystem fixture.
export function recoveryEndpoint(
  gid: number,
  fixture?: { run: string; uid: number },
) {
  return protectedEndpoint("review.sock", gid, fixture);
}

export function hostnameEvidenceEndpoint(
  gid: number,
  fixture?: { run: string; uid: number },
) {
  return protectedEndpoint("hostname.sock", gid, fixture);
}

function protectedEndpoint(
  name: "review.sock" | "hostname.sock",
  gid: number,
  fixture?: { run: string; uid: number },
) {
  const run = fixture?.run ?? "/run";
  const uid = fixture?.uid ?? 0;
  const directory = run + "/latex-renderer-oidc-return";
  const path = directory + "/" + name;
  if (
    process.platform !== "linux" ||
    resolve(run) !== run ||
    Buffer.byteLength(path) > 107 ||
    run.includes("\0") ||
    !Number.isSafeInteger(gid) ||
    gid < (fixture ? 0 : 1) ||
    gid >= 0xffffffff
  )
    throw recoverySocketFailure();

  function parent() {
    const dirs = fixture ? [run] : ["/", run];
    return dirs
      .map((dir) => {
        const info = lstatSync(dir, { bigint: true });
        if (
          !info.isDirectory() ||
          info.uid !== BigInt(uid) ||
          (!fixture && info.gid !== 0n) ||
          info.mode & 0o022n ||
          realpathSync(dir) !== dir
        )
          throw recoverySocketFailure();
        // /run changes whenever another service creates an entry.
        return [info.dev, info.ino].join(":");
      })
      .join("/");
  }

  function folder() {
    const base = parent();
    const info = lstatSync(directory, { bigint: true });
    if (
      !info.isDirectory() ||
      info.uid !== BigInt(uid) ||
      info.gid !== BigInt(gid) ||
      (info.mode & 0o7777n) !== 0o710n
    )
      throw recoverySocketFailure();
    return [base, info.dev, info.ino].join("/");
  }

  function snapshot() {
    const base = folder();
    const info = lstatSync(path, { bigint: true });
    if (
      !info.isSocket() ||
      info.uid !== BigInt(uid) ||
      info.gid !== BigInt(gid) ||
      (info.mode & 0o7777n) !== 0o660n ||
      info.nlink !== 1n
    )
      throw recoverySocketFailure();
    return { base, socket: identity(info), dev: info.dev, ino: info.ino };
  }

  function guard() {
    const pinned = snapshot();
    return () => {
      const current = snapshot();
      if (current.base !== pinned.base || current.socket !== pinned.socket)
        throw recoverySocketFailure();
      return current;
    };
  }
  return { directory, path, uid, gid, parent, folder, guard };
}

// One LF-terminated record per direction, delimited by half-close. Wait for
// EOF before dispatch to reject trailing records.
export function readRecoveryFrame(
  socket: Socket,
  direction: "request" | "response",
  receive: (fields: string[]) => void,
) {
  const request = direction === "request";
  const buffer = Buffer.alloc(request ? 6400 : 17 * 1024);
  const maxFields = request ? 5 : 3;
  const deadline = performance.now() + 2000;
  const timer = setTimeout(() => socket.destroy(), 2000);
  socket.once("close", () => {
    clearTimeout(timer);
    buffer.fill(0);
  });
  socket.on("error", () => socket.destroy());
  let used = 0;
  socket.on("data", (chunk: Buffer) => {
    if (
      used + chunk.length > buffer.length ||
      chunk.some((byte) => byte !== 10 && (byte < 32 || byte > 126))
    ) {
      socket.destroy();
      return;
    }
    used += chunk.copy(buffer, used);
  });
  socket.once("end", () => {
    if (
      socket.destroyed ||
      performance.now() >= deadline ||
      buffer[used - 1] !== 10
    ) {
      socket.destroy();
      return;
    }
    try {
      const fields = buffer
        .toString("ascii", 0, used - 1)
        .split("\n", maxFields + 1);
      if (fields.length > maxFields) throw recoverySocketFailure();
      receive(fields);
    } catch {
      socket.destroy();
    }
  });
}
