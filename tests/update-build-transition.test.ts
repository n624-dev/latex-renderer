import { requireTargetUpdater } from "../deploy/scripts/updater-status.mjs";
import { packageUpdaterTools } from "../deploy/package-updater.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import {
  assertApplicationUpdatePath,
  serverArchive,
  serverAsset,
  serverDirectory,
  releaseBuildFields,
  releaseBuildPolicy,
} from "../deploy/scripts/release-build-policy.mjs";
import {
  deploymentBuildFormat,
  recordTrustedBuild,
} from "../deploy/scripts/release-assembly.mjs";
import { acquireMutationLockForPath } from "../deploy/scripts/mutation-lock.mjs";
import {
  UpdaterSlots,
  updaterEnvelope,
} from "../deploy/scripts/updater-slots.mjs";
import {
  compareReleaseVersions,
  validReleaseVersion,
  validStableVersion,
  assertValidatedCandidateTag,
  isReleaseCandidate,
} from "../deploy/scripts/release-version.mjs";

const scripts = "deploy/scripts";
const commit = "a".repeat(40);
const stagePath = "/opt/latex-renderer/update-staging";
const helper = `${scripts}/update-manager-helper.mjs`;

const previous = "1.7.2";
const transition = "1.7.3";
const enforcing = "1.7.4";
const repository = "n624-dev/latex-renderer";
const packageManager = "pnpm@11.24.0";
const controller = `${scripts}/update-manager.mjs`;
const bootstrapPath = `${scripts}/updater-bootstrap.mjs`;

const section = (text: string, from: string, to: string) => {
  const start = text.indexOf(from);
  const end = text.indexOf(to, start + from.length);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return text.slice(start, end);
};

async function writePayload(
  root: string,
  version: string,
  read: (path: string) => Promise<Buffer>,
) {
  const list = "deploy/updater-files.json";
  const files = JSON.parse((await read(list)).toString("utf8")) as string[];
  for (const path of [...files, list]) {
    await mkdir(dirname(join(root, path)), { recursive: true, mode: 0o755 });
    const bytes =
      path === "package.json"
        ? JSON.stringify({ version, packageManager })
        : await read(path);
    await writeFile(join(root, path), bytes, { mode: 0o644 });
  }
  if (files.includes("deploy/scripts/privileged-runtime.py"))
    await packageUpdaterTools(root);
  const envelope = await updaterEnvelope(root, { version, commit });
  await writeFile(
    join(root, ".latex-renderer-updater.json"),
    JSON.stringify(envelope),
    { mode: 0o644 },
  );
  return envelope;
}

function fixtureManifest(version: string) {
  return {
    version,
    tag: `v${version}`,
    commit,
    packageManager,
    repository,
    ...releaseBuildFields(
      {
        schemaVersion: 1,
        minimumSourceVersion: "1.1.0",
        buildReceiptTransitionVersion: transition,
        rollbackCompatible: false,
      },
      version,
    ),
    rendererRuntimeFingerprint: "fixture",
    requiredNodeMajor: 24,
    supportedNodeMajors: [24, 26],
    schemaVersion: 1,
    rollbackCompatible: false,
    validatedCandidateTag: `v${version}-rc.1`,
  };
}

const hasPreviousRelease =
  spawnSync("git", ["cat-file", "-e", `v${previous}^{commit}`], {
    stdio: "ignore",
  }).status === 0;

