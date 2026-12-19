import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

function runFixtures(...suites: string[]) {
  execFileSync(
    "/usr/bin/python3",
    ["-I", "-B", "-S", "tests/privileged-runtime-fixtures.py", ...suites],
    {
      stdio: "inherit",
      env: { ...process.env, FIXTURE_NODE: process.execPath },
    },
  );
}

it.skipIf(process.platform !== "linux")(
  "checks sealed runtime paths, Corepack layouts, and the process activation contract",
  () => runFixtures("HostTools", "Runtime", "Isolation"),
);

it.skipIf(process.platform !== "linux")(
  "checks guarded recovery against published releases",
  () => runFixtures("PublishedRecovery"),
);

it.skipIf(process.platform !== "linux")(
  "requires the isolated Python startup flags",
  () => {
    for (const script of ["privileged-runtime.py", "install-github-cli.py"]) {
      const flags = ["-I", "-B", "-S"];
      for (const missing of flags)
        expect(() =>
          execFileSync(
            "/usr/bin/python3",
            [
              ...flags.filter((flag) => flag !== missing),
              `deploy/scripts/${script}`,
            ],
            { stdio: "pipe" },
          ),
        ).toThrow(/Start with \/usr\/bin\/python3 -I -B -S/);
    }
  },
);
