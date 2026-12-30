import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import { DEFAULT_RESOURCE_LIMITS } from "@latex-renderer/shared";
import { checkFonts } from "../packages/renderer-core/src/font-check.js";
import { buildPreparationObservations } from "../packages/renderer-core/src/font-preparation-observations.js";
import { createFontPreparationViews } from "../packages/renderer-core/src/font-preparation-view.js";
import { planFor } from "../packages/renderer-core/src/font-preparation.js";
import { fontReviewStore } from "../packages/renderer-core/src/font-review-store.js";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import { RendererSourceStore } from "../packages/renderer-core/src/source-store.js";
import { defined } from "./helpers/assert-defined.js";
import {
  approvalFor,
  encode,
  now,
  otherRelease,
  release,
} from "./helpers/font-review.js";
import { fontDeclaration, testFont } from "./helpers/fonts.js";
import { sourcePipelineFixture } from "./helpers/source-pipeline.js";

type Owner = Parameters<typeof buildPreparationObservations>[0];
type Context = NonNullable<ReturnType<Owner["current"]>>;
const runtime = "sha256:" + "a".repeat(64);
const actor = {
  userId: "pipeline_user",
  scopes: ["mcp:read", "mcp:render"],
} as const;

async function fixture(text = String.raw`\setmainfont{Demo}`) {
  const f = await sourcePipelineFixture(
    {},
    {
      inProcess: true,
      authoringRuntime: runtime,
      authoringScopes: [],
    },
  );
  onTestFinished(f.close);
  const { database } = f;
  const reviews = new RendererDatabase(defined(database.raw.location()), {
    readonly: true,
  });
  onTestFinished(() => reviews.close());
  const sources = new RendererSourceStore(
    database,
    f.storage,
    DEFAULT_RESOURCE_LIMITS,
    20 * 1024 ** 2,
  );
  const environmentRoot = join(f.root, "environment");
  mkdirSync(environmentRoot, { recursive: true });
  const inventory = join(environmentRoot, "document-requirements.json");
  writeFileSync(
    inventory,
    JSON.stringify({
      version: 1,
      runtime,
      entries: "package\tfontspec\nfont\tRuntime\tRegular\t41\n",
    }),
  );
  writeFileSync(
    join(environmentRoot, "engines.json"),
    JSON.stringify({
      schemaVersion: 1,
      runtimeImage: runtime,
      engines: [
        { engine: "lualatex", pdf: true, svg: false, placement: false },
      ],
    }),
  );
  const source = await f.renders.createSource(actor, [
    { path: "main.tex", text },
  ]);
  const input = {
    sourceId: source.id,
    entrypoint: "main.tex",
    engine: "lualatex" as const,
    fontIds: Array<string>(),
  };
  const live: Context = {
    actor: { type: "user", id: actor.userId, userId: actor.userId },
    input,
    origin: "document",
    phase: "preparation",
    runtimeDigest: runtime,
    enabledSources: ["github-releases"],
    outputs: ["pdf"],
    scope: "private",
    thirdParty: false,
    scopes: new Set([
      "render:create",
      "render:project:read",
      "render:fonts:read",
      "render:fonts:write",
    ]),
    administrator: false,
    remainingBytes: 100000,
    deadline: 109,
  };
  const row = release();
  defined(row.record.entry.license).rights.subsetPdf = "allow";
  const approval = approvalFor(row);
  const state = { complete: true, approvals: [approval], time: now };
  const register = { now: () => state.time, current: () => state };
  const store = fontReviewStore(database, register);
  store.add(approval.pin, encode(row));
  const owner: Owner = {
    database,
    reviews,
    register,
    rendererVersion: runtime,
    environmentRoot,
    current: () => live,
    authorize: () => "acquire",
    availability: () => undefined,
  };
  const build = () => buildPreparationObservations(owner, sources);
  const fonts = new RendererFontStore(database, f.storage, 20 * 1024 ** 2, 0);
  const upload = (style: string, filename = style + ".ttf") =>
    fonts.upload(
      actor.userId,
      { ...fontDeclaration, filename },
      testFont(style),
    );
  return {
    f,
    sources,
    owner,
    live,
    input,
    build,
    approval,
    store,
    state,
    inventory,
    upload,
  };
}

