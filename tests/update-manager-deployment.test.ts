import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { applyPreparationExitCode } from "../deploy/scripts/privileged-process-output.mjs";
import {
  compareReleaseVersions,
  validReleaseVersion,
} from "../deploy/scripts/release-version.mjs";

const helper = readFileSync("deploy/scripts/update-manager-helper.mjs", "utf8");
const controller = readFileSync("deploy/scripts/update-manager.mjs", "utf8");
const applyHelper = helper.slice(
  helper.indexOf("class ApplyPreparationError"),
  helper.indexOf("async function initializePublishedHostImagePolicy"),
);
const deploymentStages = [
  helper.slice(
    helper.indexOf("async function prepareDeploymentTrees"),
    helper.indexOf("async function deployFromAssembly"),
  ),
  helper.slice(
    helper.indexOf("export async function deploySealedAssembly"),
    helper.indexOf("async function installedRelease"),
  ).replace("export ", ""),
].join("\n");
const helperEntry = helper.slice(
  helper.indexOf("if (\n  isMainModule(import.meta.url)"),
);
const applyController = controller.slice(
  controller.indexOf("const fullRecoveryRequired"),
  controller.indexOf("async function setPolicy"),
);
const privilegedController = controller.slice(
  controller.indexOf("async function runPrivileged"),
  controller.indexOf("function operationView"),
);

function fixture({
  controllerEnvironment = {},
  preparationFails = false,
  stagingCopyFails = false,
  deploymentFails = false,
  previousHasReceipt = true,
  rollbackCompatible = true,
} = {}) {
  const releaseRoot = "/releases";
  const before = { version: "1.7.3", releaseId: "v1.7.3-aaaaaaaaaaaa" };
  const release = { version: "1.7.4" };
  const after = { version: release.version, releaseId: "v1.7.4-bbbbbbbbbbbb" };
  const manifest = {
    commit: "b".repeat(40),
    packageManager: "pnpm@11.24.0",
    rollbackCompatible,
  };
  const prepared = {
    release,
    manifest,
    stage: "/staging/v1.7.4-abc123",
    source: "/source",
  };
  const managerState = { current: {}, update: vi.fn() };
  const operation = { mutationLock: { release: vi.fn() } };
  let installed = before;
  type HelperRequest = { verb: string; expectedReleaseId: string };
  let request: HelperRequest;
  const readRequest = vi.fn(() => request);
  const deployFromAssembly = vi.fn(() => {
    installed = after;
    if (deploymentFails) throw new Error("Deployment check failed");
    return after.releaseId;
  });
  const runLogged = vi.fn((command: string) => {
    if (stagingCopyFails && command === "rsync")
      throw Object.assign(new Error("ENOSPC copying deployment tree"), { code: "ENOSPC" });
  });
  const rollback = vi.fn(() => {
    installed = before;
  });
  const waitPrivilegedProcess = async () => {
    let stderr = "";
    const process = {
      argv: ["node", "helper"],
      stderr: {
        write: (chunk: string) => {
          stderr += chunk;
        },
      },
      exitCode: 0,
    };
    try {
      await runInNewContext(
        `(async () => { let helperMutationLock; ${applyHelper}\n${deploymentStages}\n${helperEntry.replaceAll("import.meta.url", '"/helper"')} })()`,
        {
          applyPreparationExitCode,
          process,
          readRequest,
          rollback,
          deployFromAssembly,
          runLogged,
          mkdir: () => {},
          chmod: () => {},
          sealControlTree: () => {},
          assertSealedControlTree: () => {},
          assertTrustedBuild: () => {},
          isMainModule: () => true,
          acquireInheritedMutationLock: () => operation.mutationLock,
          validReleaseId: (id: string) => id,
          installedRelease: () => installed,
          compareVersions: compareReleaseVersions,
          validReleaseVersion,
          readFile: () => JSON.stringify({ version: before.version }),
          join,
          helperRoot: "/updater",
          createRootStage: () => "/root-stage",
          prepareTrustedSource: () => prepared,
          assertApplicationUpdatePath: () => {},
          deploymentIdentity: () => ({ uid: "101", gid: "102" }),
          buildBootstrapRelease: () => {
            if (preparationFails) throw new Error("Build failed");
            return "/assembly";
          },
          writeOutput: () => {},
          rm: () => {},
          redact: (text: string) => text,
        },
      );
      return { code: process.exitCode, stderr };
    } catch (error) {
      return { code: 1, stderr: String(error) };
    }
  };
  const { deployPrepared, rollbackRelease } = runInNewContext(
    `${privilegedController}\n${applyController}\n({ deployPrepared, rollbackRelease })`,
    {
      applyPreparationExitCode,
      waitPrivilegedProcess,
      releaseRoot,
      managerState,
      join,
      resolve,
      process: { env: controllerEnvironment },
      privilegedHelper: "/helper",
      spawn: () => ({
        stdin: {
          on: () => {},
          end: (data: string) => {
            request = JSON.parse(data) as HelperRequest;
          },
        },
      }),
      installedRelease: () => installed,
      stagingRoot: "/staging",
      readExpectedUpdater: () => ({}),
      saveOperation: () => {},
      appendLog: () => {},
      redact: (text: string) => text,
      assertRollbackPublication: () => {
        if (!previousHasReceipt) throw new Error("Missing build receipt");
      },
    },
  ) as {
    deployPrepared: (
      operation: object,
      release: object,
      prepared: object,
    ) => Promise<object>;
    rollbackRelease: (operation: object) => Promise<void>;
  };
  return {
    deploy: () => deployPrepared(operation, release, prepared),
    rollbackRelease: () => rollbackRelease(operation),
    managerState,
    deployFromAssembly,
    runLogged,
    readRequest,
    rollback,
    before,
  };
}

