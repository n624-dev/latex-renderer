import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it as baseIt } from "vitest";
import { rendererRuntimeFingerprint, runtimeIdentity } from "../deploy/scripts/runtime-image-identity.mjs";
import { serverSetupEnvironmentFile } from "../deploy/scripts/server-setup-initial-host.mjs";
import { initialServerSetupDefaults } from "../packages/server-setup-core/src/index.mjs";

const it = baseIt.skipIf(process.platform !== "linux");
const repo = resolve(".");
const manager = join(repo, "deploy/scripts/image-manager.mjs");
const preload = new URL("./fixtures/image-manager-host.mjs", import.meta.url).href;
const restore = await readFile(join(repo, "deploy/scripts/restore-managed-runtime.sh"), "utf8");
const token = "image-manager-test-token-".repeat(2);
const image = (digit: string) => `sha256:${digit.repeat(64)}`;
const built = image("1"), seeded = image("2"), legacy = image("3"), rebuilt = image("8");
const knownBase = image("4"), oldBase = image("5");
const digest = image("6"), affectedDigest = image("7");
const repository = "https://archive.example/tlnet-archive/2026/11/30/tlnet";
const project = "ghcr.io/n624-dev/latex-renderer-texlive";
const languages = ["collection-langenglish", "collection-langjapanese"];
const selector = { mode: "latest", value: null };
const current = {
  runtimeRef: built, runtimeImageId: built, baseImageId: knownBase, baseDigest: digest,
  baseRef: `${project}@${digest}`, snapshotDate: "2026-11-30", legacy: false,
  languages, selector,
};
const stateFiles: string[] = [];
afterEach(async () => {
  for (const directory of stateFiles.splice(0)) await rm(directory, { force: true, recursive: true });
});

type Operation = {
  id: string;
  status: string;
  error?: string;
  log?: string;
};

