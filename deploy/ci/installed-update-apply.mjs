import assert from "node:assert/strict";
import { managedRelease, serverArchive } from "../scripts/release-build-policy.mjs";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  chmod,
  chown,
  copyFile,
  cp,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL, URL } from "node:url";
import { validationAttestationArgs } from "../scripts/ci-release-artifact.mjs";
import { releaseAttestationArgs } from "../scripts/release-attestation.mjs";
import { isReleaseCandidate } from "../scripts/release-version.mjs";

const repository = "n624-dev/latex-renderer";
const controller = "latex-renderer-update-manager.service";
const staging = "/opt/latex-renderer/update-staging";
const operations = "/var/lib/latex-renderer/update-manager/operations";

// When run as root, copyFile can preserve the source owner.
export async function copyAsCaller(source, destination) {
  await copyFile(source, destination);
  await chown(destination, process.getuid(), process.getgid());
}

export async function stageCandidateArchive(root, input, tag) {
  const artifact = join(root, serverArchive(tag.slice(1)));
  await copyAsCaller(input, artifact);
  return artifact;
}

/**
 * @param {{ artifact: string, attestationBundle: string, tag: string,
 *   version: string, commit: string, digest?: string, sourceRef?: string }} pin
 */
export async function pinnedReleaseFixture({
  artifact,
  attestationBundle,
  tag,
  version,
  commit,
  digest,
  sourceRef,
}) {
  const info = await lstat(artifact);
  assert(
    info.isFile() && info.size > 0 && info.size <= 1024 ** 3,
    "Invalid sealed fixture artifact",
  );
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(artifact)) hash.update(chunk);
  const actualDigest = `sha256:${hash.digest("hex")}`;
  if (digest !== undefined)
    assert.equal(actualDigest, digest, "Fixture artifact differs from CI pin");

  const proof = await lstat(attestationBundle);
  assert(
    proof.isFile() && proof.size > 0 && proof.size <= 8 * 1024 ** 2,
    "Invalid sealed fixture attestation",
  );
  const attestations = (await readFile(attestationBundle, "utf8"))
    .trim()
    .split("\n")
    .map((line) => ({ bundle: JSON.parse(line) }));
  assert(
    attestations.length <= 30 &&
      attestations.every(
        ({ bundle }) =>
          bundle && typeof bundle === "object" && !Array.isArray(bundle),
      ),
    "Invalid sealed fixture attestation bundles",
  );

  assert.equal(tag, `v${version}`);
  const pin = {
    artifact: "/artifact",
    bundle: "/attestation",
    tag,
    commit,
    sourceRef,
  };
  const releaseArgs = releaseAttestationArgs(pin);
  const name = serverArchive(version);
  const assetUrl = `https://github.com/${repository}/releases/download/${tag}/${name}`;
  const api = `https://api.github.com/repos/${repository}`;
  return {
    name,
    assetUrl,
    digest: actualDigest,
    releaseArgs,
    validationArgs: sourceRef ? validationAttestationArgs(pin) : null,
    responses: {
      [`${api}/releases/tags/${tag}`]: {
        id: 1,
        draft: false,
        immutable: true,
        tag_name: tag,
        prerelease: isReleaseCandidate(version),
        assets: [
          {
            name,
            browser_download_url: assetUrl,
            digest: actualDigest,
            size: info.size,
          },
        ],
      },
      [`${api}/git/ref/tags/${tag}`]: {
        object: { type: "commit", sha: commit },
      },
      [`${api}/attestations/${encodeURIComponent(actualDigest)}`]: {
        attestations,
      },
    },
  };
}

// Rehearse the package entry from the already verified candidate on the
// disposable host. The CI runtime was registered during host provisioning.
const library = "/usr/lib/n624-latex";
const scripts = library + "/server/deploy/scripts";
const installedGuard = "/usr/local/libexec/privileged-runtime.py";

