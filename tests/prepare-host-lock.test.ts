import { execFileSync } from "node:child_process";
import { it } from "vitest";

it.skipIf(process.platform !== "linux")(
  "keeps verified deployment locks across guarded host preparation and selection",
  () => {
    execFileSync(
      "/usr/bin/python3",
      [
        "-I",
        "-B",
        "-S",
        "tests/fixtures/prepare-host-lock.py",
        process.execPath,
      ],
      { stdio: ["ignore", "inherit", "inherit"], timeout: 90_000 },
    );
  },
  100_000,
);