it.skipIf(!hasPreviousRelease)(
  "automatically applies the transition and then the receipt release using the installed Updater slots",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "update-rollout-"));
    try {
      const slots = new UpdaterSlots(join(root, "updater"));
      const oldRead = (path: string) =>
        Promise.resolve(execFileSync("git", ["show", `v${previous}:${path}`]));
      const oldSource = join(root, "previous");
      const oldId = await slots.stage(
        oldSource,
        await writePayload(oldSource, previous, oldRead),
      );
      await slots.nominate(oldId);
      const bootstrap = (await oldRead(bootstrapPath)).toString("utf8");
      const stage = join(root, "stage");
      await mkdir(stage);
      const health = vi.fn(
        (_options: unknown, response: (value: unknown) => void) => ({
          on: () => {},
          setTimeout: () => {},
          end: () =>
            response({
              statusCode: 200,
              resume: () => {},
              on: (_event: string, done: () => void) => done(),
            }),
        }),
      );
      const systemd: string[] = [];
      async function activate() {
        await (runInNewContext(
          `(async () => { ${bootstrap.slice(bootstrap.indexOf("if (process.getuid()"))} })()`,
          {
            process: {
              getuid: () => 0,
              argv: ["node", "bootstrap", "activate"],
            },
            UpdaterSlots: UpdaterSlots.bind(null, slots.root, slots.uid),
            join,
            lstat: (path: string) =>
              path === stagePath
                ? { isDirectory: () => true, uid: 0, mode: 0o711 }
                : lstat(path),
            readdir: () => readdir(stage),
            realpath: async (path: string) =>
              path === stagePath
                ? path
                : join(slots.root, "slots", (await slots.state()).current),
            readFile: (path: string) =>
              path.startsWith("/etc/")
                ? "fixture-token"
                : readFile(path, "utf8"),
            acquireMutationLock: () =>
              acquireMutationLockForPath(join(root, "mutation.lock")),
            execFileSync: (_command: string, [verb]: [string, ...string[]]) => {
              if (verb === "-u") return Buffer.from("null");
              if (verb === "show") return "123";
              systemd.push(verb);
            },
            request: health,
          },
        ) as Promise<void>);
      }

      let installedVersion = previous;
      for (const [version, expectedFormat] of [
        [transition, "transition"],
        [enforcing, "receipt"],
      ] as const) {
        const activeBefore = await slots.state();
        const active = await slots.verify(activeBefore.current);
        expect(active.envelope.version).toBe(installedVersion);
        const [controllerCode, helperCode] = await Promise.all([
          readFile(join(active.root, controller), "utf8"),
          readFile(join(active.root, helper), "utf8"),
        ]);
        const source = join(root, version);
        const envelope = await writePayload(source, version, readFile);
        const manifest = fixtureManifest(version);
        await writeFile(
          join(source, ".latex-renderer-release.json"),
          JSON.stringify(manifest),
        );
        let offered: string = version;

        const makeRelease = (target: string) => ({
          draft: false,
          immutable: true,
          prerelease: false,
          tag_name: `v${target}`,
          assets: [
            {
              name: `latex-renderer-server-${target}.tar.gz`,
              size: 32,
              digest: `sha256:${commit.padEnd(64, "a")}`,
              browser_download_url: `https://github.com/${repository}/releases/download/v${target}/latex-renderer-server-${target}.tar.gz`,
            },
          ],
        });
        const publish = vi.fn(async () => {
          expect(
            await deploymentBuildFormat(
              source,
              `v${version}-${commit.slice(0, 12)}`,
            ),
          ).toBe(expectedFormat);
          await slots.nominate(await slots.stage(source, envelope));
          installedVersion = version;
          return `v${version}-${commit.slice(0, 12)}`;
        });
        const build = vi.fn(async () => {
          await recordTrustedBuild(source, {
            archiveSha256: "a".repeat(64),
            buildOutputTreeSha256: "b".repeat(64),
            signerSha256: null,
          });
          return source;
        });
        const installedRelease = () => ({ version: installedVersion });
        const invokeHelper = runInNewContext(
          `${section(helperCode, "export async function verifyExtractedRelease(", "function directChild(").replace("export ", "")}
        ${section(helperCode, installedVersion === previous ? "async function apply(" : "class ApplyPreparationError", "// Shared after verification only.")}
        const prepareTrustedSource = async () => ({ source, manifest: await verifyExtractedRelease(release, source), release, controllerStage, artifact: "/verified.tar.gz" }); apply`,
          {
            installedRelease,
            requireTargetUpdater,
            compareVersions: compareReleaseVersions,
            validReleaseVersion,
            assertApplicationUpdatePath,
            join,
            readFile,
            helperRoot: active.root,
            recordStep: () => {},
            createRootStage: () => stage,
            helperMutationLock: { fd: 17 },
            assertInstallationSettled: () => {},
            repository,
            release: { version, tag: `v${version}`, commit },
            source,
            controllerStage: stage,
            assertNoSymlinks: () => {},
            validatedReleaseRendererFingerprint: () => "fixture",
            process: { versions: { node: "24.20.0" } },
            assertValidatedCandidateTag,
            releaseBuildPolicy,
            ensureBuildSource: () => "/fixture/controller-build",
            mkdir: () => {},
            assembleBuildArtifacts: () => {},
            sealControlTree: () => {},
            deploymentIdentity: () => ({}),
            buildBootstrapRelease: build,
            deploySealedAssembly: publish,
            writeOutput: () => {},
            rm: () => Promise.resolve(),
          },
        ) as (input: { version: string; stage: string }) => Promise<void>;

        const startOperation = vi.fn(
          async (
            _type: string,
            _target: string,
            task: (operation: object) => Promise<void>,
          ) => {
            await task({});
            return { status: "succeeded" };
          },
        );
        const invokeRefresh = runInNewContext(
          `${section(controllerCode, "async function fetchRelease(", "async function githubJson(")}
        ${section(controllerCode, "async function prepareRelease(", installedVersion === previous ? "async function buildAndAssemble(" : "async function assertDiskSpace(")}
        ${section(controllerCode, "async function applyRelease(", "async function rollbackRelease(")}
        ${section(controllerCode, "async function refreshPolicy(", "async function startOperation(")}
        const checkRelease = fetchRelease; refreshPolicy`,
          {
            repository,
            validReleaseVersion,
            validStableVersion,
            isReleaseCandidate,
            assertValidatedCandidateTag,
            serverArchive,
            serverAsset,
            serverDirectory,
            maxBundleBytes: 1024,
            resolveTagCommit: () => commit,
            githubJson: (url: string) => {
              expect(url).toMatch(/\/releases\/(?:latest|tags\/v[\d.]+)$/);
              return makeRelease(offered);
            },
            compareVersions: compareReleaseVersions,
            installedRelease,
            assertApplicationUpdatePath,
            managerState: { current: { policy: { mode: "automatic" } } },
            startOperation,
            recordVersions: () => {},
            assertDiskSpace: () => {},
            stagingRoot: stage,
            releaseRoot: root,
            rm: () => Promise.resolve(),
            join,
            releaseBuildPolicy,
            process: { versions: { node: "24.20.0" } },
            mkdtemp: () => stage,
            mkdir: () => {},
            chmod: () => {},
            assertReleaseExtractor: () => {},
            downloadBundle: () => {},
            validateArchive: () => {},
            prepareReleaseExtraction: () => ({
              command: "extract-fixture",
              args: [],
            }),
            runLogged: () => {},
            runCapture: () => "",
            validatedReleaseRendererFingerprint: () => "fixture",
            readFile: (path: string) =>
              JSON.stringify(
                path.endsWith("package.json")
                  ? { version: offered, packageManager }
                  : fixtureManifest(offered),
              ),
            buildAndAssemble: () => ({}),
            deployPrepared: (
              _operation: object,
              release: { version: string },
            ) => invokeHelper({ version: release.version, stage }),
          },
        ) as () => Promise<{ status: string }>;
        if (installedVersion === previous) {
          offered = enforcing;
          await expect(invokeRefresh()).rejects.toThrow(
            "Release bundle metadata does not match",
          );
          expect(publish).not.toHaveBeenCalled();
          offered = version;
          startOperation.mockClear();
        } else {
          installedVersion = previous;
          await expect(invokeHelper({ version, stage })).rejects.toThrow(
            `Apply v${transition} first`,
          );
          expect(build).not.toHaveBeenCalled();
          installedVersion = transition;
        }
        await expect(invokeRefresh()).resolves.toMatchObject({
          status: "started",
        });
        expect(startOperation).toHaveBeenCalledExactlyOnceWith(
          "automatic-apply",
          version,
          expect.any(Function),
        );
        expect(publish).toHaveBeenCalledOnce();
        expect(build).toHaveBeenCalledTimes(
          expectedFormat === "receipt" ? 1 : 0,
        );
        expect(
          (await slots.verify((await slots.state()).current)).envelope.version,
        ).toBe(active.envelope.version);

        // The deployment schedules activation after the operation commits.
        await activate();
        const after = await slots.state();
        expect(after).toMatchObject({
          previous: activeBefore.current,
          candidate: null,
          pending: null,
        });
        expect((await slots.verify(after.current)).envelope.version).toBe(
          version,
        );
      }
      expect(systemd).toEqual(["stop", "start", "stop", "start"]);
      expect(health).toHaveBeenCalledTimes(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

const hasHistoricalRelease =
  spawnSync("git", ["cat-file", "-e", "v1.3.3^{commit}"], { stdio: "ignore" })
    .status === 0;

it("accepts the existing build format only for the transition release", async () => {
  const root = await mkdtemp(join(tmpdir(), "release-format-"));
  const path = join(root, ".latex-renderer-release.json");
  try {
    await writeFile(path, JSON.stringify(fixtureManifest(transition)));
    await expect(
      deploymentBuildFormat(root, `v${transition}-${commit.slice(0, 12)}`),
    ).resolves.toBe("transition");
    await writeFile(path, JSON.stringify(fixtureManifest(enforcing)));
    await expect(
      deploymentBuildFormat(root, `v${enforcing}-${commit.slice(0, 12)}`),
    ).rejects.toThrow("lacks a build receipt");
    await writeFile(
      path,
      JSON.stringify({
        ...fixtureManifest(enforcing),
        minimumSourceVersion: "1.1.0",
      }),
    );
    await expect(
      deploymentBuildFormat(root, `v${enforcing}-${commit.slice(0, 12)}`),
    ).rejects.toThrow("does not match its build format");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it.skipIf(!hasHistoricalRelease)(
  "the historical controller and helper accept the intermediate and reject the new format before deployment",
  async () => {
    const controller = `${scripts}/update-manager.mjs`;
    const historical = (path: string) =>
      execFileSync("git", ["show", `v1.3.3:${path}`], { encoding: "utf8" });
    const oldController = historical(controller);
    const oldHelper = historical(helper);
    const stageController = oldController.slice(
      oldController.indexOf("async function prepareRelease("),
      oldController.indexOf("async function buildAndAssemble("),
    );
    const applyController = oldController.slice(
      oldController.indexOf("async function applyRelease("),
      oldController.indexOf("async function rollbackRelease("),
    );
    const validateHelper = oldHelper.slice(
      oldHelper.indexOf("async function verifyExtractedRelease("),
      oldHelper.indexOf("function directChild("),
    );
    const applyHelper = oldHelper.slice(
      oldHelper.indexOf("async function apply("),
      oldHelper.indexOf("async function installedRelease("),
    );
    expect(
      execFileSync(
        "git",
        ["cat-file", "-t", `v1.3.4:${scripts}/updater-bootstrap.mjs`],
        { encoding: "utf8" },
      ).trim(),
    ).toBe("blob");
    const version = "1.3.4";
    const release = {
      version,
      tag: `v${version}`,
      commit,
      size: 32,
      name: "release.tar.gz",
    };
    const packageManager = "pnpm@11.24.0";
    const install = vi.fn();
    const assembly = vi.fn();
    for (const currentFormat of [false, true]) {
      const manifest = {
        version,
        tag: release.tag,
        commit,
        packageManager,
        repository: "n624-dev/latex-renderer",
        schemaVersion: 1,
        rollbackCompatible: false,
        requiredNodeMajor: 24,
        rendererRuntimeFingerprint: "fixture",
        [currentFormat ? "minimumApplicationVersion" : "minimumSourceVersion"]:
          "1.1.0",
      };
      const common = {
        join,
        process: { versions: { node: "24.20.0" } },
        repository: manifest.repository,
        rendererRuntimeFingerprint: () => "fixture",
        assertValidatedCandidateTag: () => {},
        readFile: (path: string) =>
          JSON.stringify(
            path.endsWith("package.json")
              ? { version, packageManager }
              : manifest,
          ),
        mkdtemp: () => "/fixture",
        rm: () => Promise.resolve(),
        mkdir: () => {},
        runLogged: () => {},
      };
      const helperEntry = async () => {
        const apply = runInNewContext(
          `${validateHelper}; ${applyHelper};\n      const prepareTrustedSource = async () => ({ release, manifest: await verifyExtractedRelease(release, '/verified'), source: '/verified', controllerStage: '/stage' });\n      apply`,
          {
            ...common,
            privilegedStagingRoot: "/root-staging",
            assertNoSymlinks: () => {},
            ensureBuildSource: () => "/build",
            assembleBuildArtifacts: assembly,
            sealControlTree: () => {},
            prepareDeploymentTrees: () => {},
            deployFromAssembly: install,
            writeOutput: () => {},
            release,
          },
        ) as (input: object) => Promise<void>;
        return apply({ version });
      };
      const apply = runInNewContext(
        `${stageController}; ${applyController}; applyRelease`,
        {
          ...common,
          stagingRoot: "/state",
          releaseRoot: "/releases",
          assertDiskSpace: () => {},
          checkRelease: () => release,
          installedRelease: () => ({ version: "1.3.3" }),
          compareVersions: compareReleaseVersions,
          chmod: () => {},
          downloadBundle: () => {},
          validateArchive: () => {},
          runCapture: () => "",
          buildAndAssemble: () => ({}),
          deployPrepared: helperEntry,
        },
      ) as (operation: object, version: string) => Promise<void>;
      if (currentFormat) {
        await expect(apply({}, version)).rejects.toThrow(
          "Release bundle metadata does not match",
        );
        await expect(helperEntry()).rejects.toThrow(
          "Privileged release metadata does not match",
        );
      } else await apply({}, version);
    }
    expect(assembly).toHaveBeenCalledOnce();
    expect(install).toHaveBeenCalledOnce();
  },
);