async function prepareInstalledHost(release, run) {
  const source = join(release.source, "deploy/scripts");
  const { stageLegacyUnitPolicy } = await import(pathToFileURL(join(source, "host-mutation-policy.mjs")));
  const { upstream } = await import(pathToFileURL(join(source, "github-cli.mjs")));
  const units = {};
  await stageLegacyUnitPolicy((name, contents) => { units[name] = contents; });
  await mkdir(library, { mode: 0o755 });
  await mkdir(library + "/runtime/bin", { recursive: true });
  await copyFile("/usr/local/bin/node", library + "/runtime/bin/node");
  await cp(source, scripts, { recursive: true });
  await writeFile(join(scripts, "preflight.json"), JSON.stringify({
    version: release.version, units,
    verifier: { x86_64: upstream.get("x64"), aarch64: upstream.get("arm64") },
  }), { flag: "wx" });
  run("/usr/bin/chmod", ["-R", "go-w", library]);
  await runUpdatePreflight(run);
}

// Repeat only the operator command. A paused preflight owns its journal and
// resumes it on the next invocation. Never repeat bootstrap or Apply here.
export async function runUpdatePreflight(run, wait = (ms) => setTimeout(ms)) {
  const deadline = performance.now() + 120_000;
  for (let attempt = 1; ; attempt++) {
    try {
      run("/usr/bin/python3", [
        "-I", "-B", "-S", join(scripts, "privileged-runtime.py"), "update-preflight",
      ]);
      return;
    } catch (error) {
      if (error?.status !== 75 || attempt >= 25 || performance.now() + 5000 > deadline)
        throw error;
      await wait(5000);
    }
  }
}

// Supply a fixed import before the guard installs its module and process
// dispatch. Only the disposable controller sees the temporary helper launcher.
// The helper still runs through systemd with the installed guard and clean env.
export function fixtureGuardSource(guard, preload) {
  return `import importlib.util, sys
spec = importlib.util.spec_from_file_location("guard", ${JSON.stringify(guard)})
guard = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = guard
spec.loader.exec_module(guard)
guard.SNAPSHOT_LOADER = "import '${pathToFileURL(preload).href}';" + guard.SNAPSHOT_LOADER
guard.cli(sys.argv[1:])
`;
}

async function guardedFixture(root, preload, release, run, bootstrap) {
  if (bootstrap) {
    const guard = join(scripts, "privileged-runtime.py");
    const entry = join(root, "bootstrap.py");
    if (bootstrap === "package") {
      // Scope the same preload to this invocation of the public launcher.
      // Its clean environment and installed dispatch remain in effect.
      const source = await readFile(guard, "utf8");
      const boundary = 'if __name__ == "__main__":';
      assert.equal(source.split(boundary).length, 2);
      await writeFile(entry, source.replace(boundary,
        `SNAPSHOT_LOADER = "import '${pathToFileURL(preload).href}';" + SNAPSHOT_LOADER\n${boundary}`), { mode: 0o755 });
      run("/usr/bin/unshare", ["--mount", "--propagation", "private", "/bin/sh", "-ec",
        'mount --bind "$1" "$2"; exec /usr/bin/n624-latex server updater-bootstrap upgrade "$3"',
        "bootstrap", entry, guard, release.version]);
    } else {
      await writeFile(entry, fixtureGuardSource(guard, preload));
      run("/usr/bin/python3", ["-I", "-B", "-S", entry, "updater-bootstrap", "upgrade", release.version]);
    }
  }
  const entry = join(root, "installed.py");
  await writeFile(entry, fixtureGuardSource(installedGuard, preload));
  const helper = "/usr/local/libexec/latex-renderer-update-helper";
  const launcher = await readFile(helper, "utf8");
  assert(launcher.includes(installedGuard + " updater-helper"));
  const temporary = join(root, "helper");
  await writeFile(temporary, launcher.replace(installedGuard, entry), { mode: 0o755 });
  return `[Service]\nExecStart=\nExecStart=!/usr/bin/python3 -I -B -S ${entry} updater-controller\nBindReadOnlyPaths=${temporary}:${helper}\n`;
}

