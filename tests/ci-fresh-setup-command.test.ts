import { execFileSync, type ExecFileSyncOptions } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

it("keeps CI paths and arguments literal even when call options request a shell", () => {
  const source = readFileSync("deploy/ci/fresh-setup-preflight.mjs", "utf8");
  const declaration = source.slice(
    source.indexOf("const run ="),
    source.indexOf("assert.equal(", source.indexOf("const run =")),
  );
  const run = runInNewContext(`${declaration};run`, { execFileSync }) as (
    command: string,
    args: string[],
    options: ExecFileSyncOptions,
  ) => string;
  const directory = mkdtempSync(join(tmpdir(), "ci path ; "));
  try {
    const marker = join(directory, "unexpected"),
      argument = `$(touch "${marker}") ; printf injected`;
    expect(
      run(
        process.execPath,
        ["-e", "process.stdout.write(process.argv[1])", argument],
        { cwd: directory, encoding: "utf8", stdio: "pipe", shell: true },
      ),
    ).toBe(argument);
    expect(existsSync(marker)).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it.each(["server-release", "server-update-validation"])(
  "confines the fresh setup credential to verification in %s",
  async (name) => {
    const workflow = readFileSync(`.github/workflows/${name}.yml`, "utf8");
    expect(workflow).not.toContain("--preserve-env=GH_TOKEN");
    expect(workflow).toMatch(
      /exec < <\(printf %s "\$GH_TOKEN"\)\s+unset GH_TOKEN\s+exec sudo env/,
    );
    const source = readFileSync("deploy/ci/fresh-setup-preflight.mjs", "utf8");
    const start = source.indexOf("process.env.GH_TOKEN =");
    const end = source.indexOf("await writeFile(", start);
    const env = {};
    const verify = () => expect(env).toEqual({ GH_TOKEN: "fixture" });
    await runInNewContext(`(async () => { ${source.slice(start, end)} })()`, {
      process: { env },
      readFileSync: () => "fixture",
      verifyCiValidationArtifact: verify,
      verifyCiReleaseArtifact: verify,
      sourceRef: name === "server-release" ? undefined : "refs/heads/test",
      tag: "",
      commit: "",
      digest: "",
      artifact: "",
      attestationBundle: "",
    });
    expect(env).toEqual({});
    expect(source.slice(end)).not.toContain("GH_TOKEN");
  },
);
