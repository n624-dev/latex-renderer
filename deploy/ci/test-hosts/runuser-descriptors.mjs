// Match spawnAsUser's non-PTY runuser invocation and Node stdio layout.
// Verify both descriptors after the host's PAM session and identity change.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  closeSync,
  fstatSync,
  openSync,
  readFileSync,
  statSync,
} from "node:fs";
import { Socket } from "node:net";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";

if (process.argv[2] === "child") {
  assert.notEqual(process.getuid(), 0);
  const tool = fstatSync(4, { bigint: true });
  const running = statSync("/proc/self/exe", { bigint: true });
  assert.equal(tool.dev, running.dev);
  assert.equal(tool.ino, running.ino);
  closeSync(4);
  const manifest = new Socket({ fd: 3, readable: true, writable: false });
  try {
    assert.deepEqual(JSON.parse(await text(manifest)), [process.argv[3]]);
  } finally {
    manifest.destroy();
  }
} else {
  assert.equal(process.getuid(), 0);
  assert.equal(readFileSync("/proc/1/comm", "utf8").trim(), "systemd");
  const token = randomUUID();
  const fd = openSync("/proc/self/exe", "r");
  let child;
  try {
    child = spawn(
      "/usr/sbin/runuser",
      [
        "-u",
        "latex-renderer",
        "--",
        "/usr/bin/env",
        "-i",
        "PATH=/usr/bin:/usr/sbin:/bin:/sbin",
        "LANG=C.UTF-8",
        "/proc/self/fd/4",
        fileURLToPath(import.meta.url),
        "child",
        token,
      ],
      { cwd: "/", stdio: ["ignore", "inherit", "inherit", "pipe", fd] },
    );
  } finally {
    closeSync(fd);
  }
  child.stdio[3].end(JSON.stringify([token]));
  const [code, signal] = await once(child, "close");
  assert.equal(code, 0, `runuser descriptor check failed (${signal ?? code})`);
  console.log("Verified runuser manifest fd 3 and Node fd 4.");
}