async function withReleaseFixture(release, run, historicalHop, legacyVerifier, bootstrap, apply) {
  const root = await mkdtemp(join(staging, "ci-release-fixture-"));
  // systemd-run gives the fixed helper's transient service a run- prefix.
  // Its prefix drop-in passes the same sealed transport as the controller.
  const dropIns = [controller, "run-.service"].map(
    (unit) => `/run/systemd/system/${unit}.d`,
  );
  const created = [];
  const systemctl = (...args) => run("/usr/bin/systemctl", args);
  try {
    await chmod(release.artifact, 0o444);
    await link(release.artifact, join(root, "artifact.tar.gz"));
    const fixture = await pinnedReleaseFixture({
      ...release,
      artifact: join(root, "artifact.tar.gz"),
    });
    if (release.latest) {
      const api = `https://api.github.com/repos/${repository}`;
      fixture.responses[api + "/releases/latest"] = fixture.responses[api + "/releases/tags/" + release.tag];
    }
    const preload = join(root, "transport.mjs");
    await copyAsCaller(
      new URL("./update-fixture-transport.mjs", import.meta.url),
      preload,
    );
    await chmod(preload, 0o444);
    await writeFile(join(root, "release.json"), JSON.stringify({ ...fixture, legacyVerifier }), {
      mode: 0o444,
      flag: "wx",
    });
    await chmod(root, 0o755);
    const guarded = !legacyVerifier;
    const override = guarded ? await guardedFixture(root, preload, release, run, bootstrap) : null;
    for (const dir of guarded ? dropIns.slice(0, 1) : dropIns) {
      await mkdir(dir, { recursive: true });
      // The installed policy sets ExecStart in zz-host-policy.conf.
      const path = join(dir, "zzz-ci-release-fixture.conf");
      // Historical and predecessor-seed hops run releases that do not enable
      // the host CA themselves.
      await writeFile(
        path,
        override ?? `[Service]\nEnvironment=NODE_OPTIONS=--import=${preload}\n` +
          (historicalHop ? "Environment=NODE_USE_SYSTEM_CA=1\n" : ""),
        { mode: 0o644, flag: "wx" },
      );
      created.push(path);
    }
    systemctl("daemon-reload");
    systemctl("restart", controller);
    return await apply(fixture);
  } finally {
    for (const path of created) await rm(path);
    if (created.length) {
      systemctl("daemon-reload");
      if (!legacyVerifier) systemctl("restart", controller);
    }
    await rm(root, { recursive: true, force: true });
  }
}

// Only the historical controller sees the simulated Latest designation.
// Neither a refresh nor a policy write should create an operation.
export async function checkAutomaticPolicy(run, release, expected) {
  await withReleaseFixture({ ...release, latest: true }, run, true, true, false, async () => {
    const call = await installedController();
    const before = await waitForInstalledController(call);
    const journal = (await readdir(operations)).sort();
    await call("/v1/policy", { channel: "stable", mode: "automatic" });
    const result = await call("/v1/refresh", {});
    assert.equal(result.status, expected);
    if (expected === "unavailable")
      assert.equal(result.reason, `Release ${release.tag} has no latex-renderer-server-${release.version}.tar.gz asset`);
    const after = await call("/v1/state");
    assert.equal(after.policy.mode, "automatic");
    assert.equal(after.installed.releaseId, before.installed.releaseId);
    assert.equal(after.lastOperationId, before.lastOperationId);
    assert.equal(after.activeOperationId, null);
    assert.deepEqual((await readdir(operations)).sort(), journal);
  });
}