it.each([
  [{ UPDATE_REQUIRE_MCPB_SIGNER: "1" }, true],
  [{ MCPB_SIGNING_KEY_FILE: "/private/key" }, true],
  [{ MCPB_SIGNING_CERT_FILE: "/private/cert" }, true],
  [{}, false],
] as const)("passes the signing requirement to the helper for %j", async (controllerEnvironment, required) => {
  const f = fixture({ controllerEnvironment });
  await f.deploy();
  expect(f.readRequest).toHaveReturnedWith(expect.objectContaining({
    requiresMcpbSigner: required,
  }));
});

it("reports a build failure before deployment without requesting rollback", async () => {
  const f = fixture({ preparationFails: true });
  const result = f.deploy();
  await expect(result).rejects.toMatchObject({
    code: "UPDATE_PREPARATION_FAILED",
  });
  await expect(result).rejects.toThrow("Application update preparation failed");
  expect(f.readRequest).toHaveBeenCalledTimes(1);
  expect(f.deployFromAssembly).not.toHaveBeenCalled();
  expect(f.managerState.update).not.toHaveBeenCalled();
});

it("reports a failed staging copy before deployment without recovery guidance", async () => {
  const f = fixture({ stagingCopyFails: true, rollbackCompatible: false });
  const result = f.deploy();
  await expect(result).rejects.toMatchObject({ code: "UPDATE_PREPARATION_FAILED" });
  await expect(result).rejects.toThrow(/Application update preparation failed: .*ENOSPC copying deployment tree/);
  await expect(result).rejects.not.toThrow("Use the full recovery procedure");
  expect(f.runLogged.mock.calls.map(([command]) => command)).toEqual(["rsync"]);
  expect(f.deployFromAssembly).not.toHaveBeenCalled();
  expect(f.rollback).not.toHaveBeenCalled();
});

it.each([
  [true, true, true],
  [true, false, false],
  [false, true, false],
])(
  "records rollback availability for compatible schema %s and build receipt %s",
  async (rollbackCompatible, previousHasReceipt, available) => {
    const f = fixture({ rollbackCompatible, previousHasReceipt });
    await f.deploy();
    expect(f.managerState.update).toHaveBeenCalledWith(
      expect.objectContaining({
        previousReleaseId: f.before.releaseId,
        previousRollbackCompatible: available,
      }),
    );
  },
);

it("routes rollback to full recovery when saved state names a publication without a receipt", async () => {
  const f = fixture({ previousHasReceipt: false });
  f.managerState.current = {
    previousReleaseId: f.before.releaseId,
    previousRollbackCompatible: true,
  };
  await expect(f.rollbackRelease()).rejects.toThrow(
    "Use the full recovery procedure",
  );
  expect(f.readRequest).not.toHaveBeenCalled();
});

it.each([true, false])(
  "only requests rollback after deployment failure when the previous publication qualifies (receipt %s)",
  async (previousHasReceipt) => {
    const f = fixture({ deploymentFails: true, previousHasReceipt });
    await expect(f.deploy()).rejects.toThrow(
      previousHasReceipt
        ? "previous release was restored"
        : "Use the full recovery procedure",
    );
    expect(f.rollback).toHaveBeenCalledTimes(previousHasReceipt ? 1 : 0);
  },
);