it("binds the display to the observed deadline and rejects a changed document before claim", async () => {
  const { build, live, input, state } = await fixture();
  const { current } = defined(await build());
  const views = createFontPreparationViews({
    capacity: 1,
    now: () => state.time,
  });
  onTestFinished(views.dispose);
  const request = {
    authenticate: () => ({
      actor: live.actor,
      credentialId: "credential",
      connectionId: "connection",
    }),
    signal: new AbortController().signal,
  };
  const claims: string[] = [];
  const issue = (expiresAt: number) =>
    views.issue({
      ...request,
      preparationId: "offline",
      expiresAt,
      boundary: {
        current,
        claim(id) {
          claims.push(id);
          return false;
        },
        attempt: () => Promise.reject(new Error("Unexpected attempt")),
      },
    });
  expect(await issue(live.deadline + 1)).toEqual({
    status: "stopped",
    reason: "unavailable",
  });
  const view = await issue(live.deadline);
  expect(view).toMatchObject({
    status: "confirmation_required",
    expiresAt: live.deadline,
    details: { files: [{ filename: "Demo.ttf" }] },
  });
  live.input = { ...input, diagnosis: { characters: "A" } };
  expect(await views.confirm(view, request)).toEqual({
    status: "stopped",
    reason: "rejected",
  });
  expect(claims).toEqual([]);
});

it("refreshes a private snapshot under a write lock and leaves both read-only reports unchanged", async () => {
  const { owner, live, input, build, sources, approval } =
    await fixture(String.raw`\usepackage{fontspec}
\fontspec{Runtime}
\setmainfont{Demo}`);
  const read = () =>
    checkFonts(owner, sources, live.actor, {
      ...input,
      diagnosis: { characters: "A" },
    });
  const original = await read();
  const legacy = await checkFonts(owner, sources, live.actor, input);
  live.input = { ...input, diagnosis: { characters: "A" } };
  const { current } = defined(await build());
  const snapshot = defined(owner.database.transaction(current));
  expect(snapshot.report).toEqual(legacy);
  expect(snapshot.local.requests?.get(0)?.coverage?.state).toBe("installed");
  expect(snapshot.local.requests?.get(1)?.packageRequirement?.state).toBe(
    "installed",
  );
  expect(planFor("offline", snapshot)?.files).toMatchObject([
    { reviewSha256: approval.sha256 },
  ]);
  snapshot.report.items.reverse();
  defined(snapshot.local.requests?.get(1)?.catalogue).complete = false;
  expect(current()?.local.requests?.get(1)?.catalogue?.complete).toBe(true);
  expect(current()?.report).toEqual(legacy);
  expect(await read()).toEqual(original);
  expect(original.diagnosis?.items[1]).toEqual({
    state: "missing",
    guidance: { action: "not_checked" },
  });
  expect(await checkFonts(owner, sources, live.actor, input)).toEqual(legacy);
});

it("rejects a different owner, changed input, runtime evidence, log origin and Fontsource", async () => {
  const { live, build, input, inventory } = await fixture();
  const { current } = defined(await build());
  const original = structuredClone(live);
  for (const patch of [
    { actor: { type: "user", id: "pipeline_other", userId: "pipeline_other" } },
    {
      actor: {
        ...live.actor,
        type: "service_account",
        id: "pipeline_account_0",
      },
    },
    { input: { ...input, engine: "xelatex" } },
    { input: { ...input, diagnosis: { characters: "A" } } },
    { runtimeDigest: "sha256:" + "b".repeat(64) },
    { origin: "log" },
    { enabledSources: ["github-releases", "fontsource"] },
  ]) {
    Object.assign(live, patch);
    expect(current()).toBeUndefined();
    if (
      "origin" in patch ||
      "enabledSources" in patch ||
      patch.actor?.userId === "pipeline_other"
    )
      expect(await build()).toBeUndefined();
    Object.assign(live, original);
  }
  expect(current()).toBeDefined();
  writeFileSync(inventory, "{}");
  expect(current()).toBeUndefined();
  expect(await build()).toBeUndefined();
});

