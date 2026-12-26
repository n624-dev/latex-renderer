import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

const script = readFileSync("deploy/scripts/prepare-host.sh", "utf8");
const body = /^remove_temporary_build_dropin\(\) \{\n[\s\S]*?\n\}\n/m.exec(
  script,
)?.[0];
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

// Run the real function; stat reports the given owner instead of the test user.
function run(owner = "0") {
  const root = mkdtempSync(join(tmpdir(), "build-dropin-"));
  roots.push(root);
  const directory = join(root, "lr-build-.service.d");
  const execute = () =>
    execFileSync(
      "/bin/sh",
      [
        "-c",
        `stat() { echo ${owner}; }\n${body}\nremove_temporary_build_dropin`,
      ],
      {
        env: { ...process.env, LATEX_RENDERER_BUILD_DROPIN_DIR: directory },
        encoding: "utf8",
      },
    );
  return { directory, file: join(directory, "50-exec-paths.conf"), execute };
}

it("is defined in the host preparation script and skipped on application rollback", () => {
  expect(body).toBeDefined();
  expect(script).toMatch(
    /if \[ "\$application_rollback" != 1 \]; then\n {2}remove_temporary_build_dropin\nfi\n\nsystemctl daemon-reload/,
  );
});

it.each([
  "[Service]\nExecPaths=/var/lib/private/%N\n",
  "[Service]\nExecPaths=/var/lib/private\n",
])("removes the documented temporary drop-in %#", (content) => {
  const f = run();
  mkdirSync(f.directory);
  writeFileSync(f.file, content);
  expect(f.execute()).toContain("Removed the temporary isolated build drop-in");
  expect(existsSync(f.directory)).toBe(false);
});

it("keeps the directory when it holds other drop-ins", () => {
  const f = run();
  mkdirSync(f.directory);
  writeFileSync(f.file, "[Service]\nExecPaths=/var/lib/private/%N\n");
  writeFileSync(join(f.directory, "60-operator.conf"), "[Service]\nNice=5\n");
  f.execute();
  expect(existsSync(f.file)).toBe(false);
  expect(existsSync(join(f.directory, "60-operator.conf"))).toBe(true);
});

it.each([
  ["edited content", "[Service]\nExecPaths=/var/lib/private/%N\nNice=5\n", "0"],
  ["a broader path", "[Service]\nExecPaths=/\n", "0"],
  [
    "a file not owned by root",
    "[Service]\nExecPaths=/var/lib/private/%N\n",
    "1000",
  ],
])("leaves %s in place", (_name, content, owner) => {
  const f = run(owner);
  mkdirSync(f.directory);
  writeFileSync(f.file, content);
  expect(f.execute()).toBe("");
  expect(readFileSync(f.file, "utf8")).toBe(content);
});

it("leaves a symlinked drop-in in place", () => {
  const f = run();
  mkdirSync(f.directory);
  const target = join(f.directory, "..", "target.conf");
  writeFileSync(target, "[Service]\nExecPaths=/var/lib/private/%N\n");
  symlinkSync(target, f.file);
  expect(f.execute()).toBe("");
  expect(existsSync(f.file)).toBe(true);
});

it("does nothing without the drop-in", () => {
  expect(run().execute()).toBe("");
});