type ManagerRequest = (path: string, body?: object) => Promise<Response>;

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "manager-entrypoints-"));
  stateFiles.push(root);
  const stateRoot = join(root, "manager");
  const envPath = join(root, "renderer.env");
  const statePath = join(stateRoot, "state.json");
  const inventory = join(root, "environment");
  const tmp = join(root, "tmp");
  for (const directory of [stateRoot, tmp]) await mkdir(directory);
  const fingerprint = await rendererRuntimeFingerprint(join(repo, "renderer"));
  const pastFingerprint = "f".repeat(64);
  const runtime = (id: string, baseId: string, rendererFingerprint: string) => ({
    Id: id,
    Config: { Labels: {
      "jp.n624.latex-renderer.runtime-kind": "managed-local-v1",
      "jp.n624.latex-renderer.base-image-id": baseId,
      "jp.n624.latex-renderer.texlive.repository": repository,
      "jp.n624.latex-renderer.renderer-runtime-fingerprint": rendererFingerprint,
      "jp.n624.latex-renderer.runtime-identity": runtimeIdentity({
        baseImageId: baseId, rendererFingerprint, languages, snapshotDate: "2026-11-30",
      }).digest,
      "jp.n624.latex-renderer.languages": languages.join(","),
    } },
  });
  const base = (Id: string, digest: string) => ({
    Id, RepoDigests: [`${project}@${digest}`],
    Config: { Labels: {
      "org.opencontainers.image.title": "latex-renderer-texlive",
      "jp.n624.latex-renderer.base-kind": "texlive-only-v1",
      "jp.n624.latex-renderer.texlive.profile-kind": "language-neutral-maximal",
      "jp.n624.latex-renderer.texlive.repository": repository,
    } },
  });
  await writeFile(join(root, "images.json"), JSON.stringify({
    bases: [base(knownBase, digest), base(oldBase, affectedDigest)], languages,
    runtimes: [
      runtime(built, knownBase, fingerprint),
      runtime(seeded, oldBase, pastFingerprint),
      runtime(rebuilt, oldBase, fingerprint),
      { Id: legacy, Config: { Labels: { "jp.n624.latex-renderer.texlive.repository": repository } } },
    ],
  }));
  const publishedAt = new Date(Date.now() - 30_000).toISOString();
  const entry = {
    id: "LR-SEEDED", cves: ["CVE-2026-12345"], fixedDigest: image("9"),
    affected: { digests: [affectedDigest] }, publishedAt,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
  const publish = (affected = false, unavailable = false) => writeFile(join(root, "publication.json"), JSON.stringify({
    commit: (affected ? "b" : "a").repeat(40), unavailable,
    catalog: {
      version: 2, sourceCommit: "c".repeat(40), publishedAt,
      advisories: affected ? [entry] : [],
      ...(affected ? { platformDigests: { [affectedDigest]: [oldBase], [image("9")]: [image("a")] } } : {}),
    },
  }));
  await publish();
  const tokenPath = join(root, "token");
  await writeFile(tokenPath, token);
  const env = {
    ...process.env,
    IMAGE_MANAGER_TEST_HOST: root,
    NODE_OPTIONS: `--import=${preload}`,
    TMPDIR: tmp,
    IMAGE_MANAGER_TOKEN_FILE: tokenPath,
    IMAGE_MANAGER_STATE_ROOT: stateRoot,
    IMAGE_MANAGER_REPO_ROOT: repo,
    RENDERER_ENV_FILE: envPath,
    RENDERER_ENVIRONMENT_ROOT: inventory,
    IMAGE_CLEANUP_INTERVAL_HOURS: "0",
  };
  const run = (...args: string[]) => spawnSync(process.execPath, [manager, ...args], {
    env, encoding: "utf8", timeout: 15_000,
  });
  const worker = join(root, "runuser");
  await writeFile(worker, `#!/bin/sh
case "$*" in
  *"image inspect"*) exit 0 ;;
  *"tlmgr info"*) printf 'amsmath\\ntikz\\n' ;;
  *"fc-list"*) printf 'Noto Serif\\n' ;;
  *) exit 1 ;;
esac
`);
  await chmod(worker, 0o700);
  const restorePath = join(root, "restore-managed-runtime.sh");
  await writeFile(restorePath, restore
    .replace("set -eu", `set -eu
id() { if [ "$#" = 1 ]; then echo 0; else echo 1000; fi; }
getent() { echo 'fixture:x:1000:1000::/:/bin/sh'; }
chown() { :; }`)
    .replaceAll("/usr/local/bin/node", JSON.stringify(process.execPath))
    .replaceAll("/usr/sbin/runuser", JSON.stringify(worker))
    .replaceAll("-o root -g latex-renderer ", ""));
  const restoreRuntime = (...args: string[]) => spawnSync("sh", [restorePath, ...args], {
    env, encoding: "utf8", timeout: 15_000,
  });
  const state = async () => JSON.parse(await readFile(statePath, "utf8")) as {
    current: typeof current;
    lastOperationId: string;
    securityCatalog?: { confirmedUntil: number | null; catalog: { advisories: unknown[] } };
  };
  const lastOperation = async () => JSON.parse(await readFile(
    join(stateRoot, "operations", `${(await state()).lastOperationId}.json`), "utf8",
  )) as Operation;
  async function service(check: (request: ManagerRequest) => Promise<void>) {
    const listener = createServer().listen(0, "127.0.0.1");
    await once(listener, "listening");
    const address = listener.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture port");
    await new Promise<void>((done) => listener.close(() => done()));
    const url = `http://127.0.0.1:${address.port}`;
    const child = spawn(process.execPath, [manager], {
      env: { ...env, IMAGE_MANAGER_PORT: String(address.port) }, stdio: ["ignore", "pipe", "pipe"],
    });
    const closed = once(child, "close");
    let output = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (bytes: Buffer) => { output += bytes.toString(); });
    try {
      for (let retry = 0; !output.includes('"event":"image_manager.started"'); retry++) {
        if (child.exitCode !== null || retry >= 150) throw new Error(output);
        await delay(20);
      }
      await check((path, body) => fetch(`${url}${path}`, {
        headers: { Authorization: `Bearer ${token}` },
        ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
      }));
    } finally {
      child.kill();
      await closed;
    }
  }
  return {
    root, statePath, envPath, inventory, publish, entry,
    run, restoreRuntime, service, state, lastOperation,
  };
}

async function operation(request: ManagerRequest, verb: string, body: object = {}) {
  const response = await request(`/v1/${verb}`, body);
  const started = await response.json() as Operation;
  expect(response.status, JSON.stringify(started)).toBe(202);
  for (let retry = 0; retry < 150; retry++) {
    const result = await request(`/v1/operations/${started.id}`);
    const op = await result.json() as Operation;
    const state = await request("/v1/state").then((r) => r.json()) as { activeOperationId: string | null };
    if (["failed", "succeeded"].includes(op.status) && !state.activeOperationId) return op;
    await delay(20);
  }
  throw new Error(`Operation did not finish: ${started.id}`);
}

it("carries the Base through first install and runs the default weekly check", async () => {
  const f = await fixture();
  const preparation = f.run("--prepare-initial-runtime");
  expect(preparation.status, preparation.stderr).toBe(0);
  expect(preparation.stdout.trim()).toBe(built);
  expect(await f.state()).toMatchObject({
    current: null, pendingInitialRuntime: { baseImageId: knownBase, baseDigest: digest, runtimeImageId: built },
  });
  const preflight = f.restoreRuntime("--check-initial-image", built);
  expect(preflight.status, preflight.stderr).toBe(0);
  await writeFile(f.envPath, serverSetupEnvironmentFile("initial", "", initialServerSetupDefaults(built), 1000));
  await f.service(async (request) => {
    const refreshed = await operation(request, "refresh");
    expect(refreshed.status, refreshed.log).toBe("succeeded");
    expect(refreshed.log).toContain("no-applicable-advisory");
    expect(await readFile(join(f.root, "registry.log"), "utf8")).toContain("/manifests/weekly-");
  });
  expect(await f.state()).toMatchObject({
    current: { baseImageId: knownBase, baseDigest: digest, runtimeImageId: built, legacy: false },
  });
  expect(await f.state()).not.toHaveProperty("pendingInitialRuntime");
});