export async function installedController({
  socketPath = "/run/latex-renderer/update-manager.sock",
  tokenPath = "/etc/latex-renderer/secrets/update-manager-token",
} = {}) {
  const token = (await readFile(tokenPath, "utf8")).trim();
  return (path, payload, status = 200) =>
    new Promise((resolve, reject) => {
      const body = payload === undefined ? null : JSON.stringify(payload);
      const req = request(
        {
          socketPath,
          path,
          method: body === null ? "GET" : "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            ...(body === null
              ? {}
              : {
                  "Content-Type": "application/json",
                  "Content-Length": Buffer.byteLength(body),
                }),
          },
        },
        (response) => {
          const chunks = [];
          let size = 0;
          response.on("data", (chunk) => {
            size += chunk.length;
            if (size > 1024 * 1024)
              req.destroy(new Error("Unbounded controller response"));
            else chunks.push(chunk);
          });
          response.once("error", reject);
          response.once("end", () => {
            try {
              const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
              if (response.statusCode !== status)
                throw Object.assign(
                  new Error(
                    `Controller ${path} returned HTTP ${response.statusCode}: ${value.error?.message ?? "unexpected response"}`,
                  ),
                  { status: response.statusCode, code: value.error?.code },
                );
              resolve(value);
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      const timeout = globalThis.setTimeout(
        () => req.destroy(new Error("Controller request timed out")),
        30_000,
      );
      req.once("close", () => globalThis.clearTimeout(timeout));
      req.once("error", reject);
      req.end(body);
    });
}

export async function waitForInstalledController(call) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await call("/v1/state");
    } catch (error) {
      if (
        attempt >= 119 ||
        !["ENOENT", "ECONNREFUSED", "ECONNRESET"].includes(error.code)
      )
        throw error;
      await setTimeout(1000);
    }
  }
}

// The legacy baseline's installed v1.3.3 Updater applies the published v1.3.4
// release against api.github.com without a token, sharing the runner IP's
// unauthenticated REST budget. Per apply its controller reads the release, the
// tag ref and the attestations (3), then its privileged helper reads the same
// three again (3). v1.3.4 is a lightweight tag, so no annotated tag reads
// follow. Both run `gh attestation verify --bundle` (GitHub CLI 2.98.0 or
// newer at /usr/local/bin/gh) with an empty configuration and no token. With
// --bundle on github.com, gh reads the attestations from the file and calls
// the REST API only for a tenancy trust domain; its trust roots come from
// tuf-repo.github.com and the Sigstore TUF CDN, outside the REST budget. Its
// update notifier needs a terminal, and both run it with piped output. The
// margin of two covers other traffic from the same runner IP between the
// budget read and the last of the six reads.
export const legacyApplyGitHubCalls = 6;
export const legacyRateLimitThreshold = legacyApplyGitHubCalls + 2;
const rateLimitedLookup = /^GitHub release lookup failed: HTTP (?:403|429)$/;

/**
 * Keeps an unauthenticated legacy Updater apply within the runner IP's GitHub
 * REST budget. GET /rate_limit is not counted against that budget.
 */
