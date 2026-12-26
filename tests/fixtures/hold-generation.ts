import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, open } from "node:fs/promises";
import { join } from "node:path";

export async function holdGeneration(app: string, path: string) {
  const root = join(app, "generation-locks");
  await mkdir(root, { mode: 0o755, recursive: true });
  const handle = await open(
    join(root, createHash("sha256").update(path).digest("hex") + ".lock"),
    "a",
    0o600,
  );
  execFileSync("/usr/bin/flock", ["--shared", "3"], {
    stdio: ["ignore", "ignore", "ignore", handle.fd],
  });
  return handle;
}
