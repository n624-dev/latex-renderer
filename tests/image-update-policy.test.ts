import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { runInNewContext } from "node:vm";
import {
  settleProgress,
  storedProgress,
} from "../deploy/scripts/update-manager-state.mjs";
import { describe, expect, it } from "vitest";
import {
  baseDigestIdentities,
  baseRepository,
  isBaseRevisionTag,
  registryClient,
} from "../deploy/scripts/ghcr-base-publication.mjs";
import { currentPeriodTags } from "../deploy/scripts/ghcr-period-tags.mjs";
import {
  admitAdvisoryEntries,
  affectedImageWarning,
  advisoryIsFresh,
  advisoryPolicy,
  decideReplacement,
  bindAdvisoryPlatforms,
  effectiveAdvisories,
  hasFreshAdvisoryCheckpoint,
  selectAndPrepareCandidate,
  type BaseIdentity,
} from "../deploy/scripts/security-advisories.mjs";
import * as policy from "../deploy/scripts/image-update-policy.mjs";
import {
  hasTrustedRuntimeBuildProof,
  snapshotDateFromRepository,
  type RuntimeBuildProof,
} from "../deploy/scripts/runtime-image-identity.mjs";
import {
  activationJournalRecord,
  restoreActivationJournalRecord,
} from "../deploy/scripts/manager-demand.mjs";
import { serverSetupEnvironmentFile } from "../deploy/scripts/server-setup-initial-host.mjs";
import {
  initialServerSetupDefaults,
  patchServerSetupReview,
} from "../packages/server-setup-core/src/index.mjs";
import {
  imageManagerSource as source,
  workerBuildDeclarations,
} from "./helpers/image-manager-vm.js";

const declarations = [
  /const emptyState = [\s\S]*?\n\}\);/,
  ...[
    "loadState",
    "recoverAdvisoryAdmissions",
    "restoreImageUpdateState",
    "seedCurrentRuntimeIfNeeded",
    "inspectDockerImage",
    "inspectRuntimeImage",
    "inspectInstalledRuntime",
    "initialPreparationFor",
    "matchingInitialPreparation",
    "initialSourceWithRequirements",
    "initialPublicationMode",
    "initialPublicationDecision",
    "verifiedBaseFields",
    "requireImageReference",
    "rendererImageFromEnv",
    "cloneState",
    "serializeMutation",
    "httpError",
    "validateSelector",
    "validDate",
    "validIsoWeek",
    "validMonth",
    "selectorReference",
    "validateLanguages",
    "sameLanguages",
    "sameSelector",
    "currentRuntimeMatches",
    "normalUpdateTarget",
    "publishedUpdateCandidate",
    "selectInitialBase",
    "securityAutoUpdateStatus",
    "verifyCurrentSecurityBase",
    "recordedBase",
    "retainRetiredBases",
    "replacementCheckpoint",
    "replacementMode",
    "securityIdentity",
    "recordSecurityDecision",
    "keepCurrentRuntime",
    "runningAffectedImage",
    "unresolvedAdvisoryApplicability",
    "auditAffectedRuntime",
    "auditTargetFix",
    "gateReplacement",
    "confirmReplacement",
    "confirmCheckpoint",
    "revokeCheckpoint",
    "refreshAdvisoryCheckpoint",
    "fetchSignedAdvisoryCatalog",
    "storeAdvisoryCheckpoint",
    "advisoryPublicationAbsent",
    "recheckAdvisoryPublication",
    "activationCommitted",
    "activateRuntimeState",
    "publicBaseRegistry",
    "recoverPendingActivation",
    "recoverInterruptedOperation",
    "securityEvidence",
    "prepareReplacementSource",
    "selectSignedReplacement",
    "scheduleAffectedRuntimeRetry",
    "nextSecurityRetry",
    "refreshSecurityUpdate",
    "refreshAutomaticUpdates",
    "assertPublicRegistryResponse",
    "setUpdatePolicy",
    "updatePolicyView",
    "legacyAutoUpdateFlag",
    "recordSecurityOverride",
    "startApply",
    "inspectBase",
    "baseRepositoryLabel",
    "resolveManagedBase",
    "debianPins",
    "isOlderBase",
    "keepNewerBase",
    "applyRuntime",
    "prepareRuntimeCandidate",
    "activateAndPersistState",
    "rendererEnvWithImage",
    "reconcileDesired",
    "rollback",
  ].map(
    (name) =>
      new RegExp(`(?:async )?function ${name}\\([\\s\\S]*?\\n\\}(?=\\n)`),
  ),
]
  .map((pattern) => {
    const declaration = source.match(pattern)?.[0];
    if (!declaration)
      throw new Error(`Missing Image Manager declaration ${pattern.source}`);
    return declaration;
  })
  .join("\n");

const imageRepository = baseRepository;
const imagePath = imageRepository.slice("ghcr.io/".length);
const imageId = `sha256:${"1".repeat(64)}`;
const runtimeImageId = `sha256:${"2".repeat(64)}`;
const mediaType = "application/vnd.oci.image.index.v1+json";
const oldSelector = { mode: "weekly", value: "2026-W48" };
const languages = ["collection-langenglish"];
const fingerprint = "renderer-fingerprint";
const manifest = JSON.stringify({ schemaVersion: 2, mediaType });
const oldManifest = JSON.stringify({ schemaVersion: 2, mediaType, old: true });
const digest = `sha256:${createHash("sha256").update(manifest).digest("hex")}`;
const digestRef = `${imageRepository}@${digest}`;
const differentDigest = `sha256:${createHash("sha256").update(oldManifest).digest("hex")}`;
const differentRef = `${imageRepository}@${differentDigest}`;
const catalogDigest = `sha256:${"a".repeat(64)}`;
const advisory = {
  id: "LR-TEST-1",
  cves: ["CVE-2026-12345"],
  affected: { digests: [differentDigest] },
  fixedDigest: digest,
  publishedAt: "2026-12-02T12:00:00.000Z",
  expiresAt: "2027-03-01T12:00:00.000Z",
};
type Advisory = Omit<typeof advisory, "affected"> & {
  affected:
    | { digests: string[] }
    | { snapshotRange: { from: string; through: string } };
};
type VerifiedCatalog = {
  digest: string;
  commit: string;
  confirmedUntil?: number | null;
  tree?: string;
  catalog: {
    version: number;
    publishedAt: string;
    advisories: Advisory[];
    platformDigests: Record<string, string[]>;
  };
};
const verification = (entries: Advisory[] = [advisory]): VerifiedCatalog => ({
  digest: catalogDigest,
  commit: "c".repeat(40),
  tree: "b".repeat(40),
  catalog: {
    version: 1,
    publishedAt: advisory.publishedAt,
    advisories: entries,
    platformDigests: Object.fromEntries(
      entries.flatMap((entry) =>
        "digests" in entry.affected
          ? entry.affected.digests.map((digest) => [digest, [digest]])
          : [],
      ),
    ),
  },
});

type Selector = { mode: string; value: string | null };
type Desired = {
  selector?: Selector;
  languages?: string[];
  autoUpdate?: boolean;
  normalAutoUpdateMode?: string | null;
  securityAutoUpdateEnabled?: boolean | null;
};
type Current = {
  runtimeBuildProof?: RuntimeBuildProof;
  selector?: Selector;
  periodSelector?: Selector;
  snapshotDate?: string;
  baseDigest?: string;
  baseRef?: string;
  baseImageId?: string;
  runtimeImageId?: string;
  rendererRuntimeFingerprint?: string;
  updateReason?: string;
  languages?: string[];
  securityUpdate?: Record<string, unknown>;
};
const active = {
  selector: oldSelector,
  baseDigest: differentDigest,
  baseRef: differentRef,
  baseImageId: imageId,
  runtimeImageId,
  snapshotDate: "2026-12-03",
  rendererRuntimeFingerprint: fingerprint,
  languages,
};

type State = {
  desired: Desired;
  current?: Current | null;
  previous?: Current | null;
  lastOperationId?: string | null;
  securityCatalog?: VerifiedCatalog;
  securityRetry?: { attempts: number; retryAt: string };
  lastApplyError?: string | null;
  normalUpdatePolicyCheckpoint?: {
    operationId: string | null;
    selector: Selector;
    autoUpdate: boolean;
  };
};
type Manager = {
  apply(input: {
    selector: Selector;
    languages: string[];
    autoUpdate?: boolean | undefined;
    overrideSecurityUpdate?: boolean;
  }): Promise<void>;
  refresh(scheduled?: boolean): Promise<void>;
  seed(): Promise<void>;
  reconcile(override?: boolean): Promise<void>;
  recover(): Promise<void>;
  runningAffectedImage(): unknown;
  rollback(overrideSecurityUpdate?: boolean): Promise<void>;
  setPolicy(input: unknown): Promise<{
    normalAutoUpdateMode: string | null;
    effectiveNormalAutoUpdateMode: string;
    securityAutoUpdateEnabled: boolean | null;
    securityAutoUpdateStatus: string;
  }>;
  validateSelector(input: unknown): Selector;
  updatePolicyView(): unknown;
  readonly state: State;
  readonly quiescing: boolean;
};