export function githubRateLimitGate({
  fetch = globalThis.fetch,
  now = Date.now,
  sleep = (ms) => setTimeout(ms),
  log = (entry) => console.log(JSON.stringify(entry)),
  threshold = legacyRateLimitThreshold,
  maxWaitMs = 65 * 60_000,
  resetBufferMs = 5_000,
} = {}) {
  let waitedMs = 0;
  const coreBudget = async (context) => {
    try {
      const response = await fetch("https://api.github.com/rate_limit", {
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "latex-renderer-ci-update-e2e",
        },
        signal: globalThis.AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      // GitHub's reset is an epoch second on its own clock. Its Date header
      // gives the offset of the local clock, at one-second resolution.
      const serverDate = Date.parse(response.headers.get("date") ?? "");
      const skewMs = Number.isFinite(serverDate) ? serverDate - now() : 0;
      const core = (await response.json())?.resources?.core;
      if (
        !Number.isSafeInteger(core?.remaining) ||
        core.remaining < 0 ||
        !Number.isSafeInteger(core?.reset) ||
        core.reset <= 0
      )
        throw new Error("response has no core budget");
      return { ...core, skewMs };
    } catch (error) {
      log({
        event: "ci.github_rate_limit.unavailable",
        ...context,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  };
  const waitForReset = async (event, core, context) => {
    const reset = new Date(core.reset * 1000).toISOString();
    const waitMs = Math.max(
      0,
      core.reset * 1000 + resetBufferMs - (now() + core.skewMs),
    );
    if (waitedMs + waitMs > maxWaitMs)
      throw new Error(
        `GitHub API rate limit for the unauthenticated legacy Updater resets at ${reset}, ` +
          `${waitMs} ms away after ${waitedMs} ms already waited, beyond the ${maxWaitMs} ms bound ` +
          `for ${context.tag}` +
          (context.operationId
            ? ` after rate-limited apply ${context.operationId}`
            : "") +
          ` (remaining ${core.remaining}, need ${threshold})`,
      );
    log({
      event,
      ...context,
      remaining: core.remaining,
      limit: core.limit ?? null,
      reset,
      skewMs: core.skewMs,
      waitMs,
    });
    await sleep(waitMs);
    waitedMs += waitMs;
  };
  return {
    threshold,
    log,
    /** Waits for the reset when the budget cannot cover one apply. */
    async preflight(context) {
      const core = await coreBudget(context);
      if (!core || core.remaining >= threshold) return false;
      await waitForReset("ci.github_rate_limit.preflight_wait", core, context);
      return true;
    },
    /**
     * Waits for the reset only when the release lookup was refused and the
     * core budget is confirmed exhausted. Any other failure stays final.
     */
    async waitBeforeRetry(error, context) {
      if (typeof error !== "string" || !rateLimitedLookup.test(error))
        return false;
      const core = await coreBudget(context);
      if (!core || core.remaining >= threshold) return false;
      await waitForReset("ci.github_rate_limit.retry_wait", core, context);
      // Confirm the new window once. Another consumer of the same IP may
      // already have spent it; wait for its reset within the same bound.
      const renewed = await coreBudget(context);
      if (renewed && renewed.remaining < threshold)
        await waitForReset("ci.github_rate_limit.recheck_wait", renewed, context);
      return true;
    },
  };
}

// A scheduled check applies the Latest release itself in automatic mode.
async function startAutomaticApply(call, release) {
  await call("/v1/policy", { channel: "stable", mode: "automatic" });
  const { status, release: found, operation } = await call("/v1/refresh", {});
  assert.equal(status, "started");
  assert.equal(found.version, release.version);
  return operation;
}

/**
 * Repeats only the apply request while the host mutation lock is briefly
 * held, for example by v1.3.3 finishing a failed operation or by a
 * maintenance timer. A refused request starts no operation.
 */
async function startApply({ call, release, automatic, budgetMs, sleep, log }) {
  let waitedMs = 0;
  for (let attempt = 1; ; attempt++) {
    try {
      const { id } = automatic
        ? await startAutomaticApply(call, release)
        : await call("/v1/apply", { version: release.version }, 202);
      assert(
        /^updop_[A-Za-z0-9_-]+$/.test(id),
        "Controller returned an invalid apply operation ID",
      );
      return id;
    } catch (error) {
      const delayMs = Math.min(1000 * 2 ** (attempt - 1), 10_000);
      if (
        error?.status !== 409 ||
        error?.code !== "MUTATION_LOCK_BUSY" ||
        waitedMs + delayMs > budgetMs
      )
        throw error;
      log({
        event: "ci.update_apply.lock_busy_wait",
        tag: release.tag,
        attempt,
        waitMs: delayMs,
      });
      await sleep(delayMs);
      waitedMs += delayMs;
    }
  }
}

async function requireIdleAfter(call, failedId, wait) {
  // v1.3.3 persists the failed operation, then clears its in-memory active
  // operation, then stops its flock holder. An idle state can therefore still
  // precede the lock release; the new apply request covers that with its own
  // MUTATION_LOCK_BUSY retry. A failed release lookup needs no
  // acknowledgement: the next apply resets lastError itself.
  for (let attempt = 0; attempt < 30; attempt++) {
    const state = await call("/v1/state");
    assert.equal(
      state.lastOperationId,
      failedId,
      "Another operation started after the rate-limited apply",
    );
    if (state.activeOperationId === null) return;
    await wait();
  }
  throw new Error(
    `Controller still reports rate-limited apply ${failedId} as active`,
  );
}

/**
 * @param {{ call: (path: string, payload?: unknown, status?: number) => Promise<any>,
 *   release: { version: string, tag: string }, operationsRoot?: string,
 *   wait?: () => Promise<unknown>, timeoutMs?: number,
 *   receiptTransitionFrom?: string, automatic?: boolean,
 *   rateLimit?: ReturnType<typeof githubRateLimitGate> | null,
 *   lockBusyRetryMs?: number, sleep?: (ms: number) => Promise<unknown>,
 *   log?: (entry: Record<string, unknown>) => void }} options
 */
export async function requireAppliedOperation({
  call,
  release,
  operationsRoot = operations,
  wait = () => setTimeout(1000),
  timeoutMs = 75 * 60_000,
  receiptTransitionFrom = "",
  automatic = false,
  rateLimit = null,
  lockBusyRetryMs = 0,
  sleep = (ms) => setTimeout(ms),
  log = rateLimit?.log ?? ((entry) => console.log(JSON.stringify(entry))),
}) {
  const start = (budgetMs) =>
    startApply({ call, release, automatic, budgetMs, sleep, log });
  if (rateLimit) await rateLimit.preflight({ tag: release.tag });
  let id = await start(lockBusyRetryMs);
  let retried = false;
  let deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const operation = JSON.parse(
      await readFile(join(operationsRoot, `${id}.json`), "utf8"),
    );
    assert.equal(operation.id, id);
    assert.equal(operation.type, automatic ? "automatic-apply" : "apply");
    assert.equal(operation.requestedVersion, release.version);
    if (
      operation.status === "failed" &&
      rateLimit &&
      !retried &&
      (await rateLimit.waitBeforeRetry(operation.error, {
        tag: release.tag,
        operationId: id,
      }))
    ) {
      // The release lookup is the first step of the apply, ahead of any
      // staging or host change, so one new apply repeats the same work.
      retried = true;
      await requireIdleAfter(call, id, wait);
      const failedId = id;
      try {
        id = await start(Math.max(lockBusyRetryMs, 60_000));
      } catch (error) {
        log({
          event: "ci.github_rate_limit.retry_failed",
          tag: release.tag,
          failedOperationId: failedId,
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
      log({
        event: "ci.github_rate_limit.retry",
        tag: release.tag,
        failedOperationId: failedId,
        operationId: id,
      });
      deadline = performance.now() + timeoutMs;
      continue;
    }
    if (operation.status !== "running") {
      const manifestContext = receiptTransitionFrom
        ? ` The second hop requires the v${receiptTransitionFrom} transition Updater ` +
          "controller and privileged helper to accept the receipt-format manifest (minimumApplicationVersion)."
        : "";
      assert.equal(
        operation.status,
        "succeeded",
        `Installed Updater apply ${id} failed for ${release.tag}: ${operation.error ?? operation.status}.${manifestContext}`,
      );
      assert.equal(operation.error, null);
      assert(
        Number.isFinite(Date.parse(operation.finishedAt)),
        "Apply operation has no durable completion time",
      );
      const state = await call("/v1/state");
      assert.equal(state.lastError, null);
      if (state.activeOperationId === null) return { operation, state };
      assert.equal(state.activeOperationId, id);
    }
    await wait();
  }
  throw new Error(
    `Timed out waiting for persisted apply ${id} for ${release.tag}`,
  );
}

export async function verifySelectedUpdater(slots, release) {
  const state = await slots.state();
  assert.equal(state.pending, null);
  const updater = await slots.verify(state.current);
  assert.equal(updater.envelope.version, release.version);
  assert.equal(updater.envelope.commit, release.commit);
  return { state, updater };
}

export function verifyControllerIdentity(
  state,
  release,
  slotId,
  { legacy = false, expectedUpdater = release } = {},
) {
  assert.equal(state.installed?.version, release.version);
  assert.equal(
    state.installed?.releaseId,
    `${release.tag}-${release.commit.slice(0, 12)}`,
  );
  // The v1.3.4 controller predates Updater status in /v1/state.
  if (legacy) return;
  assert.equal(state.updater?.status, "ready");
  assert.equal(state.updater.selectedSlotId, slotId);
  assert.equal(state.updater.running?.slotId, slotId);
  assert.equal(state.updater.running?.version, expectedUpdater.version);
  assert.equal(state.updater.running?.commit, expectedUpdater.commit);
}

export async function applyWithInstalledController({
  run,
  slots,
  from,
  release,
  receiptTransition = false,
  historicalHop = false,
  packagedReady = null,
  legacy = false,
  automatic = false,
}) {
  // Releases through v1.7.8 are not managed. The package bootstrap has already
  // selected the target Updater when the first managed release is applied.
  const firstManaged = managedRelease(release.version) && !managedRelease(from.version);
  const expectedUpdater = firstManaged ? release : from;
  const { updater: original } = await verifySelectedUpdater(slots, from);
  if (firstManaged && !packagedReady) await prepareInstalledHost(release, run);
  const legacyVerifier = !firstManaged && !Object.hasOwn(original.envelope.files, "deploy/scripts/host-tools.mjs");
  await withReleaseFixture({ ...release, latest: automatic }, run, historicalHop, legacyVerifier, packagedReady ? "package" : firstManaged, async (fixture) => {
    const { state: before, updater } = await verifySelectedUpdater(slots, expectedUpdater);
    if (firstManaged) {
      assert.equal(before.candidate, null);
      assert(Object.hasOwn(updater.envelope.files, "deploy/scripts/updater-slot-entry.mjs"));
    }
    const call = await installedController();
    const ready = await waitForInstalledController(call);
    if (firstManaged) assert.equal(ready.policy.mode, "notify");
    verifyControllerIdentity(
      ready,
      from,
      before.current,
      { legacy: legacy && !firstManaged, expectedUpdater },
    );
    if (packagedReady) await packagedReady(before.current);
    const { operation, state: committed } = await requireAppliedOperation({
      call,
      release,
      receiptTransitionFrom: receiptTransition ? from.version : "",
      ...(automatic ? { automatic, lockBusyRetryMs: 60_000 } : {}),
    });
    assert.equal(committed.lastOperationId, operation.id);
    if (firstManaged) assert.equal(committed.policy.mode, "notify");
    assert.equal(
      committed.available?.digest,
      fixture.digest,
      "Controller did not commit the pinned artifact",
    );
    const after = await slots.state();
    assert.equal(
      after.current,
      before.current,
      "Updater activated before the CI barrier",
    );
    assert.equal(after.pending, null);
    if (firstManaged) assert.equal(after.candidate, null);
    const target = firstManaged ? after.current : after.candidate;
    assert(target, "Apply did not nominate an Updater");
    const { envelope } = await slots.verify(target);
    assert.equal(envelope.version, release.version);
    assert.equal(envelope.commit, release.commit);
    if (!legacy || firstManaged) {
      assert.equal(operation.expectedUpdater?.slotId, target);
      assert.equal(operation.expectedUpdater?.version, release.version);
      assert.equal(operation.expectedUpdater?.commit, release.commit);
    }
    const current = await realpath("/opt/latex-renderer/current");
    assert.equal(
      current,
      `/opt/latex-renderer/releases/${release.tag}-${release.commit.slice(0, 12)}`,
    );
    const installed = JSON.parse(
      await readFile(join(current, ".latex-renderer-release.json"), "utf8"),
    );
    for (const key of ["tag", "version", "commit"])
      assert.equal(installed[key], release[key]);
  });
}
