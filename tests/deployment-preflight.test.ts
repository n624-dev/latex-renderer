import {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

describe("deployment prerequisite failure boundary", () => {
  it.skipIf(process.platform !== "linux")(
    "installs smoke input explicitly under umask 077",
    () => {
      const root = mkdtempSync(join(tmpdir(), "renderer-smoke-input-"));
      try {
        const script = readFileSync(
          "deploy/scripts/smoke-test-production.sh",
          "utf8",
        );
        const start = script.indexOf('install -d -o "$smoke_user"');
        const end = script.indexOf("printf '%s' \"$token\"");
        expect(start).toBeGreaterThan(0);
        expect(end).toBeGreaterThan(start);
        const result = spawnSync(
          "sh",
          [
            "-c",
            `
        set -eu
        umask 077
        temporary_root=$1
        smoke_user=$(id -un)
        smoke_group=$(id -gn)
        ${script.slice(start, end)}
        stat -c '%a:%u' "$temporary_root/project/main.tex"
      `,
            "smoke-input-test",
            root,
          ],
          { encoding: "utf8" },
        );
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout.trim()).toBe(`400:${process.getuid?.()}`);
        expect(readFileSync(join(root, "project/main.tex"), "utf8")).toContain(
          "日本語",
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
  it.skipIf(process.platform === "win32")(
    "runs the runtime identity CLI through a current symlink",
    () => {
      const root = mkdtempSync(join(tmpdir(), "renderer-cli-link-"));
      try {
        symlinkSync(process.cwd(), join(root, "current"), "dir");
        const result = spawnSync(
          process.execPath,
          [
            join(root, "current/deploy/scripts/runtime-image-identity.mjs"),
            "--renderer-fingerprint",
          ],
          { encoding: "utf8" },
        );
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout.trim()).toMatch(/^[a-f0-9]{64}$/);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
  it
    .skipIf(process.platform === "win32")
    .each(["deploy-production-release.sh", "prepare-host.sh"])(
    "%s ignores a forged root identity and tools on PATH",
    (script) => {
      const bin = mkdtempSync(join(tmpdir(), "renderer-preflight-"));
      try {
        writeFileSync(join(bin, "id"), "#!/bin/sh\necho 0\n", { mode: 0o700 });
        symlinkSync("/usr/bin/dirname", join(bin, "dirname"));
        const driver = readFileSync("deploy/scripts/" + script, "utf8");
        expect(driver).toContain("export PATH=/usr/bin:/usr/sbin:/bin:/sbin");
        // Only the two digest-pinned restore bodies contain the old alias.
        const launches = driver.replace(
          's|/usr/local/bin/node|"$LATEX_RENDERER_DEPLOY_NODE"|g',
          "",
        );
        expect(launches).not.toContain("/usr/local/bin/node");
        const body = driver.split("# Guarded driver body\n")[1];
        if (!body) throw new Error("Missing guarded driver body");
        const preflight = spawnSync(
          "/bin/sh",
          ["-eu", "-c", body, `deploy/scripts/${script}`, "test-release"],
          { env: { PATH: bin }, encoding: "utf8" },
        );
        expect(preflight.status, preflight.stderr).toBe(69);
        expect(preflight.stderr).toContain("setfacl is required");
        if (process.getuid?.() === 0) return;
        const result = spawnSync(
          "/bin/sh",
          [`deploy/scripts/${script}`, "test-release"],
          {
            env: { PATH: bin },
            encoding: "utf8",
          },
        );
        expect(result.status, result.stderr).toBe(77);
        expect(result.stderr).toContain("must run as root");
        expect(result.stderr).not.toContain("not found");
      } finally {
        rmSync(bin, { recursive: true, force: true });
      }
    },
  );
  it("does not activate the release until host preparation finishes", () => {
    const prepare = readFileSync("deploy/scripts/prepare-host.sh", "utf8");
    expect(prepare.indexOf('ln -sfn "$release_root"')).toBeGreaterThan(
      prepare.indexOf('while [ ! -S "$runtime_dir/docker.sock" ]'),
    );
    expect(prepare.match(/ln -sfn/g)).toHaveLength(1);
  });

  it("normalizes TeX state with the active deployment tools before switching releases", () => {
    const source = readFileSync(
      "deploy/scripts/deploy-production-release.sh",
      "utf8",
    );
    const quiesce = source.indexOf(
      'sh "$source_root/deploy/scripts/quiesce-image-manager.sh"',
    );
    const normalize = source.indexOf(
      '"$LATEX_RENDERER_DEPLOY_NODE" "$image_policy_tool" --prepare-deployment',
    );
    const prepare = source.indexOf(
      'sh "$tools_root/deploy/scripts/prepare-host.sh"',
    );
    expect(source).toContain(
      'image_policy_tool="$tools_root/deploy/scripts/image-update-policy.mjs"',
    );
    expect(quiesce).toBeGreaterThanOrEqual(0);
    expect(normalize).toBeGreaterThan(quiesce);
    expect(prepare).toBeGreaterThan(normalize);
  });

  it("keeps the v1.7.2 pause in the coordinated recovery procedure", () => {
    expect(
      JSON.parse(readFileSync("deploy/release-policy.json", "utf8")),
    ).toMatchObject({
      rollbackCompatible: false,
    });
    const deployment = readFileSync(
      "deploy/scripts/deploy-production-release.sh",
      "utf8",
    );
    expect(deployment).not.toContain("--record-recovery-pause");
    expect(deployment).toContain('--prepare-deployment "$environment_file"\n');
    const runbook = readFileSync("docs/update-recovery.md", "utf8");
    expect(runbook).toMatch(
      /Restore the database, complete storage and attested release from the manifest\s+as one coordinated operation/,
    );
    expect(runbook).toContain("| v1.7.2 | 32 |");
    expect(runbook).toContain(
      "--record-recovery-pause /etc/latex-renderer/renderer.env",
    );
  });

  it.skipIf(process.platform === "win32")(
    "rejects maintenance before release mutation so the render smoke can run",
    () => {
      const root = mkdtempSync(join(tmpdir(), "renderer-maintenance-"));
      try {
        const source = readFileSync(
          "deploy/scripts/deploy-production-release.sh",
          "utf8",
        );
        const start = source.indexOf(
          "require_normal_maintenance_for_smoke() {",
        );
        const end = source.indexOf("\n}\n", start) + 2;
        expect(start).toBeGreaterThan(0);
        expect(end).toBeGreaterThan(start);
        expect(
          source.indexOf("require_normal_maintenance_for_smoke\n"),
        ).toBeLessThan(
          source.indexOf("deployment_checkpoint dependency-install"),
        );
        expect(
          source.indexOf("require_normal_maintenance_for_smoke\n", end),
        ).toBeLessThan(
          source.indexOf('sh "$tools_root/deploy/scripts/prepare-host.sh"'),
        );
        expect(
          readFileSync("deploy/scripts/update-manager-helper.mjs", "utf8"),
        ).toContain("requireNormalMaintenance: true");

        const database = join(root, "renderer.sqlite3");
        const sqlite3 = join(root, "sqlite3");
        writeFileSync(database, "fixture");
        writeFileSync(sqlite3, '#!/bin/sh\nprintf "%s\\n" "$MOCK_MODE"\n', {
          mode: 0o700,
        });
        const functionBody = source
          .slice(start, end)
          .replace("/var/lib/latex-renderer/renderer.sqlite3", database);
        const run = (mode: string) =>
          spawnSync(
            "/bin/sh",
            ["-c", `${functionBody}\nrequire_normal_maintenance_for_smoke`],
            {
              encoding: "utf8",
              env: {
                ...process.env,
                PATH: `${root}:${process.env.PATH}`,
                MOCK_MODE: mode,
              },
            },
          );
        expect(run('"normal"').status).toBe(0);
        const readOnly = run('"read-only"');
        expect(readOnly.status).toBe(78);
        expect(readOnly.stderr).toContain("requires normal maintenance mode");
        expect(run("").status).toBe(78);
        rmSync(database);
        expect(run("").status).toBe(0); // No DB on a first install.
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform !== "linux")(
    "runs real SQLite preflight against absent, empty, normal and invalid databases",
    () => {
      const root = mkdtempSync(join(tmpdir(), "renderer-sqlite-preflight-"));
      try {
        const source = readFileSync(
          "deploy/scripts/deploy-production-release.sh",
          "utf8",
        );
        const start = source.indexOf(
          "require_normal_maintenance_for_smoke() {",
        );
        const end = source.indexOf("\n}\n", start) + 2;
        expect(start).toBeGreaterThan(0);
        const path = join(root, "renderer.sqlite3");
        // Use the actual SQLite engine without requiring a host sqlite3 CLI
        // in ordinary unit CI. This adapter executes the unchanged query with
        // a real read-only connection; it does not mock the query result.
        writeFileSync(
          join(root, "sqlite3"),
          `#!${process.execPath}
import('node:sqlite').then(({ DatabaseSync }) => {
  try {
    const db = new DatabaseSync(process.argv[3], { readOnly: true });
    try {
      for (const row of db.prepare(process.argv[4]).all())
        console.log(Object.values(row).join('|'));
    } finally { db.close(); }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
});
`,
          { mode: 0o700 },
        );
        const body = source
          .slice(start, end)
          .replace("/var/lib/latex-renderer/renderer.sqlite3", path);
        const run = () =>
          spawnSync(
            "/bin/sh",
            ["-c", `${body}\nrequire_normal_maintenance_for_smoke`],
            {
              encoding: "utf8",
              env: { ...process.env, PATH: `${root}:${process.env.PATH}` },
            },
          );
        expect(run().status).toBe(0);
        writeFileSync(path, "");
        const empty = run();
        expect(empty.status).toBe(78);
        expect(empty.stderr).toContain("no such table: system_settings");
        expect(readFileSync(path).length).toBe(0);
        const db = new DatabaseSync(path);
        try {
          db.exec(
            "CREATE TABLE system_settings(key TEXT PRIMARY KEY, value_json TEXT)",
          );
          db.prepare(
            "INSERT INTO system_settings VALUES ('maintenance_mode', ?)",
          ).run('"normal"');
          expect(run().status).toBe(0);
          for (const mode of [
            '"read-only"',
            '"reject-new-jobs"',
            '"invalid"',
          ]) {
            db.prepare("UPDATE system_settings SET value_json=?").run(mode);
            expect(run().status).toBe(78);
          }
          db.exec("DELETE FROM system_settings");
          expect(run().status).toBe(78);
        } finally {
          db.close();
        }
        writeFileSync(path, "corrupted");
        expect(run().status).toBe(78);
        expect(readFileSync(path, "utf8")).toBe("corrupted");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});
