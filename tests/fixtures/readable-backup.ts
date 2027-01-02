import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Keep the production tar readable for inspection. Only replace encryption
// in the child process that receives this private PATH.
export function readableBackupPath(root: string) {
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "age"),
    `#!/bin/sh
case "$1" in
  -R) exec cp -- "$5" "$4" ;;
  *) exit 64 ;;
esac
`,
    { mode: 0o700 },
  );
  return `${bin}:${process.env.PATH ?? ""}`;
}
