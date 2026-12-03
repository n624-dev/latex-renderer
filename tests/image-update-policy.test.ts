import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { registryClient } from "../deploy/scripts/ghcr-base-publication.mjs";
import { currentPeriodTags } from "../deploy/scripts/ghcr-period-tags.mjs";
import * as policy from "../deploy/scripts/image-update-policy.mjs";
import { serverSetupEnvironmentFile } from "../deploy/scripts/server-setup-initial-host.mjs";
import {
  initialServerSetupDefaults,
  patchServerSetupReview,
} from "../packages/server-setup-core/src/index.mjs";

const source = readFileSync("deploy/scripts/image-manager.mjs", "utf8");
const declarations = [
  /const emptyState = [\s\S]*?\n\}\);/,
  ...[
    "loadState",
    "seedCurrentRuntimeIfNeeded",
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
    "securityAutoUpdateStatus",
    "refreshAutomaticUpdates",
    "assertPublicRegistryResponse",
    "setUpdatePolicy",
    "updatePolicyView",
    "legacyAutoUpdateFlag",
    "inspectBase",
    "snapshotDateFromRepository",
    "applyRuntime",
    "reconcileDesired",
    "rollback",
  ].map((name) => new RegExp(`(?:async )?function ${name}\\([\\s\\S]*?\\n\\}`)),
]
  .map((pattern) => {
    const declaration = source.match(pattern)?.[0];
    if (!declaration)
      throw new Error(`Missing Image Manager declaration ${pattern.source}`);
    return declaration;
  })
  .join("\n");

const imageRepository = "ghcr.io/fixture/texlive";
const imageId = `sha256:${"1".repeat(64)}`;
const runtimeImageId = `sha256:${"2".repeat(64)}`;
const mediaType = "application/vnd.oci.image.index.v1+json";
const oldSelector = { mode: "weekly", value: "2026-W48" };
const languages = ["collection-langenglish"];
const fingerprint = "renderer-fingerprint";
const manifest = JSON.stringify({ schemaVersion: 2, mediaType });
const digest = `sha256:${createHash("sha256").update(manifest).digest("hex")}`;
const digestRef = `${imageRepository}@${digest}`;
const differentRef = `${imageRepository}@sha256:${"3".repeat(64)}`;

