import { fixtureCommandTimeout } from "./helpers/fixture-timeout.js";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { startFixtureServer } from "./helpers/fixture-server.js";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Script } from "node:vm";
import { setTimeout as delay } from "node:timers/promises";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it as baseIt,
  vi,
} from "vitest";
import {
  rendererRuntimeFingerprint,
  runtimeIdentity,
} from "../deploy/scripts/runtime-image-identity.mjs";
import type { RuntimeBuildProof } from "../deploy/scripts/runtime-image-identity.mjs";
import type { AdvisoryCatalog } from "../deploy/scripts/security-advisories.mjs";
import { recoverSetupRuntime } from "../deploy/scripts/setup-runtime-recovery.mjs";
import { serverSetupEnvironmentFile } from "../deploy/scripts/server-setup-initial-host.mjs";
import {
  imageManagerNeedsRecovery,
  serializeManagerRecord,
} from "../deploy/scripts/manager-demand.mjs";
import { acquireMutationLockForPath } from "../deploy/scripts/mutation-lock.mjs";
import { initialServerSetupDefaults } from "../packages/server-setup-core/src/index.mjs";
import { responseContract } from "./helpers/openapi-response.js";
import type { OperationProgress } from "../deploy/scripts/update-manager-state.mjs";

const it = baseIt.skipIf(process.platform !== "linux");
// The administration API adds the tag to the replies of this manager.
const conform = responseContract("admin", ["ETag"]);
const repo = resolve(".");
const manager = join(repo, "deploy/scripts/image-manager.mjs");
const preload = new URL("./fixtures/image-manager-host.mjs", import.meta.url)
  .href;
const restore = await readFile(
  join(repo, "deploy/scripts/restore-managed-runtime.sh"),
  "utf8",
);
const token = "image-manager-test-token-".repeat(2);
const image = (digit: string) => `sha256:${digit.repeat(64)}`;
const built = image("1"),
  seeded = image("2"),
  legacy = image("3"),
  rebuilt = image("8"),
  oldFixed = image("b");
const oldBase = image("5");
const affectedDigest = image("7");
const mediaType = "application/vnd.oci.image.manifest.v1+json";
const arch = process.arch === "arm64" ? "arm64" : "amd64";
const hash = (bytes: string) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const knownBase = hash(JSON.stringify({ os: "linux", architecture: arch }));
const nativeManifests = (["amd64", "arm64"] as const).map((architecture) => {
  const configBytes = JSON.stringify({ os: "linux", architecture });
  const config = hash(configBytes);
  const bytes = JSON.stringify({
    schemaVersion: 2,
    mediaType,
    config: { digest: config },
  });
  return {
    bytes,
    config,
    configBytes,
    descriptor: {
      mediaType,
      digest: hash(bytes),
      size: Buffer.byteLength(bytes),
      platform: { os: "linux", architecture },
    },
  };
});
const nativeDigest = nativeManifests.find(
  ({ descriptor }) => descriptor.platform.architecture === arch,
)?.descriptor.digest;
const indexBytes = JSON.stringify({
  schemaVersion: 2,
  mediaType: "application/vnd.oci.image.index.v1+json",
  manifests: nativeManifests.map(({ descriptor }) => descriptor),
});
const digest = hash(indexBytes);
const repository = "https://archive.example/tlnet-archive/2026/11/30/tlnet";
const project = "ghcr.io/n624-dev/latex-renderer-texlive";
const languages = ["collection-langenglish", "collection-langjapanese"];
const selector = { mode: "latest", value: null };
const current = {
  runtimeRef: built,
  runtimeImageId: built,
  baseImageId: knownBase,
  baseDigest: digest,
  baseRef: `${project}@${digest}`,
  snapshotDate: "2026-11-30",
  legacy: false,
  languages,
  selector,
};
const stateFiles: string[] = [];
let deadline: number;
beforeEach(({ task }) => {
  deadline = performance.now() + task.timeout - 1_500;
});
afterEach(async () => {
  for (const directory of stateFiles.splice(0))
    await rm(directory, { force: true, recursive: true });
});

type Operation = {
  id: string;
  status: string;
  error?: string;
  log?: string;
  progress?: OperationProgress;
};

type DowngradePause = {
  releaseId: string;
  pausedAt: string;
  reason: string;
};

type ManagerRequest = (path: string, body?: object) => Promise<Response>;

async function fixture(
  store: "overlay2" | "containerd" | "native-manifest" = "overlay2",
) {
  const root = await mkdtemp(join(tmpdir(), "manager-entrypoints-"));
  stateFiles.push(root);
  const stateRoot = join(root, "manager");
  const envPath = join(root, "renderer.env");
  const statePath = join(stateRoot, "state.json");
  const inventory = join(root, "environment");
  const tmp = join(root, "tmp");
  const workerConfig = join(root, "worker-docker");
  for (const directory of [stateRoot, tmp]) await mkdir(directory);
  const fingerprint = await rendererRuntimeFingerprint(join(repo, "renderer"));
  const pastFingerprint = "f".repeat(64);
  const fixedBaseId =
    store === "native-manifest"
      ? (nativeDigest ?? "")
      : store === "containerd"
        ? digest
        : knownBase;
  const runtime = (
    id: string,
    baseId: string,
    rendererFingerprint: string,
  ) => ({
    Id: id,
    RootFS: { Layers: [baseId, id] },
    Config: {
      Labels: {
        "jp.n624.latex-renderer.runtime-kind": "managed-local-v1",
        "jp.n624.latex-renderer.base-image-id": baseId,
        "jp.n624.latex-renderer.texlive.repository": repository,
        "jp.n624.latex-renderer.renderer-runtime-fingerprint":
          rendererFingerprint,
        "jp.n624.latex-renderer.runtime-identity": runtimeIdentity({
          baseImageId: baseId,
          rendererFingerprint,
          languages,
          snapshotDate: "2026-11-30",
        }).digest,
        "jp.n624.latex-renderer.languages": languages.join(","),
      },
    },
  });
  const base = (Id: string, digest: string) => ({
    Id,
    Architecture: arch,
    Os: "linux",
    RootFS: { Layers: [Id] },
    RepoDigests: [`${project}@${digest}`],
    Config: {
      Labels: {
        "org.opencontainers.image.title": "latex-renderer-texlive",
        "jp.n624.latex-renderer.base-kind": "texlive-only-v1",
        "jp.n624.latex-renderer.texlive.profile-kind":
          "language-neutral-maximal",
        "jp.n624.latex-renderer.texlive.repository": repository,
      },
    },
  });
  const manifests = Object.fromEntries<string>([
    [digest, indexBytes],
    ...nativeManifests.map(
      ({ descriptor, bytes }) => [descriptor.digest, bytes] as const,
    ),
  ]);
  async function exportBase(corruptNative = false) {
    const layout = join(root, "oci");
    const blobs = join(layout, "blobs", "sha256");
    await mkdir(blobs, { recursive: true });
    for (const [id, bytes] of Object.entries({
      ...manifests,
      ...Object.fromEntries(
        nativeManifests.map(({ config, configBytes }) => [config, configBytes]),
      ),
    })) {
      await writeFile(
        join(blobs, id.slice(7)),
        corruptNative && id === nativeDigest ? indexBytes : bytes,
      );
    }
    await writeFile(join(blobs, "0".repeat(64)), Buffer.alloc(3 * 1024 ** 2));
    const exported = spawnSync(
      "tar",
      ["-C", layout, "-cf", join(root, "base.tar"), "blobs"],
      {
        encoding: "utf8",
      },
    );
    expect(exported.status, exported.stderr).toBe(0);
  }
  if (store !== "overlay2") await exportBase();
  await writeFile(
    join(root, "images.json"),
    JSON.stringify({
      bases: [base(fixedBaseId, digest), base(oldBase, affectedDigest)],
      languages,
      containerd: store !== "overlay2",
      manifests,
      runtimes: [
        runtime(built, fixedBaseId, fingerprint),
        runtime(oldFixed, fixedBaseId, pastFingerprint),
        runtime(seeded, oldBase, pastFingerprint),
        runtime(rebuilt, oldBase, fingerprint),
        {
          Id: legacy,
          Config: {
            Labels: { "jp.n624.latex-renderer.texlive.repository": repository },
          },
        },
      ],
    }),
  );
  const publishedAt = new Date(Date.now() - 30_000).toISOString();
  const entry = {
    id: "LR-SEEDED",
    cves: ["CVE-2026-12345"],
    fixedDigest: image("9"),
    affected: { digests: [affectedDigest] },
    publishedAt,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
  const publish = (affected = false, unavailable = false, pause = false) =>
    writeFile(
      join(root, "publication.json"),
      JSON.stringify({
        commit: (affected ? "b" : "a").repeat(40),
        unavailable,
        pause,
        catalog: {
          version: 2,
          sourceCommit: "c".repeat(40),
          publishedAt: affected
            ? new Date(Date.parse(publishedAt) + 1_000).toISOString()
            : publishedAt,
          advisories: affected ? [entry] : [],
          ...(affected
            ? {
                platformDigests: {
                  [affectedDigest]: [oldBase],
                  [image("9")]: [image("a")],
                },
              }
            : {}),
        },
      }),
    );
  await publish();
  const tokenPath = join(root, "token");
  await writeFile(tokenPath, token);
  const env: NodeJS.ProcessEnv = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !/^(?:https?|ftp|all|no)_proxy$/i.test(key),
      ),
    ),
    IMAGE_MANAGER_TEST_HOST: root,
    NODE_OPTIONS: `--import=${preload}`,
    TMPDIR: tmp,
    IMAGE_MANAGER_TOKEN_FILE: tokenPath,
    IMAGE_MANAGER_STATE_ROOT: stateRoot,
    IMAGE_MANAGER_REPO_ROOT: repo,
    DOCKER_CONFIG: workerConfig,
    RENDERER_ENV_FILE: envPath,
    RENDERER_ENVIRONMENT_ROOT: inventory,
    IMAGE_CLEANUP_INTERVAL_HOURS: "0",
    BACKUP_SOURCE_COORDINATION_DIR: join(root, "coordination"),
    IMAGE_MANAGER_BASE_EXPORT_TIMEOUT_MS: "1000",
  };
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [manager, ...args], {
      env,
      encoding: "utf8",
      timeout: fixtureCommandTimeout,
    });
  const worker = join(root, "runuser");
  await writeFile(
    worker,
    `#!/bin/sh
case "$*" in
  *"image inspect"*) exit 0 ;;
  *"tlmgr info"*) printf 'amsmath\\ntikz\\n' ;;
  *"fc-list"*) printf 'Noto Serif\\n' ;;
  *) exit 1 ;;
esac
`,
  );
  await chmod(worker, 0o700);
  const restorePath = join(root, "restore-managed-runtime.sh");
  await writeFile(
    restorePath,
    restore
      .replace(
        "set -eu",
        `set -eu
id() { if [ "$#" = 1 ]; then echo 0; else echo 1000; fi; }
getent() { echo 'fixture:x:1000:1000::/:/bin/sh'; }
chown() { :; }`,
      )
      .replaceAll("/usr/local/bin/node", JSON.stringify(process.execPath))
      .replaceAll("/usr/sbin/runuser", JSON.stringify(worker))
      .replaceAll("-o root -g latex-renderer ", ""),
  );
  const restoreRuntime = (...args: string[]) =>
    spawnSync("sh", [restorePath, ...args], {
      env,
      encoding: "utf8",
      timeout: fixtureCommandTimeout,
    });
  const state = async () =>
    JSON.parse(await readFile(statePath, "utf8")) as {
      current: typeof current & {
        securityUpdate?: { cves: string[]; fixedDigest: string };
        baseNativeDigests?: string[];
      };
      pendingReconciliation?: { message: string };
      previous?: { runtimeImageId: string };
      securityRetry?: { baseDigest: string; attempts: number; retryAt: string };
      securityCheck?: { status: string; checkedAt: string };
      securityDowngradePause?: DowngradePause;
      lastOperationId: string;
      securityCatalog?: {
        confirmedUntil: number | null;
        catalog: { advisories: unknown[] };
        admittedAdvisoryIds?: string[];
      };
      advisoryPublicationAbsentAt?: number;
    };
  const lastOperation = async () =>
    JSON.parse(
      await readFile(
        join(
          stateRoot,
          "operations",
          `${(await state()).lastOperationId}.json`,
        ),
        "utf8",
      ),
    ) as Operation;
  async function service(
    check: (request: ManagerRequest, child: ChildProcess) => Promise<void>,
  ) {
    const { port, child } = await startFixtureServer(
      (port) =>
        spawn(process.execPath, [manager], {
          env: { ...env, IMAGE_MANAGER_PORT: String(port) },
          stdio: ["ignore", "pipe", "pipe", "ipc"],
        }),
      '"event":"image_manager.started"',
    );
    const closed = once(child, "close");
    const url = `http://127.0.0.1:${port}`;
    const signal = AbortSignal.timeout(
      Math.max(1, Math.floor(deadline - performance.now())),
    );
    try {
      await check(
        (path, body) =>
          fetch(`${url}${path}`, {
            signal,
            headers: { Authorization: `Bearer ${token}` },
            ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
          }),
        child,
      );
    } finally {
      child.kill();
      await closed;
    }
  }
  return {
    root,
    stateRoot,
    statePath,
    envPath,
    inventory,
    publish,
    entry,
    exportBase,
    workerConfig,
    run,
    restoreRuntime,
    service,
    state,
    lastOperation,
    fixedBaseId,
    env,
    base,
    runtime,
    fingerprint,
  };
}