async function managerFixture(
  initial?: State,
  rendererEnvironment = "",
  operationsRoot = "operations",
) {
  const requests: string[] = [];
  const pulls: string[] = [];
  const log: string[] = [];
  const validated: string[] = [];
  const audit: unknown[] = [];
  let configuredRuntime =
    parseEnv(rendererEnvironment).RENDERER_IMAGE ??
    initial?.current?.runtimeImageId;
  const published = new Set<string>();
  let saved = initial === undefined ? undefined : JSON.stringify(initial);
  const fixture = {
    requests,
    pulls,
    log,
    validated,
    published,
    day: "2026-12-03T12:00:00Z",
    registryStatus: 200,
    repoDigests: undefined as string[] | undefined,
    registryManifests: new Map<string, string>(),
    recordedPeriodDigest: new Map<string, string>(),
    snapshotDates: new Map<string, string>(),
    debianSnapshots: new Map<string, string>(),
    allowApply: false,
    fingerprint,
    invalidRuntime: false,
    active: false,
    storageFailure: "" as "" | "before-rename" | "after-rename",
    advisoryChecks: 0,
    advisoryResult: verification([]) as VerifiedCatalog | Error,
    headChanged: false,
    failAfterNewHead: false,
    managedSeed: false,
    changeHeadDuringValidation: false,
    changeDuringEnvPreparation: "" as "" | "head" | "expiry",
    useActivationJournal: false,
    journal: undefined as string | undefined,
    lastJournal: undefined as string | undefined,
    envSwitches: [] as string[],
    activationFailure: false,
    pullFailure: false,
    auditAtPull: null as unknown,
    wrongRunningRuntime: false,
    expireDuringValidation: false,
    audit,
    saved: () => JSON.parse(saved ?? "{}") as State,
  };
  class Clock extends Date {
    static override now() {
      return Date.parse(fixture.day);
    }
    constructor(value = fixture.day) {
      super(value);
    }
  }
  const inspect = (ref: string) =>
    JSON.stringify({
      Id: imageId,
      RepoDigests: fixture.repoDigests ?? [
        ref.startsWith(imageRepository + "@")
          ? ref
          : (initial?.current?.baseRef ?? digestRef),
      ],
      Config: {
        Labels: {
          "org.opencontainers.image.title": "latex-renderer-texlive",
          "jp.n624.latex-renderer.texlive.repository": `https://archive.example/tlnet-archive/${(fixture.snapshotDates.get(ref) ?? "2026-12-03").replaceAll("-", "/")}/tlnet`,
          "jp.n624.latex-renderer.texlive.profile-kind":
            "language-neutral-maximal",
          "jp.n624.latex-renderer.debian.snapshot":
            fixture.debianSnapshots.get(ref),
          "jp.n624.latex-renderer.base-kind": "texlive-only-v1",
        },
      },
    });
  const manager = await (runInNewContext(
    `(async () => {
    ${workerBuildDeclarations}
    ${declarations}
    const statePath = "state.json";
    const repoRoot = "repo";
    let operationCount = 0;
    const newOperation = () => ({ id: "imgop_fixture_" + ++operationCount });
    const persistState = (value = state, renamed) => {
      recordImageUpdatePolicyCheckpoint(value);
      saveState(value, renamed);
    };
    let state = await loadState();
    await restoreImageUpdateState();
    let mutationGate = Promise.resolve();
    let quiescing = false;
    let activationRecoveryPending = false;
    const startOperation = (_type, work) => work(newOperation());
    const withImageMutation = (work) => work();
    const refresh = (scheduled) => {
      const op = newOperation();
      state.lastOperationId = op.id;
      return refreshAutomaticUpdates(op, scheduled);
    };
    const pullOrRebuildBase = (_op, selector) => {
      if (!allowApply()) throw new Error("Unexpected legacy pull or local Base rebuild");
      return inspectBase(selectorReference(selector));
    };
    return {
      updatePolicyView, validateSelector,
      get state() { return state; },
      get quiescing() { return quiescing || activationRecoveryPending; },
      setPolicy(input) { return setUpdatePolicy(input); },
      apply(input) { return startApply(input); },
      refresh,
      seed() { return seedCurrentRuntimeIfNeeded(); },
      reconcile(override) { return reconcileDesired(newOperation(), override); },
      rollback(override) { return rollback(newOperation(), override); },
      recover() { return recoverPendingActivation(restoreActivationJournalRecord(JSON.parse(recoveryJournal()))); },
      runningAffectedImage,
    };
  })()`,
    {
      structuredClone,
      get activeOperationId() {
        return fixture.active ? "imgop_active" : null;
      },
      registryClient,
      baseDigestIdentities,
      nativeBaseIdentities: () => Promise.resolve(null),
      process,
      periodPinStore: () => ({
        read: (tag: string) =>
          fixture.recordedPeriodDigest.get(tag) ??
          `sha256:${createHash("sha256")
            .update(fixture.registryManifests.get(tag) ?? manifest)
            .digest("hex")}`,
      }),
      revisionPinStore: () => ({
        read: (tag: string) => fixture.recordedPeriodDigest.get(tag),
      }),
      isBaseRevisionTag,
      currentPeriodTags,
      baseRepository,
      imageRepository,
      affectedImageWarning,
      advisoryPolicy,
      createHash,
      selectAndPrepareCandidate,
      admitAdvisoryEntries: (
        ...args: Parameters<typeof admitAdvisoryEntries>
      ) => admitAdvisoryEntries(args[0], args[1], args[2] ?? Clock.now()),
      decideReplacement: (...args: Parameters<typeof decideReplacement>) =>
        decideReplacement(args[0], args[1], args[2], args[3], Clock.now()),
      bindAdvisoryPlatforms: (
        ...args: Parameters<typeof bindAdvisoryPlatforms>
      ) =>
        bindAdvisoryPlatforms(
          args[0],
          args[1],
          args[2],
          args[3],
          args[4],
          Clock.now(),
        ),
      advisoryIsFresh: (entry: Advisory) =>
        advisoryIsFresh(entry, Date.parse(fixture.day)),
      startupRebuild: false,
      coldRestore: false,
      bootstrapInitialRuntime: false,
      readdir: () => [],
      inspectBaseIndex: () => null,
      baseExportTimeoutMs: 1000,
      resolveBaseIdentity(
        id: string,
        savedBase: BaseIdentity | undefined,
        _platform: unknown,
        { requestedDigest }: { requestedDigest?: string },
      ) {
        const ref = requestedDigest
          ? `${imageRepository}@${requestedDigest}`
          : (savedBase?.ref ?? id);
        const local = JSON.parse(inspect(ref)) as { RepoDigests: string[] };
        const aliases = local.RepoDigests.map((alias) =>
          alias.slice(imageRepository.length + 1),
        );
        const baseDigest = savedBase?.digest ?? requestedDigest ?? aliases[0];
        const digests = aliases.filter((alias) => alias !== baseDigest);
        return Promise.resolve({
          ...savedBase,
          imageId: id,
          digest: baseDigest,
          local,
          digests,
          ref: savedBase?.ref ?? `${imageRepository}@${baseDigest}`,
          nativeDigests: savedBase?.nativeDigests ?? [
            `sha256:${"b".repeat(64)}`,
            id,
          ],
        });
      },
      withPrivilegedDocker: (task: (env: NodeJS.ProcessEnv) => Promise<void>) =>
        task({}),
      verifyFixBase() {},
      activationJournalRecord,
      restoreActivationJournalRecord,
      hasTrustedRuntimeBuildProof,
      serializeManagerRecord: JSON.stringify,
      // tests/image-manager-entrypoints.test.ts covers the wait for host load.
      clearNormalUpdateWait() {},
      postponeNormalUpdate: () => Promise.resolve(false),
      beginStep() {},
      settleProgress,
      storedProgress,
      progressFile: { load: () => undefined },
      emptyRuntimeImage: `sha256:${"0".repeat(64)}`,
      effectiveAdvisories: (
        catalog: Parameters<typeof effectiveAdvisories>[0],
      ) => effectiveAdvisories(catalog, Clock.now()),
      hasFreshAdvisoryCheckpoint: (
        checkpoint: Parameters<typeof hasFreshAdvisoryCheckpoint>[0],
      ) => hasFreshAdvisoryCheckpoint(checkpoint, Date.parse(fixture.day)),
      snapshotDateFromRepository,
      advisoryMaxAgeMs: 3 * 86_400_000,
      confirmAdvisoryHead() {
        if (fixture.headChanged)
          throw new Error("Advisory publication head changed during refresh");
      },
      tmpdir,
      async fetchAdvisoryCatalog(options: {
        onHead(head: { commit: string; tree?: string }): Promise<void>;
      }) {
        fixture.advisoryChecks += 1;
        if (fixture.advisoryResult instanceof Error)
          throw fixture.advisoryResult;
        if (fixture.failAfterNewHead) {
          await options.onHead({
            commit: "e".repeat(40),
            tree: "f".repeat(40),
          });
          throw new Error("Advisory catalog unavailable");
        }
        await options.onHead(fixture.advisoryResult);
        return fixture.advisoryResult;
      },
      saveOperation(operation: unknown) {
        audit.push(structuredClone(operation));
      },
      verifyRendererConsumers(expected: string) {
        expect(expected).toBe(configuredRuntime);
        if (fixture.wrongRunningRuntime)
          throw new Error("Running Runtime does not match");
      },
      recoveryJournal: () => fixture.lastJournal,
      loadOperation() {
        return structuredClone(audit.at(-1));
      },
      syncParent() {},
      activationJournalPath: "activation-journal.json",
      readInventorySnapshot: () => ({}),
      restartRendererConsumers: () => {},
      restoreActivation(snapshot: { oldEnv: string }) {
        configuredRuntime = parseEnv(snapshot.oldEnv).RENDERER_IMAGE;
      },
      clearActivationJournal() {
        fixture.journal = undefined;
        return Promise.resolve();
      },
      async writeAtomic(
        path: string,
        contents: string,
        _mode: number,
        _onRename: undefined,
        _owner: undefined,
        beforeRename?: () => Promise<void>,
      ) {
        if (path === "activation-journal.json") {
          fixture.journal = contents;
          fixture.lastJournal = contents;
          return;
        }
        expect(path).toBe("renderer.env");
        if (fixture.changeDuringEnvPreparation === "head")
          fixture.headChanged = true;
        if (fixture.changeDuringEnvPreparation === "expiry")
          fixture.day = advisory.expiresAt;
        await beforeRename?.();
        configuredRuntime = parseEnv(contents).RENDERER_IMAGE;
        if (configuredRuntime) fixture.envSwitches.push(configuredRuntime);
      },
      writeInventory() {
        if (fixture.activationFailure)
          throw new Error("Could not activate the Runtime");
      },
      join,
      Date: Clock,
      fetchWithTimeout(url: string) {
        const path = new URL(url).pathname;
        requests.push(path);
        if (path === "/token")
          return Response.json({ token: "anonymous-token" });
        if (fixture.registryStatus !== 200)
          return new Response(null, { status: fixture.registryStatus });
        const tag = path.split("/").at(-1) ?? "";
        if (!published.has(tag)) return new Response(null, { status: 404 });
        const content = fixture.registryManifests.get(tag) ?? manifest;
        return new Response(content, {
          headers: {
            "docker-content-digest": `sha256:${createHash("sha256").update(content).digest("hex")}`,
          },
        });
      },
      ...policy,
      parseEnv,
      rendererEnv: "renderer.env",
      operationsRoot,
      installedLanguageCollections: () => languages,
      legacyLanguageMigrationRequested: () => false,
      readFile(path: string) {
        if (path === "renderer.env")
          return Promise.resolve(
            configuredRuntime
              ? `RENDERER_IMAGE=${configuredRuntime}\n${rendererEnvironment.replace(/^RENDERER_IMAGE=.*$/m, "")}`
              : rendererEnvironment,
          );
        if (saved === undefined)
          throw Object.assign(new Error("missing"), { code: "ENOENT" });
        return Promise.resolve(saved);
      },
      saveState(state: State, renamed?: () => void) {
        if (fixture.storageFailure === "before-rename")
          throw new Error("write failed");
        saved = JSON.stringify(state);
        renamed?.();
        if (fixture.storageFailure === "after-rename")
          throw new Error("sync failed");
      },
      appendLog(_: unknown, message: string) {
        log.push(message);
        return Promise.resolve();
      },
      dockerLogged: () => undefined,
      dockerPull(_: unknown, ref: string) {
        pulls.push(ref);
        fixture.auditAtPull = audit.at(-1);
        if (fixture.pullFailure) throw new Error("Registry pull failed");
      },
      dockerCapture(args: string[]) {
        if (args[4]?.includes("base-image-id")) return imageId;
        const current = fixture.saved().current;
        const snapshot =
          fixture.snapshotDates.get(current?.baseRef ?? "") ??
          current?.snapshotDate ??
          "2026-12-03";
        if (args[2] === runtimeImageId)
          return JSON.stringify({
            Id: runtimeImageId,
            Config: {
              Labels: {
                "jp.n624.latex-renderer.texlive.repository": `https://archive.example/tlnet-archive/${snapshot.replaceAll("-", "/")}/tlnet`,
                ...(fixture.managedSeed || current?.baseImageId
                  ? {
                      "jp.n624.latex-renderer.runtime-kind": "managed-local-v1",
                      "jp.n624.latex-renderer.base-image-id": imageId,
                      "jp.n624.latex-renderer.languages": languages.join(","),
                      "jp.n624.latex-renderer.renderer-runtime-fingerprint":
                        fingerprint,
                    }
                  : {}),
              },
            },
          });
        return inspect(args[2] ?? "");
      },
      allowApply: () => fixture.allowApply,
      rendererRuntimeFingerprint: () => fixture.fingerprint,
      acquireRuntime(
        _: unknown,
        base: { ref: string; imageId: string; digest: string },
        requestedLanguages: string[],
        trusted: boolean,
      ) {
        if (fixture.repoDigests)
          expect(fixture.repoDigests).toContain(base.ref);
        const runtime = fixture.useActivationJournal
          ? `sha256:${"9".repeat(64)}`
          : runtimeImageId;
        return {
          ref: "local-runtime",
          imageId: runtime,
          ...(trusted
            ? {
                runtimeBuildProof: {
                  version: 1,
                  runtimeImageId: runtime,
                  baseImageId: base.imageId,
                  baseDigest: base.digest,
                },
              }
            : {}),
          rendererFingerprint: fixture.fingerprint,
          effectiveLanguages: requestedLanguages,
          source: "local-build",
        };
      },
      validateRuntime(_: unknown, ref: string) {
        validated.push(ref);
        if (fixture.expireDuringValidation) fixture.day = advisory.expiresAt;
        if (fixture.changeHeadDuringValidation) fixture.headChanged = true;
        if (fixture.invalidRuntime)
          throw new Error("Runtime validation failed");
        return {};
      },
      collectInventory: () => ({}),
    },
  ) as Promise<Manager>);
  return {
    manager,
    fixture,
    requests,
    pulls,
    log,
    validated,
    published,
    saved: fixture.saved,
  };
}

