import { execFileSync } from "node:child_process";
import { it } from "vitest";

it.skipIf(process.platform !== "linux")(
  "checks pinned installer publication, previous-entry preservation, and staging cleanup",
  () => {
    execFileSync(
      "/usr/bin/python3",
      ["-I", "-B", "-S", "tests/privileged-runtime-fixtures.py", "Installer"],
      { stdio: "inherit" },
    );
  },
);
