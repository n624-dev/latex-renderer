import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import {
  assertStartupRecovery,
  schemaRollbackRefused,
  brokenUpdaterSource,
} from "../deploy/ci/updater-recovery-evidence.mjs";

const evidence = () => ({
  failure: { status: 1, stderr: "Error: New Updater did not become healthy" },
  marker: { nonce: "this-attempt", cwd: "/slots/broken" },
  nonce: "this-attempt",
  brokenRoot: "/slots/broken",
  state: { current: "good", previous: "old", candidate: null, pending: null },
  before: { current: "good", previous: "old" },
});
it("requires evidence from the actual broken entry and complete rollback", () => {
  expect(() => assertStartupRecovery(evidence())).not.toThrow();
});
it("rejects the former false positive: lock busy, unchanged current", () => {
  expect(() =>
    assertStartupRecovery({
      ...evidence(),
      failure: { status: 1, stderr: "MUTATION_LOCK_BUSY" },
      marker: null,
    }),
  ).toThrow(
    /complete recovery: .*"stderr":"MUTATION_LOCK_BUSY","started":false/,
  );
});
it("rejects absent or stale startup evidence even after a health error", () => {
  for (const marker of [
    null,
    { nonce: "old-attempt", cwd: "/slots/broken" },
    { nonce: "this-attempt", cwd: "/slots/good" },
  ])
    expect(() => assertStartupRecovery({ ...evidence(), marker })).toThrow();
});
it("rejects success, unexpected errors and incomplete rollback", () => {
  for (const failure of [
    null,
    { status: 0, stderr: "" },
    { status: 1, stderr: "unrelated failure" },
  ])
    expect(() => assertStartupRecovery({ ...evidence(), failure })).toThrow();
  for (const state of [
    { ...evidence().state, candidate: "broken" },
    { ...evidence().state, pending: { from: "good" } },
    { ...evidence().state, current: "broken" },
    { ...evidence().state, previous: "wrong" },
  ])
    expect(() => assertStartupRecovery({ ...evidence(), state })).toThrow();
});
it("the real generated fixture records startup before exiting with failure", () => {
  const root = mkdtempSync(join(tmpdir(), "updater-startup-evidence-"));
  try {
    const path = join(root, "started.json");
    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", brokenUpdaterSource(path, "nonce")],
      { cwd: root, encoding: "utf8" },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("intentional E2E startup failure");
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      nonce: "nonce",
      cwd: root,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it("keeps complete startup evidence when a later start is interrupted while writing", () => {
  const root = mkdtempSync(join(tmpdir(), "updater-startup-evidence-"));
  try {
    const path = join(root, "started.json");
    const source = brokenUpdaterSource(path, "nonce");
    const start = (code: string) =>
      spawnSync(process.execPath, ["--input-type=module", "-e", code], {
        cwd: root,
        encoding: "utf8",
      });
    expect(start(source).status).toBe(1);
    const complete = readFileSync(path, "utf8");
    // Stop after the output file was truncated but before its content arrived.
    const interrupted = source.replace(
      /writeFileSync\(([^,]+), .*\n/,
      "writeFileSync($1, ''); process.kill(process.pid, 'SIGKILL');\n",
    );
    expect(interrupted).not.toBe(source);
    expect(start(interrupted).signal).toBe("SIGKILL");
    expect(readFileSync(path, "utf8")).toBe(complete);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it("disables automatic CI activation before either baseline or candidate deployment", () => {
  const source = readFileSync("deploy/ci/update-e2e.mjs", "utf8");
  const activation = source.indexOf("90-ci-explicit-activation.conf");
  const deployment = source.search(/await deploy\(\s*candidate,/);
  expect(activation).toBeGreaterThanOrEqual(0);
  expect(deployment).toBeGreaterThanOrEqual(0);
  expect(activation).toBeLessThan(deployment);
  expect(activation).toBeLessThan(source.indexOf("(seed ?? baseline).source"));
  expect(source).toContain(
    "ConditionPathExists=!/etc/latex-renderer-ci-host.json",
  );
  expect(source).toContain(
    "/run/systemd/system/latex-renderer-updater-activate.service.d",
  );
  expect(
    readFileSync(
      "deploy/systemd/latex-renderer-updater-activate.service",
      "utf8",
    ),
  ).not.toContain("latex-renderer-ci-host");
});

it("requires the helper's schema refusal and recovery instruction", () => {
  const stderr = Buffer.from(
    "Application rollback preparation failed: Application schema does not permit rollback. Recover from the verified pre-upgrade database and storage point (docs/update-recovery.md).\n",
  );
  expect(schemaRollbackRefused({ status: 75, stderr })).toBe(true);
  for (const status of [0, 1, 64, 77, null])
    expect(schemaRollbackRefused({ status, stderr })).toBe(false);
  expect(
    schemaRollbackRefused({
      status: 75,
      stderr: "Finish Updater activation first",
    }),
  ).toBe(false);
});