it("binds the saved revision, recorded pins and project owner", async () => {
  const { f, input, build, live, upload } = await fixture();
  const font = await upload("Regular");
  const projectId = f.renders.createProject(actor, "Fonts").id;
  const revisionId = f.renders.attachProjectRevision(actor, {
    ...input,
    projectId,
    displayName: "Test",
    originalFilename: "main.tex",
    outputs: ["pdf"],
    fontIds: [font.id],
  }).id;
  const direct = defined(await build()).current();
  live.input = { projectId, revisionId };
  const { current } = defined(await build());
  expect(current()?.selected).toMatchObject([{ id: font.id }]);
  expect(current()?.selectedFaceCount).toBe(1);
  expect(current()?.inputDigest).not.toEqual(direct?.inputDigest);
  const savedActor = live.actor;
  live.actor = { type: "user", userId: "pipeline_other", id: "pipeline_other" };
  expect(current()).toBeUndefined();
  expect(await build()).toBeUndefined();
  live.actor = savedActor;
  f.database.raw
    .prepare("DELETE FROM revision_fonts WHERE revision_id=?")
    .run(revisionId);
  expect(current()).toBeUndefined();
});

it("keeps selection and candidate positions bound to live usable evidence", async () => {
  const { input, build, owner, upload } = await fixture(
    String.raw`\fontspec{Regular.ttf}\fontspec{Bold.ttf}\fontspec{Demo}`,
  );
  const regular = await upload("Regular");
  const bold = await upload("Bold");
  input.fontIds.push(regular.id, bold.id);
  expect(await build()).toBeUndefined();
  const usable: Owner["availability"] = ({ userId }, candidate) => {
    const { id, face } = candidate;
    const { sha256, size, scope } = owner.database.fonts.inspect(userId, id);
    return {
      stage: "usable",
      id,
      scope,
      faceIndex: face.index,
      state: "ready",
      output: { sha256, size },
      runtimeDigest: runtime,
      engine: "lualatex",
    };
  };
  owner.availability = usable;
  const { current } = defined(await build());
  expect(current()?.report.candidates.map((c) => c.id)).toEqual(input.fontIds);
  input.fontIds.reverse();
  expect(current()).toBeUndefined();
  expect(
    defined(await build())
      .current()
      ?.report.candidates.map((c) => c.id),
  ).toEqual(input.fontIds);
  input.fontIds.reverse();
  owner.availability = (...args) => ({
    ...defined(usable(...args)),
    id: bold.id,
  });
  expect(current()).toBeUndefined();
  owner.availability = () => undefined;
  expect(current()).toBeUndefined();
});

it("drops incomplete, conflicting, withdrawn and expired independent reviews", async () => {
  const { build, state, owner, store, approval } = await fixture();
  const { current } = defined(await build());
  const register = owner.register;
  owner.register = { now: () => register.now(), current: () => undefined };
  expect(await build()).toBeUndefined();
  owner.register = register;
  state.complete = false;
  expect(current()).toBeUndefined();
  state.complete = true;
  state.approvals = [];
  expect(current()).toBeUndefined();
  state.approvals = [approval];
  owner.authorize = () => "read";
  expect(current()).toBeUndefined();
  owner.authorize = () => "acquire";
  state.time = 109;
  expect(current()).toBeUndefined();
  state.time = 110;
  expect(current()).toBeUndefined();
  state.time = now;
  expect(current()).toBeDefined();
  const conflict = otherRelease("distinct");
  const other = approvalFor(conflict);
  state.approvals.push(other);
  expect(current()).toBeUndefined();
  store.add(other.pin, encode(conflict));
  expect(current()).toBeUndefined();
  state.approvals.pop();
  store.revoke(other.pin, other.sha256);
  expect(current()).toBeDefined();
  store.revoke(approval.pin, approval.sha256);
  expect(current()).toBeUndefined();
});

it("rejects input changes across the async scan and a newly visible registration", async () => {
  const { build, input, upload } = await fixture(
    String.raw`\fontspec{Demo.ttf}`,
  );
  const pending = build();
  input.entrypoint = "other.tex";
  expect(await pending).toBeUndefined();
  input.entrypoint = "main.tex";
  const { current } = defined(await build());
  await upload("Regular", "Demo.ttf");
  expect(current()).toBeUndefined();
});
