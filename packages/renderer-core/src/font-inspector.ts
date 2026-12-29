import { createHash } from "node:crypto";
import { readFileSync, readdirSync, readSync } from "node:fs";
import {
  InvalidFont,
  inspectStructure,
  maxFontBytes,
} from "./font-structure.js";

// One-shot container entry point. Check effective restrictions before reading
// stdin, including limits a rootless daemon can silently fail to delegate.
function restricted() {
  const status = readFileSync("/proc/self/status", "utf8");
  const limit = (name: string) =>
    readFileSync("/sys/fs/cgroup/" + name, "utf8").trim();
  const [quota, period] = limit("cpu.max").split(" ").map(Number);
  return (
    process.argv[1] === "/work/font-inspector.mjs" &&
    !!process.getuid?.() &&
    !!process.geteuid?.() &&
    !!process.getgid?.() &&
    !!process.getegid?.() &&
    /^NoNewPrivs:\s+1$/m.test(status) &&
    /^Seccomp:\s+2$/m.test(status) &&
    /^CapBnd:\s+0+$/m.test(status) &&
    /^CapEff:\s+0+$/m.test(status) &&
    /^\S+ \/ \S+ ro[, ]/m.test(readFileSync("/proc/self/mounts", "utf8")) &&
    readdirSync("/sys/class/net").join(",") === "lo" &&
    Number(limit("memory.max")) <= 512 * 1024 ** 2 &&
    limit("memory.swap.max") === "0" &&
    Number(limit("pids.max")) <= 32 &&
    quota !== undefined &&
    period !== undefined &&
    quota > 0 &&
    quota <= period
  );
}

function inspect() {
  const format = process.argv[2];
  const size = Number(process.argv[3]);
  if (
    !restricted() ||
    !format ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > maxFontBytes
  )
    throw new Error("Invalid inspection environment");
  const buffer = Buffer.alloc(size + 1);
  let received = 0;
  while (received <= size) {
    const count = readSync(0, buffer, received, buffer.length - received, null);
    if (!count) break;
    received += count;
  }
  if (received !== size) throw new Error("Invalid input length");
  const bytes = buffer.subarray(0, size);
  const faces = inspectStructure(format, bytes);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  process.stdout.write(
    JSON.stringify({ format, size, sha256, faceCount: faces.length, faces }),
  );
}

try {
  inspect();
} catch (error) {
  // Keep parser details, names and host diagnostics off both streams.
  process.exitCode = error instanceof InvalidFont ? 65 : 70;
}
