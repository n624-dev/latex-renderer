import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import {
  execFileSync,
  type ExecFileSyncOptionsWithStringEncoding,
} from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  initialServerSetupDefaults,
  patchServerSetupReview,
  serverRuntimeReviewEnvironment,
} from "../packages/server-setup-core/src/index.mjs";
import { rendererOutputModes } from "../packages/server-setup-core/src/output-mode.mjs";
import {
  readRendererOutputState,
  rendererOutputProfile,
  rendererOutputReportedState,
  rendererOutputRuntimeState,
  rendererOutputSettings,
  rendererOutputStatus,
} from "../deploy/scripts/renderer-output-settings.mjs";
import { prepareRendererOutput } from "../deploy/scripts/prepare-renderer-output.mjs";

it("round trips every output mode through the common server setup model", () => {
  const initial = initialServerSetupDefaults();
  expect(initial.runtime.outputMode).toBe("auto");
  expect(
    rendererOutputSettings({ RENDERER_OUTPUT_MODE: "disk" }).configuredMode,
  ).toBe("auto");
  for (const mode of rendererOutputModes) {
    const candidate = patchServerSetupReview(
      initial,
      { "runtime.outputMode": mode },
      "existing",
    );
    const environment = Object.fromEntries(
      serverRuntimeReviewEnvironment(candidate.runtime),
    );
    expect(rendererOutputSettings(environment).configuredMode).toBe(mode);
    expect(candidate.runtime.limits).toEqual(initial.runtime.limits);
  }
});

it.each(["zfs-quota", "btrfs-quota", "external-storage"] as const)(
  "reports a missing preparation for %s without switching the effective mode",
  (mode) => {
    const environment = { RENDERER_OUTPUT_MODE: mode };
    const status = rendererOutputStatus(
      rendererOutputRuntimeState(environment, { backend: "ext4-loop" }),
    );
    expect(status).toMatchObject({
      configuredMode: mode,
      effectiveMode: null,
      reasonCode: "preparation-required",
      protection: "monitoring-only",
    });
    expect(status.fallbackReason).toContain(
      "/var/lib/latex-renderer/output-storage",
    );
  },
);

it("distinguishes partial protection from the application's exact file-count checks", () => {
  expect(
    rendererOutputStatus({
      backend: "xfs-project",
      byteLimitEffective: true,
      lastVerification: { result: "verified", source: "worker", at: null },
    }),
  ).toMatchObject({
    configuredMode: "auto",
    effectiveMode: "project-quota",
    protection: "partial",
    byteLimitEffective: true,
    fileCountLimitEffective: false,
    fileCountLimitScope: null,
  });
  expect(
    rendererOutputStatus({
      backend: "ext4-loop",
      byteLimitEffective: true,
      fileCountLimitEffective: true,
      lastVerification: { result: "verified", source: "worker", at: null },
    }),
  ).toMatchObject({
    protection: "full",
    fileCountLimitScope: "shared-inode-budget",
  });
});

it("keeps host-prepared hard ceilings pending until the Worker verifies them", () => {
  expect(
    rendererOutputStatus({
      backend: "ext4-loop",
      byteLimitEffective: true,
      fileCountLimitEffective: true,
      lastVerification: { result: "verified", source: "host", at: null },
    }),
  ).toMatchObject({ protection: "monitoring-only", enforced: false });
});

it("does not reuse a worker verification across changed limits, modes, or host preparation", () => {
  const environment = { RENDERER_OUTPUT_MODE: "tmpfs" };
  const profile = rendererOutputProfile(environment);
  const verifiedAt = "2026-11-30T00:00:00.000Z";
  const prepared = {
    backend: "tmpfs",
    configuredMode: "tmpfs",
    filesystem: "tmpfs",
    profile,
    lastVerification: { result: "pending", at: verifiedAt, source: "host" },
  } as const;
  const worker = {
    ...prepared,
    preparedAt: verifiedAt,
    byteLimitEffective: true,
    fileCountLimitEffective: true,
    lastVerification: { result: "verified", at: verifiedAt, source: "worker" },
  } as const;
  expect(
    rendererOutputStatus(
      rendererOutputReportedState(environment, worker, prepared),
    ).protection,
  ).toBe("full");
  expect(
    rendererOutputStatus(
      rendererOutputReportedState(
        { ...environment, MAX_OUTPUT_BYTES: "1024" },
        worker,
        prepared,
      ),
    ).protection,
  ).toBe("monitoring-only");
  expect(
    rendererOutputReportedState(
      { RENDERER_OUTPUT_MODE: "monitoring" },
      worker,
      prepared,
    ).backend,
  ).toBe("monitored");
  expect(
    rendererOutputReportedState(environment, worker, {
      ...prepared,
      lastVerification: {
        ...prepared.lastVerification,
        at: "2026-11-30T00:10:00.000Z",
      },
    }),
  ).not.toEqual(worker);
});

function quotaToolsCanProvision() {
  const commands: ExecFileSyncOptionsWithStringEncoding = {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  };
  try {
    const mount = execFileSync(
      "/usr/bin/findmnt",
      ["--target", tmpdir(), "-n", "-o", "TARGET"],
      commands,
    ).trim();
    const options = execFileSync(
      "/usr/bin/findmnt",
      ["--target", tmpdir(), "-n", "-o", "OPTIONS"],
      commands,
    ).trim();
    if (
      options
        .split(",")
        .some((flag) => flag === "prjquota" || flag === "pquota")
    )
      return true;
    return /^project quota .* is on$/m.test(
      execFileSync("/usr/sbin/quotaon", ["-p", "-P", mount], commands),
    );
  } catch {
    return false;
  }
}

it.skipIf(
  process.platform !== "linux" ||
    !existsSync("/usr/sbin/losetup") ||
    existsSync("/var/lib/latex-renderer-output") ||
    readdirSync("/dev").some((name) => /^loop(?:-control|\d+)$/.test(name)) ||
    quotaToolsCanProvision(),
)(
  "records monitoring in an upgrade preflight on a real Linux host without loop devices",
  () => {
    const root = mkdtempSync(join(tmpdir(), "renderer-output-host-"));
    try {
      const statePath = join(root, "state.json");
      const environment = { STORAGE_ROOT: root };
      const logger = { log: () => {}, warn: () => {} };
      const state = prepareRendererOutput(environment, { statePath, logger });
      expect(readRendererOutputState(statePath)).toEqual(state);
      expect(rendererOutputStatus(state)).toMatchObject({
        configuredMode: "auto",
        effectiveMode: "monitoring",
        reasonCode: "no-automatic-backend",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