it("recovers the verified identity of an already-seeded managed Runtime on service startup", async () => {
  const f = await fixture();
  await writeFile(f.envPath, `RENDERER_IMAGE=${seeded}\n`);
  await writeFile(f.statePath, JSON.stringify({
    desired: { normalAutoUpdateMode: "weekly", securityAutoUpdateEnabled: true, languages },
    current: { runtimeImageId: seeded, legacy: true, baseImageId: null, baseDigest: null },
  }));
  await f.service(async (request) => {
    expect(await f.state()).toMatchObject({
      current: { runtimeImageId: seeded, baseImageId: oldBase, baseDigest: affectedDigest, legacy: false },
    });
    const refreshed = await operation(request, "refresh");
    expect(refreshed.status, refreshed.log).toBe("succeeded");
  });
});

it("keeps the affected Runtime configured during the production startup rebuild", async () => {
  const f = await fixture();
  await writeFile(f.envPath, `RENDERER_IMAGE=${seeded}\n`);
  await f.publish(true);
  await writeFile(f.statePath, JSON.stringify({
    desired: { normalAutoUpdateMode: "manual", securityAutoUpdateEnabled: true, languages },
    current: { ...current, runtimeImageId: seeded, baseImageId: oldBase, baseDigest: affectedDigest, baseRef: `${project}@${affectedDigest}` },
  }));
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
  expect(await readFile(join(f.inventory, "runtime-image.txt"), "utf8")).toBe(`${seeded}\n`);
  expect(await f.lastOperation()).toMatchObject({
    status: "failed", securityActivationBlocked: true,
    runningAffectedImage: { runtimeImageId: seeded, advisoryIds: [f.entry.id] },
  });
  await expect(readFile(join(f.root, "built-runtime"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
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
  expect(await readFile(join(f.inventory, "runtime-image.txt"), "utf8")).toBe(`${rebuilt}\n`);
  expect(await f.lastOperation()).toMatchObject({
    status: "succeeded",
    securityOverride: { targetRuntimeImageId: rebuilt, advisoryIds: [f.entry.id] },
  });
});

it.each([seeded, legacy])("gates rollback to seeded Runtime %s through the authenticated API", async (target) => {
  const f = await fixture();
  await f.publish(true);
  await writeFile(f.envPath, `RENDERER_IMAGE=${built}\n`);
  await writeFile(f.statePath, JSON.stringify({
    desired: { normalAutoUpdateMode: "manual", securityAutoUpdateEnabled: true, languages },
    current,
    previous: { runtimeImageId: target, legacy: true, baseImageId: null, baseDigest: null },
  }));
  await f.service(async (request) => {
    const refresh = await operation(request, "refresh");
    expect(refresh.status, refresh.log).toBe("succeeded");
    const result = await operation(request, "rollback");
    expect(result.status).toBe("failed");
    expect(result.error).toContain(f.entry.id);
    expect(result.error).toContain(target === seeded ? "affected by signed advisories" : "Cannot evaluate signed advisories");
    expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${built}\n`);
    const override = await operation(request, "rollback", { overrideSecurityUpdate: true });
    expect(override.status, override.log).toBe("succeeded");
    expect(override).toMatchObject({
      securityOverride: {
        targetRuntimeImageId: target,
        cves: f.entry.cves,
        ...(target === seeded ? { advisoryIds: [f.entry.id], targetDigest: affectedDigest } :
          { unresolvedAdvisoryIds: [f.entry.id], targetDigest: null }),
      },
    });
  });
  expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${target}\n`);
});

it("blocks manual activation after a changed head fails download and persists the revocation across restart", async () => {
  const f = await fixture();
  await writeFile(f.envPath, `RENDERER_IMAGE=${built}\n`);
  await writeFile(f.statePath, JSON.stringify({
    desired: { normalAutoUpdateMode: "manual", securityAutoUpdateEnabled: true, languages }, current,
  }));
  await f.service(async (request) => {
    expect((await operation(request, "refresh")).status).toBe("succeeded");
    await f.publish(true, true);
    const refresh = await operation(request, "refresh");
    expect(refresh.status).toBe("failed");
    expect(refresh.error).toContain("HTTP 503");
  });
  expect((await f.state()).securityCatalog).toMatchObject({ confirmedUntil: null, catalog: { advisories: [] } });
  await f.service(async (request) => {
    const applied = await operation(request, "apply", { selector: { mode: "digest", value: affectedDigest }, languages });
    expect(applied.status).toBe("failed");
    expect(applied.error).toContain("No current verified signed advisory checkpoint");
  });
  expect(await readFile(f.envPath, "utf8")).toBe(`RENDERER_IMAGE=${built}\n`);
});