type Selector = { mode: string; value: string | null };
type Desired = {
  selector?: Selector;
  languages?: string[];
  autoUpdate?: boolean;
  normalAutoUpdateMode?: string | null;
  securityAutoUpdateEnabled?: boolean | null;
};
type Current = {
  selector?: Selector;
  baseDigest?: string;
  baseRef?: string;
  baseImageId?: string;
  runtimeImageId?: string;
  rendererRuntimeFingerprint?: string;
  updateReason?: string;
  languages?: string[];
};
type State = {
  desired: Desired;
  current?: Current | null;
  previous?: Current | null;
};
type Manager = {
  refresh(): Promise<void>;
  seed(): Promise<void>;
  reconcile(): Promise<void>;
  rollback(): Promise<void>;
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

async function managerFixture(initial?: State, rendererEnvironment = "") {
  const requests: string[] = [];
  const pulls: string[] = [];
  const log: string[] = [];
  const validated: string[] = [];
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
    repoDigests: [differentRef, digestRef],
    fingerprint,
    invalidRuntime: false,
    active: false,
    storageFailure: "" as "" | "before-rename" | "after-rename",
    saved: () => JSON.parse(saved ?? "{}") as State,
  };
  class Clock extends Date {
    constructor(value = fixture.day) {
      super(value);
    }
  }
  const manager = await (runInNewContext(
    `(async () => {
    ${declarations}
    const statePath = "state.json";
    const repoRoot = "repo";
    const op = { id: "imgop_fixture" };
    const persistState = (value = state, renamed) => saveState(value, renamed);
    let state = await loadState();
    let mutationGate = Promise.resolve();
    let quiescing = false;
    const activateAndPersistState = async (op, previous, next) => {
      await persistState(next);
      state = next;
    };
    return {
      updatePolicyView, validateSelector,
      get state() { return state; },
      get quiescing() { return quiescing; },
      setPolicy(input) { return setUpdatePolicy(input); },
      refresh() { return refreshAutomaticUpdates(op); },
      seed() { return seedCurrentRuntimeIfNeeded(); },
      reconcile() { return reconcileDesired(op); },
      rollback() { return rollback(op); },
    };
  })()`,
    {
      get activeOperationId() {
        return fixture.active ? "imgop_active" : null;
      },
      registryClient,
      currentPeriodTags,
      imageRepository,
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
        return new Response(manifest, {
          headers: { "docker-content-digest": digest },
        });
      },
      ...policy,
      parseEnv,
      rendererEnv: "renderer.env",
      installedLanguageCollections: () => languages,
      legacyLanguageMigrationRequested: () => false,
      readFile(path: string) {
        if (path === "renderer.env")
          return Promise.resolve(rendererEnvironment);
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
      },
      dockerLogged(_: unknown, args: string[]) {
        if (args[0] === "pull" && args[1]) pulls.push(args[1]);
      },
      dockerCapture() {
        return JSON.stringify({
          Id: imageId,
          RepoDigests: fixture.repoDigests,
          Config: {
            Labels: {
              "org.opencontainers.image.title": "latex-renderer-texlive",
              "jp.n624.latex-renderer.texlive.repository":
                "https://archive.example/tlnet-archive/2026/12/03/tlnet",
              "jp.n624.latex-renderer.texlive.profile-kind":
                "language-neutral-maximal",
              "jp.n624.latex-renderer.base-kind": "texlive-only-v1",
            },
          },
        });
      },
      pullOrRebuildBase() {
        throw new Error("Unexpected legacy pull or local Base rebuild");
      },
      rendererRuntimeFingerprint: () => fixture.fingerprint,
      acquireRuntime(
        _: unknown,
        base: { ref: string },
        requestedLanguages: string[],
      ) {
        expect(base.ref).toBe(digestRef);
        return {
          ref: "local-runtime",
          imageId: runtimeImageId,
          rendererFingerprint: fixture.fingerprint,
          effectiveLanguages: requestedLanguages,
          source: "local-build",
        };
      },
      validateRuntime(_: unknown, ref: string) {
        validated.push(ref);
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
      const { manager, saved, published, requests } = await managerFixture(
        preparationState,
        contents,
      );
      await manager.seed();
      expect(saved().desired).toMatchObject({
        normalAutoUpdateMode: "weekly",
        securityAutoUpdateEnabled: true,
        languages,
      });
      published.add("latest");
      published.add("weekly-2026-W49");
      await manager.refresh();
      expect(requests.at(-1)).toContain("manifests/weekly-2026-W49");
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
    ["daily", "latest"],
    ["weekly", "weekly-2026-W49"],
    ["monthly", "monthly-2026-12"],
    ["manual", null],
  ] as const)(
    "keeps %s normal following independent of security consent",
    async (mode, tag) => {
      for (const enabled of [false, true]) {
        const { manager, requests, pulls, published, validated, log } =
          await managerFixture({
            desired: { selector: oldSelector, languages },
          });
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
            ? "awaiting-trusted-evidence"
            : "Security automatic update: disabled",
        );
        expect(requests).toEqual(
          tag ? ["/token", `/v2/fixture/texlive/manifests/${tag}`] : [],
        );
        expect(pulls).toEqual(tag ? [digestRef] : []);
        expect(validated).toEqual(tag ? ["local-runtime"] : []);
        expect(manager.state.desired.selector).toEqual(oldSelector);
        if (tag) {
          expect(manager.state.current).toMatchObject({
            selector:
              mode === "daily"
                ? { mode: "latest", value: null }
                : { mode, value: tag.slice(mode.length + 1) },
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
        selector: { mode: "weekly", value: "2026-W49" },
        baseDigest: digest,
        baseRef: digestRef,
        baseImageId: imageId,
        updateReason: "normal",
      },
      previous: { selector: oldSelector, runtimeImageId },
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