describe("Image Manager update policy", () => {
  it("keeps an existing installation without a state file unconfigured", async () => {
    const { manager, requests } = await managerFixture();
    expect(manager.updatePolicyView()).toEqual({
      normalAutoUpdateMode: null,
      effectiveNormalAutoUpdateMode: "manual",
      securityAutoUpdateEnabled: null,
      securityAutoUpdateStatus: "unconfigured",
    });
    await manager.refresh();
    expect(requests).toEqual([]);
  });

  it.each([undefined, { desired: { autoUpdate: false } }])(
    "initializes a fresh installation from the committed setup environment",
    async (preparationState) => {
      const review = patchServerSetupReview(
        initialServerSetupDefaults(runtimeImageId),
        {
          deploymentMode: "cloudflare",
          publicOrigin: "https://renderer.example.test",
        },
        "initial",
      );
      const contents = serverSetupEnvironmentFile("initial", "", review, 1001);
      const { manager, saved, published, requests, fixture } =
        await managerFixture(preparationState, contents);
      fixture.managedSeed = true;
      await manager.seed();
      expect(saved().desired).toMatchObject({
        normalAutoUpdateMode: "weekly",
        securityAutoUpdateEnabled: true,
        languages,
      });
      published.add("latest");
      published.add("weekly-2026-W49");
      fixture.registryManifests.set("weekly-2026-W49", oldManifest);
      await manager.refresh();
      expect(saved().current).toMatchObject({
        legacy: false,
        baseImageId: imageId,
      });
      expect(requests.join("\n")).toContain("weekly-2026-W49");
      await manager.setPolicy({
        normalAutoUpdateMode: "manual",
        securityAutoUpdateEnabled: false,
      });
      const restarted = await managerFixture(saved(), contents);
      expect(restarted.manager.updatePolicyView()).toMatchObject({
        normalAutoUpdateMode: "manual",
        securityAutoUpdateEnabled: false,
      });
    },
  );

  it("keeps unset and explicit choices on upgrade", async () => {
    const current = { runtimeImageId };
    const before = await managerFixture({ desired: {}, current });
    expect(before.manager.updatePolicyView()).toEqual({
      normalAutoUpdateMode: null,
      effectiveNormalAutoUpdateMode: "manual",
      securityAutoUpdateEnabled: null,
      securityAutoUpdateStatus: "unconfigured",
    });
    const explicit = await managerFixture({
      desired: {
        normalAutoUpdateMode: "monthly",
        securityAutoUpdateEnabled: false,
      },
      current,
    });
    expect(explicit.manager.updatePolicyView()).toMatchObject({
      normalAutoUpdateMode: "monthly",
      securityAutoUpdateEnabled: false,
    });
  });

  it.each([
    [{ mode: "digest", value: digest }, undefined, "manual"],
    [{ mode: "latest", value: null }, false, "manual"],
    [{ mode: "latest", value: null }, true, "daily"],
    [{ mode: "latest", value: null }, undefined, "weekly"],
  ] as const)(
    "honors Apply on a Weekly host (%j, autoUpdate=%s)",
    async (selector, autoUpdate, mode) => {
      const { manager, fixture, saved, requests } = await managerFixture({
        desired: {
          normalAutoUpdateMode: "weekly",
          securityAutoUpdateEnabled: true,
        },
        securityCatalog: {
          ...verification([]),
          confirmedUntil: Date.parse("2026-12-04"),
        },
      });
      fixture.allowApply = true;
      fixture.repoDigests = [digestRef];
      await manager.apply({ selector, languages, autoUpdate });
      expect(saved().desired).toMatchObject({
        selector,
        normalAutoUpdateMode: mode,
        securityAutoUpdateEnabled: true,
        autoUpdate: mode === "daily",
      });
      await manager.refresh();
      expect(requests.at(-1)).toBe(
        mode === "manual"
          ? undefined
          : `/v2/${imagePath}/manifests/${mode === "daily" ? "latest" : "weekly-2026-W49"}`,
      );
    },
  );

  it.each([false, true])(
    "applies a language change on the active Monthly Base by digest (signed fix: %s)",
    async (signedFix) => {
      const monthly = { mode: "monthly", value: "2026-12" };
      const pinned = { mode: "digest", value: digest };
      const { manager, fixture, published, pulls, saved } =
        await managerFixture({
          current: active,
          desired: {
            ...policy.freshImageUpdatePolicy,
            normalAutoUpdateMode: "monthly",
            selector: { mode: "latest", value: null },
            languages,
          },
        });
      published.add("monthly-2026-12");
      if (signedFix)
        fixture.advisoryResult = verification([
          {
            ...advisory,
            affected: { digests: [`sha256:${"8".repeat(64)}`] },
          },
        ]);
      await manager.refresh();
      expect(pulls).toEqual([digestRef]);

      const changedLanguages = [...languages, "collection-langjapanese"];
      await manager.apply({ selector: monthly, languages: changedLanguages });
      expect(pulls).toEqual([digestRef]);
      expect(saved().current).toMatchObject({
        selector: pinned,
        periodSelector: monthly,
        baseDigest: digest,
        languages: changedLanguages,
      });
      if (signedFix)
        expect(saved().current?.securityUpdate).toMatchObject({
          fixedDigest: digest,
          advisoryIds: [advisory.id],
          cves: advisory.cves,
        });
    },
  );

  it("keeps a midweek Latest installation when the Weekly snapshot is older", async () => {
    const { manager, fixture, published, pulls, log, validated, saved } =
      await managerFixture({
        desired: { ...policy.freshImageUpdatePolicy },
        securityCatalog: {
          ...verification([]),
          confirmedUntil: Date.parse("2026-12-04"),
        },
      });
    const mondayManifest = JSON.stringify({
      schemaVersion: 2,
      mediaType,
      annotations: { day: "Monday" },
    });
    const mondayDigest = `sha256:${createHash("sha256").update(mondayManifest).digest("hex")}`;
    const mondayRef = `${imageRepository}@${mondayDigest}`;
    fixture.allowApply = true;
    const tuesdayManifest = JSON.stringify({
      schemaVersion: 2,
      mediaType,
      annotations: { day: "Tuesday" },
    });
    const tuesdayRef = `${imageRepository}@sha256:${createHash("sha256").update(tuesdayManifest).digest("hex")}`;
    fixture.repoDigests = [digestRef, mondayRef, tuesdayRef, differentRef];
    fixture.snapshotDates.set(mondayRef, "2026-11-30");
    fixture.registryManifests.set("weekly-2026-W49", mondayManifest);
    published.add("weekly-2026-W49");

    await manager.apply({
      selector: { mode: "latest", value: null },
      languages,
    });
    expect(saved().current).toMatchObject({
      baseDigest: digest,
      snapshotDate: "2026-12-03",
    });
    const beforeRefresh = saved().current;
    await manager.refresh();
    expect(pulls).toEqual([mondayRef]);
    expect(validated).toHaveLength(1);
    expect(saved().current).toEqual(beforeRefresh);

    // Cleanup removes the unused Base, so another pull would download it again.
    await manager.refresh();
    expect(pulls).toEqual([mondayRef]);
    expect(log.at(-1)).toContain("Keeping the active Base (2026-12-03)");
    expect(saved().current).toEqual(beforeRefresh);

    fixture.snapshotDates.set(tuesdayRef, "2026-12-01");
    fixture.registryManifests.set("weekly-2026-W49", tuesdayManifest);
    await manager.refresh();
    await manager.refresh();
    expect(pulls).toEqual([mondayRef, tuesdayRef]);
    expect(saved().current).toEqual(beforeRefresh);

    // The same Weekly Base is newer than an older Base selected by the owner.
    fixture.snapshotDates.set(differentRef, "2026-11-20");
    await manager.apply({
      selector: { mode: "digest", value: differentDigest },
      languages,
    });
    await manager.setPolicy({ normalAutoUpdateMode: "weekly" });
    await manager.refresh();
    expect(pulls).toEqual([mondayRef, tuesdayRef, tuesdayRef]);
    expect(saved().current).toMatchObject({
      baseRef: tuesdayRef,
      snapshotDate: "2026-12-01",
    });
  });

  it("keeps newer Debian packages when a period Base has the same TeX Live date", async () => {
    const start = async (debianSnapshot: string) => {
      const context = await managerFixture({
        desired: { normalAutoUpdateMode: "weekly", languages },
      });
      const { manager, fixture, published } = context;
      const revision = "2026-12-03-r2";
      fixture.allowApply = true;
      fixture.repoDigests = [digestRef, differentRef];
      fixture.debianSnapshots.set(differentRef, "20261203T235959Z");
      fixture.debianSnapshots.set(digestRef, debianSnapshot);
      fixture.registryManifests.set(revision, oldManifest);
      fixture.registryManifests.set("latest", oldManifest);
      published.add("latest").add("weekly-2026-W49");
      await manager.apply({
        selector: { mode: "digest", value: differentDigest },
        languages,
      });
      expect(manager.state.current).toMatchObject({
        debianSnapshot: "20261203T235959Z",
      });
      await manager.setPolicy({ normalAutoUpdateMode: "weekly" });
      await manager.refresh();
      return context;
    };
    const older = await start("20261101T235959Z");
    expect(older.manager.state.current?.baseDigest).toBe(differentDigest);
    expect(older.log.at(-1)).toContain("Keeping the active Base");
    const pulled = older.pulls.length;
    await older.manager.refresh();
    expect(older.pulls).toHaveLength(pulled);
    const newer = await start("20261204T235959Z");
    expect(newer.manager.state.current?.baseDigest).toBe(digest);
  });

  it("applies a revision by digest and keeps it readable for older managers", async () => {
    const revision = { mode: "revision", value: "2026-12-03-r2" };
    const { manager, fixture, saved } = await managerFixture({
      desired: { ...policy.freshImageUpdatePolicy, languages },
      securityCatalog: {
        ...verification([]),
        confirmedUntil: Date.parse("2026-12-04"),
      },
    });
    fixture.allowApply = true;
    expect(manager.validateSelector(revision)).toEqual(revision);
    for (const value of [
      "2026-12-03",
      "2026-12-03-r1",
      "2026-12-03-r100",
      "2026-13-03-r2",
    ])
      expect(() =>
        manager.validateSelector({ mode: "revision", value }),
      ).toThrow("Invalid image selector");
    await manager.apply({ selector: revision, languages });
    const pinned = { mode: "digest", value: digest };
    expect(saved()).toMatchObject({
      desired: {
        selector: pinned,
        periodSelector: revision,
        normalAutoUpdateMode: "manual",
      },
      current: {
        selector: pinned,
        periodSelector: revision,
        baseDigest: digest,
      },
    });
    // Applying the same revision again does not need its registry tag.
    fixture.allowApply = false;
    await manager.apply({ selector: revision, languages });
    expect(saved().current).toMatchObject({
      periodSelector: revision,
      baseDigest: digest,
    });
  });

  it("rejects legacy automatic following on fixed selectors before applying", async () => {
    const { manager, fixture, saved, validated } = await managerFixture({
      desired: { ...policy.freshImageUpdatePolicy },
    });
    fixture.allowApply = true;
    const before = saved();
    await expect(
      manager.apply({
        selector: { mode: "digest", value: digest },
        languages,
        autoUpdate: true,
      }),
    ).rejects.toMatchObject({ code: "INVALID_AUTO_UPDATE", status: 400 });
    expect(validated).toEqual([]);
    expect(saved()).toEqual(before);
  });

  it.each([
    ["daily", "latest"],
    ["weekly", "weekly-2026-W49"],
    ["monthly", "monthly-2026-12"],
    ["manual", null],
  ] as const)(
    "keeps %s normal following independent of security consent",
    async (mode, tag) => {
      for (const enabled of [false, true]) {
        const { manager, fixture, requests, pulls, published, validated, log } =
          await managerFixture(
            {
              desired: { selector: oldSelector, languages },
              current: active,
            },
            `RENDERER_IMAGE=${runtimeImageId}\n`,
          );
        await manager.setPolicy({ normalAutoUpdateMode: mode });
        await expect(
          manager.setPolicy({ securityAutoUpdateEnabled: enabled }),
        ).resolves.toMatchObject({
          normalAutoUpdateMode: mode,
          effectiveNormalAutoUpdateMode: mode,
          securityAutoUpdateEnabled: enabled,
        });
        published.add("latest");
        if (tag) published.add(tag);
        await manager.refresh();
        expect(log.join("")).toContain(
          enabled
            ? "no-applicable-advisory"
            : "Security automatic update: disabled",
        );
        expect(requests).toEqual(
          tag ? ["/token", `/v2/${imagePath}/manifests/${tag}`] : [],
        );
        expect(manager.updatePolicyView()).toMatchObject({
          securityAutoUpdateStatus: enabled
            ? "no-applicable-advisory"
            : "disabled",
        });
        expect(fixture.advisoryChecks).toBe(enabled ? 1 : 0);
        expect(pulls).toEqual(tag ? [digestRef] : []);
        expect(validated).toEqual(tag ? ["local-runtime"] : []);
        expect(manager.state.desired.selector).toEqual(oldSelector);
        if (tag) {
          const selected =
            mode === "daily"
              ? { mode: "latest", value: null }
              : { mode, value: tag.slice(mode.length + 1) };
          expect(manager.state.current).toMatchObject({
            ...(mode === "monthly"
              ? {
                  selector: { mode: "digest", value: digest },
                  periodSelector: selected,
                }
              : { selector: selected }),
            baseDigest: digest,
            baseRef: digestRef,
            updateReason: "normal",
            languages,
          });
        }
      }
    },
  );

  it("preserves legacy Latest following and keeps both new settings unset", async () => {
    const { manager, published, pulls } = await managerFixture({
      desired: { selector: { mode: "latest", value: null }, autoUpdate: true },
    });
    expect(manager.updatePolicyView()).toEqual({
      normalAutoUpdateMode: null,
      effectiveNormalAutoUpdateMode: "daily",
      securityAutoUpdateEnabled: null,
      securityAutoUpdateStatus: "unconfigured",
    });
    published.add("latest");
    await manager.refresh();
    expect(pulls).toEqual([digestRef]);
    expect(manager.state.desired.autoUpdate).toBe(true);
  });

  it("keeps a legacy fixed selection and restores independently persisted settings", async () => {
    const { manager, saved, requests } = await managerFixture({
      desired: { selector: oldSelector, autoUpdate: true },
    });
    await manager.refresh();
    expect(requests).toEqual([]);
    await manager.setPolicy({ securityAutoUpdateEnabled: true });
    await manager.setPolicy({ normalAutoUpdateMode: "monthly" });
    const restarted = await managerFixture(saved());
    expect(restarted.manager.updatePolicyView()).toEqual({
      normalAutoUpdateMode: "monthly",
      effectiveNormalAutoUpdateMode: "monthly",
      securityAutoUpdateEnabled: true,
      securityAutoUpdateStatus: "awaiting-trusted-evidence",
    });
    expect(restarted.manager.state.desired.selector).toEqual(oldSelector);
    expect(
      manager.validateSelector({ mode: "monthly", value: "2026-11" }),
    ).toEqual({ mode: "monthly", value: "2026-11" });
    expect(() =>
      manager.validateSelector({ mode: "monthly", value: "2026-13" }),
    ).toThrow("Invalid image selector");
  });

  it.each([
    ["weekly", "weekly-2026-W53", "weekly-2027-W01", "2027-01-04T00:00:00Z"],
    ["monthly", "monthly-2026-12", "monthly-2027-01", "2027-01-01T00:00:00Z"],
  ] as const)(
    "retries missing %s publication across the year boundary",
    async (mode, oldTag, newTag, boundary) => {
      const { manager, fixture, pulls, published, requests, validated } =
        await managerFixture({
          desired: { normalAutoUpdateMode: mode, languages },
        });
      fixture.day = "2026-12-31T23:59:59Z";
      published.add(oldTag);
      published.add("latest");
      await manager.refresh();
      expect(requests.at(-1)).toMatch(oldTag);
      fixture.day = boundary;
      await manager.refresh();
      expect(requests.at(-1)).toMatch(newTag);
      expect(pulls).toEqual([digestRef]);
      published.add(newTag);
      await manager.refresh();
      expect(pulls).toEqual([digestRef]);
      expect(validated).toHaveLength(1);
      fixture.fingerprint = "updated-renderer";
      await manager.refresh();
      expect(validated).toHaveLength(2);
    },
  );

  it("preserves active state after an outage, digest mismatch, or invalid Runtime", async () => {
    const { manager, fixture, published, validated } = await managerFixture({
      desired: { normalAutoUpdateMode: "weekly", selector: oldSelector },
      current: { selector: oldSelector, baseDigest: "old" },
    });
    published.add("weekly-2026-W49");
    fixture.registryStatus = 503;
    await expect(manager.refresh()).rejects.toThrow("HTTP 503");
    fixture.registryStatus = 200;
    fixture.repoDigests = [differentRef];
    await expect(manager.refresh()).rejects.toThrow(
      "requested registry digest",
    );
    expect(validated).toHaveLength(0);
    fixture.repoDigests = [digestRef];
    fixture.invalidRuntime = true;
    await expect(manager.refresh()).rejects.toThrow(
      "Runtime validation failed",
    );
    expect(manager.state.current?.baseDigest).toBe("old");
    expect(manager.state.desired.selector).toEqual(oldSelector);
  });

  it("reconciles the active immutable Base and stops normal following on rollback", async () => {
    const { manager, requests, saved, validated } = await managerFixture({
      desired: {
        normalAutoUpdateMode: "weekly",
        securityAutoUpdateEnabled: true,
        selector: oldSelector,
        languages,
      },
      current: {
        runtimeImageId,
        selector: { mode: "weekly", value: "2026-W49" },
        baseDigest: digest,
        baseRef: digestRef,
        baseImageId: imageId,
        updateReason: "normal",
      },
      previous: { selector: oldSelector, runtimeImageId },
      securityCatalog: {
        ...verification([]),
        confirmedUntil: Date.parse("2026-12-04"),
      },
    });
    await manager.reconcile();
    expect(validated).toEqual(["local-runtime"]);
    expect(requests).toEqual([]);
    expect(manager.state.current).toMatchObject({
      selector: { mode: "weekly", value: "2026-W49" },
      baseDigest: digest,
      updateReason: "normal",
    });
    expect(manager.state.desired.selector).toEqual(oldSelector);

    const rollback = await managerFixture({
      ...saved(),
      previous: { selector: oldSelector, runtimeImageId },
    });
    await rollback.manager.rollback();
    expect(rollback.saved().desired).toMatchObject({
      normalAutoUpdateMode: "manual",
      securityAutoUpdateEnabled: true,
    });
    expect(rollback.saved().current).toMatchObject({
      selector: oldSelector,
      updateReason: "rollback",
    });
  });

  it("lets the previous manager roll back a second Monthly Runtime and reconcile by digest", async () => {
    const monthly = { mode: "monthly", value: "2026-11" };
    const newerMonthly = { mode: "monthly", value: "2026-12" };
    const pinned = { mode: "digest", value: digest };
    const newerPinned = { mode: "digest", value: differentDigest };
    const { manager, fixture, saved } = await managerFixture({
      desired: { ...policy.freshImageUpdatePolicy, languages },
      securityCatalog: {
        ...verification([]),
        confirmedUntil: Date.parse("2026-12-04"),
      },
      current: {
        selector: newerMonthly,
        baseImageId: imageId,
        baseDigest: differentDigest,
        baseRef: differentRef,
        runtimeImageId,
        languages,
      },
      previous: {
        selector: monthly,
        baseImageId: imageId,
        baseDigest: digest,
        baseRef: digestRef,
        runtimeImageId,
        languages,
      },
    });
    fixture.repoDigests = [digestRef, differentRef];
    await manager.rollback();
    const state = saved();
    expect(state.desired).toMatchObject({
      selector: pinned,
      autoUpdate: false,
      normalAutoUpdateMode: "manual",
      securityAutoUpdateEnabled: true,
    });
    expect(state.current).toMatchObject({
      selector: pinned,
      periodSelector: monthly,
    });
    expect(state.previous).toMatchObject({
      selector: newerPinned,
      periodSelector: newerMonthly,
    });

    const previousManager = readFileSync(
      "tests/fixtures/image-manager-pre-update-policy.js.txt",
      "utf8",
    );
    const applyRuntime = () => {
      throw new Error("Unexpected Runtime change");
    };
    const logs: string[] = [];
    const rebuilds: unknown[] = [];
    const apply = (_op: unknown, input: unknown) => {
      rebuilds.push(input);
    };
    const context = {
      state,
      join,
      structuredClone,
      repoRoot: "repo",
      rendererRuntimeFingerprint: () => fingerprint,
      appendLog: (_: unknown, message: string) => logs.push(message),
    };
    const sharedFunctions = [
      "httpError",
      "validateLanguages",
      "sameLanguages",
      "sameSelector",
      "cloneState",
    ]
      .map(
        (name) =>
          source.match(
            new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}(?=\\n)`),
          )?.[0],
      )
      .join("\n");
    const reconcile = `${sharedFunctions}\n${previousManager}\nreconcileDesired({})`;
    await expect(
      runInNewContext(reconcile, {
        ...context,
        state: { ...state, desired: { ...state.desired, selector: monthly } },
      }) as Promise<void>,
    ).rejects.toMatchObject({ code: "INVALID_SELECTOR" });
    await (runInNewContext(reconcile, {
      ...context,
      applyRuntime,
    }) as Promise<void>);
    expect(logs).toEqual(["Desired pinned TeX Runtime is already active.\n"]);
    const rebuilt = {
      ...context,
      rendererRuntimeFingerprint: () => "older-renderer",
      applyRuntime: apply,
    };
    await (runInNewContext(reconcile, rebuilt) as Promise<void>);
    expect(rebuilds).toEqual([
      {
        selector: pinned,
        languages,
        autoUpdate: false,
        rebuildIfMissing: false,
      },
    ]);

    const rolledBack = await (runInNewContext(
      `${sharedFunctions}\n${previousManager}\nrollback({}).then(() => state)`,
      {
        ...context,
        inspectBase: () => ({ imageId }),
        acquireRuntime: () => ({
          imageId: runtimeImageId,
          rendererFingerprint: fingerprint,
        }),
        validateRuntime: () => ({}),
        collectInventory: () => ({}),
        activateAndPersistState: (
          _: unknown,
          _previous: State,
          next: State,
        ) => {
          // Keep the same object visible to the legacy functions.
          Object.assign(state, next);
        },
      },
    ) as Promise<State>);
    expect(rolledBack.desired.selector).toEqual(newerPinned);
    expect(rolledBack.current?.periodSelector).toEqual(newerMonthly);
    await (runInNewContext(reconcile, {
      ...context,
      state: rolledBack,
      applyRuntime,
    }) as Promise<void>);
    expect(logs.at(-1)).toBe("Desired pinned TeX Runtime is already active.\n");
  });

  it("normalizes both saved Monthly slots before deployment can start an older manager", async () => {
    const root = await mkdtemp(join(tmpdir(), "image-policy-deployment-"));
    try {
      const monthly = { mode: "monthly", value: "2026-12" };
      const olderMonthly = { mode: "monthly", value: "2026-11" };
      const stored = {
        desired: {
          ...policy.freshImageUpdatePolicy,
          selector: monthly,
          autoUpdate: false,
        },
        current: { selector: monthly, baseDigest: digest },
        previous: { selector: olderMonthly, baseDigest: differentDigest },
        lastOperationId: "imgop_1796250000000_refresh",
      };
      const stateFile = join(root, "state.json");
      const environment = join(root, "renderer.env");
      await writeFile(stateFile, JSON.stringify(stored), { mode: 0o640 });
      await writeFile(
        environment,
        `IMAGE_MANAGER_STATE_ROOT=${JSON.stringify(root)}\n`,
      );
      const prepare = () =>
        execFileSync(
          process.execPath,
          [
            "deploy/scripts/image-update-policy.mjs",
            "--prepare-deployment",
            environment,
          ],
          { stdio: "pipe" },
        );
      prepare();
      const normalized = await readFile(stateFile, "utf8");
      expect(JSON.parse(normalized)).toMatchObject({
        desired: {
          ...stored.desired,
          selector: { mode: "digest", value: digest },
        },
        current: {
          selector: { mode: "digest", value: digest },
          periodSelector: monthly,
        },
        previous: {
          selector: { mode: "digest", value: differentDigest },
          periodSelector: olderMonthly,
        },
        normalUpdatePolicyCheckpoint: { operationId: stored.lastOperationId },
      });
      prepare();
      expect(await readFile(stateFile, "utf8")).toBe(normalized);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    {
      label: "a fixed Apply",
      type: "apply",
      status: "succeeded",
      mode: "weekly",
      selector: { mode: "digest", value: digest },
      autoUpdate: false,
      expected: "manual",
    },
    {
      label: "an older fixed Apply without retained metadata",
      type: null,
      status: null,
      mode: "weekly",
      selector: { mode: "digest", value: digest },
      autoUpdate: false,
      expected: "manual",
    },
    {
      label: "a Latest Apply with following enabled",
      type: "apply",
      status: "succeeded",
      mode: "weekly",
      selector: { mode: "latest", value: null },
      autoUpdate: true,
      expected: "daily",
    },
    {
      label: "a Latest Apply with following disabled",
      type: "apply",
      status: "succeeded",
      mode: "weekly",
      selector: { mode: "latest", value: null },
      autoUpdate: false,
      expected: "manual",
    },
    {
      label: "a Rollback with the same legacy selector and flag",
      type: "rollback",
      status: "succeeded",
      mode: "monthly",
      selector: { mode: "latest", value: null },
      autoUpdate: false,
      expected: "manual",
    },
    {
      label: "a failed Rollback",
      type: "rollback",
      status: "failed",
      mode: "weekly",
      selector: { mode: "latest", value: null },
      autoUpdate: false,
      expected: "weekly",
    },
    {
      label: "a failed Apply",
      type: "apply",
      status: "failed",
      mode: "monthly",
      selector: { mode: "latest", value: null },
      autoUpdate: false,
      expected: "monthly",
    },
  ] as const)(
    "restores the saved policy after $label followed by a legacy refresh",
    async ({ type, status, mode, selector, autoUpdate, expected }) => {
      const root = await mkdtemp(join(tmpdir(), "image-policy-reupgrade-"));
      try {
        const operations = join(root, "operations");
        await mkdir(operations);
        const operation = (id: string, type: string, status: string) =>
          writeFile(
            join(operations, `${id}.json`),
            JSON.stringify({ id, type, status }),
          );
        await operation("imgop_1796250000000_past", "apply", "succeeded");
        const before = await managerFixture({
          desired: {
            selector: { mode: "latest", value: null },
            normalAutoUpdateMode: mode,
            autoUpdate: false,
            securityAutoUpdateEnabled: true,
          },
          lastOperationId: "imgop_1796250000001_checkpoint",
        });
        if (type)
          await operation("imgop_1796250000002_selection", type, status);
        const lastOperationId = "imgop_1796250000003_refresh";
        await operation(lastOperationId, "refresh", "succeeded");
        const stored = before.saved();
        const upgraded = await managerFixture(
          {
            ...stored,
            desired: { ...stored.desired, selector, autoUpdate },
            lastOperationId,
            current: active,
          },
          `RENDERER_IMAGE=${runtimeImageId}\n`,
          operations,
        );
        expect(upgraded.saved().desired).toMatchObject({
          selector,
          autoUpdate,
          normalAutoUpdateMode: expected,
          securityAutoUpdateEnabled: true,
        });
        await upgraded.manager.refresh();
        expect(upgraded.requests.at(-1)).toBe(
          {
            daily: `/v2/${imagePath}/manifests/latest`,
            weekly: `/v2/${imagePath}/manifests/weekly-2026-W49`,
            monthly: `/v2/${imagePath}/manifests/monthly-2026-12`,
            manual: undefined,
          }[expected],
        );

        await upgraded.manager.setPolicy({ normalAutoUpdateMode: "weekly" });
        const restarted = await managerFixture(
          upgraded.saved(),
          "",
          operations,
        );
        expect(restarted.manager.updatePolicyView()).toMatchObject({
          normalAutoUpdateMode: "weekly",
          securityAutoUpdateEnabled: true,
        });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it("validates settings and excludes concurrent changes", async () => {
    const { manager, fixture, saved } = await managerFixture();
    for (const bad of [
      {},
      { normalAutoUpdateMode: "latest" },
      { normalAutoUpdateMode: null },
      { securityAutoUpdateEnabled: "false" },
      { securityAutoUpdateEnabled: null },
      { autoUpdate: true },
    ]) {
      await expect(manager.setPolicy(bad)).rejects.toMatchObject({
        status: 400,
      });
    }
    fixture.active = true;
    await expect(
      manager.setPolicy({ normalAutoUpdateMode: "weekly" }),
    ).rejects.toMatchObject({ code: "IMAGE_OPERATION_ACTIVE" });
    fixture.active = false;
    await Promise.all([
      manager.setPolicy({ normalAutoUpdateMode: "manual" }),
      manager.setPolicy({ securityAutoUpdateEnabled: false }),
    ]);
    expect(saved().desired).toMatchObject({
      normalAutoUpdateMode: "manual",
      securityAutoUpdateEnabled: false,
    });
  });

  it("stops new mutations when policy durability cannot be confirmed", async () => {
    const { manager, fixture, saved } = await managerFixture();
    fixture.storageFailure = "before-rename";
    await expect(
      manager.setPolicy({ normalAutoUpdateMode: "weekly" }),
    ).rejects.toMatchObject({ code: "IMAGE_UPDATE_POLICY_WRITE_FAILED" });
    expect(saved().desired.normalAutoUpdateMode).toBeNull();
    expect(manager.quiescing).toBe(false);
    fixture.storageFailure = "after-rename";
    await expect(
      manager.setPolicy({ normalAutoUpdateMode: "weekly" }),
    ).rejects.toMatchObject({ code: "IMAGE_UPDATE_POLICY_RECOVERY_REQUIRED" });
    expect(saved().desired.normalAutoUpdateMode).toBe("weekly");
    expect(manager.quiescing).toBe(true);
    await expect(
      manager.setPolicy({ securityAutoUpdateEnabled: true }),
    ).rejects.toMatchObject({ code: "IMAGE_MANAGER_QUIESCING" });
  });
});

describe("signed security Base updates", () => {
  async function setup(
    mode: string | null = "weekly",
    enabled = true,
    current: Current = active,
  ) {
    const result = await managerFixture(
      {
        current,
        desired: {
          normalAutoUpdateMode: mode,
          securityAutoUpdateEnabled: enabled,
          selector: oldSelector,
          languages,
        },
      },
      `RENDERER_IMAGE=${runtimeImageId}\n`,
    );
    result.fixture.advisoryResult = verification();
    result.published.add("weekly-2026-W49");
    return result;
  }

  it.each(["apply", "rollback", "reconcile"] as const)(
    "gates an affected target for %s before Runtime validation, even without an installed fix",
    async (path) => {
      const cleanDigest = `sha256:${"7".repeat(64)}`;
      const clean = {
        ...active,
        baseDigest: cleanDigest,
        baseRef: `${imageRepository}@${cleanDigest}`,
      };
      const { manager, fixture, validated, saved } = await managerFixture(
        {
          current: path === "reconcile" ? active : clean,
          previous: active,
          desired: {
            normalAutoUpdateMode: "manual",
            selector: oldSelector,
            languages,
          },
          securityCatalog: verification(),
        },
        `RENDERER_IMAGE=${runtimeImageId}\n`,
      );
      fixture.allowApply = true;
      fixture.fingerprint = "renderer-after-deployment";
      const invoke = (overrideSecurityUpdate?: boolean) => {
        if (path === "apply")
          return manager.apply({
            selector: { mode: "digest", value: differentDigest },
            languages,
            ...(overrideSecurityUpdate === undefined
              ? {}
              : { overrideSecurityUpdate }),
          });
        return manager[path](overrideSecurityUpdate);
      };
      await expect(invoke()).rejects.toThrow(
        "requires an explicit security override",
      );
      expect(validated).toEqual([]);
      expect(saved().current?.baseDigest).toBe(
        path === "reconcile" ? differentDigest : cleanDigest,
      );
      await invoke(true);
      expect(validated).toEqual(["local-runtime"]);
      expect(saved().current?.baseDigest).toBe(differentDigest);
      expect(fixture.audit.at(-1)).toMatchObject({
        securityOverride: {
          targetDigest: differentDigest,
          advisoryIds: [advisory.id],
          cves: advisory.cves,
        },
        runningAffectedImage: {
          advisoryIds: [advisory.id],
          cves: advisory.cves,
        },
      });
    },
  );

  it.each(["apply", "reconcile"] as const)(
    "revokes authorization durably before a failed catalog download and gates %s",
    async (path) => {
      const { manager, fixture, saved } = await setup("manual");
      fixture.advisoryResult = verification([]);
      await manager.refresh();
      expect(saved().securityCatalog?.confirmedUntil).toBeGreaterThan(
        Date.parse(fixture.day),
      );
      fixture.failAfterNewHead = true;
      await expect(manager.refresh()).rejects.toThrow(
        "Advisory catalog unavailable",
      );
      expect(saved().securityCatalog).toMatchObject({
        catalog: { advisories: [] },
        confirmedUntil: null,
      });
      expect(saved().current?.runtimeImageId).toBe(runtimeImageId);
      const restarted = await managerFixture(
        saved(),
        `RENDERER_IMAGE=${runtimeImageId}\n`,
      );
      restarted.fixture.allowApply = true;
      restarted.fixture.fingerprint = "changed-renderer";
      const run = (overrideSecurityUpdate: boolean) =>
        path === "apply"
          ? restarted.manager.apply({
              selector: { mode: "digest", value: digest },
              languages,
              overrideSecurityUpdate,
            })
          : restarted.manager.reconcile(overrideSecurityUpdate);
      await expect(run(false)).rejects.toThrow(
        "No current verified signed advisory checkpoint",
      );
      expect(restarted.validated).toEqual([]);
      await run(true);
      expect(restarted.fixture.audit.at(-1)).toMatchObject({
        securityOverride: { checkpointUnavailable: true },
      });
      expect(restarted.saved().securityCatalog?.confirmedUntil).toBeNull();
    },
  );

  it("follows a signed affected index when the active Docker Base only records its platform digest", async () => {
    const { manager, fixture, pulls, saved } = await setup();
    const affectedIndex = `sha256:${"7".repeat(64)}`;
    const entry = { ...advisory, affected: { digests: [affectedIndex] } };
    const evidence = verification([entry]);
    evidence.catalog.platformDigests[affectedIndex] = [differentDigest];
    fixture.advisoryResult = evidence;
    await manager.refresh();
    expect(pulls).toEqual([digestRef]);
    expect(saved().current?.baseDigest).toBe(digest);
    expect(fixture.audit.at(-1)).toMatchObject({
      runningAffectedImage: { advisoryIds: [entry.id], cves: entry.cves },
    });
  });

  it("does not expose a fetched catalog before the publication head is confirmed", async () => {
    const { manager, fixture, saved, pulls } = await setup();
    fixture.headChanged = true;
    await expect(manager.refresh()).rejects.toThrow("publication head changed");
    expect(saved().securityCatalog).toBeUndefined();
    expect(pulls).toEqual([]);
    fixture.headChanged = false;
    await manager.refresh();
    expect(saved().securityCatalog?.confirmedUntil).toBeGreaterThan(
      Date.parse(fixture.day),
    );
  });

  it("keeps rendering on the affected Runtime after failed fixes, audits it and caps scheduled backoff", async () => {
    const { manager, fixture, saved } = await setup();
    fixture.pullFailure = true;
    for (const hours of [1, 2, 4, 4]) {
      await expect(manager.refresh(true)).rejects.toThrow(
        "Registry pull failed",
      );
      expect(saved().current).toMatchObject(active);
      const warning = {
        message: "Running an affected image",
        advisoryIds: [advisory.id],
        cves: advisory.cves,
      };
      expect(manager.runningAffectedImage()).toEqual(warning);
      expect(fixture.audit.at(-1)).toMatchObject({
        runningAffectedImage: warning,
      });
      const retryAt = saved().securityRetry?.retryAt ?? "";
      expect(Date.parse(retryAt) - Date.parse(fixture.day)).toBe(
        hours * 3_600_000,
      );
      const checks = fixture.advisoryChecks;
      await manager.refresh(true);
      expect(fixture.advisoryChecks).toBe(checks);
      fixture.day = retryAt;
    }
    fixture.pullFailure = false;
    await manager.refresh();
    expect(saved().current?.baseDigest).toBe(digest);
    expect(manager.runningAffectedImage()).toBeNull();
    expect(saved().securityRetry).toBeUndefined();
  });

  it("audits the warning when interrupted activation restores an affected Runtime", async () => {
    const { manager, fixture, saved } = await setup();
    fixture.useActivationJournal = true;
    fixture.activationFailure = true;
    await expect(manager.refresh()).rejects.toThrow(
      "previous Runtime was restored",
    );
    fixture.activationFailure = false;
    await manager.recover();
    expect(saved().current).toMatchObject(active);
    expect(saved().lastApplyError).toContain("previous Runtime was restored");
    expect(fixture.audit.at(-1)).toMatchObject({
      status: "failed",
      runningAffectedImage: { advisoryIds: [advisory.id], cves: advisory.cves },
      securityUpdateOutcomes: { activation: "failed" },
    });
  });

  it("distinguishes newly recorded active fix evidence from an unsuccessful activation", async () => {
    const { manager, fixture, saved } = await setup("weekly", true, {
      ...active,
      runtimeBuildProof: {
        version: 1,
        runtimeImageId,
        baseImageId: imageId,
        baseDigest: differentDigest,
      },
    });
    const earlier = {
      ...advisory,
      id: "LR-EARLIER-FIX",
      fixedDigest: differentDigest,
      affected: { digests: [`sha256:${"7".repeat(64)}`] },
    };
    fixture.advisoryResult = verification([earlier, advisory]);
    fixture.useActivationJournal = true;
    fixture.activationFailure = true;
    await expect(manager.refresh()).rejects.toThrow(
      "previous Runtime was restored",
    );
    expect(saved().current).toMatchObject({
      baseDigest: differentDigest,
      securityUpdate: { advisoryIds: [earlier.id] },
    });
    expect(fixture.audit.at(-1)).toMatchObject({
      activeSecurityUpdate: {
        advisoryIds: [earlier.id],
        fixedDigest: differentDigest,
      },
      securityUpdate: { advisoryIds: [advisory.id], fixedDigest: digest },
      securityActivationTarget: {
        baseDigest: digest,
        runtimeImageId: `sha256:${"9".repeat(64)}`,
      },
      securityUpdateOutcomes: { activation: "failed" },
    });
  });

  it.each(["apply", "rollback"] as const)(
    "attaches committed fix evidence to %s",
    async (path) => {
      const target = { ...active, baseDigest: digest, baseRef: digestRef };
      const { manager, fixture, saved } = await managerFixture(
        {
          desired: { normalAutoUpdateMode: "manual" },
          current: active,
          previous: target,
          securityCatalog: {
            ...verification(),
            confirmedUntil: Date.parse("2026-12-04"),
          },
        },
        `RENDERER_IMAGE=${runtimeImageId}\n`,
      );
      fixture.allowApply = true;
      if (path === "apply")
        await manager.apply({
          selector: { mode: "digest", value: digest },
          languages,
        });
      else await manager.rollback();
      expect(saved().current?.baseDigest).toBe(digest);
      expect(fixture.audit.at(-1)).toMatchObject({
        securityUpdate: { fixedDigest: digest, cves: advisory.cves },
        securityActivationTarget: { baseDigest: digest, runtimeImageId },
        securityUpdateOutcomes: { activation: "succeeded" },
      });
    },
  );

  it.each([
    oldSelector,
    { mode: "monthly", value: "2026-12" },
    { mode: "date", value: "2026-12-03" },
    { mode: "revision", value: "2026-12-03-r2" },
    { mode: "digest", value: differentDigest },
  ])(
    "requires separate consent to replace a fixed $mode Base",
    async (selector) => {
      const { manager, fixture, pulls, saved } = await managerFixture(
        {
          current: { ...active, selector },
          desired: {
            selector,
            normalAutoUpdateMode: "manual",
            securityAutoUpdateEnabled: false,
            languages,
          },
        },
        `RENDERER_IMAGE=${runtimeImageId}\n`,
      );
      fixture.advisoryResult = verification();
      await manager.refresh();
      expect(pulls).toEqual([]);
      const chosen = saved().desired.selector;
      await manager.setPolicy({ securityAutoUpdateEnabled: true });
      await manager.refresh();
      expect(pulls).toEqual([digestRef]);
      expect(saved().desired.selector).toEqual(chosen);
      expect(saved().current?.updateReason).toBe("security");
    },
  );

  it.each(["manual", "daily", "weekly", "monthly", null])(
    "uses the signed digest directly with normal mode %s",
    async (mode) => {
      const { manager, requests, pulls, validated, fixture, saved } =
        await setup(mode);
      await manager.refresh();
      expect(requests).toEqual([]);
      expect(pulls).toEqual([digestRef]);
      expect(validated).toEqual(["local-runtime"]);
      const securityUpdate = {
        advisoryIds: [advisory.id],
        cves: advisory.cves,
        fromDigest: differentDigest,
        fixedDigest: digest,
        catalogDigest,
      };
      expect(saved()).toMatchObject({
        desired: { selector: oldSelector, normalAutoUpdateMode: mode },
        current: {
          selector: { mode: "digest", value: digest },
          updateReason: "security",
          securityUpdate,
        },
        previous: active,
      });
      expect(fixture.auditAtPull).toMatchObject({
        securityUpdate,
        securityUpdateOutcomes: {
          pull: "running",
          validation: "pending",
          activation: "pending",
        },
      });
      expect(fixture.audit.at(-1)).toMatchObject({
        securityUpdate,
        securityUpdateOutcomes: {
          pull: "succeeded",
          validation: "succeeded",
          activation: "succeeded",
        },
      });
      expect(manager.updatePolicyView()).toMatchObject({
        securityAutoUpdateStatus: "security-update-applied",
      });
      fixture.fingerprint = "updated-renderer";
      await manager.reconcile();
      expect(saved().current).toMatchObject({
        baseDigest: digest,
        securityUpdate,
      });
      expect(pulls).toEqual([digestRef]);
    },
  );

  it("blocks a later affected normal candidate using the catalog persisted across restart", async () => {
    const installed = await setup();
    await installed.manager.refresh();
    const stored = installed.saved();
    const { manager, fixture, published, pulls, log, validated } =
      await managerFixture(
        {
          ...stored,
          desired: { ...stored.desired, securityAutoUpdateEnabled: false },
        },
        `RENDERER_IMAGE=${runtimeImageId}\n`,
      );
    fixture.day = advisory.expiresAt;
    const [tag] = currentPeriodTags(new Date(fixture.day));
    if (!tag) throw new Error("Missing weekly tag for the fixture date");
    fixture.registryManifests.set(tag, oldManifest);
    published.add(tag);
    await manager.refresh();
    expect(pulls).toEqual([differentRef]);
    expect(validated).toEqual([]);
    expect(manager.state.current?.baseDigest).toBe(digest);
    expect(log.join("")).toContain(
      "lacks signed evidence for the installed CVEs",
    );
  });

  it.each(["daily", "weekly", "monthly", "manual"])(
    "does not apply a signed fix with security disabled in %s and a missing normal target",
    async (mode) => {
      const { manager, fixture, published, pulls, saved } = await setup(
        mode,
        false,
      );
      published.clear();
      await manager.refresh();
      expect(fixture.advisoryChecks).toBe(0);
      expect(saved().current?.baseDigest).toBe(active.baseDigest);
      expect(pulls).toEqual([]);
    },
  );

  it("does not apply evidence for a different running digest", async () => {
    const { manager, fixture, pulls } = await setup("manual");
    fixture.advisoryResult = verification([
      { ...advisory, affected: { digests: [`sha256:${"7".repeat(64)}`] } },
    ]);
    await manager.refresh();
    expect(pulls).toEqual([]);
    expect(manager.updatePolicyView()).toMatchObject({
      securityAutoUpdateStatus: "no-applicable-advisory",
    });
  });

  it.each([false, true])(
    "fails a negative match after live Runtime drift (installed fix: %s)",
    async (installed) => {
      const { manager, fixture, requests, pulls } = await setup();
      if (installed) await manager.refresh();
      fixture.advisoryResult = verification([]);
      fixture.wrongRunningRuntime = true;
      await expect(manager.refresh()).rejects.toThrow(
        "Running Runtime does not match",
      );
      expect(manager.updatePolicyView()).toMatchObject({
        securityAutoUpdateStatus: "advisory-check-failed",
      });
      expect(requests).toEqual([]);
      expect(pulls).toEqual(installed ? [digestRef] : []);
    },
  );

  it("stops refresh when an advisory range cannot be evaluated", async () => {
    const { manager, fixture, requests, pulls } = await managerFixture(
      {
        current: { ...active, snapshotDate: "2026-02-30" },
        desired: { ...policy.freshImageUpdatePolicy, languages },
      },
      `RENDERER_IMAGE=${runtimeImageId}\n`,
    );
    fixture.snapshotDates.set(differentRef, "2026-02-30");
    fixture.advisoryResult = verification([
      {
        ...advisory,
        affected: {
          snapshotRange: { from: "2026-12-01", through: "2026-12-04" },
        },
      },
    ]);
    await manager.refresh();
    expect(manager.updatePolicyView()).toMatchObject({
      securityAutoUpdateStatus: "base-unidentified",
    });
    expect(requests).toEqual([]);
    expect(pulls).toEqual([]);
  });

  it("keeps a signed fix on an unlisted normal digest and accepts signed coverage later", async () => {
    const { manager, fixture, pulls, saved } = await setup("daily");
    await manager.refresh();
    const nextManifest = JSON.stringify({
      schemaVersion: 2,
      mediaType,
      next: true,
    });
    const nextDigest = `sha256:${createHash("sha256").update(nextManifest).digest("hex")}`;
    const nextRef = `${imageRepository}@${nextDigest}`;
    fixture.registryManifests.set("latest", nextManifest);
    fixture.published.add("latest");
    await manager.refresh();
    expect(pulls).toEqual([digestRef, nextRef]);
    expect(saved().current).toMatchObject({
      baseDigest: digest,
      securityUpdate: { cves: advisory.cves },
    });

    const coverage = { ...advisory, id: "LR-TEST-2", fixedDigest: nextDigest };
    fixture.advisoryResult = verification([advisory, coverage]);
    await manager.refresh();
    expect(pulls).toEqual([digestRef, nextRef, nextRef]);
    expect(saved().current).toMatchObject({
      baseDigest: nextDigest,
      updateReason: "normal",
      securityUpdate: { cves: advisory.cves, advisoryIds: [coverage.id] },
    });
  });

  it.each(["already active", "selected by normal refresh"])(
    "records all signed CVE requirements for a fix %s and retains them across restart",
    async (path) => {
      const current =
        path === "already active"
          ? {
              ...active,
              baseDigest: digest,
              baseRef: digestRef,
              runtimeBuildProof: {
                version: 1,
                runtimeImageId,
                baseImageId: imageId,
                baseDigest: digest,
              },
            }
          : active;
      const configured = `RENDERER_IMAGE=${runtimeImageId}\n`;
      const initial = await managerFixture(
        {
          current,
          desired: {
            normalAutoUpdateMode: "daily",
            securityAutoUpdateEnabled: true,
            languages,
          },
        },
        configured,
      );
      const fix = {
        ...advisory,
        affected: { digests: [`sha256:${"8".repeat(64)}`] },
      };
      const extraFix = {
        ...fix,
        id: "LR-TEST-EXTRA",
        cves: ["CVE-2026-54321"],
      };
      const verified = verification([fix, extraFix]);
      initial.fixture.advisoryResult = verified;
      initial.published.add("latest");
      if (path === "already active")
        initial.fixture.registryManifests.set("latest", oldManifest);
      await initial.manager.refresh();
      expect(initial.pulls).toEqual([
        path === "already active" ? differentRef : digestRef,
      ]);
      expect(initial.saved().current).toMatchObject({
        baseDigest: digest,
        securityUpdate: {
          fixedDigest: digest,
          cves: [...fix.cves, ...extraFix.cves],
          advisoryIds: [fix.id, extraFix.id],
          catalogDigest,
        },
      });

      const restarted = await managerFixture(initial.saved(), configured);
      restarted.fixture.advisoryResult = verified;
      restarted.fixture.registryManifests.set("latest", oldManifest);
      restarted.published.add("latest");
      await restarted.manager.refresh();
      expect(restarted.pulls).toEqual([differentRef]);
      expect(restarted.saved().current?.baseDigest).toBe(digest);
    },
  );

  it.each(["head", "expiry"] as const)(
    "fences activation when the advisory %s changes after journal and env preparation",
    async (change) => {
      const { manager, fixture, saved } = await setup();
      fixture.useActivationJournal = true;
      fixture.changeDuringEnvPreparation = change;
      await expect(manager.refresh()).rejects.toThrow(
        change === "head" ? "publication head changed" : "has expired",
      );
      expect(saved().current).toMatchObject(active);
      expect(fixture.envSwitches).toEqual([]);
      expect(fixture.journal).toBeUndefined();
      expect(fixture.audit.at(-1)).toMatchObject({
        securityUpdateOutcomes: {
          pull: "succeeded",
          validation: "succeeded",
          activation: "failed",
        },
      });
      if (change === "head") {
        expect(saved().securityCatalog?.confirmedUntil).toBeNull();
        await manager.recover();
        expect(saved().securityCatalog?.confirmedUntil).toBeNull();
        expect(manager.runningAffectedImage()).toMatchObject({
          advisoryIds: [advisory.id],
        });
      }
    },
  );

  it("requires an explicit rollback override before dropping signed CVE coverage", async () => {
    const { manager, fixture, saved } = await setup();
    await manager.refresh();
    const fixed = saved().current;
    expect(fixed?.baseDigest).toBe(digest);
    await expect(manager.rollback()).rejects.toThrow(
      "requires an explicit security override",
    );
    await expect(manager.rollback(false)).rejects.toThrow(
      "requires an explicit security override",
    );
    expect(saved().current).toEqual(fixed);
    expect(fixture.audit.at(-1)).not.toHaveProperty("securityOverride");
    await manager.rollback(true);
    expect(saved().current?.baseDigest).toBe(differentDigest);
    expect(saved().current?.securityUpdate).toBeUndefined();
    expect(fixture.audit.at(-1)).toMatchObject({
      securityOverride: {
        fromDigest: digest,
        targetDigest: differentDigest,
        cves: advisory.cves,
        securityUpdateOperationId: fixed?.securityUpdate?.operationId,
      },
    });
  });

  it("retains requirements learned after the same-Base rollback Runtime was built", async () => {
    const installed = await setup();
    await installed.manager.refresh();
    const state = installed.saved();
    const runtime = state.current;
    if (!runtime?.securityUpdate) throw new Error("Missing installed fix");
    const cves = [...advisory.cves, "CVE-2026-98765"];
    const { manager, saved } = await managerFixture({
      ...state,
      current: {
        ...runtime,
        securityUpdate: { ...runtime.securityUpdate, cves },
      },
      previous: runtime,
    });
    await manager.rollback();
    expect(saved().current?.securityUpdate).toMatchObject({ cves });
  });

  it("preserves the fix on manual reapply and audits an explicit owner override", async () => {
    const { manager, fixture, saved } = await setup();
    await manager.refresh();
    await manager.apply({ selector: oldSelector, languages });
    expect(saved().current).toMatchObject({
      baseDigest: digest,
      securityUpdate: { cves: advisory.cves },
    });

    fixture.allowApply = true;
    const input = {
      selector: { mode: "digest", value: differentDigest },
      languages,
    };
    await expect(manager.apply(input)).rejects.toThrow(
      "requires an explicit security override",
    );
    await manager.apply({ ...input, overrideSecurityUpdate: true });
    expect(saved().current).toMatchObject({ baseDigest: differentDigest });
    expect(saved().current?.securityUpdate).toBeUndefined();
    expect(fixture.audit.at(-1)).toMatchObject({
      securityOverride: {
        fromDigest: digest,
        targetDigest: differentDigest,
        cves: advisory.cves,
      },
    });
  });

  it("durably attributes a failed pull of a long-lived authorized fix", async () => {
    const { manager, fixture, requests } = await setup();
    fixture.day = "2027-02-15T12:00:00Z";
    fixture.advisoryResult = {
      ...verification(),
      catalog: {
        ...verification().catalog,
        publishedAt: fixture.day.replace("Z", ".000Z"),
      },
    };
    fixture.pullFailure = true;
    await expect(manager.refresh()).rejects.toThrow("Registry pull failed");
    const securityUpdate = {
      advisoryIds: [advisory.id],
      cves: advisory.cves,
      fromDigest: differentDigest,
      fixedDigest: digest,
      catalogDigest,
    };
    expect(fixture.auditAtPull).toMatchObject({
      securityUpdate,
      securityUpdateOutcomes: {
        pull: "running",
        validation: "pending",
        activation: "pending",
      },
    });
    expect(fixture.audit.at(-1)).toMatchObject({
      securityUpdate,
      securityUpdateOutcomes: {
        pull: "failed",
        validation: "pending",
        activation: "pending",
      },
    });
    expect(manager.state.current).toMatchObject(active);
    expect(requests).toEqual([]);
  });

  it.each([
    ["signature", "Signature verification failed", "advisory-check-failed"],
    [
      "head during build",
      "Advisory publication head changed",
      "security-update-failed",
    ],
    ["activation", "Could not activate the Runtime", "security-update-failed"],
    [
      "expiry during build",
      "Applicable signed advisory has expired",
      "security-update-failed",
    ],
    [
      "active runtime",
      "Running Runtime does not match",
      "advisory-check-failed",
    ],
    [
      "digest",
      "Pulled Base does not match the requested registry digest",
      "security-update-failed",
    ],
    ["runtime", "Runtime validation failed", "security-update-failed"],
  ] as const)(
    "keeps the active Base and stops refresh on %s failure",
    async (kind, message, status) => {
      const { manager, fixture, requests, pulls } = await setup();
      if (kind === "signature") fixture.advisoryResult = new Error(message);
      if (kind === "expiry during build") fixture.expireDuringValidation = true;
      if (kind === "active runtime") fixture.wrongRunningRuntime = true;
      if (kind === "digest") fixture.repoDigests = [differentRef];
      if (kind === "runtime") fixture.invalidRuntime = true;
      if (kind === "head during build")
        fixture.changeHeadDuringValidation = true;
      if (kind === "activation") fixture.activationFailure = true;
      await expect(manager.refresh()).rejects.toThrow(message);
      expect(manager.state.current).toMatchObject(active);
      expect(requests).toEqual([]);
      expect(pulls).toEqual(
        status === "security-update-failed" ? [digestRef] : [],
      );
      expect(manager.updatePolicyView()).toMatchObject({
        securityAutoUpdateStatus: status,
      });
    },
  );
});

it.each(["weekly", "monthly"] as const)(
  "rejects a repointed %s tag before pulling",
  async (mode) => {
    const { manager, fixture, published, pulls } = await managerFixture(
      {
        desired: {
          normalAutoUpdateMode: mode,
          securityAutoUpdateEnabled: false,
        },
        current: active,
      },
      `RENDERER_IMAGE=${runtimeImageId}\n`,
    );
    const [week, month] = currentPeriodTags(new Date(fixture.day));
    const tag = mode === "weekly" ? week : month;
    if (!tag) throw new Error("Missing period tag");
    published.add(tag);
    fixture.recordedPeriodDigest.set(tag, differentDigest);
    await expect(manager.refresh()).rejects.toThrow(
      "does not match its recorded period pin",
    );
    expect(pulls).toEqual([]);
    fixture.recordedPeriodDigest.set(tag, digest);
    await manager.refresh();
    expect(pulls).toEqual([digestRef]);
  },
);
