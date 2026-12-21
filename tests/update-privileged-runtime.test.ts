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
  "checks privileged runtime preflight",
  () => runFixtures("Preflight"),
  120_000,
);

it.skipIf(process.platform !== "linux")(
  "checks sealed runtime paths, Corepack layouts, and the process activation contract",
  () => runFixtures("HostTools", "Runtime", "Isolation", "SlotProcess"),
  120_000,
);

it.skipIf(process.platform !== "linux")(
  "checks guarded recovery against published releases",
  () => runFixtures("PublishedRecovery"),
  120_000,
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

it("ships the external entry in the passive APT payload and its file checks", async () => {
  const { readFile } = await import("node:fs/promises");
  for (const file of ["build-package", "check-package"])
    expect(await readFile(`deploy/apt/${file}.mjs`, "utf8")).toContain('"updater-slot-entry.mjs"');
});

it("dispatches only the argument-free package preflight", async () => {
  const { readFile } = await import("node:fs/promises");
  const launcher = await readFile("deploy/apt/launcher.sh", "utf8");
  expect(launcher).toContain('/usr/bin/python3 -I -B -S "$guard" update-preflight');
  for (const args of [["extra"], ["--help"], ["", "retry"]]) {
    expect(() => execFileSync("/bin/sh", ["-c", launcher, "n624-latex", "server", "update-preflight", ...args]))
      .toThrow(expect.objectContaining({ status: 64 }));
  }
});
