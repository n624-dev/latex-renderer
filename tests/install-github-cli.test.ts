import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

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

it("starts the isolated Python installer with its sealed runtime on every setup path", () => {
  const scripts = "deploy/scripts/";
  const install = readFileSync(scripts + "install-host.sh", "utf8");
  const prepare = readFileSync(scripts + "prepare-host.sh", "utf8");
  const setup = readFileSync(scripts + "n624-latex-server.mjs", "utf8");
  const credential = readFileSync(
    "deploy/ci/credential-startup-regression.mjs",
    "utf8",
  );
  const builder = readFileSync("deploy/apt/build-package.mjs", "utf8");
  for (const caller of [install, prepare, setup, credential, builder]) {
    expect(caller).not.toContain("install-github-cli.sh");
    expect(caller).toContain("install-github-cli.py");
  }
  const entry =
    "/usr/bin/python3 -I -B -S /usr/local/libexec/install-github-cli.py";
  expect(install).toContain(entry);
  const prefix = install.slice(0, install.indexOf(entry));
  for (const file of ["privileged-runtime.py", "install-github-cli.py"]) {
    expect(prefix).toContain(`"$source_root/deploy/scripts/${file}"`);
    expect(builder).toContain(`"${file}"`);
  }
  expect(prepare).toContain('/usr/bin/python3 -I -B -S "$installer" 8<&- 9<&-');
  expect(prepare).toMatch(
    /\/usr\/bin\/python3 -I -B -S \/usr\/local\/libexec\/privileged-runtime\.py rollback-updater\s+installer=\/usr\/local\/libexec\/install-github-cli\.py\s+\/usr\/bin\/python3 -I -B -S "\$installer"/,
  );
  for (const caller of [setup, credential])
    expect(caller).toMatch(
      /"\/usr\/bin\/python3",\s*(?:\[\s*)?"-I",\s*"-B",\s*"-S",\s*(?:await controlled\(\s*)?join\(\w+, "deploy\/scripts\/install-github-cli\.py"\)/,
    );
  expect(builder).toContain('name.endsWith(".py") ? 0o755 : 0o644');
  expect(builder).toContain('"--root-owner-group"');
  expect(builder).not.toMatch(
    /postinst|preinst|systemctl|\/usr\/local\/libexec/,
  );
});