it("rejects invalid worker names from the environment and image references from renderer.env", async () => {
  const f = await fixture();
  await writeFile(f.envPath, "RENDERER_IMAGE=--help\n");
  f.env.RENDERER_WORKER_USER = "--invalid";
  const invalidWorker = f.run("--restore-runtime", "--cold");
  expect(invalidWorker.status).not.toBe(0);
  expect(invalidWorker.stderr).toContain(
    "Invalid renderer worker account name",
  );
  delete f.env.RENDERER_WORKER_USER;
  const invalidImage = f.run("--restore-runtime", "--cold");
  expect(invalidImage.status).not.toBe(0);
  expect(invalidImage.stderr).toContain("Invalid Docker image reference");
  await expect(readFile(join(f.root, "docker.log"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("rejects malformed image selectors from HTTP before calling Docker", async () => {
  const f = await fixture();
  await f.service(async (request) => {
    const result = await request("/v1/apply", {
      selector: { mode: "digest", value: "--help" },
      languages: [],
    });
    expect(result.status).toBe(400);
    expect(await result.json()).toMatchObject({
      error: { code: "INVALID_SELECTOR" },
    });
  });
  await expect(readFile(join(f.root, "docker.log"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

async function operation(
  request: ManagerRequest,
  verb: string,
  body: object = {},
) {
  const response = await request(`/v1/${verb}`, body);
  const started = (await response.json()) as Operation;
  expect(response.status, JSON.stringify(started)).toBe(202);
  let op = started,
    activeOperationId: string | null = started.id;
  const expired = () =>
    new Error(
      `Operation did not finish: ${JSON.stringify({ op, activeOperationId })}`,
    );
  while (performance.now() < deadline) {
    try {
      const result = await request(`/v1/operations/${started.id}`);
      expect(result.status).toBe(200);
      op = (await result.json()) as Operation;
      const state = await request("/v1/state");
      expect(state.status).toBe(200);
      ({ activeOperationId } = (await state.json()) as {
        activeOperationId: string | null;
      });
    } catch (error) {
      if (
        error instanceof Error &&
        error.name === "TimeoutError" &&
        performance.now() >= deadline - 1
      )
        throw expired();
      throw error;
    }
    if (["failed", "succeeded"].includes(op.status) && !activeOperationId)
      return op;
    const remaining = deadline - performance.now();
    if (remaining > 0) await delay(Math.min(20, remaining));
  }
  throw expired();
}

it("waits for a busy operation beyond 150 state reads without repeating the command", async () => {
  let reads = 0,
    posts = 0;
  const request: ManagerRequest = (path, body) => {
    if (body) {
      posts++;
      return Promise.resolve(Response.json({ id: "slow" }, { status: 202 }));
    }
    if (path === "/v1/state")
      return Promise.resolve(
        Response.json({ activeOperationId: reads <= 150 ? "slow" : null }),
      );
    return Promise.resolve(
      Response.json({
        id: "slow",
        status: ++reads <= 150 ? "running" : "failed",
        log: "fixture failure",
      }),
    );
  };
  expect(await operation(request, "refresh")).toMatchObject({
    status: "failed",
    log: "fixture failure",
  });
  expect(posts).toBe(1);
});

it("reports the running operation and its log at the test deadline", async () => {
  const request: ManagerRequest = (path, body) => {
    if (body)
      return Promise.resolve(Response.json({ id: "slow" }, { status: 202 }));
    if (path === "/v1/state") {
      deadline = performance.now();
      return Promise.resolve(Response.json({ activeOperationId: "slow" }));
    }
    return Promise.resolve(
      Response.json({ id: "slow", status: "running", log: "still preparing" }),
    );
  };
  await expect(operation(request, "refresh")).rejects.toThrow(
    /slow.*running.*still preparing.*activeOperationId.*slow/,
  );
});

it("refuses interrupted ingress work before staging an initial Runtime", async () => {
  const f = await fixture();
  const directory = join(f.root, "installation-transaction");
  await mkdir(directory, { mode: 0o700 });
  const path = join(directory, "ingress-reload.json.server-setup-tmp");
  await writeFile(path, "private staging evidence", { mode: 0o600 });
  const result = f.run("--prepare-initial-runtime");
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain(
    "Recover the pending setup transaction first",
  );
  expect(result.stderr).not.toContain("private staging evidence");
  expect(await readFile(path, "utf8")).toBe("private staging evidence");
  await expect(readFile(f.statePath)).rejects.toMatchObject({ code: "ENOENT" });
  const lock = await acquireMutationLockForPath(join(f.root, "mutation.lock"));
  await lock.release();
});

it("carries the Base through first install and runs the default weekly check", async () => {
  const f = await fixture();
  const preparation = f.run("--prepare-initial-runtime");
  expect(preparation.status, preparation.stderr).toBe(0);
  expect(preparation.stdout.trim()).toBe(built);
  expect(await f.state()).toMatchObject({
    current: null,
    pendingInitialRuntime: {
      baseImageId: knownBase,
      baseDigest: digest,
      runtimeImageId: built,
    },
  });
  const preflight = f.restoreRuntime("--confirm-initial-image", built);
  expect(preflight.status, preflight.stderr).toBe(0);
  await writeFile(
    f.envPath,
    serverSetupEnvironmentFile(
      "initial",
      "",
      initialServerSetupDefaults(built),
      1000,
    ),
  );
  await f.service(async (request) => {
    const refreshed = await operation(request, "refresh");
    expect(refreshed.status, refreshed.log).toBe("succeeded");
    expect(refreshed.log).toContain("no-applicable-advisory");
    expect(await readFile(join(f.root, "registry.log"), "utf8")).toContain(
      "/manifests/weekly-",
    );
  });
  expect(await f.state()).toMatchObject({
    current: {
      baseImageId: knownBase,
      baseDigest: digest,
      runtimeImageId: built,
      legacy: false,
    },
  });
  expect(await f.state()).not.toHaveProperty("pendingInitialRuntime");
});

it.each([false, true])(
  "initializes direct bootstrap policy under the deployment lock (prior failure: %s)",
  async (failed) => {
    const f = await fixture();
    await writeFile(f.envPath, `RENDERER_IMAGE=${image("0")}\n`);
    if (failed)
      await writeFile(
        f.statePath,
        JSON.stringify({
          desired: { languages },
          current: null,
          previous: null,
          lastOperationId: `imgop_${Date.now()}_failed`,
          lastApplyError: "Earlier initial reconciliation failed",
        }),
      );
    await f.publish(false, true);
    const lock = await acquireMutationLockForPath(
      join(f.root, "mutation.lock"),
    );
    try {
      f.env.LATEX_RENDERER_RESTORE_LOCK_HELD = "1";
      const blocked = f.restoreRuntime("--cold", "--bootstrap-initial-runtime");
      expect(blocked.status).not.toBe(0);
      expect(blocked.stderr).toContain("Advisory catalog unavailable");
      expect(await readFile(f.envPath, "utf8")).toBe(
        `RENDERER_IMAGE=${image("0")}\n`,
      );
      await expect(readFile(join(f.root, "builds"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(await f.state()).toMatchObject({
        desired: {
          normalAutoUpdateMode: "weekly",
          securityAutoUpdateEnabled: true,
        },
        current: null,
      });
      await publishAvailableFix(f, true);
      const installed = f.restoreRuntime(
        "--cold",
        "--bootstrap-initial-runtime",
      );
      expect(installed.status, installed.stderr).toBe(0);
      expect(await f.state()).toMatchObject({
        desired: {
          normalAutoUpdateMode: "weekly",
          securityAutoUpdateEnabled: true,
        },
        current: {
          runtimeImageId: built,
          languages: failed ? languages : [],
          securityUpdate: { fixedDigest: digest },
        },
        securityCatalog: { confirmedUntil: expect.any(Number) as number },
      });
    } finally {
      delete f.env.LATEX_RENDERER_RESTORE_LOCK_HELD;
      await lock.release();
    }
  },
);

it("recovers the verified identity of an already-seeded managed Runtime on service startup", async () => {
  const f = await fixture();
  await writeFile(f.envPath, `RENDERER_IMAGE=${seeded}\n`);
  await writeFile(
    f.statePath,
    JSON.stringify({
      desired: {
        normalAutoUpdateMode: "weekly",
        securityAutoUpdateEnabled: true,
        languages,
      },
      current: {
        runtimeImageId: seeded,
        legacy: true,
        baseImageId: null,
        baseDigest: null,
      },
    }),
  );
  await f.service(async (request) => {
    expect(await f.state()).toMatchObject({
      current: {
        runtimeImageId: seeded,
        baseImageId: oldBase,
        baseDigest: affectedDigest,
        legacy: false,
      },
    });
    const refreshed = await operation(request, "refresh");
    expect(refreshed.status, refreshed.log).toBe("succeeded");
  });
});

it.each([
  { affected: false, enabled: true, status: "no-applicable-advisory" },
  { affected: true, enabled: true, status: "security-update-failed" },
  { affected: true, enabled: false, status: "affected" },
])(
  "rechecks after recovery to v1.7.2 and records $status",
  async ({ affected, enabled, status }) => {
    const f = await fixture();
    await writeFile(f.envPath, `RENDERER_IMAGE=${built}\n`);
    await writeFile(
      f.statePath,
      JSON.stringify({
        version: 1,
        desired: {
          normalAutoUpdateMode: "manual",
          securityAutoUpdateEnabled: true,
          languages,
        },
        current,
      }),
    );
    await f.service(async (request) => {
      expect((await operation(request, "refresh")).status).toBe("succeeded");
    });
    const saved = await f.state();
    expect(saved.securityCatalog?.confirmedUntil).toBeGreaterThan(Date.now());
    await writeFile(
      f.envPath,
      `RENDERER_IMAGE=${built}\nIMAGE_MANAGER_STATE_ROOT=${f.stateRoot}\n`,
    );
    const policy = join(repo, "deploy/scripts/image-update-policy.mjs");
    const prepare = spawnSync(
      process.execPath,
      [policy, "--prepare-deployment", f.envPath],
      { encoding: "utf8" },
    );
    expect(prepare.status, prepare.stderr).toBe(0);
    const legacyInvocation = spawnSync(
      process.execPath,
      [policy, "--prepare-deployment", f.envPath, "v1.7.2"],
      { encoding: "utf8" },
    );
    expect(legacyInvocation.status).not.toBe(0);
    expect(await f.state()).not.toHaveProperty("securityDowngradePause");
    const recovery = spawnSync(
      process.execPath,
      [policy, "--record-recovery-pause", f.envPath, "v1.7.2"],
      { encoding: "utf8" },
    );
    expect(recovery.status, recovery.stderr).toBe(0);
    const paused = await f.state();
    const pause = paused.securityDowngradePause;
    if (!pause) throw new Error("Missing downgrade pause record");
    expect(pause.releaseId).toBe("v1.7.2");
    expect(Number.isFinite(Date.parse(pause.pausedAt))).toBe(true);
    expect(pause.reason).toBe(
      "Signed-advisory protection and automatic TeX image refresh are paused while the recovery release is active.",
    );
    expect(paused).toMatchObject({
      current,
      desired: {
        normalAutoUpdateMode: "manual",
        securityAutoUpdateEnabled: true,
        languages,
      },
      securityCatalog: { ...saved.securityCatalog, confirmedUntil: null },
    });
    expect(paused).not.toHaveProperty("securityCheck");
    expect(recovery.stdout).toContain(
      `WARNING: ${pause.reason} Recovery release ${pause.releaseId}, recorded at ${pause.pausedAt}.`,
    );
    expect(recovery.stdout).toContain(
      "Avoid Check for the latest version, Apply, and TeX rollback",
    );

    // Exercise re-upgrade with the Runtime selected by a legacy manual operation.
    const active = affected
      ? {
          ...current,
          runtimeRef: seeded,
          runtimeImageId: seeded,
          baseImageId: oldBase,
          baseDigest: affectedDigest,
          baseRef: `${project}@${affectedDigest}`,
        }
      : current;
    await f.publish(affected);
    await writeFile(f.envPath, `RENDERER_IMAGE=${active.runtimeImageId}\n`);
    await writeFile(
      f.statePath,
      JSON.stringify({
        ...paused,
        current: active,
        desired: {
          normalAutoUpdateMode: "manual",
          securityAutoUpdateEnabled: enabled,
          languages,
        },
      }),
    );
    const lock =
      affected && enabled
        ? await acquireMutationLockForPath(join(f.root, "mutation.lock"))
        : null;
    try {
      await writeFile(join(f.root, "image-refresh-timer"), "");
      await f.service(async (request) => {
        const getState = async () =>
          (await request("/v1/state").then((response) => response.json())) as {
            activeOperationId: string | null;
            lastApplyError?: string;
            lastSecurityDowngradeCheck?: DowngradePause & {
              status: string;
              checkedAt: string;
              operationId: string;
            };
            runningAffectedImage?: {
              advisoryIds: string[];
              retryAt: string | null;
            };
          };
        if (lock) {
          expect(
            await conform(
              "GET /tex-environment/state",
              await request("/v1/state"),
              200,
            ),
          ).toMatchObject({
            activeOperationId: null,
            securityDowngradePause: pause,
            updatePolicy: { securityAutoUpdateStatus: "paused-for-downgrade" },
          });
          await lock.release();
        }
        await expect
          .poll(
            async () => {
              const state = await getState();
              return (
                state.activeOperationId === null &&
                Boolean(state.lastSecurityDowngradeCheck)
              );
            },
            { timeout: 7000 },
          )
          .toBe(true);
        const rechecked = await getState();
        expect(rechecked, rechecked.lastApplyError).toMatchObject({
          lastSecurityDowngradeCheck: { ...pause, status },
          updatePolicy: {
            securityAutoUpdateEnabled: enabled,
            lastSecurityCheckStatus: status,
          },
        });
        await conform(
          "GET /tex-environment/state",
          await request("/v1/state"),
          200,
        );
        if (affected) {
          expect(rechecked.runningAffectedImage?.advisoryIds).toEqual([
            f.entry.id,
          ]);
          expect(Boolean(rechecked.runningAffectedImage?.retryAt)).toBe(
            enabled,
          );
        }
        expect(rechecked).not.toHaveProperty("securityDowngradePause");
        const { id } = await f.lastOperation();
        expect(rechecked.lastSecurityDowngradeCheck?.operationId).toBe(id);
        expect(
          Date.parse(rechecked.lastSecurityDowngradeCheck?.checkedAt ?? ""),
        ).toBeGreaterThanOrEqual(Date.parse(pause.pausedAt));
        const log = (await request(`/v1/operations/${id}`).then((response) =>
          response.json(),
        )) as Operation;
        expect(log.log).toContain(
          `${pause.reason} Recovery release ${pause.releaseId}`,
        );
        expect(log.log).toContain(`Security automatic update: ${status}`);
        if (affected && !enabled) {
          const policy = await request("/v1/update-policy", {
            securityAutoUpdateEnabled: true,
          });
          expect(
            await conform("POST /tex-environment/update-policy", policy, 200),
          ).toMatchObject({
            securityAutoUpdateStatus: "affected",
            lastSecurityCheckStatus: "affected",
          });
        }
      });
    } finally {
      await lock?.release();
    }
    expect(await readFile(f.envPath, "utf8")).toBe(
      `RENDERER_IMAGE=${active.runtimeImageId}\n`,
    );
    expect(await f.state()).toMatchObject({
      current: active,
      securityCheck: { status, baseDigest: active.baseDigest },
    });
  },
  15_000,
);

it.each([
  {
    publication: "unpublished",
    status: "awaiting-trusted-evidence",
    error: undefined,
  },
  {
    publication: "unavailable",
    status: "advisory-check-failed",
    error: "Advisory catalog unavailable",
  },
  {
    publication: "stale",
    status: "advisory-check-failed",
    error: "Signed advisory checkpoint is stale",
  },
])(
  "resumes scheduled refreshes after recovery without a checkpoint (catalog $publication)",
  async ({ publication, status, error }) => {
    const f = await fixture();
    await writeFile(
      f.envPath,
      `RENDERER_IMAGE=${built}\nIMAGE_MANAGER_STATE_ROOT=${f.stateRoot}\n`,
    );
    await writeFile(
      f.statePath,
      JSON.stringify({
        version: 1,
        desired: {
          normalAutoUpdateMode: "manual",
          securityAutoUpdateEnabled: true,
          languages,
        },
        current,
      }),
    );
    const recovery = spawnSync(
      process.execPath,
      [
        join(repo, "deploy/scripts/image-update-policy.mjs"),
        "--record-recovery-pause",
        f.envPath,
        "v1.7.2",
      ],
      { encoding: "utf8" },
    );
    expect(recovery.status, recovery.stderr).toBe(0);
    const pause = (await f.state()).securityDowngradePause;
    if (!pause) throw new Error("Missing downgrade pause record");
    if (publication === "unpublished") await unpublishAdvisories(f);
    else if (publication === "unavailable") await f.publish(false, true);
    else
      await writeFile(
        join(f.root, "publication.json"),
        JSON.stringify({
          commit: "a".repeat(40),
          catalog: {
            version: 2,
            sourceCommit: "c".repeat(40),
            publishedAt: new Date(Date.now() - 8 * 86_400_000).toISOString(),
            advisories: [],
          },
        }),
      );
    await f.service(async (request) => {
      const check = await operation(request, "refresh", { scheduled: true });
      expect(check.status, check.log).toBe(error ? "failed" : "succeeded");
      if (error) expect(check.error).toContain(error);
      const saved = await f.state();
      expect(saved).not.toHaveProperty("securityDowngradePause");
      expect(saved.securityCatalog).toBeUndefined();
      expect(saved.advisoryPublicationAbsentAt !== undefined).toBe(!error);
      const checkedAt = saved.securityCheck?.checkedAt;
      expect(Date.parse(checkedAt ?? "")).toBeGreaterThanOrEqual(
        Date.parse(pause.pausedAt),
      );
      const lastSecurityDowngradeCheck = {
        ...pause,
        operationId: check.id,
        status,
        checkedAt,
      };
      expect(
        await conform(
          "GET /tex-environment/state",
          await request("/v1/state"),
          200,
        ),
      ).toMatchObject({
        lastSecurityDowngradeCheck,
        updatePolicy: {
          securityAutoUpdateStatus: error
            ? status
            : "awaiting-trusted-evidence",
          lastSecurityCheckStatus: status,
          securityCheckedAt: checkedAt,
        },
      });
      await f.publish();
      const next = await operation(request, "refresh", { scheduled: true });
      expect(next.status, next.log).toBe("succeeded");
      expect(next.log).toContain("Normal automatic updates are disabled.");
      expect(await f.state()).toMatchObject({
        lastSecurityDowngradeCheck,
        securityCheck: { status: "no-applicable-advisory" },
      });
    });
  },
);

it("keeps the affected Runtime configured during the production startup rebuild", async () => {
  const f = await fixture();
  await writeFile(f.envPath, `RENDERER_IMAGE=${seeded}\n`);
  await f.publish(true);
  await writeFile(
    f.statePath,
    JSON.stringify({
      desired: {
        normalAutoUpdateMode: "manual",
        securityAutoUpdateEnabled: true,
        languages,
      },
      current: {
        ...current,
        runtimeImageId: seeded,
        baseImageId: oldBase,
        baseDigest: affectedDigest,
        baseRef: `${project}@${affectedDigest}`,
      },
    }),
  );
  await f.service(async (request) => {
    const refresh = await operation(request, "refresh");
    expect(refresh.status).toBe("failed");
    expect(refresh.log).toContain(f.entry.id);
  });
  const result = f.restoreRuntime();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toContain("Keeping the configured Runtime");
  expect(result.stderr).toContain(f.entry.id);
  expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${seeded}\n`);
  expect(await readFile(join(f.inventory, "runtime-image.txt"), "utf8")).toBe(
    `${seeded}\n`,
  );
  expect(await f.lastOperation()).toMatchObject({
    status: "failed",
    securityActivationBlocked: true,
    runningAffectedImage: { runtimeImageId: seeded, advisoryIds: [f.entry.id] },
  });
  await expect(
    readFile(join(f.root, "built-runtime"), "utf8"),
  ).rejects.toMatchObject({ code: "ENOENT" });
  const unavailableBase = join(f.root, "unavailable-base");
  await writeFile(unavailableBase, oldBase);
  const afterCleanup = f.restoreRuntime();
  expect(afterCleanup.status, afterCleanup.stderr).toBe(0);
  expect(afterCleanup.stderr).toContain(f.entry.id);
  expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${seeded}\n`);
  await rm(unavailableBase);
  const override = f.restoreRuntime("--override-security-update");
  expect(override.status, override.stderr).toBe(0);
  expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${rebuilt}\n`);
  expect(await readFile(join(f.inventory, "runtime-image.txt"), "utf8")).toBe(
    `${rebuilt}\n`,
  );
  expect(await f.lastOperation()).toMatchObject({
    status: "succeeded",
    securityOverride: {
      targetRuntimeImageId: rebuilt,
      advisoryIds: [f.entry.id],
    },
  });
});

it.each([seeded, legacy])(
  "gates rollback to seeded Runtime %s through the authenticated API",
  async (target) => {
    const f = await fixture();
    await f.publish(true);
    await writeFile(f.envPath, `RENDERER_IMAGE=${built}\n`);
    await writeFile(
      f.statePath,
      JSON.stringify({
        desired: {
          normalAutoUpdateMode: "manual",
          securityAutoUpdateEnabled: true,
          languages,
        },
        current,
        previous: {
          runtimeImageId: target,
          legacy: true,
          baseImageId: null,
          baseDigest: null,
        },
      }),
    );
    await f.service(async (request) => {
      const refresh = await operation(request, "refresh");
      expect(refresh.status, refresh.log).toBe("succeeded");
      const result = await operation(request, "rollback");
      expect(result.status).toBe("failed");
      expect(result.error).toContain(f.entry.id);
      expect(result.error).toContain(
        target === seeded
          ? "affected by signed advisories"
          : "Cannot evaluate signed advisories",
      );
      expect(await readFile(f.envPath, "utf8")).toBe(
        `RENDERER_IMAGE=${built}\n`,
      );
      const override = await operation(request, "rollback", {
        overrideSecurityUpdate: true,
      });
      expect(override.status, override.log).toBe("succeeded");
      expect(override).toMatchObject({
        securityOverride: {
          targetRuntimeImageId: target,
          cves: f.entry.cves,
          ...(target === seeded
            ? { advisoryIds: [f.entry.id], targetDigest: affectedDigest }
            : { unresolvedAdvisoryIds: [f.entry.id], targetDigest: null }),
        },
      });
    });
    expect(await readFile(f.envPath, "utf8")).toBe(
      `RENDERER_IMAGE=${target}\n`,
    );
  },
);

it("blocks manual activation after a changed head fails download and persists the revocation across restart", async () => {
  const f = await fixture();
  await writeFile(f.envPath, `RENDERER_IMAGE=${built}\n`);
  await writeFile(
    f.statePath,
    JSON.stringify({
      desired: {
        normalAutoUpdateMode: "manual",
        securityAutoUpdateEnabled: true,
        languages,
      },
      current,
    }),
  );
  await f.service(async (request) => {
    expect((await operation(request, "refresh")).status).toBe("succeeded");
    await f.publish(true, true);
    const refresh = await operation(request, "refresh");
    expect(refresh.status).toBe("failed");
    expect(refresh.error).toContain("HTTP 503");
  });
  expect((await f.state()).securityCatalog).toMatchObject({
    confirmedUntil: null,
    catalog: { advisories: [] },
  });
  await f.service(async (request) => {
    const applied = await operation(request, "apply", {
      selector: { mode: "digest", value: affectedDigest },
      languages,
    });
    expect(applied.status).toBe("failed");
    expect(applied.error).toContain(
      "No current verified signed advisory checkpoint",
    );
  });
  expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${built}\n`);
});

it("re-checks the publication before a manual apply that relied on a recent absence", async () => {
  const f = await fixture();
  await writeFile(f.envPath, `RENDERER_IMAGE=${built}\n`);
  await writeFile(
    f.statePath,
    JSON.stringify({
      desired: {
        normalAutoUpdateMode: "manual",
        securityAutoUpdateEnabled: true,
        languages,
      },
      current,
      // GitHub confirmed moments ago that nothing was published.
      advisoryPublicationAbsentAt: Date.now() - 1_000,
    }),
  );
  // The first catalog appears and marks the target Base as affected.
  await f.publish(true);
  await f.service(async (request) => {
    const applied = await operation(request, "apply", {
      selector: { mode: "digest", value: affectedDigest },
      languages,
    });
    expect(applied.status).toBe("failed");
    expect(applied.error).toContain("affected by signed advisories");
  });
  const state = await f.state();
  expect(state.advisoryPublicationAbsentAt).toBeUndefined();
  expect(state.securityCatalog).toBeDefined();
  expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${built}\n`);
});

it("ends a recorded absence once the publication is visible, even when its catalog cannot be read", async () => {
  const f = await fixture();
  await writeFile(f.envPath, `RENDERER_IMAGE=${built}\n`);
  await writeFile(
    f.statePath,
    JSON.stringify({
      desired: {
        normalAutoUpdateMode: "manual",
        securityAutoUpdateEnabled: true,
        languages,
      },
      current,
      advisoryPublicationAbsentAt: Date.now() - 1_000,
    }),
  );
  // The branch exists, but its catalog download fails.
  await f.publish(true, true);
  await f.service(async (request) => {
    const applied = await operation(request, "apply", {
      selector: { mode: "digest", value: affectedDigest },
      languages,
    });
    expect(applied.status).toBe("failed");
    expect(applied.error).toContain(
      "No current verified signed advisory checkpoint",
    );
  });
  expect((await f.state()).advisoryPublicationAbsentAt).toBeUndefined();
  expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${built}\n`);
});

it.each(["reconcile", "refresh"])(
  "starts stopped HTTP consumers only after fetching the signed checkpoint before first publication via %s",
  async (verb) => {
    const f = await fixture();
    const configured = serverSetupEnvironmentFile(
      "initial",
      "",
      initialServerSetupDefaults(built),
      1000,
    ).replace(built, image("0"));
    await writeFile(join(f.root, "managed-consumers"), "");
    await writeFile(f.envPath, configured);
    await f.publish(false, true);
    await f.service(async (request) => {
      const blocked = await operation(request, "reconcile");
      expect(blocked.error).toContain("HTTP 503");
      expect(await readFile(f.envPath, "utf8")).toBe(configured);
      expect((await f.state()).current).toBeNull();
      await f.publish();
      const first = await operation(request, verb);
      expect(first.status, first.log).toBe("succeeded");
      expect(await readFile(f.envPath, "utf8")).toContain(built);
      expect(await readFile(join(f.root, "service.log"), "utf8")).toContain(
        "restart latex-renderer-internal-api.service",
      );
      expect(await readFile(join(f.root, "live-runtime"), "utf8")).toBe(
        `RENDERER_IMAGE=${built}\0`,
      );
    });
    expect(await f.state()).toMatchObject({
      desired: {
        normalAutoUpdateMode: "weekly",
        securityAutoUpdateEnabled: true,
      },
      current: { runtimeImageId: built },
    });
    expect(typeof (await f.state()).securityCatalog?.confirmedUntil).toBe(
      "number",
    );
  },
);

it("gates explicit, mismatched and matching prepared images on first publication", async () => {
  const affected = await fixture();
  await affected.publish(true);
  const explicit = affected.restoreRuntime("--confirm-initial-image", seeded);
  expect(explicit.status).not.toBe(0);
  expect(explicit.stderr).toContain(affected.entry.id);
  const f = await fixture();
  // Simulate a matching prepared record and a now-unavailable signed head.
  const accepted = f.restoreRuntime("--confirm-initial-image", built);
  expect(accepted.status, accepted.stderr).toBe(0);
  const prepared = f.run("--prepare-initial-runtime");
  expect(prepared.status, prepared.stderr).toBe(0);
  await writeFile(
    join(f.root, "epoch-ms"),
    String(Date.now() + 4 * 86_400_000),
  );
  const expired = f.restoreRuntime("--confirm-initial-image", built);
  expect(expired.status).not.toBe(0);
  expect(expired.stderr).toContain("Signed advisory checkpoint is stale");
  await rm(join(f.root, "epoch-ms"));
  await f.publish(true, true);
  for (const target of [built, seeded]) {
    const result = f.restoreRuntime("--confirm-initial-image", target);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("HTTP 503");
  }
});

async function configureColdRuntime(f: Awaited<ReturnType<typeof fixture>>) {
  await writeFile(
    f.envPath,
    `RENDERER_IMAGE=${seeded}
`,
  );
  await writeFile(
    f.statePath,
    JSON.stringify({
      desired: {
        normalAutoUpdateMode: "manual",
        securityAutoUpdateEnabled: true,
        languages,
      },
      current: {
        ...current,
        runtimeImageId: seeded,
        baseImageId: oldBase,
        baseDigest: affectedDigest,
        baseRef: `${project}@${affectedDigest}`,
      },
      previous: { runtimeImageId: legacy },
    }),
  );
}

async function interruptActivation(f: Awaited<ReturnType<typeof fixture>>) {
  await configureColdRuntime(f);
  const operationId = `imgop_${Date.now()}_interrupted`;
  const previousState = {
    ...(JSON.parse(await readFile(f.statePath, "utf8")) as Record<
      string,
      unknown
    >),
    lastOperationId: operationId,
  };
  const oldEnv = await readFile(f.envPath, "utf8");
  const journal = join(f.stateRoot, "activation-journal.json");
  await writeFile(
    journal,
    serializeManagerRecord({
      version: 1,
      operationId,
      oldEnv,
      newImageId: built,
      previousState,
      nextState: { ...previousState, current },
    }),
    { mode: 0o640 },
  );
  await writeFile(f.statePath, JSON.stringify(previousState));
  await writeFile(f.envPath, `RENDERER_IMAGE=${built}\n`);
  return { journal, oldEnv };
}

const stepStates = (op: Operation) =>
  op.progress?.steps.map(({ id, status }) => `${id}:${status}`);

it("records the real steps of successful, unchanged, failed and restored TeX operations", async () => {
  const f = await fixture();
  await writeFile(f.envPath, `RENDERER_IMAGE=${built}\n`);
  await writeFile(
    f.statePath,
    JSON.stringify({
      desired: {
        normalAutoUpdateMode: "manual",
        securityAutoUpdateEnabled: true,
        languages,
      },
      current,
      previous: {
        runtimeImageId: seeded,
        legacy: true,
        baseImageId: null,
        baseDigest: null,
        snapshotDate: "2026-11-30",
      },
    }),
  );
  for (const file of ["managed-consumers", "running-consumers"])
    await writeFile(join(f.root, file), "");
  await writeFile(join(f.root, "live-runtime"), `RENDERER_IMAGE=${built}\0`);
  await f.service(async (request) => {
    const unchanged = await operation(request, "refresh");
    expect(unchanged.status, unchanged.log).toBe("succeeded");
    expect(stepStates(unchanged)).toEqual([
      "check:succeeded",
      "pull:skipped",
      "build:skipped",
      "verify:skipped",
      "switch:skipped",
      "health:skipped",
    ]);

    const rollback = await operation(request, "rollback", {
      overrideSecurityUpdate: true,
    });
    expect(rollback.status, rollback.log).toBe("succeeded");
    expect(stepStates(rollback)).toEqual([
      "check:succeeded",
      "pull:skipped",
      "build:skipped",
      "verify:succeeded",
      "switch:succeeded",
      "health:succeeded",
    ]);
    expect(rollback.progress).toMatchObject({
      fromVersion: "2026-11-30",
      toVersion: "2026-11-30",
    });
    for (const step of rollback.progress?.steps ?? [])
      expect(
        Date.parse(step.finishedAt ?? "") >= Date.parse(step.startedAt ?? ""),
        step.id,
      ).toBe(step.status === "succeeded");

    const selected = { selector: { mode: "digest", value: digest }, languages };
    await writeFile(join(f.root, "fail-build"), "");
    const failed = await operation(request, "apply", selected);
    expect(failed.status).toBe("failed");
    expect(stepStates(failed)).toEqual([
      "check:succeeded",
      "pull:succeeded",
      "build:failed",
      "verify:not-run",
      "switch:not-run",
      "health:not-run",
    ]);
    await rm(join(f.root, "fail-build"));

    // The restarted services keep the old image, so the live check fails.
    await writeFile(join(f.root, "ignored-live-runtime"), built);
    const restored = await operation(request, "apply", selected);
    expect(restored.status).toBe("failed");
    expect(restored.error).toContain("the previous Runtime was restored");
    expect(stepStates(restored)).toEqual([
      "check:succeeded",
      "pull:succeeded",
      "build:succeeded",
      "verify:succeeded",
      "switch:succeeded",
      "health:failed",
      "restore:succeeded",
    ]);
    const saved = (await conform(
      "GET /tex-environment/operations/{id}",
      await request(`/v1/operations/${restored.id}`),
      200,
    )) as Operation;
    expect(saved.progress?.steps).toEqual(restored.progress?.steps);

    // An unreadable record must not hide the other operations.
    await writeFile(
      join(f.stateRoot, "operations", "imgop_9999999999999_broken.json"),
      "{",
    );
    const history = (await conform(
      "GET /tex-environment/operations",
      await request("/v1/operations"),
      200,
    )) as { items: (Operation & { updateReason?: string })[] };
    expect(
      history.items.map(({ id, updateReason }) => [id, updateReason]),
    ).toEqual([
      [restored.id, "manual"],
      [failed.id, "manual"],
      [rollback.id, "rollback"],
      [unchanged.id, undefined],
    ]);
    expect(history.items.every((item) => !("log" in item))).toBe(true);
  });
}, 30_000);

it("finishes TeX operations when their steps cannot be saved", async () => {
  const f = await fixture();
  await writeFile(f.envPath, `RENDERER_IMAGE=${built}\n`);
  await writeFile(
    f.statePath,
    JSON.stringify({ desired: { normalAutoUpdateMode: "manual" }, current }),
  );
  // A directory in place of the display file must not affect the operation.
  await mkdir(join(f.stateRoot, "progress.json"));
  await f.service(async (request) => {
    const checked = await operation(request, "revalidate");
    expect(checked.status, checked.log).toBe("succeeded");
    expect(stepStates(checked)).toEqual(["verify:succeeded"]);
    const cleaned = await operation(request, "cleanup");
    expect(cleaned).not.toHaveProperty("progress");
  });
});

it("shows the last recorded TeX step after a restart and accepts records without steps", async () => {
  const f = await fixture();
  await writeFile(f.envPath, `RENDERER_IMAGE=${built}\n`);
  const id = "imgop_1_fixture";
  await writeFile(
    f.statePath,
    JSON.stringify({ desired: {}, current, lastOperationId: id }),
  );
  await mkdir(join(f.stateRoot, "operations"));
  const startedAt = "2026-12-01T00:00:00.000Z";
  const record = { id, type: "apply", status: "running", startedAt };
  const path = join(f.stateRoot, "operations", `${id}.json`);
  await writeFile(
    path,
    JSON.stringify({
      ...record,
      progress: {
        steps: [
          { id: "check", status: "running", startedAt },
          { id: "pull", status: "planned" },
          { id: "build", status: "planned" },
        ],
      },
    }),
  );
  await writeFile(
    join(f.stateRoot, "progress.json"),
    JSON.stringify({
      id,
      progress: {
        steps: [
          {
            id: "check",
            status: "succeeded",
            startedAt,
            finishedAt: startedAt,
          },
          { id: "pull", status: "running", startedAt },
          { id: "build", status: "planned" },
        ],
      },
    }),
  );
  const read = async () => {
    let op: Operation | undefined;
    await f.service(async (request) => {
      op = (await conform(
        "GET /tex-environment/operations/{id}",
        await request(`/v1/operations/${id}`),
        200,
      )) as Operation;
    });
    return op as Operation;
  };
  const interrupted = await read();
  expect(interrupted.status).toBe("failed");
  expect(stepStates(interrupted)).toEqual([
    "check:succeeded",
    "pull:interrupted",
    "build:not-run",
  ]);
  await writeFile(path, JSON.stringify(record));
  await rm(join(f.stateRoot, "progress.json"));
  const old = await read();
  expect(old.status).toBe("failed");
  expect(old).not.toHaveProperty("progress");
});

it("recovers an interrupted activation from the live restore entry point without a manager", async () => {
  const f = await fixture();
  const interrupted = await interruptActivation(f);
  expect(f.restoreRuntime("--cold").status).toBe(0);
  expect(await imageManagerNeedsRecovery(f.stateRoot)).toBe(true);
  const result = f.restoreRuntime();
  expect(result.status, result.stderr).toBe(0);
  expect(await readFile(f.envPath, "utf8")).toBe(interrupted.oldEnv);
  expect(await readFile(join(f.inventory, "runtime-image.txt"), "utf8")).toBe(
    `${seeded}\n`,
  );
  await expect(readFile(interrupted.journal)).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("retries activation recovery after startup lock contention with no active operation", async () => {
  const f = await fixture();
  const interrupted = await interruptActivation(f);
  const retry = {
    baseDigest: affectedDigest,
    attempts: 2,
    retryAt: new Date(Date.now() + 3600_000).toISOString(),
  };
  await writeFile(
    f.statePath,
    JSON.stringify({ ...(await f.state()), securityRetry: retry }),
  );
  const lock = await acquireMutationLockForPath(join(f.root, "mutation.lock"));
  try {
    await writeFile(join(f.root, "unavailable-runtime"), "");
    const preflight = f.restoreRuntime("--cold", "--defer-rebuild");
    expect(preflight.status, preflight.stderr).toBe(0);
    expect(preflight.stderr).toContain("activation recovery");
    await rm(join(f.root, "unavailable-runtime"));
    const restorePending = f.restoreRuntime();
    expect(restorePending.status, restorePending.stderr).toBe(75);
    expect(restorePending.stderr).toContain(
      "Runtime activation recovery is pending",
    );
    await f.service(async (request) => {
      const getState = async () =>
        (await request("/v1/state")).json() as Promise<unknown>;
      expect(await getState()).toMatchObject({
        activeOperationId: null,
        quiescing: true,
      });
      const { url } = await request("/v1/state");
      const watchdog = spawnSync(
        process.execPath,
        [join(repo, "deploy/scripts/watch-image-manager-operation.mjs")],
        {
          env: {
            ...f.env,
            IMAGE_MANAGER_URL: new URL(url).origin,
            RENDERER_RUNTIME_MODE: "compact",
            WORKER_IDLE_ENABLED: "true",
          },
          encoding: "utf8",
          timeout: fixtureCommandTimeout,
        },
      );
      expect(watchdog.status, watchdog.stderr).toBe(0);
      expect(watchdog.stdout).toContain(
        "image_operation_watchdog.activation_recovery_pending",
      );
      await lock.release();
      await expect.poll(getState, { timeout: 7000 }).toMatchObject({
        activeOperationId: null,
        quiescing: false,
        current: { runtimeImageId: seeded },
      });
      expect(await readFile(f.envPath, "utf8")).toBe(interrupted.oldEnv);
      expect(await readFile(join(f.root, "live-runtime"), "utf8")).toBe(
        `RENDERER_IMAGE=${seeded}\0`,
      );
      expect((await f.state()).securityRetry).toEqual(retry);
      await expect(readFile(interrupted.journal)).rejects.toMatchObject({
        code: "ENOENT",
      });
    });
  } finally {
    await lock.release();
  }
}, 15_000);

it("restores inventory and persists a retry after a cold build fails, and fails if the configured image is gone", async () => {
  const f = await fixture();
  await configureColdRuntime(f);
  await f.service(async (request) => {
    expect((await operation(request, "refresh")).status).toBe("succeeded");
  });
  await writeFile(join(f.root, "fail-build"), "");
  const result = f.restoreRuntime("--cold");
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toContain("Rebuild will be retried");
  expect(await readFile(join(f.inventory, "runtime-image.txt"), "utf8"))
    .toBe(`${seeded}
`);
  expect((await f.state()).pendingReconciliation?.message).toContain(
    "Keeping the configured Runtime",
  );
  expect((await f.lastOperation()).status).toBe("failed");
  await writeFile(join(f.root, "unavailable-runtime"), "");
  const missing = f.restoreRuntime();
  expect(missing.status).not.toBe(0);
  expect(missing.stderr).toContain("Missing fixture Runtime");
});

it("publishes inventory as soon as a competing mutation releases the lock", async () => {
  const f = await fixture();
  await writeFile(f.envPath, `RENDERER_IMAGE=${legacy}\n`);
  const lock = await acquireMutationLockForPath(join(f.root, "mutation.lock"));
  const child = spawn("sh", [join(f.root, "restore-managed-runtime.sh")], {
    env: { ...f.env, TEST_WAIT_FOR_RELEASE: "1" },
    timeout: 10000,
  });
  const closed = once(child, "close");
  try {
    await expect
      .poll(
        async () =>
          child.exitCode ??
          (await stat(join(f.root, "contended")).then(
            () => "waiting",
            () => "starting",
          )),
        { timeout: 3000 },
      )
      .toBe("waiting");
    await expect(stat(f.inventory)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await lock.release();
    await closed;
  }
  expect(child.exitCode).toBe(0);
  expect(await readFile(join(f.inventory, "runtime-image.txt"), "utf8")).toBe(
    `${legacy}\n`,
  );
});

it("preserves the journaled image during setup recovery with a locally rebuildable Runtime", async () => {
  const f = await fixture();
  await configureColdRuntime(f);
  await unpublishAdvisories(f);
  await writeFile(
    f.statePath,
    JSON.stringify({
      ...(await f.state()),
      advisoryPublicationAbsentAt: Date.now(),
    }),
  );
  const before = await readFile(f.envPath, "utf8");
  const lock = await acquireMutationLockForPath(join(f.root, "mutation.lock"));
  try {
    await expect(stat(f.inventory)).rejects.toMatchObject({ code: "ENOENT" });
    await recoverSetupRuntime("classic", "restore", undefined, {
      exec: (_command, [script, ...flags], options) => {
        if (script?.endsWith("/wait-rootless-docker.sh")) return;
        f.env.LATEX_RENDERER_RESTORE_LOCK_HELD =
          options.env?.LATEX_RENDERER_RESTORE_LOCK_HELD;
        const result = f.restoreRuntime(...flags);
        delete f.env.LATEX_RENDERER_RESTORE_LOCK_HELD;
        expect(result.status, result.stderr).toBe(0);
      },
    });
    expect(await readFile(f.envPath, "utf8")).toBe(before);
    expect(await readFile(join(f.inventory, "runtime-image.txt"), "utf8")).toBe(
      `${seeded}\n`,
    );
    expect(f.restoreRuntime().status).toBe(0);
  } finally {
    await lock.release();
  }
});

it("bounds a stalled Docker inventory command before setup times out", async () => {
  const f = await fixture();
  await writeFile(f.envPath, `RENDERER_IMAGE=${legacy}\n`);
  f.env.LATEX_RENDERER_RESTORE_LOCK_HELD = "1";
  f.env.TEST_STALL_INVENTORY = "1";
  const result = f.restoreRuntime("--cold", "--defer-rebuild");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("runuser timed out");
  await expect(
    stat(join(f.inventory, "runtime-image.txt")),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

it("checks the real image but permits missing inventory and the bootstrap placeholder during busy pre-start", async () => {
  const f = await fixture();
  const lock = await acquireMutationLockForPath(join(f.root, "mutation.lock"));
  const preflight = () => f.restoreRuntime("--cold", "--defer-rebuild");
  try {
    await writeFile(f.envPath, `RENDERER_IMAGE=${legacy}\n`);
    const missing = preflight();
    expect(missing.status, missing.stderr).toBe(0);
    expect(missing.stderr.trim().split("\n")).toEqual([
      expect.stringMatching(/lock.*busy.*inventory/i),
    ]);
    expect(await readFile(join(f.root, "wait-seconds"), "utf8")).toBe("1");
    await writeFile(join(f.root, "unavailable-runtime"), "");
    const unavailable = preflight();
    expect(unavailable.status).toBe(1);
    expect(unavailable.stderr).toContain("Missing fixture Runtime");
    await writeFile(f.envPath, `RENDERER_IMAGE=${image("0")}\n`);
    const placeholder = preflight();
    expect(placeholder.status, placeholder.stderr).toBe(0);
    await expect(stat(f.inventory)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await lock.release();
  }
});

it("requires a safe matching inventory for explicit restores after a 30 second lock wait", async () => {
  const f = await fixture();
  await writeFile(f.envPath, `RENDERER_IMAGE=${legacy}\n`);
  const lock = await acquireMutationLockForPath(join(f.root, "mutation.lock"));
  try {
    for (const flags of [
      [],
      ["--cold"],
      ["--cold", "--defer-rebuild", "--reconcile-legacy"],
    ]) {
      const missing = f.restoreRuntime(...flags);
      expect(missing.status, missing.stderr).toBe(75);
      expect(missing.stderr).toMatch(/lock.*busy.*inventory/i);
      expect(await readFile(join(f.root, "wait-seconds"), "utf8")).toBe("30");
    }
    await expect(stat(f.inventory)).rejects.toMatchObject({ code: "ENOENT" });
    f.env.LATEX_RENDERER_RESTORE_LOCK_HELD = "1";
    expect(f.restoreRuntime("--cold").status).toBe(0);
    delete f.env.LATEX_RENDERER_RESTORE_LOCK_HELD;
    const ready = f.restoreRuntime();
    expect(ready.status, ready.stderr).toBe(0);
    expect(ready.stderr).toContain("existing Runtime inventory");
    await chmod(f.inventory, 0o2700);
    expect(f.restoreRuntime().status).toBe(75);
    await chmod(f.inventory, 0o750);
    await writeFile(join(f.inventory, "fonts.txt"), "  ");
    expect(f.restoreRuntime().status).toBe(75);
  } finally {
    await lock.release();
  }
});

it("refreshes the classic host toolchain while Image Manager starts under its lock without inventory", async () => {
  const f = await fixture();
  await writeFile(f.envPath, `RENDERER_IMAGE=${legacy}\n`);
  const source = await readFile(
    "deploy/scripts/refresh-host-runtime.mjs",
    "utf8",
  );
  const manager = "latex-renderer-image-manager.service";
  const switched: string[] = [];
  // Exercise the APT switch and restart with a private mutation lock and no host services.
  const refresh = new Script(`
    ${source.slice(source.indexOf("async function restartAndCheck"), source.indexOf("export async function waitForUpdateManagerSocket"))}
    ${source.slice(source.indexOf("async function refresh("), source.indexOf("if (isMainModule"))}
    refresh(false)
  `).runInNewContext({
    root: f.root,
    databasePath: "",
    join,
    launchers: [
      ["node", "bin/node"],
      ["corepack", "corepack.js"],
    ],
    entry: () => ({ isDirectory: () => true, uid: 0, mode: 0o755 }),
    managedLaunchers: () => true,
    acquireInheritedMutationLock: () =>
      acquireMutationLockForPath(join(f.root, "mutation.lock")),
    requireRefreshIdle() {},
    pointer: () => "previous",
    installedAptClient: () => true,
    renderBusy: () => false,
    serverToolchainStatus: () => ({ apt: { status: "available" } }),
    cleanGenerations() {},
    stageHostRuntime: () => "candidate",
    readlink: () => "",
    tryAcquireHostRuntimeActivation: () => ({ release() {} }),
    activeNodeUnits: () => [manager],
    replaceHostRuntimeLink: (_path: string, target: string) =>
      switched.push(target),
    checkService() {},
    recordHostRuntimeResult() {},
    run(command: string, args: string[]) {
      if (command === "node") return process.version;
      expect(args).toEqual(["restart", manager]);
      const result = f.restoreRuntime("--cold", "--defer-rebuild");
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toMatch(/lock.*busy/i);
    },
  }) as Promise<void>;
  await refresh;
  expect(switched).toEqual(["candidate", "candidate"]);
  await expect(stat(f.inventory)).rejects.toMatchObject({ code: "ENOENT" });
});

it("locks standalone restore before reading state while a refresh revokes the checkpoint", async () => {
  const f = await fixture();
  await configureColdRuntime(f);
  await f.service(async (request, child) => {
    expect((await operation(request, "refresh")).status).toBe("succeeded");
    await f.publish(true, true, true);
    const paused = once(child, "message");
    const pending = operation(request, "refresh");
    try {
      const event = await Promise.race([
        paused,
        pending.then(() => {
          throw new Error("Refresh ended before the checkpoint download");
        }),
      ]);
      expect(event[0]).toBe("checkpoint-requested");
      expect((await f.state()).securityCatalog?.confirmedUntil).toBeNull();
      const simultaneous = f.run("--restore-runtime");
      expect(simultaneous.status, simultaneous.stderr).toBe(75);
      const receipt = join(f.inventory, "runtime-image.txt");
      await writeFile(receipt, "mutation-owned inventory");
      const wrapper = f.restoreRuntime();
      expect(wrapper.status, wrapper.stderr).toBe(75);
      expect(await readFile(receipt, "utf8")).toBe("mutation-owned inventory");
      expect((await f.state()).securityCatalog?.confirmedUntil).toBeNull();
    } finally {
      if (child.connected) child.send("resume-checkpoint");
      expect((await pending).status).toBe("failed");
    }
  });
  expect((await f.state()).securityCatalog?.confirmedUntil).toBeNull();
});

it("reloads a checkpoint revoked by standalone restore before the next manager mutation", async () => {
  const f = await fixture();
  await configureColdRuntime(f);
  await f.service(async (request) => {
    expect((await operation(request, "refresh")).status).toBe("succeeded");
    await f.publish(true, true);
    const restore = f.run("--restore-runtime");
    expect(restore.status, restore.stderr).toBe(0);
    expect((await f.state()).securityCatalog?.confirmedUntil).toBeNull();
    expect(
      await request("/v1/state").then((response) => response.json()),
    ).toMatchObject({
      updatePolicy: {
        securityAutoUpdateStatus: "awaiting-trusted-evidence",
        lastSecurityCheckStatus: "no-applicable-advisory",
      },
    });
    const changed = await request("/v1/update-policy", {
      normalAutoUpdateMode: "weekly",
    });
    expect(changed.status).toBe(200);
    expect((await f.state()).securityCatalog?.confirmedUntil).toBeNull();
  });
});

it("recovers an installed Base config identity from signed bindings after Base cleanup", async () => {
  const f = await fixture();
  await f.publish(true);
  await writeFile(join(f.root, "unavailable-base"), oldBase);
  await writeFile(
    f.envPath,
    `RENDERER_IMAGE=${seeded}
`,
  );
  await writeFile(
    f.statePath,
    JSON.stringify({
      desired: {
        normalAutoUpdateMode: "weekly",
        securityAutoUpdateEnabled: true,
        languages,
      },
      current: {
        runtimeImageId: seeded,
        legacy: true,
        baseImageId: null,
        baseDigest: null,
      },
    }),
  );
  await f.service(async (request) => {
    const refreshed = await operation(request, "refresh");
    expect(refreshed.status).toBe("failed");
    expect(refreshed.log).toContain(f.entry.id);
    expect(refreshed.log).toContain("Next scheduled security retry");
  });
  expect((await f.state()).current).toMatchObject({
    runtimeImageId: seeded,
    baseImageId: oldBase,
    baseDigest: affectedDigest,
  });
});

it("checks the saved Weekly schedule when an old Runtime's Base identity remains unresolved", async () => {
  const f = await fixture();
  await writeFile(
    f.envPath,
    `RENDERER_IMAGE=${legacy}
`,
  );
  await writeFile(
    f.statePath,
    JSON.stringify({
      desired: {
        normalAutoUpdateMode: "weekly",
        securityAutoUpdateEnabled: true,
        languages,
      },
      current: {
        runtimeImageId: legacy,
        legacy: true,
        baseImageId: null,
        baseDigest: null,
      },
    }),
  );
  await f.service(async (request) => {
    const refreshed = await operation(request, "refresh");
    expect(refreshed.status, refreshed.log).toBe("succeeded");
    expect(refreshed.log).toContain("Cannot verify advisory applicability");
  });
  expect(await readFile(join(f.root, "registry.log"), "utf8")).toContain(
    "/manifests/weekly-",
  );
  expect((await f.state()).securityCheck?.status).toBe("base-unidentified");
});

it("retries a deferred deployment rebuild after verification even in Manual mode", async () => {
  const f = await fixture();
  await configureColdRuntime(f);
  const result = f.restoreRuntime();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toContain(
    "No current verified signed advisory checkpoint",
  );
  expect((await f.state()).pendingReconciliation).toBeDefined();
  await f.service(async (request) => {
    const retry = await operation(request, "refresh");
    expect(retry.status, retry.log).toBe("succeeded");
  });
  expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${rebuilt}
`);
  expect((await f.state()).pendingReconciliation).toBeUndefined();
  expect((await f.state()).previous?.runtimeImageId).toBe(legacy);
});

async function unpublishAdvisories(f: Awaited<ReturnType<typeof fixture>>) {
  await writeFile(
    join(f.root, "publication.json"),
    JSON.stringify({ unpublished: true }),
  );
}

it("rebuilds a deferred Runtime once GitHub confirms no advisory catalog was ever published", async () => {
  const f = await fixture();
  await configureColdRuntime(f);
  await unpublishAdvisories(f);
  const result = f.restoreRuntime();
  expect(result.status, result.stderr).toBe(0);
  // The offline deployment restore still defers; it does not reach GitHub.
  expect(result.stderr).toContain(
    "No current verified signed advisory checkpoint",
  );
  await f.service(async (request) => {
    const retry = await operation(request, "refresh");
    expect(retry.status, retry.log).toBe("succeeded");
  });
  expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${rebuilt}
`);
  const state = await f.state();
  expect(state.pendingReconciliation).toBeUndefined();
  expect(state.securityCatalog).toBeUndefined();
  expect(state.advisoryPublicationAbsentAt).toEqual(expect.any(Number));
});

it("keeps requiring a checkpoint when a previously verified publication disappears", async () => {
  const f = await fixture();
  await writeFile(f.envPath, `RENDERER_IMAGE=${built}\n`);
  await writeFile(
    f.statePath,
    JSON.stringify({
      desired: {
        normalAutoUpdateMode: "manual",
        securityAutoUpdateEnabled: true,
        languages,
      },
      current,
    }),
  );
  await f.service(async (request) => {
    expect((await operation(request, "refresh")).status).toBe("succeeded");
    await unpublishAdvisories(f);
    const refresh = await operation(request, "refresh");
    expect(refresh.status).toBe("failed");
    expect(refresh.error).toContain("Advisory publication head is unavailable");
  });
  const state = await f.state();
  expect(state.securityCatalog).toMatchObject({ confirmedUntil: null });
  expect(state.advisoryPublicationAbsentAt).toBeUndefined();
  await f.service(async (request) => {
    const applied = await operation(request, "apply", {
      selector: { mode: "digest", value: affectedDigest },
      languages,
    });
    expect(applied.status).toBe("failed");
    expect(applied.error).toContain(
      "No current verified signed advisory checkpoint",
    );
  });
  expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${built}\n`);
});

it("defers direct reconciliation of a legacy Runtime and retries with the saved Manual policy", async () => {
  const f = await fixture();
  await writeFile(f.envPath, `RENDERER_IMAGE=${legacy}\n`);
  await writeFile(
    f.statePath,
    JSON.stringify({
      desired: {
        normalAutoUpdateMode: "manual",
        securityAutoUpdateEnabled: null,
        languages,
      },
      current: {
        runtimeImageId: legacy,
        legacy: true,
        baseImageId: null,
        baseDigest: null,
      },
    }),
  );
  const deployment = f.restoreRuntime(
    "--cold",
    "--defer-rebuild",
    "--reconcile-legacy",
  );
  expect(deployment.status, deployment.stderr).toBe(0);
  expect(await readFile(join(f.inventory, "runtime-image.txt"), "utf8")).toBe(
    `${legacy}\n`,
  );
  expect(await f.state()).toMatchObject({
    current: { runtimeImageId: legacy },
    pendingReconciliation: { message: "A TeX Runtime rebuild is pending" },
  });
  await expect(readFile(join(f.root, "builds"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await f.service(async (request) => {
    const refresh = await operation(request, "refresh", { scheduled: true });
    expect(refresh.status, refresh.log).toBe("succeeded");
  });
  expect(await f.state()).toMatchObject({
    current: { runtimeImageId: built, legacy: false },
    desired: {
      normalAutoUpdateMode: "manual",
      securityAutoUpdateEnabled: null,
    },
  });
  expect((await f.state()).pendingReconciliation).toBeUndefined();
});

it.each([false, true])(
  "reconciles a legacy Runtime only with full signed coverage (latest affected: %s)",
  async (latestAffected) => {
    const f = await fixture();
    await writeFile(f.envPath, `RENDERER_IMAGE=${legacy}\n`);
    await writeFile(
      f.statePath,
      JSON.stringify({
        desired: {
          normalAutoUpdateMode: "manual",
          securityAutoUpdateEnabled: true,
          languages,
        },
        current: {
          runtimeImageId: legacy,
          legacy: true,
          baseImageId: null,
          baseDigest: null,
        },
      }),
    );
    const deployment = f.restoreRuntime(
      "--cold",
      "--defer-rebuild",
      "--reconcile-legacy",
    );
    expect(deployment.status, deployment.stderr).toBe(0);
    await publishAvailableFix(f, latestAffected);
    const publication = join(f.root, "publication.json");
    const signed = JSON.parse(await readFile(publication, "utf8")) as {
      commit: string;
      catalog: AdvisoryCatalog;
    };
    const notice = {
      id: "LR-LEGACY-NOTICE",
      cves: ["CVE-2026-54321"],
      affected: f.entry.affected,
      publishedAt: f.entry.publishedAt,
      expiresAt: f.entry.expiresAt,
    };
    signed.catalog.advisories.push(notice);
    await writeFile(publication, JSON.stringify(signed));
    await f.service(async (request) => {
      const withheld = await operation(request, "refresh", { scheduled: true });
      expect(withheld.error).toContain(
        latestAffected
          ? "Target Base is affected by signed advisories"
          : "no verified fixed Base yet",
      );
      expect(await readFile(f.envPath, "utf8")).toBe(
        `RENDERER_IMAGE=${legacy}\n`,
      );
      expect((await f.state()).pendingReconciliation).toBeDefined();
      const retryAt = (await f.state()).securityRetry?.retryAt;
      if (!retryAt) throw new Error("Missing retry time");
      const publishedAt = new Date(
        Date.parse(notice.publishedAt) + 1000,
      ).toISOString();
      await writeFile(
        publication,
        JSON.stringify({
          commit: "e".repeat(40),
          catalog: {
            ...signed.catalog,
            publishedAt,
            advisories: [
              ...signed.catalog.advisories,
              {
                ...notice,
                id: "LR-LEGACY-FIX",
                publishedAt,
                fixedDigest: digest,
                supersedes: [notice.id],
                expiresAt: new Date(
                  Date.parse(retryAt) + 3600_000,
                ).toISOString(),
              },
            ],
          },
        }),
      );
      const refresh = await operation(request, "refresh");
      expect(refresh.status, refresh.log).toBe("succeeded");
      const state = await conform(
        "GET /tex-environment/state",
        await request("/v1/state"),
        200,
      );
      expect(state).toMatchObject({
        current: {
          runtimeImageId: built,
          securityUpdate: { cves: [...f.entry.cves, ...notice.cves] },
        },
        desired: {
          selector,
          normalAutoUpdateMode: "manual",
          securityAutoUpdateEnabled: true,
          languages,
        },
      });
      expect(state).not.toHaveProperty("unresolvedAdvisoryApplicability");
    });
    expect((await f.state()).pendingReconciliation).toBeUndefined();
    expect((await f.state()).securityRetry).toBeUndefined();
    expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${built}\n`);
  },
);

it.each([false, true])(
  "tries qualifying legacy fixes in order after supersession (first build fails: %s)",
  async (failFirst) => {
    const f = await fixture();
    await writeFile(
      f.envPath,
      `RENDERER_IMAGE=${legacy}
`,
    );
    await writeFile(
      f.statePath,
      JSON.stringify({
        desired: {
          normalAutoUpdateMode: "manual",
          securityAutoUpdateEnabled: true,
          languages,
        },
        current: {
          runtimeImageId: legacy,
          legacy: true,
          baseImageId: null,
          baseDigest: null,
        },
      }),
    );
    expect(
      f.restoreRuntime("--cold", "--defer-rebuild", "--reconcile-legacy")
        .status,
    ).toBe(0);
    await publishAvailableFix(f, true);
    const path = join(f.root, "publication.json");
    const signed = JSON.parse(await readFile(path, "utf8")) as {
      commit: string;
      catalog: AdvisoryCatalog;
    };
    const snapshotRange = { from: "2026-11-01", through: "2026-11-30" };
    const notice = {
      id: "LR-LEGACY-RANGE",
      cves: f.entry.cves,
      affected: { snapshotRange },
      publishedAt: f.entry.publishedAt,
      expiresAt: f.entry.expiresAt,
    };
    signed.catalog.advisories.push(notice);
    await writeFile(path, JSON.stringify(signed));

    await f.service(async (request) => {
      const withheld = await operation(request, "refresh");
      expect(withheld.status).toBe("failed");
      expect(withheld.error).toContain("no verified fixed Base yet");
      expect(await (await request("/v1/state")).json()).toMatchObject({
        operationFailed: true,
      });
      expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${legacy}
`);
      expect(await f.state()).toMatchObject({
        securityRetry: { retryAt: expect.any(String) as string },
      });
    });

    const imagePath = join(f.root, "images.json");
    const images = JSON.parse(await readFile(imagePath, "utf8")) as {
      bases: { Id: string; RepoDigests: string[] }[];
      manifests: Record<string, string>;
    };
    const fixed = images.bases.find(({ Id }) => Id === knownBase);
    if (!fixed) throw new Error("Missing fixed Base");
    const alternative = JSON.stringify({
      schemaVersion: 2,
      mediaType,
      config: { digest: knownBase },
    });
    const alternativeDigest = hash(alternative);
    fixed.RepoDigests.push(`${project}@${alternativeDigest}`);
    images.manifests[alternativeDigest] = alternative;
    await writeFile(imagePath, JSON.stringify(images));
    const [first, second] = [digest, alternativeDigest].sort();
    if (failFirst)
      await writeFile(join(f.root, "fail-build-base"), `${project}@${first}`);

    const publishedAt = new Date(
      Date.parse(notice.publishedAt) + 1000,
    ).toISOString();
    signed.catalog.advisories.push({
      ...notice,
      id: "LR-LEGACY-RANGE-WITHDRAWN",
      publishedAt,
      affected: f.entry.affected,
      fixedDigest: alternativeDigest,
      supersedes: [notice.id],
      withdrawsAffectedScope: [notice.id],
    });
    await writeFile(
      path,
      JSON.stringify({
        commit: "e".repeat(40),
        catalog: { ...signed.catalog, publishedAt },
      }),
    );
    await f.service(async (request) => {
      const updated = await operation(request, "refresh");
      expect(updated.status, updated.log).toBe("succeeded");
      if (failFirst)
        expect(updated.log).toContain(
          `Signed fix ${first} could not be prepared`,
        );
      expect((await f.state()).current).toMatchObject({
        runtimeImageId: built,
        baseDigest: failFirst ? second : first,
        securityUpdate: { cves: notice.cves },
      });
    });
  },
);

it("admits only current advisory evidence and preserves an admitted warning until a valid withdrawal", async () => {
  const f = await fixture();
  await configureColdRuntime(f);
  const installed = await f.state();
  await writeFile(
    f.statePath,
    JSON.stringify({
      ...installed,
      current: {
        ...installed.current,
        baseNativeDigests: [image("c"), oldBase],
      },
    }),
  );
  const now = Date.now();
  const time = (seconds: number) =>
    new Date(now + seconds * 1000).toISOString();
  const { id, cves, affected } = f.entry;
  const active = {
    id,
    cves,
    affected,
    publishedAt: time(-80),
    expiresAt: time(60),
  };
  const expired = {
    ...active,
    id: "LR-EXPIRED",
    publishedAt: time(-120),
    expiresAt: time(-90),
  };
  const withdrawal = {
    ...active,
    id: "LR-WITHDRAWAL",
    publishedAt: time(-70),
    expiresAt: time(-10),
    affected: { digests: [digest] },
    supersedes: [active.id],
    withdrawsAffectedScope: [active.id],
  };
  const freshWithdrawal = {
    ...withdrawal,
    id: "LR-CURRENT-WITHDRAWAL",
    publishedAt: time(65),
    expiresAt: time(180),
  };
  const publish = (
    advisories: AdvisoryCatalog["advisories"],
    publishedAt: string,
    sha: string,
  ) =>
    writeFile(
      join(f.root, "publication.json"),
      JSON.stringify({
        commit: sha.repeat(40),
        catalog: {
          version: 2,
          sourceCommit: "c".repeat(40),
          publishedAt,
          advisories,
          platformDigests: {
            [affectedDigest]: [oldBase],
            [digest]: [knownBase],
          },
        },
      }),
    );
  await publish([expired], time(-60), "a");
  await f.service(async (request) => {
    const readState = async () =>
      conform("GET /tex-environment/state", await request("/v1/state"), 200);
    expect((await operation(request, "refresh")).status).toBe("succeeded");
    expect(await readState()).not.toHaveProperty("runningAffectedImage");
    await publish([expired, active], time(-50), "b");
    expect((await operation(request, "refresh")).status).toBe("succeeded");
    expect(await readState()).toMatchObject({
      runningAffectedImage: { advisoryIds: [active.id] },
    });
    await publish([expired, active, withdrawal], time(-40), "c");
    expect((await operation(request, "refresh")).status).toBe("succeeded");
    expect(await readState()).toMatchObject({
      runningAffectedImage: { advisoryIds: [active.id] },
    });
  });
  await writeFile(join(f.root, "epoch-ms"), String(Date.parse(time(70))));
  await f.service(async (request) => {
    expect(
      await conform(
        "GET /tex-environment/state",
        await request("/v1/state"),
        200,
      ),
    ).toMatchObject({
      runningAffectedImage: { advisoryIds: [active.id] },
    });
    await publish(
      [expired, active, withdrawal, freshWithdrawal],
      time(65),
      "d",
    );
    expect((await operation(request, "refresh")).status).toBe("succeeded");
    expect(
      await conform(
        "GET /tex-environment/state",
        await request("/v1/state"),
        200,
      ),
    ).not.toHaveProperty("runningAffectedImage");
  });
  await writeFile(join(f.root, "epoch-ms"), String(Date.parse(time(181))));
  await f.service(async (request) => {
    expect(
      await conform(
        "GET /tex-environment/state",
        await request("/v1/state"),
        200,
      ),
    ).not.toHaveProperty("runningAffectedImage");
  });
  expect((await f.state()).securityRetry).toBeUndefined();
  expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${seeded}\n`);
});

it("recovers an established warning from a pre-expiry operation during migration", async () => {
  const f = await fixture();
  await configureColdRuntime(f);
  const { id, cves, affected, publishedAt, expiresAt } = f.entry;
  const original = { id, cves, affected, publishedAt, expiresAt };
  const expiredWithdrawal = {
    ...original,
    id: "LR-EXPIRED-WITHDRAWAL",
    affected: { digests: [digest] },
    publishedAt: new Date(Date.parse(publishedAt) + 1000).toISOString(),
    expiresAt: new Date(Date.parse(publishedAt) + 2000).toISOString(),
    supersedes: [id],
    withdrawsAffectedScope: [id],
  };
  await writeFile(
    join(f.root, "publication.json"),
    JSON.stringify({
      commit: "b".repeat(40),
      catalog: {
        version: 2,
        sourceCommit: "c".repeat(40),
        publishedAt: expiredWithdrawal.publishedAt,
        advisories: [original, expiredWithdrawal],
        platformDigests: { [affectedDigest]: [oldBase], [digest]: [knownBase] },
      },
    }),
  );
  await f.service(async (request) => {
    const warned = await operation(request, "refresh");
    expect(warned.log).toContain("Running an affected image");
  });
  const saved = await f.state();
  if (!saved.securityCatalog || !saved.securityCheck)
    throw new Error("Missing verified advisory check");
  delete saved.securityCatalog.admittedAdvisoryIds;
  const afterExpiry = Date.parse(expiresAt) + 1000;
  saved.securityCheck.checkedAt = new Date(afterExpiry).toISOString();
  await writeFile(f.statePath, JSON.stringify(saved));
  await writeFile(join(f.root, "epoch-ms"), String(afterExpiry));
  await f.service(async (request) => {
    const state = await conform(
      "GET /tex-environment/state",
      await request("/v1/state"),
      200,
    );
    expect(state).toMatchObject({
      runningAffectedImage: { advisoryIds: [id] },
    });
  });
  expect((await f.state()).securityCatalog?.admittedAdvisoryIds).toEqual([id]);
});

it.each(["containerd", "native-manifest"] as const)(
  "retains an applicability warning on %s until config verification",
  async (store) => {
    const f = await fixture(store);
    const native = nativeManifests.find(
      ({ descriptor }) => descriptor.platform.architecture === arch,
    );
    if (!native) throw new Error("Missing fixture platform");
    const recompressedManifest = hash(
      JSON.stringify({
        ...(JSON.parse(native.bytes) as object),
        layers: [image("e")],
      }),
    );
    const publication = join(f.root, "publication.json");
    const { id, cves, publishedAt, expiresAt } = f.entry;
    const signed = {
      commit: "b".repeat(40),
      catalog: {
        version: 2,
        sourceCommit: "c".repeat(40),
        publishedAt,
        advisories: [
          {
            id,
            cves,
            publishedAt,
            expiresAt,
            affected: { digests: [recompressedManifest] },
          },
        ],
        platformDigests: { [recompressedManifest]: [native.config] },
      },
    };
    await writeFile(publication, JSON.stringify(signed));
    await writeFile(f.envPath, `RENDERER_IMAGE=${built}\n`);
    await writeFile(
      f.statePath,
      JSON.stringify({
        current: {
          ...current,
          baseImageId:
            store === "native-manifest" ? native.descriptor.digest : digest,
        },
        desired: {
          normalAutoUpdateMode: "manual",
          securityAutoUpdateEnabled: true,
          languages,
        },
      }),
    );
    await writeFile(join(f.root, "registry-metadata-removed"), "");
    if (store === "containerd")
      await writeFile(join(f.root, "native-image-inspect"), "");
    await rm(join(f.root, "base.tar"));
    const unresolved = {
      runtimeImageId: built,
      advisoryIds: [id],
      cves,
      retryAt: expect.any(String) as string,
    };
    await f.service(async (request) => {
      const checked = await operation(request, "refresh");
      expect(checked.log).toContain("Cannot verify advisory applicability");
      expect(
        await conform(
          "GET /tex-environment/state",
          await request("/v1/state"),
          200,
        ),
      ).toMatchObject({
        unresolvedAdvisoryApplicability: unresolved,
        updatePolicy: { lastSecurityCheckStatus: "base-unidentified" },
      });
    });
    expect((await f.state()).current.baseNativeDigests).toBeUndefined();
    await writeFile(
      publication,
      JSON.stringify({ ...signed, unavailable: true }),
    );
    await f.service(async (request) => {
      const failed = await operation(request, "refresh");
      expect(failed.error).toContain("Advisory catalog unavailable");
      const state = await conform(
        "GET /tex-environment/state",
        await request("/v1/state"),
        200,
      );
      expect(state).toMatchObject({
        unresolvedAdvisoryApplicability: {
          ...unresolved,
          retryAt: (await f.state()).securityRetry?.retryAt,
        },
        updatePolicy: { lastSecurityCheckStatus: "advisory-check-failed" },
      });
      expect(state).not.toHaveProperty("runningAffectedImage");
      await f.exportBase();
      await writeFile(publication, JSON.stringify(signed));
      const checked = await operation(request, "refresh");
      expect(checked.log).toContain("Running an affected image");
      const resolved = await conform(
        "GET /tex-environment/state",
        await request("/v1/state"),
        200,
      );
      expect(resolved).toMatchObject({
        runningAffectedImage: { advisoryIds: [id], cves },
      });
      expect(resolved).not.toHaveProperty("unresolvedAdvisoryApplicability");
    });
    expect((await f.state()).current).toMatchObject({
      baseNativeDigests: [native.descriptor.digest, native.config],
    });
    expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${built}\n`);
  },
);

it("carries unresolved applicability and schedules a retry when an override changes languages on the same Base", async () => {
  const f = await fixture("containerd");
  const imagesPath = join(f.root, "images.json");
  const images = JSON.parse(await readFile(imagesPath, "utf8")) as {
    runtimes: { Id: string; RootFS: { Layers: string[] } }[];
  };
  const original = images.runtimes.find((runtime) => runtime.Id === built);
  if (!original) throw new Error("Missing active Runtime fixture");
  const target = image("a");
  images.runtimes.unshift({
    ...original,
    Id: target,
    RootFS: { Layers: [digest, target] },
  });
  await writeFile(imagesPath, JSON.stringify(images));
  await writeFile(f.envPath, `RENDERER_IMAGE=${built}\n`);
  await writeFile(
    f.statePath,
    JSON.stringify({
      current: { ...current, baseImageId: digest },
      desired: {
        selector,
        languages,
        normalAutoUpdateMode: "manual",
        securityAutoUpdateEnabled: true,
      },
    }),
  );
  await writeFile(join(f.root, "registry-metadata-removed"), "");
  await rm(join(f.root, "base.tar"));
  const publication = join(f.root, "publication.json");
  const { id, cves, affected, publishedAt, expiresAt } = f.entry;
  const signed = {
    commit: "b".repeat(40),
    catalog: {
      version: 2,
      sourceCommit: "c".repeat(40),
      publishedAt,
      advisories: [{ id, cves, affected, publishedAt, expiresAt }],
      platformDigests: { [affectedDigest]: [oldBase] },
    },
  };
  await writeFile(publication, JSON.stringify(signed));
  const nextLanguages = languages.slice(0, 1);
  await f.service(async (request) => {
    const refresh = await operation(request, "refresh");
    expect(refresh.log).toContain("Cannot verify advisory applicability");
  });
  const saved = await f.state();
  const retry = saved.securityRetry;
  expect(retry).toBeDefined();
  if (!saved.securityCheck)
    throw new Error("Missing prior applicability check");
  saved.securityCheck.status = "no-applicable-advisory";
  await writeFile(f.statePath, JSON.stringify(saved));
  await f.service(async (request) => {
    const applied = await operation(request, "apply", {
      selector,
      languages: nextLanguages,
      overrideSecurityUpdate: true,
    });
    expect(applied.status, applied.log).toBe("succeeded");
    expect(applied).toMatchObject({
      securityOverride: {
        targetRuntimeImageId: target,
        unresolvedAdvisoryIds: [id],
      },
    });
    expect(
      await conform(
        "GET /tex-environment/state",
        await request("/v1/state"),
        200,
      ),
    ).toMatchObject({
      current: {
        runtimeImageId: target,
        baseDigest: digest,
        languages: nextLanguages,
      },
      unresolvedAdvisoryApplicability: {
        advisoryIds: [id],
        cves,
        retryAt: expect.any(String) as string,
      },
      updatePolicy: {
        securityAutoUpdateStatus: "base-unidentified",
        lastSecurityCheckStatus: "base-unidentified",
      },
    });
  });
  expect(await f.state()).toMatchObject({
    securityCheck: { status: "base-unidentified", runtimeImageId: target },
    unresolvedAdvisoryApplicability: { runtimeImageId: target },
    securityRetry: retry,
  });
  expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${target}\n`);
});

it("retains the verified identity and signed requirements when a Base leaves the rollback slot", async () => {
  const f = await fixture();
  await writeFile(
    f.envPath,
    `RENDERER_IMAGE=${seeded}
`,
  );
  const priorNative = [nativeDigest, knownBase];
  await writeFile(
    f.statePath,
    JSON.stringify({
      desired: { selector, normalAutoUpdateMode: "manual", languages },
      current: {
        ...current,
        runtimeImageId: seeded,
        baseImageId: oldBase,
        baseDigest: affectedDigest,
        baseRef: `${project}@${affectedDigest}`,
      },
      previous: {
        ...current,
        baseNativeDigests: priorNative,
        securityUpdate: { cves: f.entry.cves },
      },
    }),
  );
  await f.service(async (request) => {
    const applied = await operation(request, "apply", {
      selector: { mode: "digest", value: affectedDigest },
      languages,
    });
    expect(applied.status, applied.log).toBe("succeeded");
  });
  expect(await f.state()).toMatchObject({
    previous: { runtimeImageId: seeded },
    retiredBases: {
      [knownBase]: {
        [digest]: {
          baseRef: current.baseRef,
          baseNativeDigests: priorNative,
          securityUpdate: { cves: f.entry.cves },
        },
      },
    },
  });
});

it.each([true, false])(
  "retries platform-specific applicability and retains the native Base after pruning (affected: %s)",
  async (affected) => {
    const f = await fixture("containerd");
    const native = nativeManifests.find(
      ({ descriptor }) => descriptor.platform.architecture === arch,
    );
    const other = nativeManifests.find(
      ({ descriptor }) => descriptor.platform.architecture !== arch,
    );
    if (!native || !other) throw new Error("Missing fixture platform");
    const target = affected ? native : other;
    const { id, cves, publishedAt } = f.entry;
    const notice = {
      id,
      cves,
      publishedAt,
      affected: { digests: [target.descriptor.digest] },
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    };
    await writeFile(
      join(f.root, "publication.json"),
      JSON.stringify({
        commit: "b".repeat(40),
        catalog: {
          version: 2,
          sourceCommit: "c".repeat(40),
          publishedAt: notice.publishedAt,
          advisories: [notice],
          platformDigests: {
            [target.descriptor.digest]: [target.config],
            [digest]: nativeManifests.flatMap(({ config, descriptor }) => [
              config,
              descriptor.digest,
            ]),
          },
        },
      }),
    );
    await writeFile(f.envPath, `RENDERER_IMAGE=${built}\n`);
    await writeFile(
      f.statePath,
      JSON.stringify({
        current: { ...current, baseImageId: digest },
        desired: {
          normalAutoUpdateMode: "manual",
          securityAutoUpdateEnabled: true,
          languages,
        },
      }),
    );
    const removed = join(f.root, "registry-metadata-removed");
    await writeFile(removed, "");
    await rm(join(f.root, "base.tar"));
    await f.service(async (request) => {
      const unresolved = await operation(request, "refresh", {
        scheduled: true,
      });
      expect(unresolved.log).toContain("Cannot verify advisory applicability");
      expect(
        await conform(
          "GET /tex-environment/state",
          await request("/v1/state"),
          200,
        ),
      ).toMatchObject({
        updatePolicy: { lastSecurityCheckStatus: "base-unidentified" },
      });
      const retry = (await f.state()).securityRetry;
      expect(retry?.baseDigest).toBe(digest);
      if (!retry) throw new Error("Missing applicability retry");
      if (affected) await writeFile(join(f.root, "native-image-inspect"), "");
      else {
        await f.exportBase();
        await rm(removed);
      }
      await writeFile(
        join(f.root, "epoch-ms"),
        String(Date.parse(retry.retryAt) + 1000),
      );
      const resolved = await operation(request, "refresh", { scheduled: true });
      expect(resolved.status, resolved.log).toBe("succeeded");
      expect(resolved.log).toContain(
        affected ? "Running an affected image" : "no-applicable-advisory",
      );
    });
    expect((await f.state()).current).toMatchObject({
      baseNativeDigests: [native.descriptor.digest, native.config],
    });
    await writeFile(removed, "");
    await writeFile(join(f.root, "unavailable-base"), digest);
    await f.service(async (request) => {
      const checked = await operation(request, "refresh");
      expect(checked.status, checked.log).toBe("succeeded");
      const state = await conform(
        "GET /tex-environment/state",
        await request("/v1/state"),
        200,
      );
      if (affected) {
        expect(state).toMatchObject({
          runningAffectedImage: {
            advisoryIds: [notice.id],
            retryAt: expect.any(String) as string,
          },
        });
      } else {
        expect(state).toMatchObject({
          updatePolicy: { lastSecurityCheckStatus: "no-applicable-advisory" },
        });
      }
    });
    expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${built}\n`);
  },
);

async function publishAvailableFix(
  f: Awaited<ReturnType<typeof fixture>>,
  latestAffected = false,
  publishedAt = f.entry.publishedAt,
) {
  const path = join(f.root, "images.json");
  if (latestAffected) {
    const images = JSON.parse(await readFile(path, "utf8")) as {
      bases: unknown[];
    };
    images.bases.reverse();
    await writeFile(path, JSON.stringify(images));
  }
  await writeFile(
    join(f.root, "publication.json"),
    JSON.stringify({
      commit: "d".repeat(40),
      catalog: {
        version: 2,
        sourceCommit: "c".repeat(40),
        publishedAt,
        advisories: [{ ...f.entry, fixedDigest: digest }],
        platformDigests: {
          [affectedDigest]: [oldBase],
          [digest]: nativeManifests.flatMap(({ config, descriptor }) => [
            config,
            descriptor.digest,
          ]),
        },
      },
    }),
  );
}

it("persists an affected-only warning and applies a verified fix from a later scheduled check", async () => {
  const f = await fixture();
  await configureColdRuntime(f);
  const publication = join(f.root, "publication.json");
  const { id, cves, affected, publishedAt } = f.entry;
  const notice = {
    id,
    cves,
    severity: "HIGH" as const,
    affected,
    publishedAt,
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  };
  await writeFile(
    publication,
    JSON.stringify({
      commit: "b".repeat(40),
      catalog: {
        version: 2,
        sourceCommit: "c".repeat(40),
        publishedAt,
        advisories: [notice],
        platformDigests: { [affectedDigest]: [oldBase] },
      },
    }),
  );
  await f.service(async (request) => {
    const checked = await operation(request, "refresh", { scheduled: true });
    expect(checked.status, checked.error).toBe("succeeded");
    expect(checked.log).toContain("WARNING: Running an affected image");
    expect(checked.log).toContain("no verified fixed Base yet");
    expect(await (await request("/v1/state")).json()).toMatchObject({
      replacementWithheld: true,
      operationFailed: false,
    });
    expect(checked).not.toHaveProperty("securityUpdate");
    const blocked = await operation(request, "reconcile");
    expect(blocked.error).toContain(
      "Target Base is affected by signed advisories",
    );
  });
  expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${seeded}\n`);
  await expect(readFile(join(f.root, "builds"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  const saved = await f.state();
  expect(saved.securityCatalog?.catalog.advisories).toEqual([notice]);
  expect(saved.securityRetry).toMatchObject({
    baseDigest: affectedDigest,
    attempts: 1,
  });
  const retryAt = saved.securityRetry?.retryAt;
  if (!retryAt) throw new Error("Missing retry time");

  const nextPublishedAt = new Date(
    Date.parse(publishedAt) + 1000,
  ).toISOString();
  await publishAvailableFix(f, false, nextPublishedAt);
  const signed = JSON.parse(await readFile(publication, "utf8")) as {
    commit: string;
    catalog: AdvisoryCatalog;
  };
  signed.catalog.advisories = [
    notice,
    {
      ...notice,
      id: "LR-SEEDED-FIX",
      fixedDigest: digest,
      publishedAt: nextPublishedAt,
      supersedes: [id],
    },
  ];
  await writeFile(publication, JSON.stringify(signed));
  await f.service(async (request) => {
    const value = await conform(
      "GET /tex-environment/state",
      await request("/v1/state"),
      200,
    );
    expect(value).toMatchObject({
      runningAffectedImage: {
        message: "Running an affected image",
        advisoryIds: [id],
        cves,
        advisories: [{ id, cves, severity: "HIGH", fixedDigest: null }],
        retryAt,
      },
      updatePolicy: {
        securityAutoUpdateStatus: "affected",
        lastSecurityCheckStatus: "affected",
      },
    });
    const deferred = await operation(request, "refresh", { scheduled: true });
    expect(deferred.log).toContain(`Security retry deferred until ${retryAt}`);
    await writeFile(
      join(f.root, "epoch-ms"),
      String(Date.parse(retryAt) + 1000),
    );
    const refreshed = await operation(request, "refresh", { scheduled: true });
    expect(refreshed.status, refreshed.log).toBe("succeeded");
    expect(await (await request("/v1/state")).json()).toMatchObject({
      replacementWithheld: false,
      operationFailed: false,
    });
    expect(
      await request("/v1/state").then((response) => response.json()),
    ).not.toHaveProperty("runningAffectedImage");
  });
  expect((await f.state()).current).toMatchObject({
    runtimeImageId: built,
    securityUpdate: {
      fixedDigest: digest,
      advisoryIds: ["LR-SEEDED-FIX"],
      cves,
    },
  });
  expect((await f.state()).securityRetry).toBeUndefined();
});

it.each(["overlay2", "containerd"] as const)(
  "selects the signed native fix on %s when latest is affected",
  async (store) => {
    const f = await fixture(store);
    await publishAvailableFix(f, true);
    const prepared = f.run("--prepare-initial-runtime");
    expect(prepared.status, prepared.stderr).toBe(0);
    expect(prepared.stdout.trim()).toBe(built);
    expect(await f.state()).toMatchObject({
      pendingInitialRuntime: {
        baseDigest: digest,
        runtimeImageId: built,
        runtimeBuildProof: {
          version: 1,
          runtimeImageId: built,
          baseImageId: f.fixedBaseId,
          baseDigest: digest,
        },
      },
    });
    const checked = f.restoreRuntime("--confirm-initial-image", built);
    expect(checked.status, checked.stderr).toBe(0);
  },
);

it.each(["confirmation", "replacement recovery"])(
  "recovers the prepared Base identity during %s",
  async (entrypoint) => {
    const f = await fixture("containerd");
    await rm(join(f.root, "base.tar"));
    const prepared = f.run("--prepare-initial-runtime");
    expect(prepared.status, prepared.stderr).toBe(0);
    expect(prepared.stdout.trim()).toBe(built);
    const readPending = async () =>
      (
        JSON.parse(await readFile(f.statePath, "utf8")) as {
          pendingInitialRuntime: {
            runtimeImageId: string;
            baseNativeDigests?: string[];
            initialReplacementSource: {
              nativeDigests?: string[];
              securityUpdate?: { cves: string[] };
            };
          };
        }
      ).pendingInitialRuntime;
    expect(
      (await readPending()).initialReplacementSource.nativeDigests,
    ).toBeUndefined();

    const { id, cves, affected, expiresAt } = f.entry;
    const publishedAt = new Date(
      Date.parse(f.entry.publishedAt) + 1000,
    ).toISOString();
    await writeFile(
      join(f.root, "publication.json"),
      JSON.stringify({
        commit: "b".repeat(40),
        catalog: {
          version: 2,
          sourceCommit: "c".repeat(40),
          publishedAt,
          advisories: [{ id, cves, affected, publishedAt, expiresAt }],
          platformDigests: { [affectedDigest]: [oldBase] },
        },
      }),
    );
    const confirm = () => f.restoreRuntime("--confirm-initial-image", built);
    const activate = () =>
      entrypoint === "confirmation"
        ? confirm()
        : f.run("--prepare-initial-runtime", built);
    const blocked = activate();
    expect(blocked.status).not.toBe(0);
    expect(blocked.stderr).toContain(
      "Cannot evaluate signed advisories for the target Base",
    );
    expect(
      (await readPending()).initialReplacementSource.securityUpdate,
    ).toBeUndefined();

    await f.exportBase();
    const recovered = activate();
    expect(recovered.status, recovered.stderr).toBe(0);
    if (entrypoint === "replacement recovery")
      expect(recovered.stdout.trim()).toBe(built);
    const pending = await readPending();
    expect(pending.runtimeImageId).toBe(built);
    expect(pending.baseNativeDigests).toEqual([nativeDigest, knownBase]);
    expect(pending.initialReplacementSource.nativeDigests).toEqual(
      pending.baseNativeDigests,
    );
    expect(pending.initialReplacementSource.securityUpdate).toBeUndefined();
    expect(confirm().status).toBe(0);
  },
);

it.each(["confirmation", "replacement recovery"])(
  "recovers the original Base of a prepared signed fix during %s",
  async (entrypoint) => {
    const f = await fixture();
    const imagesPath = join(f.root, "images.json");
    const images = JSON.parse(await readFile(imagesPath, "utf8")) as {
      bases: { Id: string; RepoDigests: string[] }[];
      manifests: Record<string, string>;
    };
    const sourceManifest = JSON.stringify({
      schemaVersion: 2,
      mediaType,
      config: { digest: oldBase },
    });
    const sourceDigest = hash(sourceManifest);
    const sourceBase = images.bases.find(({ Id }) => Id === oldBase);
    if (!sourceBase) throw new Error("Missing original Base fixture");
    sourceBase.RepoDigests = [`${project}@${sourceDigest}`];
    images.bases.reverse();
    await writeFile(imagesPath, JSON.stringify(images));
    const original = f.run("--prepare-initial-runtime");
    expect(original.status, original.stderr).toBe(0);
    expect(original.stdout.trim()).toBe(rebuilt);

    const publishedAt = new Date(
      Date.parse(f.entry.publishedAt) + 1000,
    ).toISOString();
    const { cves, expiresAt } = f.entry;
    const range = {
      ...f.entry,
      fixedDigest: digest,
      publishedAt,
      affected: {
        snapshotRange: { from: "2026-11-01", through: "2026-11-30" },
      },
    };
    const platformDigests = {
      [digest]: nativeManifests.flatMap(({ config, descriptor }) => [
        config,
        descriptor.digest,
      ]),
    };
    const publication = join(f.root, "publication.json");
    await writeFile(
      publication,
      JSON.stringify({
        commit: "b".repeat(40),
        catalog: {
          version: 2,
          sourceCommit: "c".repeat(40),
          publishedAt,
          advisories: [range],
          platformDigests,
        },
      }),
    );
    const replacement = f.run("--prepare-initial-runtime", rebuilt);
    expect(replacement.status, replacement.stderr).toBe(0);
    expect(replacement.stdout.trim()).toBe(built);
    const savedSource = {
      imageId: oldBase,
      digest: sourceDigest,
      securityUpdate: { cves },
    };
    expect(await f.state()).toMatchObject({
      pendingInitialRuntime: {
        runtimeImageId: built,
        initialReplacementSource: savedSource,
      },
    });

    const newer = new Date(Date.parse(publishedAt) + 1000).toISOString();
    await writeFile(
      publication,
      JSON.stringify({
        commit: "d".repeat(40),
        catalog: {
          version: 2,
          sourceCommit: "e".repeat(40),
          publishedAt: newer,
          advisories: [
            range,
            {
              id: "LR-UNRELATED",
              cves: ["CVE-2026-23456"],
              affected: { digests: [affectedDigest] },
              publishedAt: newer,
              expiresAt,
            },
          ],
          platformDigests: {
            ...platformDigests,
            [affectedDigest]: [image("c")],
          },
        },
      }),
    );
    const confirm = () => f.restoreRuntime("--confirm-initial-image", built);
    const retry = () =>
      entrypoint === "confirmation"
        ? confirm()
        : f.run("--prepare-initial-runtime", built);
    const blocked = retry();
    expect(blocked.status).not.toBe(0);
    expect(blocked.stderr).toContain(
      "Cannot verify advisory applicability and signed CVE requirements for the source Base (LR-UNRELATED)",
    );

    images.manifests[sourceDigest] = sourceManifest;
    sourceBase.RepoDigests = [];
    await writeFile(imagesPath, JSON.stringify(images));
    const recovered = retry();
    expect(recovered.status, recovered.stderr).toBe(0);
    if (entrypoint === "replacement recovery")
      expect(recovered.stdout.trim()).toBe(built);
    expect(await f.state()).toMatchObject({
      pendingInitialRuntime: {
        runtimeImageId: built,
        baseDigest: digest,
        initialReplacementSource: {
          ...savedSource,
          nativeDigests: [sourceDigest, oldBase],
        },
      },
    });
    expect(confirm().status).toBe(0);
  },
);

it("rejects first publication after the fix expires while the signed checkpoint remains current", async () => {
  const f = await fixture();
  await publishAvailableFix(f, true);
  const prepared = f.run("--prepare-initial-runtime");
  expect(prepared.status, prepared.stderr).toBe(0);
  expect(await f.state()).toMatchObject({
    pendingInitialRuntime: {
      runtimeImageId: built,
      initialReplacementSource: {
        digest: affectedDigest,
        securityUpdate: { cves: f.entry.cves },
      },
    },
  });
  await writeFile(
    join(f.root, "epoch-ms"),
    String(Date.parse(f.entry.expiresAt) + 1),
  );
  const refused = f.restoreRuntime("--confirm-initial-image", built);
  expect(refused.status, refused.stderr).toBe(79);
  expect(refused.stderr).toContain("Applicable signed advisory has expired");
  await expect(readFile(f.envPath)).rejects.toMatchObject({ code: "ENOENT" });
});

it.each(["missing", "dangling"] as const)(
  "adopts a published prepared Runtime when its Base is %s",
  async (baseState) => {
    const f = await fixture(
      baseState === "missing" ? "overlay2" : "containerd",
    );
    await publishAvailableFix(f, true);
    const prepared = f.run("--prepare-initial-runtime");
    expect(prepared.status, prepared.stderr).toBe(0);
    expect(f.restoreRuntime("--confirm-initial-image", built).status).toBe(0);
    if (baseState === "missing")
      await writeFile(join(f.root, "unavailable-base"), f.fixedBaseId);
    else {
      await pruneBaseIndex(f);
      const state = JSON.parse(await readFile(f.statePath, "utf8")) as {
        pendingInitialRuntime: { baseNativeDigests?: string[] };
      };
      delete state.pendingInitialRuntime.baseNativeDigests;
      await writeFile(f.statePath, JSON.stringify(state));
    }
    await writeFile(
      join(f.root, "epoch-ms"),
      String(Date.parse(f.entry.expiresAt) + 1),
    );
    await writeFile(
      f.envPath,
      serverSetupEnvironmentFile(
        "initial",
        "",
        initialServerSetupDefaults(built),
        1000,
      ),
    );
    const restored = f.restoreRuntime("--cold", "--defer-rebuild");
    expect(restored.status, restored.stderr).toBe(0);
    const saved = await f.state();
    expect(saved).toMatchObject({
      current: {
        runtimeImageId: built,
        baseImageId: f.fixedBaseId,
        baseDigest: digest,
        legacy: false,
        securityUpdate: { cves: f.entry.cves },
        runtimeBuildProof: {
          version: 1,
          runtimeImageId: built,
          baseImageId: f.fixedBaseId,
          baseDigest: digest,
        },
      },
      securityCheck: { runtimeImageId: built, baseDigest: digest },
      securityReplacementWarning: {
        runtimeImageId: built,
        message: expect.stringContaining(
          "signed advisory has expired",
        ) as string,
      },
    });
    expect(saved).not.toHaveProperty("pendingInitialRuntime");
    expect(saved.current.baseNativeDigests).toEqual([nativeDigest, knownBase]);
    expect(await readFile(join(f.inventory, "runtime-image.txt"), "utf8")).toBe(
      `${built}\n`,
    );
  },
);

it("rejects a containerd index whose local native manifest does not match the signed fix", async () => {
  const f = await fixture("containerd");
  await publishAvailableFix(f, true);
  await f.exportBase(true);
  const prepared = f.run("--prepare-initial-runtime");
  expect(prepared.status).not.toBe(0);
  expect(prepared.stderr).toContain(
    "Local Base image does not match signed fix evidence",
  );
  await expect(readFile(join(f.root, "builds"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

async function installOldFixedRuntime(f: Awaited<ReturnType<typeof fixture>>) {
  await publishAvailableFix(f, true);
  const env = serverSetupEnvironmentFile(
    "initial",
    "",
    initialServerSetupDefaults(image("0")),
    1000,
  );
  await writeFile(f.envPath, env);
  await f.service(async (request) => {
    const initial = await operation(request, "reconcile");
    expect(initial.status, initial.log).toBe("succeeded");
  });
  const saved = await f.state();
  const proof = {
    version: 1,
    runtimeImageId: oldFixed,
    baseImageId: f.fixedBaseId,
    baseDigest: digest,
  };
  // The installed Runtime predates the renderer sources in this release.
  await writeFile(
    f.statePath,
    JSON.stringify({
      ...saved,
      previous: null,
      current: {
        ...saved.current,
        runtimeRef: oldFixed,
        runtimeImageId: oldFixed,
        rendererRuntimeFingerprint: "f".repeat(64),
        runtimeBuildProof: proof,
      },
    }),
  );
  await writeFile(f.envPath, env.replace(image("0"), oldFixed));
  await rm(join(f.root, "built-runtime"));
  await rm(join(f.root, "builds"));
  await rm(join(f.root, "registry.log"), { force: true });
  return { saved, proof };
}

it("retains newly signed CVE coverage after Base pruning and fences a normal successor", async () => {
  const f = await fixture();
  await installOldFixedRuntime(f);
  await writeFile(join(f.root, "unavailable-base"), knownBase);
  await writeFile(
    f.statePath,
    JSON.stringify({
      ...(await f.state()),
      desired: {
        normalAutoUpdateMode: "daily",
        securityAutoUpdateEnabled: true,
        languages,
      },
    }),
  );
  const latest = JSON.stringify({
    schemaVersion: 2,
    mediaType,
    config: { digest: image("e") },
  });
  const successor = hash(latest);
  const imagesPath = join(f.root, "images.json");
  const images = JSON.parse(await readFile(imagesPath, "utf8")) as {
    manifests: Record<string, string>;
  };
  images.manifests.latest = latest;
  await writeFile(imagesPath, JSON.stringify(images));
  const publication = join(f.root, "publication.json");
  const signed = JSON.parse(await readFile(publication, "utf8")) as {
    catalog: AdvisoryCatalog;
  };
  const publishedAt = new Date(
    Date.parse(f.entry.publishedAt) + 1000,
  ).toISOString();
  const extra = {
    ...f.entry,
    id: "LR-ADDITIONAL-CVE",
    cves: ["CVE-2026-54321"],
    fixedDigest: digest,
    publishedAt,
  };
  await writeFile(
    publication,
    JSON.stringify({
      commit: "e".repeat(40),
      catalog: {
        ...signed.catalog,
        publishedAt,
        advisories: [
          ...signed.catalog.advisories,
          extra,
          {
            ...f.entry,
            id: "LR-PARTIAL-SUCCESSOR",
            fixedDigest: successor,
            publishedAt,
          },
        ],
        platformDigests: {
          ...signed.catalog.platformDigests,
          [successor]: [image("e")],
        },
      },
    }),
  );
  await f.service(async (request) => {
    const refresh = await operation(request, "refresh");
    expect(refresh.status, refresh.log).toBe("succeeded");
    expect(refresh.log).toContain(
      "Keeping the active Base because latest lacks signed evidence for the installed CVEs",
    );
    expect(
      await conform(
        "GET /tex-environment/state",
        await request("/v1/state"),
        200,
      ),
    ).toMatchObject({
      current: {
        runtimeImageId: oldFixed,
        securityUpdate: {
          fixedDigest: digest,
          cves: [...f.entry.cves, ...extra.cves],
        },
      },
    });
  });
  expect(await readFile(f.envPath, "utf8")).toContain(
    `RENDERER_IMAGE=${oldFixed}\n`,
  );
});

it("fences a normal successor when CI signs the active Base after an ordinary Runtime build", async () => {
  const f = await fixture();
  const latest = JSON.stringify({
    schemaVersion: 2,
    mediaType,
    config: { digest: oldBase },
  });
  const successor = hash(latest);
  const imagesPath = join(f.root, "images.json");
  const images = JSON.parse(await readFile(imagesPath, "utf8")) as {
    manifests: Record<string, string>;
    bases: { Id: string; RepoDigests: string[] }[];
  };
  const nextBase = images.bases.find((base) => base.Id === oldBase);
  if (!nextBase) throw new Error("Missing successor Base fixture");
  nextBase.RepoDigests = [`${project}@${successor}`];
  Object.assign(images.manifests, { latest, [successor]: latest });
  await writeFile(imagesPath, JSON.stringify(images));
  await writeFile(f.envPath, `RENDERER_IMAGE=${built}\n`);
  await writeFile(
    f.statePath,
    JSON.stringify({
      current,
      desired: {
        selector,
        normalAutoUpdateMode: "daily",
        securityAutoUpdateEnabled: true,
        languages,
      },
    }),
  );
  const { id, cves, publishedAt, expiresAt } = f.entry;
  await writeFile(
    join(f.root, "publication.json"),
    JSON.stringify({
      commit: "b".repeat(40),
      catalog: {
        version: 2,
        sourceCommit: "c".repeat(40),
        publishedAt,
        advisories: [
          {
            id,
            cves,
            publishedAt,
            expiresAt,
            fixedDigest: digest,
            affected: {
              snapshotRange: { from: "2026-11-01", through: "2026-11-29" },
            },
          },
        ],
        platformDigests: {
          [digest]: nativeManifests.flatMap(({ config, descriptor }) => [
            config,
            descriptor.digest,
          ]),
        },
      },
    }),
  );
  await f.service(async (request) => {
    const refresh = await operation(request, "refresh");
    expect(refresh.status, refresh.log).toBe("succeeded");
    expect(refresh.log).toContain(
      "Keeping the active Base because latest lacks signed evidence for the installed CVEs",
    );
    const publicState = await conform(
      "GET /tex-environment/state",
      await request("/v1/state"),
      200,
    );
    expect(publicState).toMatchObject({ current: { runtimeImageId: built } });
    expect(publicState).not.toHaveProperty("current.securityUpdate");
  });
  expect((await f.state()).current).toMatchObject({
    securityUpdate: { fixedDigest: digest, cves },
  });
  expect((await f.state()).current).not.toHaveProperty("runtimeBuildProof");
  await writeFile(join(f.root, "unavailable-base"), knownBase);
  await f.service(async (request) => {
    const refresh = await operation(request, "refresh");
    expect(refresh.status, refresh.log).toBe("succeeded");
    expect(refresh.log).toContain("latest lacks signed evidence");
  });
  expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${built}\n`);
  await expect(readFile(join(f.root, "builds"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it.each(["refresh", "apply", "rollback"] as const)(
  "resolves a native manifest before %s so a recompressed signed fix cannot lose its CVE",
  async (verb) => {
    const f = await fixture("native-manifest");
    const candidateBytes = JSON.stringify({
      schemaVersion: 2,
      mediaType,
      config: { digest: oldBase },
    });
    const candidate = hash(candidateBytes);
    const imagesPath = join(f.root, "images.json");
    const images = JSON.parse(await readFile(imagesPath, "utf8")) as {
      bases: { Id: string; RepoDigests: string[] }[];
      manifests: Record<string, string>;
    };
    const ordinary = images.bases.find(({ Id }) => Id === oldBase);
    if (!ordinary) throw new Error("Missing ordinary Base");
    ordinary.RepoDigests = [`${project}@${candidate}`];
    Object.assign(images.manifests, {
      latest: candidateBytes,
      [candidate]: candidateBytes,
    });
    await writeFile(imagesPath, JSON.stringify(images));
    const recompressedIndex = image("a"),
      recompressedManifest = image("c");
    const publication = {
      commit: "d".repeat(40),
      catalog: {
        version: 2,
        sourceCommit: "c".repeat(40),
        publishedAt: f.entry.publishedAt,
        advisories: [
          {
            ...f.entry,
            fixedDigest: recompressedIndex,
            affected: {
              snapshotRange: { from: "2026-10-01", through: "2026-10-31" },
            },
          },
        ],
        platformDigests: {
          [recompressedIndex]: [recompressedManifest, knownBase],
        },
      },
    };
    await writeFile(
      join(f.root, "publication.json"),
      JSON.stringify(publication),
    );
    await writeFile(
      f.envPath,
      `RENDERER_IMAGE=${built}
`,
    );
    await writeFile(
      f.statePath,
      JSON.stringify({
        desired: {
          selector,
          normalAutoUpdateMode: "daily",
          securityAutoUpdateEnabled: true,
          languages,
        },
        current: { ...current, baseImageId: f.fixedBaseId },
        previous: {
          ...current,
          runtimeImageId: seeded,
          baseImageId: oldBase,
          baseDigest: candidate,
          baseRef: `${project}@${candidate}`,
        },
        ...(verb === "refresh"
          ? {}
          : {
              securityCatalog: {
                ...publication,
                digest: image("d"),
                confirmedUntil: Date.now() + 60_000,
              },
            }),
      }),
    );
    await f.service(async (request) => {
      const result = await operation(
        request,
        verb,
        verb === "apply"
          ? { languages, selector: { mode: "digest", value: candidate } }
          : {},
      );
      expect(result.status, result.log).toBe(
        verb === "refresh" ? "succeeded" : "failed",
      );
      expect(result.log).toContain(
        "lacks signed evidence for the required CVEs",
      );
    });
    expect(await f.state()).toMatchObject({
      current: {
        runtimeImageId: built,
        baseNativeDigests: [f.fixedBaseId, knownBase],
        securityUpdate: { cves: f.entry.cves },
      },
      securityRetry: { retryAt: expect.any(String) as string },
    });
    expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${built}
`);
  },
);

it.each(["overlay2", "containerd"] as const)(
  "rebuilds an installed fix on %s after GHCR removes its manifests",
  async (store) => {
    const f = await fixture(store);
    const { saved, proof } = await installOldFixedRuntime(f);
    await writeFile(join(f.root, "registry-metadata-removed"), "");
    await writeFile(
      join(f.root, "epoch-ms"),
      String(Date.parse(f.entry.expiresAt) + 1),
    );

    const result = f.restoreRuntime();
    expect(result.status, result.stderr).toBe(0);
    const restored = await f.state();
    expect(restored).toMatchObject({
      current: {
        baseDigest: digest,
        runtimeImageId: built,
        runtimeBuildProof: { ...proof, runtimeImageId: built },
        securityUpdate: { fixedDigest: digest, cves: f.entry.cves },
      },
    });
    await writeFile(
      f.statePath,
      JSON.stringify({
        ...restored,
        previous: {
          ...saved.current,
          runtimeRef: oldFixed,
          runtimeImageId: oldFixed,
          rendererRuntimeFingerprint: "f".repeat(64),
          runtimeBuildProof: proof,
          legacy: true,
        },
      }),
    );
    await f.service(async (request) => {
      const refused = await operation(request, "rollback");
      expect(refused.status).toBe("failed");
      expect(refused.error).toContain("Applicable signed advisory has expired");
      await writeFile(
        join(f.root, "epoch-ms"),
        String(Date.parse(f.entry.expiresAt) - 1),
      );
      const rollback = await operation(request, "rollback");
      expect(rollback.status, rollback.log).toBe("succeeded");
    });
    expect((await f.state()).current).toMatchObject({
      runtimeImageId: oldFixed,
      runtimeBuildProof: proof,
    });
    await expect(readFile(join(f.root, "registry.log"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);

it("checks a retained containerd native pair with Docker 1.48 without an archive or registry lookup", async () => {
  const f = await fixture("containerd");
  await installOldFixedRuntime(f);
  await writeFile(join(f.root, "native-image-inspect"), "");
  await writeFile(join(f.root, "registry-metadata-removed"), "");
  await rm(join(f.root, "base.tar"));
  const result = f.restoreRuntime();
  expect(result.status, result.stderr).toBe(0);
  expect((await f.state()).current.runtimeImageId).toBe(built);
  expect(
    (await readFile(join(f.root, "native-image-inspect.log"), "utf8"))
      .trim()
      .split("\n"),
  ).toEqual(expect.arrayContaining([digest]));
  await expect(readFile(join(f.root, "registry.log"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("rebuilds an active Base through its verified native alias after the local reference is pruned from GHCR", async () => {
  const f = await fixture();
  const { proof } = await installOldFixedRuntime(f);
  const saved = await f.state();
  const alias = image("a");
  const imagesPath = join(f.root, "images.json");
  const images = JSON.parse(await readFile(imagesPath, "utf8")) as {
    bases: { Id: string; RepoDigests: string[] }[];
  };
  const base = images.bases.find(({ Id }) => Id === knownBase);
  if (!base) throw new Error("Missing installed Base");
  base.RepoDigests = [`${project}@${alias}`];
  await writeFile(imagesPath, JSON.stringify(images));
  await writeFile(
    f.statePath,
    JSON.stringify({
      ...saved,
      current: {
        ...saved.current,
        baseRef: `${project}@${alias}`,
        baseDigest: alias,
        runtimeBuildProof: { ...proof, baseDigest: alias },
        securityUpdate: { ...saved.current.securityUpdate, fixedDigest: alias },
      },
    }),
  );
  await writeFile(join(f.root, "registry-metadata-removed"), "");
  await writeFile(
    join(f.root, "epoch-ms"),
    String(Date.parse(f.entry.expiresAt) + 1),
  );
  const restored = f.restoreRuntime();
  expect(restored.status, restored.stderr).toBe(0);
  expect((await f.state()).current).toMatchObject({
    runtimeImageId: built,
    baseDigest: alias,
    runtimeBuildProof: { ...proof, baseDigest: alias, runtimeImageId: built },
    securityUpdate: { cves: f.entry.cves },
  });
  await expect(readFile(join(f.root, "registry.log"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("defers a deployment rebuild until consumers start and deployment releases the mutation lock", async () => {
  const f = await fixture("containerd");
  await installOldFixedRuntime(f);
  const previous = await f.state();
  delete previous.current.baseNativeDigests;
  await writeFile(f.statePath, JSON.stringify(previous));
  await writeFile(join(f.root, "stall-base-export"), "");
  const pidFile = join(f.root, "stalled-save-pid");
  const unit = await readFile(
    "deploy/systemd/latex-renderer-image-manager.service",
    "utf8",
  );
  expect(unit).toContain("restore-managed-runtime.sh --cold --defer-rebuild");
  const refreshUnit = await readFile(
    "deploy/systemd/latex-renderer-image-refresh.service",
    "utf8",
  );
  expect(refreshUnit).toMatch(/^After=.*latex-renderer-worker\.service/m);
  const deployment = await acquireMutationLockForPath(
    join(f.root, "mutation.lock"),
  );
  try {
    f.env.LATEX_RENDERER_RESTORE_LOCK_HELD = "1";
    const startup = f.restoreRuntime("--cold", "--defer-rebuild");
    delete f.env.LATEX_RENDERER_RESTORE_LOCK_HELD;
    expect(startup.status, startup.stderr).toBe(0);
    await expect(readFile(pidFile)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(f.inventory, "runtime-image.txt"), "utf8")).toBe(
      `${oldFixed}\n`,
    );
    expect((await f.state()).pendingReconciliation).toBeDefined();
    await writeFile(
      join(f.root, "live-runtime"),
      `RENDERER_IMAGE=${oldFixed}\0`,
    );
    await f.service(async (request) => {
      const busy = await request("/v1/refresh", { scheduled: true });
      expect(busy.status).toBe(409);
      expect(await busy.json()).toMatchObject({
        error: { code: "MUTATION_LOCK_BUSY" },
      });
      await expect(readFile(pidFile)).rejects.toMatchObject({ code: "ENOENT" });
      await deployment.release();

      const failed = await operation(request, "refresh", { scheduled: true });
      expect(failed.status).toBe("failed");
      expect(failed.error).toContain(
        "native manifest and config could not be verified",
      );
      const pid = Number(await readFile(pidFile, "utf8"));
      const processStatus = await readFile(`/proc/${pid}/stat`, "utf8").catch(
        (error: unknown) => {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          return "";
        },
      );
      expect(processStatus).toMatch(/^(?:$|.*\) Z )/);
      expect(await readFile(join(f.root, "live-runtime"), "utf8")).toBe(
        `RENDERER_IMAGE=${oldFixed}\0`,
      );
      expect((await f.state()).current.runtimeImageId).toBe(oldFixed);
      expect((await f.state()).pendingReconciliation).toBeDefined();
      await expect(readFile(join(f.root, "builds"))).rejects.toMatchObject({
        code: "ENOENT",
      });

      await rm(join(f.root, "stall-base-export"));
      const retryAt = (await f.state()).securityRetry?.retryAt;
      if (!retryAt) throw new Error("Missing deferred reconciliation retry");
      await writeFile(join(f.root, "epoch-ms"), String(Date.parse(retryAt)));
      const retried = await operation(request, "refresh", { scheduled: true });
      expect(retried.status, retried.log).toBe("succeeded");
    });
  } finally {
    await deployment.release();
    const pid = Number(await readFile(pidFile, "utf8").catch(() => ""));
    if (pid > 0) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // The deadline can terminate the fixture process before cleanup.
      }
    }
  }
  expect((await f.state()).current.runtimeImageId).toBe(built);
  expect((await f.state()).pendingReconciliation).toBeUndefined();
});

it("continues an image pull after an interrupted connection", async () => {
  const f = await fixture();
  await writeFile(join(f.root, "interrupted-pulls"), "1");
  const prepared = f.run("--prepare-initial-runtime");
  expect(prepared.status, prepared.stderr).toBe(0);
  const pulls = (await readFile(join(f.root, "docker.log"), "utf8"))
    .split("\n")
    .filter((line) => line.startsWith('["pull"'));
  expect(pulls).toHaveLength(2);
  expect(pulls[1]).toBe(pulls[0]);
});

it("recovers an affected unpublished Runtime by its Base when latest cannot be pulled", async () => {
  const f = await fixture();
  const images = join(f.root, "images.json");
  const data = JSON.parse(await readFile(images, "utf8")) as {
    bases: unknown[];
  };
  data.bases.reverse();
  await writeFile(images, JSON.stringify(data));
  const original = f.run("--prepare-initial-runtime");
  expect(original.status, original.stderr).toBe(0);
  expect(original.stdout.trim()).toBe(rebuilt);
  await publishAvailableFix(
    f,
    false,
    new Date(Date.parse(f.entry.publishedAt) + 1000).toISOString(),
  );
  expect(f.restoreRuntime("--confirm-initial-image", rebuilt).status).toBe(79);
  await writeFile(join(f.root, "unavailable-latest"), "");
  const replacement = f.run("--prepare-initial-runtime", rebuilt);
  expect(replacement.status, replacement.stderr).toBe(0);
  expect(replacement.stdout.trim()).toBe(built);
  expect(await f.state()).toMatchObject({
    pendingInitialRuntime: {
      baseDigest: digest,
      runtimeImageId: built,
      initialReplacementSource: {
        digest: affectedDigest,
        securityUpdate: { cves: f.entry.cves },
      },
    },
  });
  // A crash here leaves the installation journal pointing at the first Runtime.
  expect(f.restoreRuntime("--confirm-initial-image", rebuilt).status).toBe(79);
  const retried = f.run("--prepare-initial-runtime", rebuilt);
  expect(retried.status, retried.stderr).toBe(0);
  expect(retried.stdout.trim()).toBe(built);
  expect(f.restoreRuntime("--confirm-initial-image", built).status).toBe(0);
});

it("keeps a prepared Runtime when the offered recovery loses an installed signed CVE", async () => {
  const f = await fixture();
  await publishAvailableFix(f);
  const path = join(f.root, "publication.json");
  const signed = JSON.parse(await readFile(path, "utf8")) as {
    commit: string;
    catalog: AdvisoryCatalog;
  };
  const [first] = signed.catalog.advisories;
  if (!first) throw new Error("Missing initial signed fix");
  first.affected = {
    snapshotRange: { from: "2026-10-01", through: "2026-10-31" },
  };
  await writeFile(path, JSON.stringify(signed));
  const prepared = f.run("--prepare-initial-runtime");
  expect(prepared.status, prepared.stderr).toBe(0);
  expect(prepared.stdout.trim()).toBe(built);
  expect(await f.state()).toMatchObject({
    pendingInitialRuntime: {
      runtimeImageId: built,
      securityUpdate: { cves: f.entry.cves },
    },
  });

  signed.catalog.publishedAt = new Date(
    Date.parse(signed.catalog.publishedAt) + 1000,
  ).toISOString();
  const imagesPath = join(f.root, "images.json");
  const images = JSON.parse(await readFile(imagesPath, "utf8")) as {
    bases: { RepoDigests: string[] }[];
    manifests: Record<string, string>;
  };
  const target = JSON.stringify({
    schemaVersion: 2,
    mediaType,
    config: { digest: oldBase },
  });
  const targetDigest = hash(target);
  const ordinary = images.bases.find(({ RepoDigests }) =>
    RepoDigests.includes(`${project}@${affectedDigest}`),
  );
  if (!ordinary) throw new Error("Missing recovery candidate");
  ordinary.RepoDigests = [`${project}@${targetDigest}`];
  images.manifests[targetDigest] = target;
  await writeFile(imagesPath, JSON.stringify(images));
  signed.catalog.advisories.push({
    ...f.entry,
    id: "LR-PREPARED-AFFECTED",
    cves: ["CVE-2026-67890"],
    publishedAt: signed.catalog.publishedAt,
    affected: { digests: [digest] },
    fixedDigest: targetDigest,
  });
  await writeFile(path, JSON.stringify({ ...signed, commit: "e".repeat(40) }));

  const denied = f.run("--prepare-initial-runtime", built);
  expect(denied.status).not.toBe(0);
  expect(denied.stderr).toContain(
    "Candidate lacks signed evidence for the required CVEs",
  );
  expect(await f.state()).toMatchObject({
    pendingInitialRuntime: { runtimeImageId: built },
  });
});

it("isolates privileged Docker clients and does not issue or credit proof for an ordinary build", async () => {
  const f = await fixture();
  await mkdir(f.workerConfig);
  await writeFile(
    join(f.workerConfig, "config.json"),
    JSON.stringify({
      cliPluginsExtraDirs: [join(f.workerConfig, "plugins")],
    }),
  );
  const prepared = f.run("--prepare-initial-runtime");
  expect(prepared.status, prepared.stderr).toBe(0);
  const clients = (
    await readFile(join(f.root, "privileged-docker.log"), "utf8")
  )
    .trim()
    .split("\n")
    .map(
      (line) =>
        JSON.parse(line) as {
          command: string;
          config: string;
          mode: number;
          uid: number;
          home: string;
          buildx: string;
          hasClientConfig: boolean;
        },
    );
  expect(clients.map(({ command }) => command)).toEqual(
    expect.arrayContaining(["build", "smoke", "inspect"]),
  );
  for (const client of clients) {
    expect(
      client.config.startsWith(join(f.stateRoot, "operations") + "/"),
    ).toBe(true);
    expect(client).toMatchObject({
      mode: 0o700,
      uid: process.getuid?.(),
      home: client.config,
      buildx: join(client.config, "buildx"),
      hasClientConfig: false,
    });
    await expect(
      readFile(join(client.config, "config.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  }
  expect(await readFile(join(f.root, "worker-pull-config"), "utf8")).toBe(
    `DOCKER_CONFIG=${f.workerConfig}\n`,
  );
  const stored = JSON.parse(await readFile(f.statePath, "utf8")) as {
    pendingInitialRuntime: { runtimeBuildProof?: RuntimeBuildProof };
  };
  expect(stored.pendingInitialRuntime).not.toHaveProperty("runtimeBuildProof");
  // Old releases used the same proof shape for ordinary and trusted builds.
  stored.pendingInitialRuntime.runtimeBuildProof = {
    runtimeImageId: built,
    baseImageId: knownBase,
    baseDigest: digest,
  };
  await writeFile(f.statePath, JSON.stringify(stored));
  await writeFile(
    f.envPath,
    serverSetupEnvironmentFile(
      "initial",
      "",
      initialServerSetupDefaults(built),
      1000,
    ),
  );
  await publishAvailableFix(
    f,
    false,
    new Date(Date.parse(f.entry.publishedAt) + 1000).toISOString(),
  );
  await f.service(async (request) => {
    const result = await operation(request, "refresh");
    expect(result.status, result.log).toBe("succeeded");
    const publicState = await conform(
      "GET /tex-environment/state",
      await request("/v1/state"),
      200,
    );
    expect(publicState).not.toHaveProperty("current.securityUpdate");
    expect(await readFile(join(f.root, "build-modes"), "utf8")).toBe(
      "default\n",
    );
  });
});

it("builds an ordinary Runtime with only root-managed Docker proxy settings", async () => {
  const f = await fixture();
  await mkdir(f.workerConfig);
  await writeFile(
    join(f.workerConfig, "config.json"),
    JSON.stringify({
      proxies: { default: { httpsProxy: "http://worker-proxy.example:3128" } },
      credsStore: "worker-helper",
    }),
  );
  const workerUid = process.getuid?.() || 1;
  const daemon = `unix:///run/user/${workerUid}/docker.sock`;
  const proxy = "http://operator:credential-fixture@tex-proxy.example:3128";
  const defaults = {
    httpProxy: "http://default-proxy.example:3128",
    noProxy: "localhost",
  };
  const configPath = join(f.root, "docker-build-proxies.json");
  const operatorConfig = JSON.stringify({
    proxies: {
      default: defaults,
      [daemon]: { httpsProxy: proxy, ignored: "unlisted" },
    },
    credsStore: "unused",
    auths: { "ghcr.io": { auth: "unused" } },
    cliPluginsExtraDirs: ["/unused"],
  });
  await writeFile(configPath, operatorConfig, { mode: 0o600 });
  await writeFile(join(f.root, "required-build-proxy"), proxy);
  for (const mode of [0o640, 0o604, 0o666]) {
    await chmod(configPath, mode);
    const untrusted = f.run("--prepare-initial-runtime");
    expect(untrusted.status).not.toBe(0);
    expect(untrusted.stderr).toContain(
      "Docker build proxy configuration must be private to root. Set permissions to 0600",
    );
    expect(untrusted.stderr).not.toContain("credential-fixture");
  }
  await expect(readFile(join(f.root, "builds"))).rejects.toMatchObject({
    code: "ENOENT",
  });

  await chmod(configPath, 0o600);
  const prepared = f.run("--prepare-initial-runtime");
  expect(prepared.status, prepared.stderr).toBe(0);
  expect(await readFile(configPath, "utf8")).toBe(operatorConfig);
  expect(prepared.stderr).not.toContain("proxy migration");
  const build = (await readFile(join(f.root, "privileged-docker.log"), "utf8"))
    .trim()
    .split("\n")
    .map(
      (line) =>
        JSON.parse(line) as {
          command: string;
          config: string;
          clientConfig: object;
          clientConfigMode: number;
        },
    )
    .find(({ command }) => command === "build");
  if (!build) throw new Error("Missing privileged Docker build");
  expect(build.clientConfigMode).toBe(0o600);
  expect(build.clientConfig).toEqual({
    proxies: { default: defaults, [daemon]: { httpsProxy: proxy } },
  });
  await expect(
    readFile(join(build.config, "config.json")),
  ).rejects.toMatchObject({ code: "ENOENT" });
  const pullConfigs = (
    await readFile(join(f.root, "worker-pull-config"), "utf8")
  )
    .trim()
    .split("\n");
  expect(new Set(pullConfigs)).toEqual(
    new Set([`DOCKER_CONFIG=${f.workerConfig}`]),
  );
});

it("migrates allowlisted worker Docker proxies before the first setup build", async () => {
  const f = await fixture();
  const daemon = `unix:///run/user/${process.getuid?.() || 1}/docker.sock`;
  const proxy = "http://tex-proxy.example:3128";
  const credential = "credential-fixture";
  const homeConfig = join(f.root, ".docker", "config.json");
  const managerConfig = join(f.workerConfig, "config.json");
  await mkdir(join(f.root, ".docker"));
  await mkdir(f.workerConfig);
  await writeFile(
    homeConfig,
    JSON.stringify({
      proxies: {
        default: {
          httpProxy: "http://legacy-proxy.example:3128",
          noProxy: "localhost, .example, 10.0.0.0/8, ::1, [::1]:443",
          allProxy: "socks5h://[::1]:1080",
        },
      },
    }),
  );
  const legacyConfig = JSON.stringify({
    auths: { "ghcr.io": { auth: credential } },
    credsStore: "worker-helper",
    credHelpers: { "ghcr.io": "worker-helper" },
    cliPluginsExtraDirs: ["/unused"],
    proxies: {
      default: {
        httpProxy: "proxy.example:3128",
        httpsProxy: `http://user:${credential}@proxy.example:3128`,
        ftpProxy: `http://proxy.example:3128/?token=${credential}`,
        extra: credential,
      },
      [daemon]: {
        httpsProxy: proxy,
        noProxy: ["localhost"],
        ftpProxy: "ftp://proxy.example:21",
        httpProxy: `http://user:${credential}@proxy.example:3128`,
      },
      "unix:///other.sock": { httpsProxy: "http://unrelated.example:3128" },
    },
  });
  await writeFile(managerConfig, legacyConfig);
  await writeFile(join(f.root, "required-build-proxy"), proxy);
  const result = f.run("--prepare-initial-runtime");
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe(built);
  expect(result.stderr).toContain(
    "httpsProxy (" + daemon + ", Image Manager Docker config)",
  );
  expect(result.stderr).toContain(
    "noProxy (default, worker home Docker config)",
  );
  expect(result.stderr).toContain("skipped invalid or credentialed httpProxy");
  expect(result.stderr).toContain("skipped invalid or credentialed noProxy");
  expect(result.stderr).not.toContain(credential);
  const configPath = join(f.root, "docker-build-proxies.json");
  expect((await stat(configPath)).mode & 0o777).toBe(0o600);
  const migrated = await readFile(configPath, "utf8");
  expect(JSON.parse(migrated)).toEqual({
    proxies: {
      default: {
        httpProxy: "http://legacy-proxy.example:3128",
        httpsProxy: proxy,
        noProxy: "localhost,.example,10.0.0.0/8,::1,[::1]:443",
        ftpProxy: "ftp://proxy.example:21",
        allProxy: "socks5h://[::1]:1080",
      },
    },
  });
  expect(await readFile(managerConfig, "utf8")).toBe(legacyConfig);
  await writeFile(
    managerConfig,
    JSON.stringify({
      proxies: { default: { httpsProxy: "https://new.example" } },
    }),
  );
  const repeated = f.run("--prepare-initial-runtime");
  expect(repeated.status, repeated.stderr).toBe(0);
  expect(repeated.stderr).not.toContain(
    "Initialized /etc/latex-renderer/docker-build-proxies.json",
  );
  expect(await readFile(configPath, "utf8")).toBe(migrated);
});

it("uses the manager's effective HTTPS proxy when the worker has a daemon-specific bypass list", async () => {
  const f = await fixture();
  const daemon = `unix:///run/user/${process.getuid?.() || 1}/docker.sock`;
  const proxy = "http://manager-proxy.example:3128";
  await mkdir(f.workerConfig);
  await writeFile(
    join(f.workerConfig, "config.json"),
    JSON.stringify({
      proxies: { default: { httpsProxy: proxy } },
    }),
  );
  await mkdir(join(f.root, ".docker"));
  await writeFile(
    join(f.root, ".docker", "config.json"),
    JSON.stringify({
      proxies: {
        default: { ftpProxy: "ftp://ignored.example:21" },
        [daemon]: { noProxy: "mirror.example" },
      },
    }),
  );
  await writeFile(join(f.root, "required-build-proxy"), proxy);
  const prepared = f.run("--prepare-initial-runtime");
  expect(prepared.status, prepared.stderr).toBe(0);
  expect(
    JSON.parse(
      await readFile(join(f.root, "docker-build-proxies.json"), "utf8"),
    ),
  ).toEqual({
    proxies: { default: { httpsProxy: proxy, noProxy: "mirror.example" } },
  });
});

it("preserves valid NO_PROXY entries around empty elements during migration", async () => {
  const f = await fixture();
  f.env.NO_PROXY = " localhost, ,mirror.example,";
  const prepared = f.run("--prepare-initial-runtime");
  expect(prepared.status, prepared.stderr).toBe(0);
  expect(
    JSON.parse(
      await readFile(join(f.root, "docker-build-proxies.json"), "utf8"),
    ),
  ).toEqual({ proxies: { default: { noProxy: "localhost,mirror.example" } } });
});

it("recovers Runtime builds during upgrade with the deployment proxy environment", async () => {
  const f = await fixture();
  await configureColdRuntime(f);
  const proxy = "http://upgrade-proxy.example:3128";
  await writeFile(
    f.envPath,
    `RENDERER_IMAGE=${seeded}\nhttps_proxy="${proxy}"\n`,
  );
  f.env.NO_PROXY = "localhost";
  f.env.ALL_PROXY = "http://proxy.example:65536";
  await writeFile(join(f.root, "required-build-proxy"), proxy);
  const restored = f.restoreRuntime("--cold");
  expect(restored.status, restored.stderr).toBe(0);
  expect(restored.stderr).toContain("httpsProxy (renderer.env)");
  expect(restored.stderr).toContain("noProxy (process environment)");
  expect(
    JSON.parse(
      await readFile(join(f.root, "docker-build-proxies.json"), "utf8"),
    ),
  ).toEqual({
    proxies: { default: { httpsProxy: proxy, noProxy: "localhost" } },
  });
  // A host upgrading without a verified checkpoint defers the build to refresh.
  expect((await f.state()).pendingReconciliation).toBeDefined();
  await f.service(async (request) => {
    const refreshed = await operation(request, "refresh");
    expect(refreshed.status, refreshed.log).toBe("succeeded");
  });
  expect(await readFile(join(f.root, "builds"), "utf8")).toBe(`${rebuilt}\n`);
});

async function builderHost() {
  const f = await fixture("containerd");
  await configureColdRuntime(f);
  await publishAvailableFix(f);
  await writeFile(f.envPath, "RENDERER_MANAGER_BUILDER=true\n", { flag: "a" });
  const bytes = JSON.stringify({ architecture: arch, os: "linux", id: built });
  const runtimeConfig = hash(bytes);
  const path = join(f.root, "images.json");
  const images = JSON.parse(await readFile(path, "utf8")) as Record<
    string,
    unknown
  >;
  await writeFile(path, JSON.stringify({ ...images, runtimeConfig }));
  const layout = join(f.root, "runtime");
  await mkdir(join(layout, "blobs/sha256"), { recursive: true });
  await writeFile(join(layout, "blobs/sha256", runtimeConfig.slice(7)), bytes);
  expect(
    spawnSync("tar", [
      "-C",
      layout,
      "-cf",
      join(f.root, "runtime.tar"),
      "blobs",
    ]).status,
  ).toBe(0);
  return f;
}

it("hands over only a manager build and checks the worker export again at boot", async () => {
  const f = await builderHost();
  await f.service(async (request) => {
    const refreshed = await operation(request, "refresh");
    expect(refreshed.status, refreshed.log).toBe("succeeded");
    expect(await readFile(join(f.root, "received.tar"))).toEqual(
      await readFile(join(f.root, "runtime.tar")),
    );
    expect((await f.state()).current).toMatchObject({
      runtimeBuildProof: { builder: "manager", runtimeImageId: built },
      securityUpdate: { fixedDigest: digest },
    });
    expect(await (await request("/v1/state")).json()).toMatchObject({
      runtimeBuilder: "manager",
      activeRuntimeBuilder: "manager",
    });
  });
  await writeFile(join(f.root, "false-inspect"), "");
  const result = f.run("--restore-runtime", "--cold", "--defer-rebuild");
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("verified Runtime config");
});

it.each(["fail-build", "wrong-layers", "fail-load", "false-inspect"])(
  "keeps the active Runtime and withholds evidence after %s",
  async (fault) => {
    const f = await builderHost();
    await writeFile(join(f.root, fault), "");
    await f.service(async (request) => {
      const refreshed = await operation(request, "refresh");
      expect(refreshed.status).toBe("failed");
      expect((await f.state()).current).not.toHaveProperty("securityUpdate");
      expect(await readFile(f.envPath, "utf8")).toContain(seeded);
      if (fault === "wrong-layers" || fault === "fail-build")
        await expect(
          readFile(join(f.root, "received.tar")),
        ).rejects.toMatchObject({ code: "ENOENT" });
    });
  },
);

it("builds a signed fix despite an identically labelled, unrecorded Runtime in Docker", async () => {
  const f = await fixture();
  await configureColdRuntime(f);
  await publishAvailableFix(f);
  await writeFile(join(f.root, "built-runtime"), built);
  await f.service(async (request) => {
    const refreshed = await operation(request, "refresh");
    expect(refreshed.status, refreshed.log).toBe("succeeded");
    expect(await readFile(join(f.root, "builds"), "utf8")).toBe(`${built}\n`);
    expect((await f.state()).current).toMatchObject({
      runtimeBuildProof: {
        version: 1,
        runtimeImageId: built,
        baseImageId: knownBase,
        baseDigest: digest,
      },
      securityUpdate: { fixedDigest: digest },
    });
  });
});

it.each(["cold", "cold override", "live"])(
  "publishes a standalone restore under the lock with %s activation",
  async (mode) => {
    const f = await fixture();
    await configureColdRuntime(f);
    const override = mode === "cold override";
    if (override) await f.publish(true);
    await f.service(async (request) => {
      expect((await operation(request, "refresh")).status).toBe(
        override ? "failed" : "succeeded",
      );
    });
    const result =
      mode === "live"
        ? f.restoreRuntime()
        : mode === "cold"
          ? f.restoreRuntime("--cold")
          : f.restoreRuntime("--cold", "--override-security-update");
    expect(result.status, result.stderr).toBe(0);
    expect(await readFile(join(f.inventory, "runtime-image.txt"), "utf8")).toBe(
      `${rebuilt}\n`,
    );
    const serviceLog = join(f.root, "service.log");
    if (override)
      expect(await f.lastOperation()).toMatchObject({
        securityOverride: { advisoryIds: [f.entry.id] },
      });
    if (mode === "live") {
      expect(await readFile(serviceLog, "utf8")).toContain(
        "restart latex-renderer-worker.service",
      );
      expect(await readFile(join(f.root, "live-runtime"), "utf8")).toBe(
        `RENDERER_IMAGE=${rebuilt}\0`,
      );
    } else
      await expect(readFile(serviceLog, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
  },
);

it("reports current checkpoint expiry over the API and preserves the last check", async () => {
  const f = await fixture();
  await configureColdRuntime(f);
  await f.service(async (request) => {
    expect((await operation(request, "refresh")).status).toBe("succeeded");
    const status = async () =>
      (
        (await request("/v1/state").then((r) => r.json())) as {
          updatePolicy: Record<string, unknown>;
        }
      ).updatePolicy;
    const previous = await status();
    expect(previous.securityAutoUpdateStatus).toBe("no-applicable-advisory");
    await writeFile(
      join(f.root, "epoch-ms"),
      String((await f.state()).securityCatalog?.confirmedUntil),
    );
    expect(await status()).toMatchObject({
      securityAutoUpdateStatus: "awaiting-trusted-evidence",
      lastSecurityCheckStatus: "no-applicable-advisory",
      securityCheckedAt: previous.securityCheckedAt,
    });
  });
});

it("keeps a large checkpoint recoverable by the compact watchdog", async () => {
  const f = await fixture();
  const publishedAt = new Date(Date.now() - 30_000).toISOString();
  const all = (index: number) =>
    `sha256:${index.toString(16).padStart(64, "0")}`;
  const entries = [0, 1].map((group) => ({
    ...f.entry,
    id: `LR-LARGE-${group}`,
    affected: {
      digests: Array.from({ length: 300 }, (_, index) =>
        all(1000 + 300 * group + index),
      ),
    },
  }));
  const platformDigests = Object.fromEntries(
    entries
      .flatMap((entry) => entry.affected.digests)
      .map((index, i) => [
        index,
        Array.from({ length: 4 }, (_, j) => all(2000 + i * 4 + j)),
      ]),
  );
  await writeFile(
    join(f.root, "publication.json"),
    JSON.stringify({
      commit: "e".repeat(40),
      catalog: {
        version: 2,
        sourceCommit: "c".repeat(40),
        publishedAt,
        advisories: entries,
        platformDigests,
      },
    }),
  );
  const env = serverSetupEnvironmentFile(
    "initial",
    "",
    initialServerSetupDefaults(image("0")),
    1000,
  );
  await writeFile(f.envPath, env);
  await f.service(async (request) => {
    const result = await operation(request, "reconcile");
    expect(result.status, result.log).toBe("succeeded");
  });
  const captured = await readFile(join(f.root, "observed-journal"), "utf8");
  expect(captured).not.toContain("platformDigests");
  const journal = join(f.stateRoot, "activation-journal.json");
  await writeFile(journal, captured, { mode: 0o640 });
  expect(await imageManagerNeedsRecovery(f.stateRoot)).toBe(true);
  const oversized = "x".repeat(8 * 1024 * 1024);
  expect(() => serializeManagerRecord({ oversized })).toThrow("size limit");
  await writeFile(journal, oversized + "x");
  await expect(imageManagerNeedsRecovery(f.stateRoot)).rejects.toThrow(
    "Unsafe Manager operation state",
  );
});

it("activates and recovers a rebuild when the Runtime records share a large signed fix", async () => {
  const f = await fixture();
  await publishAvailableFix(f, true);
  const publication = join(f.root, "publication.json");
  const signed = JSON.parse(await readFile(publication, "utf8")) as {
    catalog: AdvisoryCatalog;
  };
  const firstAdvisory = signed.catalog.advisories[0];
  if (!firstAdvisory) throw new Error("Missing signed fixture advisory");
  signed.catalog.advisories = Array.from({ length: 170 }, (_, group) => ({
    ...firstAdvisory,
    id: `LR-CVE-GROUP-${group}`,
    cves: Array.from(
      { length: 100 },
      (_, i) => `CVE-2026-${1_000_000 + group * 100 + i}`,
    ),
  }));
  await writeFile(publication, JSON.stringify(signed));
  const env = serverSetupEnvironmentFile(
    "initial",
    "",
    initialServerSetupDefaults(image("0")),
    1000,
  );
  await writeFile(f.envPath, env);
  await f.service(async (request) => {
    const first = await operation(request, "reconcile");
    expect(first.status, first.log).toBe("succeeded");
  });
  type FixedState = {
    current: Record<string, unknown>;
    previous?: Record<string, unknown>;
    securityCatalog: unknown;
  };
  const state = JSON.parse(await readFile(f.statePath, "utf8")) as FixedState;
  const oldEnv = env.replace(image("0"), oldFixed);
  const oldFingerprint = "f".repeat(64);
  state.previous = state.current;
  state.current = {
    ...state.current,
    runtimeImageId: oldFixed,
    runtimeRef: oldFixed,
    rendererRuntimeFingerprint: oldFingerprint,
    runtimeBuildProof: undefined,
  };
  await writeFile(f.statePath, JSON.stringify(state));
  await writeFile(f.envPath, oldEnv);
  const rebuiltRuntime = f.restoreRuntime();
  expect(rebuiltRuntime.status, rebuiltRuntime.stderr).toBe(0);
  const captured = await readFile(join(f.root, "observed-journal"), "utf8");
  const record = JSON.parse(captured) as {
    operationId: string;
    securityUpdates: { cves: string[] }[];
    previousState: { current: { securityUpdateRef: number } };
    nextState: { current: { securityUpdateRef: number } };
  };
  expect(record.securityUpdates).toHaveLength(1);
  expect(record.securityUpdates[0]?.cves).toHaveLength(17_000);
  expect(record.previousState.current.securityUpdateRef).toBe(0);
  expect(record.nextState.current.securityUpdateRef).toBe(0);
  expect(Buffer.byteLength(captured)).toBeLessThan(1024 * 1024);
  expect(
    Buffer.byteLength(JSON.stringify(record.securityUpdates[0])) * 4,
  ).toBeGreaterThan(1024 * 1024);

  // Replay an interruption after the env write with the old state still on disk.
  const journal = join(f.stateRoot, "activation-journal.json");
  await writeFile(journal, captured, { mode: 0o640 });
  await writeFile(
    f.statePath,
    JSON.stringify({ ...state, lastOperationId: record.operationId }),
  );
  expect(await imageManagerNeedsRecovery(f.stateRoot)).toBe(true);
  const recovered = f.restoreRuntime();
  expect(recovered.status, recovered.stderr).toBe(0);
  expect(await readFile(f.envPath, "utf8")).toBe(oldEnv);
  const restored = JSON.parse(
    await readFile(f.statePath, "utf8"),
  ) as FixedState;
  expect(restored.current.securityUpdate).toEqual(record.securityUpdates[0]);
  expect(restored.previous?.securityUpdate).toEqual(record.securityUpdates[0]);
  expect(restored.securityCatalog).toEqual(state.securityCatalog);
});

it("keeps the working Runtime and retry when a signed fix build returns unrelated layers", async () => {
  const f = await fixture();
  await configureColdRuntime(f);
  await publishAvailableFix(f);
  await writeFile(join(f.root, "wrong-layers"), "");
  await f.service(async (request) => {
    const refreshed = await operation(request, "refresh");
    expect(refreshed.status).toBe("failed");
    expect(refreshed.error).toContain(
      "Built Runtime layers do not extend the selected Base",
    );
    expect(refreshed.log).toContain("Next scheduled security retry");
    expect(await readFile(f.envPath, "utf8")).toContain(seeded);
    expect((await f.state()).current).not.toHaveProperty("securityUpdate");
  });
});

it.each(["prepare", "latest-fix", "recover", "refresh"] as const)(
  "tries the next signed fix when Runtime validation fails during %s",
  async (path) => {
    const f = await fixture();
    if (path === "recover") {
      const original = await readFile(join(f.root, "images.json"), "utf8");
      await publishAvailableFix(f, true);
      await f.publish();
      expect(f.run("--prepare-initial-runtime").stdout.trim()).toBe(rebuilt);
      await writeFile(join(f.root, "images.json"), original);
    }
    if (path === "refresh") await configureColdRuntime(f);
    const publishedAt =
      path === "recover"
        ? new Date(Date.parse(f.entry.publishedAt) + 1000).toISOString()
        : f.entry.publishedAt;
    await publishAvailableFix(f, path !== "latest-fix", publishedAt);
    const imagesPath = join(f.root, "images.json");
    const images = JSON.parse(await readFile(imagesPath, "utf8")) as {
      bases: { Id: string; RepoDigests: string[] }[];
      manifests: Record<string, string>;
    };
    const alternate = JSON.stringify({
      schemaVersion: 2,
      mediaType,
      config: { digest: knownBase },
    });
    const alternateDigest = hash(alternate);
    const fixed = images.bases.find(({ Id }) => Id === knownBase);
    if (!fixed) throw new Error("Missing fixed Base");
    fixed.RepoDigests.push(`${project}@${alternateDigest}`);
    images.manifests[alternateDigest] = alternate;
    await writeFile(imagesPath, JSON.stringify(images));
    const publication = join(f.root, "publication.json");
    const signed = JSON.parse(await readFile(publication, "utf8")) as {
      catalog: AdvisoryCatalog;
    };
    signed.catalog.advisories.push({
      ...f.entry,
      id: "LR-ALTERNATE-FIX",
      fixedDigest: alternateDigest,
    });
    signed.catalog.platformDigests = {
      ...signed.catalog.platformDigests,
      [alternateDigest]: [knownBase],
    };
    await writeFile(publication, JSON.stringify(signed));
    const [first, second] =
      path === "latest-fix"
        ? [digest, alternateDigest]
        : [digest, alternateDigest].sort();
    await writeFile(
      join(f.root, "fail-validation-base"),
      `${project}@${first}`,
    );
    if (path === "refresh") {
      await f.service(async (request) => {
        const refresh = await operation(request, "refresh");
        expect(refresh.status, refresh.log).toBe("succeeded");
        expect(refresh.log).toContain(
          `Signed fix ${first} could not be prepared`,
        );
      });
      expect((await f.state()).current).toMatchObject({
        baseDigest: second,
        runtimeImageId: built,
      });
    } else {
      const result = f.run(
        "--prepare-initial-runtime",
        ...(path === "recover" ? [rebuilt] : []),
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.trim()).toBe(built);
      expect(await f.state()).toMatchObject({
        pendingInitialRuntime: { baseDigest: second, runtimeImageId: built },
      });
    }
    expect(await readFile(join(f.root, "built-from"), "utf8")).toBe(
      `${project}@${second}`,
    );
  },
);

it("skips the first signed fix when publication would require its expired CVE coverage", async () => {
  const f = await fixture();
  const sourceManifest = JSON.stringify({
    schemaVersion: 2,
    mediaType,
    config: { digest: oldBase },
  });
  const sourceDigest = hash(sourceManifest);
  const alternateBase = image("c");
  const alternateManifest = JSON.stringify({
    schemaVersion: 2,
    mediaType,
    config: { digest: alternateBase },
  });
  const alternateDigest = hash(alternateManifest);
  const alternateRuntime = image("d");
  const candidates = [
    { digest, baseId: knownBase, runtimeId: built },
    {
      digest: alternateDigest,
      baseId: alternateBase,
      runtimeId: alternateRuntime,
    },
  ].sort((a, b) => a.digest.localeCompare(b.digest));
  const [first, second] = candidates;
  if (!first || !second) throw new Error("Missing signed fix candidates");
  const imagesPath = join(f.root, "images.json");
  const images = JSON.parse(await readFile(imagesPath, "utf8")) as {
    bases: { Id: string; RepoDigests: string[] }[];
    manifests: Record<string, string>;
    runtimes: unknown[];
  };
  images.bases = [
    f.base(oldBase, sourceDigest),
    f.base(knownBase, digest),
    f.base(alternateBase, alternateDigest),
  ];
  images.runtimes.push(
    f.runtime(alternateRuntime, alternateBase, f.fingerprint),
  );
  Object.assign(images.manifests, {
    [sourceDigest]: sourceManifest,
    [alternateDigest]: alternateManifest,
  });
  await writeFile(imagesPath, JSON.stringify(images));

  const expiredAlias = hash("previous manifest for the first Base");
  const published = Date.parse(f.entry.publishedAt);
  await writeFile(
    join(f.root, "publication.json"),
    JSON.stringify({
      commit: "b".repeat(40),
      catalog: {
        version: 2,
        sourceCommit: "c".repeat(40),
        publishedAt: f.entry.publishedAt,
        advisories: [
          {
            ...f.entry,
            affected: { digests: [sourceDigest] },
            fixedDigest: digest,
          },
          {
            ...f.entry,
            id: "LR-ALTERNATE-FIX",
            affected: { digests: [sourceDigest] },
            fixedDigest: alternateDigest,
          },
          {
            ...f.entry,
            id: "LR-HISTORICAL-FIX",
            cves: ["CVE-2026-56789"],
            affected: {
              snapshotRange: { from: "2026-10-01", through: "2026-10-31" },
            },
            fixedDigest: expiredAlias,
            publishedAt: new Date(published - 60_000).toISOString(),
            expiresAt: new Date(published - 30_000).toISOString(),
          },
        ],
        platformDigests: {
          [sourceDigest]: [oldBase],
          [digest]: nativeManifests.flatMap(({ config, descriptor }) => [
            config,
            descriptor.digest,
          ]),
          [alternateDigest]: [alternateBase],
          [expiredAlias]: [first.baseId],
        },
      },
    }),
  );
  const prepared = f.run("--prepare-initial-runtime");
  expect(prepared.status, prepared.stderr).toBe(0);
  expect(prepared.stdout.trim()).toBe(second.runtimeId);
  expect(await readFile(join(f.root, "builds"), "utf8")).toBe(
    `${second.runtimeId}\n`,
  );
  expect(await f.state()).toMatchObject({
    pendingInitialRuntime: {
      baseDigest: second.digest,
      initialReplacementSource: {
        digest: sourceDigest,
        securityUpdate: { cves: f.entry.cves },
      },
    },
  });
  const confirmed = f.restoreRuntime(
    "--confirm-initial-image",
    second.runtimeId,
  );
  expect(confirmed.status, confirmed.stderr).toBe(0);
});

async function pruneBaseIndex(f: Awaited<ReturnType<typeof fixture>>) {
  const path = join(f.root, "images.json");
  const images = JSON.parse(await readFile(path, "utf8")) as {
    bases: { Id: string; RepoDigests: string[] }[];
    manifests: Record<string, string>;
  };
  const base = images.bases.find(({ Id }) => Id === f.fixedBaseId);
  if (!base) throw new Error("Missing Base");
  base.RepoDigests = [];
  images.manifests = Object.fromEntries(
    Object.entries(images.manifests).filter(([id]) => id !== digest),
  );
  const bytes = JSON.stringify({
    schemaVersion: 2,
    mediaType,
    config: { digest: oldBase },
  });
  const replacement = hash(bytes);
  const old = images.bases.find(({ Id }) => Id === oldBase);
  if (!old) throw new Error("Missing replacement Base");
  old.RepoDigests.push(`${project}@${replacement}`);
  images.manifests[replacement] = bytes;
  await writeFile(path, JSON.stringify(images));
  return replacement;
}

it.each([
  { store: "containerd", binding: "native manifest" },
  { store: "overlay2", binding: "native manifest" },
  { store: "overlay2", binding: "pruned index" },
] as const)(
  "refreshes an affected Runtime with a dangling $store Base and a signed $binding binding",
  async ({ store, binding }) => {
    const f = await fixture(store);
    const replacement = await pruneBaseIndex(f);
    await writeFile(f.envPath, `RENDERER_IMAGE=${built}\n`);
    await writeFile(
      f.statePath,
      JSON.stringify({
        desired: {
          selector,
          normalAutoUpdateMode: "manual",
          securityAutoUpdateEnabled: true,
          languages,
        },
        current: { ...current, baseImageId: f.fixedBaseId },
      }),
    );
    const unrelated = image("a");
    const affectedBase =
      binding === "pruned index" ? digest : (nativeDigest ?? "");
    const affectedBinding =
      binding === "pruned index"
        ? nativeManifests
            .flatMap(({ config, descriptor }) => [config, descriptor.digest])
            .sort()
        : [knownBase];
    await writeFile(
      join(f.root, "publication.json"),
      JSON.stringify({
        commit: "b".repeat(40),
        catalog: {
          version: 2,
          sourceCommit: "c".repeat(40),
          publishedAt: f.entry.publishedAt,
          advisories: [
            {
              ...f.entry,
              affected: { digests: [affectedBase] },
              fixedDigest: replacement,
            },
            {
              ...f.entry,
              id: "LR-UNRELATED",
              affected: { digests: [unrelated] },
              fixedDigest: undefined,
            },
          ],
          platformDigests: {
            [affectedBase]: affectedBinding,
            [unrelated]: [image("e")],
            [replacement]: [oldBase],
          },
        },
      }),
    );
    await f.service(async (request) => {
      const refresh = await operation(request, "refresh");
      expect(refresh.status, refresh.log).toBe("succeeded");
      expect(refresh.log).toContain("security-update-applied");
    });
    expect(await f.state()).toMatchObject({
      current: {
        runtimeImageId: rebuilt,
        baseDigest: replacement,
        securityUpdate: { cves: f.entry.cves },
      },
      previous: {
        baseDigest: digest,
        baseNativeDigests: [nativeDigest, knownBase],
      },
    });
    if (binding === "pruned index") {
      const lookups = await readFile(join(f.root, "registry.log"), "utf8");
      expect(lookups).toContain(`/manifests/${digest}\n`);
      expect(lookups).toContain(`/manifests/${nativeDigest}\n`);
    }
  },
);

it.each(["apply", "rollback", "reconcile"] as const)(
  "uses a dangling saved Base by ID during %s",
  async (path) => {
    const f = await fixture("containerd");
    await installOldFixedRuntime(f);
    await pruneBaseIndex(f);
    const saved = await f.state();
    const dangling = { ...saved.current, baseNativeDigests: undefined };
    await writeFile(
      f.statePath,
      JSON.stringify({
        ...saved,
        current: dangling,
        ...(path === "rollback" ? { previous: dangling } : {}),
      }),
    );
    if (path === "reconcile") {
      const result = f.restoreRuntime();
      expect(result.status, result.stderr).toBe(0);
    } else {
      await f.service(async (request) => {
        const activated = await operation(
          request,
          path,
          path === "apply" ? { selector, languages } : {},
        );
        expect(activated.status, activated.log).toBe("succeeded");
      });
    }
    expect((await f.state()).current).toMatchObject({
      baseDigest: digest,
      baseNativeDigests: [nativeDigest, knownBase],
      runtimeImageId: built,
      securityUpdate: { cves: f.entry.cves },
    });
    expect(await readFile(join(f.root, "built-from"), "utf8")).toBe(digest);
  },
);

it.each(["confirm", "recover"] as const)(
  "resolves the original dangling index from local export before first-install %s",
  async (path) => {
    const f = await fixture("containerd");
    expect(f.run("--prepare-initial-runtime").stdout.trim()).toBe(built);
    const replacement = await pruneBaseIndex(f);
    await rm(join(f.root, "base.tar"));
    const publishedAt = new Date(
      Date.parse(f.entry.publishedAt) + 1000,
    ).toISOString();
    const fix = {
      ...f.entry,
      publishedAt,
      fixedDigest: replacement,
      affected: {
        snapshotRange: { from: "2026-11-01", through: "2026-11-30" },
      },
    };
    const publication = join(f.root, "publication.json");
    const catalog = {
      version: 2,
      sourceCommit: "c".repeat(40),
      publishedAt,
      advisories: [fix],
      platformDigests: { [replacement]: [oldBase] },
    };
    await writeFile(
      publication,
      JSON.stringify({ commit: "b".repeat(40), catalog }),
    );
    const prepared = f.run("--prepare-initial-runtime", built);
    expect(prepared.status, prepared.stderr).toBe(0);
    expect(prepared.stdout.trim()).toBe(rebuilt);
    const unrelated = image("e");
    const newer = new Date(Date.parse(publishedAt) + 1000).toISOString();
    await writeFile(
      publication,
      JSON.stringify({
        commit: "d".repeat(40),
        catalog: {
          ...catalog,
          publishedAt: newer,
          advisories: [
            fix,
            {
              id: "LR-UNRELATED",
              cves: ["CVE-2026-23456"],
              publishedAt: newer,
              expiresAt: f.entry.expiresAt,
              affected: { digests: [unrelated] },
            },
          ],
          platformDigests: {
            ...catalog.platformDigests,
            [unrelated]: [image("a")],
          },
        },
      }),
    );
    const retry = () =>
      path === "confirm"
        ? f.restoreRuntime("--confirm-initial-image", rebuilt)
        : f.run("--prepare-initial-runtime", rebuilt);
    const unresolved = retry();
    expect(unresolved.status).not.toBe(0);
    expect(unresolved.stderr).toContain(
      "signed CVE requirements for the source Base",
    );
    await f.exportBase();
    const result = retry();
    expect(result.status, result.stderr).toBe(0);
    expect(await f.state()).toMatchObject({
      pendingInitialRuntime: {
        runtimeImageId: rebuilt,
        initialReplacementSource: {
          imageId: digest,
          digest,
          nativeDigests: [nativeDigest, knownBase],
          securityUpdate: { cves: f.entry.cves },
        },
      },
    });
  },
);

describe("scheduled starts under host load", () => {
  const loaded = "some avg10=95.00\nfull avg10=90.00 avg60=90.00\n";
  type Records = Partial<
    Record<
      "tex_update" | "image_cleanup",
      { state: string; since: string; until: string; reasons: string[] }
    >
  >;

  async function loadedFixture() {
    const f = await fixture();
    f.env.HOST_READINGS_DIRECTORY = f.root;
    const load = join(f.root, "io");
    await writeFile(load, loaded);
    await writeFile(f.envPath, `RENDERER_IMAGE=${rebuilt}\n`);
    const saved = {
      ...current,
      runtimeRef: rebuilt,
      runtimeImageId: rebuilt,
      baseImageId: oldBase,
      baseDigest: affectedDigest,
      baseRef: `${project}@${affectedDigest}`,
    };
    const writeState = (value: object = {}) =>
      writeFile(
        f.statePath,
        JSON.stringify({
          current: saved,
          desired: {
            selector,
            normalAutoUpdateMode: "daily",
            securityAutoUpdateEnabled: true,
            languages,
          },
          ...value,
        }),
      );
    await writeState();
    const imagesPath = join(f.root, "images.json");
    const images = JSON.parse(await readFile(imagesPath, "utf8")) as {
      manifests: Record<string, string>;
    };
    images.manifests.latest = indexBytes;
    await writeFile(imagesPath, JSON.stringify(images));
    return {
      ...f,
      load,
      writeState,
      records: async () =>
        JSON.parse(
          await readFile(
            join(f.stateRoot, "management-work.json"),
            "utf8",
          ).catch(() => "{}"),
        ) as Records,
      pulls: async () =>
        (await readFile(join(f.root, "docker.log"), "utf8").catch(() => ""))
          .split("\n")
          .filter((line) => line.startsWith('["pull"')).length,
    };
  }

  it("postpones a normal update without holding the lock and starts it at the limit", async () => {
    const f = await loadedFixture();
    let since = "";
    await f.service(async (request) => {
      const waiting = await operation(request, "refresh", { scheduled: true });
      expect(waiting.status, waiting.log).toBe("succeeded");
      expect(waiting.log).toContain(
        "waits for the next scheduled check (io_pressure)",
      );
      expect(await f.pulls()).toBe(0);
      const record = (await f.records()).tex_update;
      expect(record).toMatchObject({
        state: "waiting",
        reasons: ["io_pressure"],
      });
      since = record?.since ?? "";
      const lock = await acquireMutationLockForPath(
        join(f.root, "mutation.lock"),
      );
      await lock.release();
    });
    // The wait continues after the manager stopped.
    await writeFile(
      join(f.root, "epoch-ms"),
      String(Date.parse(since) + 23 * 3_600_000),
    );
    await f.service(async (request) => {
      await operation(request, "refresh", { scheduled: true });
      expect(await f.pulls()).toBe(0);
      expect((await f.records()).tex_update?.since).toBe(since);
      await writeFile(
        join(f.root, "epoch-ms"),
        String(Date.parse(since) + 24 * 3_600_000),
      );
      const started = await operation(request, "refresh", { scheduled: true });
      expect(started.status, started.log).toBe("succeeded");
      expect(started.log).toContain(
        "starts after the longest wait (io_pressure)",
      );
    });
    expect(await f.pulls()).toBe(1);
    expect(await f.records()).toEqual({});
    expect((await f.state()).current.runtimeImageId).toBe(built);
  });

  it.each(["recovery", "manual"])(
    "starts a normal update after %s",
    async (start) => {
      const f = await loadedFixture();
      await f.service(async (request) => {
        await operation(request, "refresh", { scheduled: true });
        expect(await f.pulls()).toBe(0);
        if (start === "recovery") await rm(f.load);
        const result = await operation(request, "refresh", {
          scheduled: start === "recovery",
        });
        expect(result.status, result.log).toBe("succeeded");
      });
      expect((await f.state()).current.runtimeImageId).toBe(built);
      expect(await f.records()).toEqual({});
    },
  );

  it("reports a normal update that lacks storage at the limit", async () => {
    const f = await loadedFixture();
    await rm(f.load);
    await mkdir(join(f.root, ".local/share/docker"), { recursive: true });
    await writeFile(
      f.envPath,
      `RENDERER_IMAGE=${rebuilt}\nMIN_FREE_STORAGE_BYTES=${Number.MAX_SAFE_INTEGER}\n`,
    );
    await f.service(async (request) => {
      const waiting = await operation(request, "refresh", { scheduled: true });
      expect(waiting.log).toContain("(storage_low)");
      const since = (await f.records()).tex_update?.since ?? "";
      await writeFile(
        join(f.root, "epoch-ms"),
        String(Date.parse(since) + 24 * 3_600_000),
      );
      const failed = await operation(request, "refresh", { scheduled: true });
      expect(failed).toMatchObject({
        status: "failed",
        error: expect.stringContaining("free storage stayed below") as string,
      });
    });
    expect(await f.pulls()).toBe(0);
  });

  it("starts a security update at once", async () => {
    const f = await loadedFixture();
    await publishAvailableFix(f);
    await f.service(async (request) => {
      const result = await operation(request, "refresh", { scheduled: true });
      expect(result.status, result.log).toBe("succeeded");
      expect(result.log).toContain("security-update-applied");
    });
    expect((await f.state()).current.runtimeImageId).toBe(built);
  });

  it("starts the automatic image cleanup when the load ends", async () => {
    const f = await loadedFixture();
    const lastCleanupAt = new Date(Date.now() - 2 * 3_600_000).toISOString();
    await f.writeState({ lastCleanupAt });
    f.env.IMAGE_CLEANUP_INTERVAL_HOURS = "1";
    f.env.IMAGE_MANAGER_TEST_FAST_PROBE = "1";
    await f.service(async () => {
      await vi.waitFor(
        async () => {
          expect((await f.records()).image_cleanup).toMatchObject({
            state: "waiting",
            reasons: ["io_pressure"],
            since: new Date(
              Date.parse(lastCleanupAt) + 3_600_000,
            ).toISOString(),
          });
        },
        { timeout: 10_000 },
      );
      expect((await f.state()).lastOperationId).toBeNull();
      await rm(f.load);
      await vi.waitFor(
        async () => {
          expect(await f.lastOperation()).toMatchObject({ type: "cleanup" });
        },
        { timeout: 10_000 },
      );
    });
    expect(await f.records()).toEqual({});
  });
});
