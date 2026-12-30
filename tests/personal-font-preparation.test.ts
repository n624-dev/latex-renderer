import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { fontPreparationScopes } from "../packages/contracts/src/index.js";
import {
  RendererDatabase,
  pinnedFontIds,
  revisionFontIds,
} from "@latex-renderer/database";
import {
  DEFAULT_RESOURCE_LIMITS,
  nowIso,
  sha256Hex,
} from "@latex-renderer/shared";
import { authorizeLocalFontPreparation } from "../apps/internal-api/src/local-font-preparation.js";
import { requirePersonalFontPreparation } from "../packages/remote-mcp-core/src/oauth.js";
import { bindPersonalFontPreparation } from "../packages/renderer-core/src/personal-font-preparation.js";
import { RendererFontStore } from "../packages/renderer-core/src/font-store.js";
import { RendererSourceStore } from "../packages/renderer-core/src/source-store.js";
import { defined } from "./helpers/assert-defined.js";
import { allowNextFontShare } from "./helpers/font-evidence.js";
import { fontDeclaration, testFont } from "./helpers/fonts.js";
import { sourcePipelineFixture } from "./helpers/source-pipeline.js";

type Bind = Parameters<typeof bindPersonalFontPreparation>;
type Request = NonNullable<ReturnType<Bind[2]>>;
const userId = "pipeline_user";
const other = "pipeline_other";
const ordinary = { userId, scopes: ["mcp:read", "mcp:render"] } as const;
const actor = { userId, id: userId, type: "user" };
const forbidden = expect.objectContaining({ code: "FORBIDDEN" }) as Error;

async function fixture() {
  const f = await sourcePipelineFixture(
    {},
    {
      listenForHttp: false,
      renderScopes: [
        ...fontPreparationScopes,
        "render:fonts:prepare",
        "render:fonts:share",
      ],
    },
  );
  onTestFinished(f.close);
  const db = f.database;
  const peer = new RendererDatabase(defined(db.raw.location()));
  onTestFinished(() => peer.close());
  const sources = new RendererSourceStore(
    db,
    f.storage,
    DEFAULT_RESOURCE_LIMITS,
    20 * 1024 ** 2,
  );
  const store = new RendererFontStore(db, f.storage, 20 * 1024 ** 2, 0);
  const source = await f.renders.createSource(ordinary, [
    { path: "main.tex", text: String.raw`\fontspec{Bold.ttf}` },
  ]);
  const document = {
    sourceId: source.id,
    entrypoint: "main.tex",
    engine: "lualatex",
  } as const;
  const live: Request = {
    actor: { ...actor },
    ownerUserId: userId,
    scope: "private",
    thirdParty: false,
    policy: "confirm",
    engine: document.engine,
    input: document,
    selected: [],
  };
  const upload = async (style: string, owner = userId) => {
    const { id, sha256, size } = await store.upload(
      owner,
      { ...fontDeclaration, filename: style + ".ttf" },
      testFont(style),
    );
    return { id, output: { sha256, size } };
  };
  function select(...files: Request["selected"][number][]) {
    live.input = { ...document, fontIds: files.map(({ id }) => id) };
    live.selected = files;
  }
  function save(fontIds: string[]) {
    const projectId = f.renders.createProject(ordinary, "Fonts").id;
    const revisionId = f.renders.attachProjectRevision(ordinary, {
      ...document,
      projectId,
      displayName: "Test",
      originalFilename: "main.tex",
      outputs: ["pdf"],
      fontIds,
    }).id;
    return { projectId, revisionId };
  }
  const remote: Bind[3] = (target) => {
    requirePersonalFontPreparation(
      { userId, scopes: ["mcp:fonts:prepare"] },
      target,
    );
    return actor;
  };
  const local: Bind[3] = (target) => {
    const key = authorizeLocalFontPreparation(
      f.apiKeys,
      "Bearer " + defined(f.token),
      target,
    );
    return {
      type: "service_account",
      userId: key.userId,
      id: key.serviceAccountId,
    };
  };
  const bind = (authorize = remote) =>
    bindPersonalFontPreparation(db, sources, () => live, authorize);
  return { f, db, peer, store, live, upload, select, save, bind, local };
}

it("rechecks both grants and binds the same user and service account through the final transaction", async () => {
  const { db, peer, live, bind, local } = await fixture();
  const remote = bind();
  remote.requireCurrent();
  expect(() => remote.requireInTransaction(db)).toThrow(forbidden);
  expect(() => db.readSnapshot(() => remote.requireInTransaction(db))).toThrow(
    forbidden,
  );
  expect(() =>
    peer.transaction(() => remote.requireInTransaction(peer)),
  ).toThrow(forbidden);
  db.transaction(() => remote.requireInTransaction(db));
  expect(() => bind(local)).toThrow(forbidden);
  live.actor = { type: "service_account", id: "pipeline_account_0", userId };
  expect(() => bind()).toThrow(forbidden);
  const guard = bind(local);
  db.transaction(() => guard.requireInTransaction(db));
  peer.apiKeys.revokeForServiceAccount(live.actor.id, nowIso());
  expect(() => db.transaction(() => guard.requireInTransaction(db))).toThrow(
    forbidden,
  );
});

it("requires a new confirmation after a change to the owner or the server's intended use", async () => {
  const { db, peer, live, bind } = await fixture();
  const purpose = bind();
  live.thirdParty = true;
  expect(() => db.transaction(() => purpose.requireInTransaction(db))).toThrow(
    forbidden,
  );
  live.thirdParty = false;
  expect(purpose.requireCurrent).toThrow(forbidden);
  const version = bind();
  peer.raw
    .prepare("UPDATE users SET security_version=security_version+1 WHERE id=?")
    .run(userId);
  expect(() => db.transaction(() => version.requireInTransaction(db))).toThrow(
    forbidden,
  );
  const owner = bind();
  peer.raw.prepare("UPDATE users SET status='disabled' WHERE id=?").run(userId);
  expect(owner.requireCurrent).toThrow(forbidden);
});

it("rejects unknown use, owner mismatches, automatic preparation and lost Remote permission", async () => {
  const { f, live, bind } = await fixture();
  const initial = structuredClone(live);
  const foreign = await f.renders.createSource({ ...ordinary, userId: other }, [
    { path: "main.tex", text: "Other" },
  ]);
  for (const patch of [
    { ownerUserId: other },
    { ownerUserId: "" },
    { scope: "shared" },
    { scope: "unknown" },
    { thirdParty: true },
    { thirdParty: undefined },
    { thirdParty: 0 },
    { policy: "automatic" },
    { selected: undefined },
    { input: { ...initial.input, sourceId: foreign.id } },
  ]) {
    Object.assign(live, patch);
    expect(() => bind()).toThrow(forbidden);
    Object.assign(live, initial);
  }
  let permitted = true;
  const guard = bind((target) => {
    requirePersonalFontPreparation(
      { userId, scopes: permitted ? ["mcp:fonts:prepare"] : ["mcp"] },
      target,
    );
    return actor;
  });
  permitted = false;
  expect(guard.requireCurrent).toThrow(
    expect.objectContaining({ code: "INSUFFICIENT_SCOPE" }),
  );
  permitted = true;
  expect(guard.requireCurrent).toThrow(forbidden);
});

it("compares every ordered ID, hash and size, even for files absent from the report", async () => {
  const { live, upload, select, bind } = await fixture();
  const bold = await upload("Bold");
  const regular = await upload("Regular");
  select(bold, regular);
  const guard = bind();
  guard.requireCurrent();
  for (const selected of [
    [bold],
    [regular, bold],
    [bold, bold],
    [bold, { ...regular, output: bold.output }],
    [
      bold,
      {
        ...regular,
        output: { ...regular.output, size: regular.output.size + 1 },
      },
    ],
  ]) {
    live.selected = selected;
    expect(() => bind()).toThrow(forbidden);
  }
  select(bold, bold);
  expect(() => bind()).toThrow(forbidden);
  select(bold, { ...regular, id: "font_" + "0".repeat(32) });
  expect(() => bind()).toThrow(forbidden);
  select(bold, await upload("Bold"));
  expect(() => bind()).toThrow(forbidden);
  select(regular, bold);
  bind().requireCurrent();
  expect(guard.requireCurrent).toThrow(forbidden);
});

it("leaves foreign and shared registrations, bytes, normal diagnosis, saved pins and Jobs intact", async () => {
  const { f, db, store, upload, live, select, save, bind } = await fixture();
  db.raw.exec(
    "UPDATE users SET role='admin' WHERE id IN ('pipeline_user','pipeline_other')",
  );
  const regular = await upload("Regular");
  const foreign = await upload("Bold", other);
  allowNextFontShare(db, other);
  const shared = await upload("Bold", other);
  store.change(other, shared.id, "share");
  allowNextFontShare(db, userId);
  const ownShared = await upload("Bold");
  store.change(userId, ownShared.id, "share");
  const saved = save([shared.id]);
  const report = () =>
    f.renders.fontDependencies(ordinary, { ...saved, diagnosis: {} });
  const before = await report();
  expect(before.candidates).toContainEqual(
    expect.objectContaining({ id: shared.id, selected: true }),
  );
  const job = await f.renders.renderProjectRevision(
    ordinary,
    saved.projectId,
    saved.revisionId,
  );
  const directory = join(f.storage, "fonts");
  function inventory() {
    return {
      rows: db.raw.prepare("SELECT * FROM font_versions ORDER BY id").all(),
      evidence: db.raw
        .prepare("SELECT * FROM font_registration_evidence ORDER BY font_id")
        .all(),
      files: readdirSync(directory)
        .sort()
        .map((name) => [name, sha256Hex(readFileSync(join(directory, name)))]),
      job: pinnedFontIds(db, job.id),
      revision: revisionFontIds(db, saved.revisionId),
    };
  }
  const original = inventory();
  expect(original.job).toEqual([shared.id]);
  expect(original.revision).toEqual([shared.id]);
  for (const file of [foreign, shared, ownShared]) {
    select(regular, file);
    expect(() => bind()).toThrow(forbidden);
  }
  live.input = saved;
  live.selected = [shared];
  expect(() => bind()).toThrow(forbidden);
  expect(inventory()).toEqual(original);
  expect(await report()).toEqual(before);
});

it("does not treat an unrecorded revision as an explicit empty selection", async () => {
  const { peer, live, bind, save } = await fixture();
  const saved = save([]);
  live.input = saved;
  const guard = bind();
  peer.raw
    .prepare("UPDATE project_revisions SET created_at=? WHERE id=?")
    .run("2000-01-01T00:00:00.000Z", saved.revisionId);
  expect(guard.requireCurrent).toThrow(forbidden);
  expect(() => bind()).toThrow(forbidden);
});

it("refuses a change on another connection after confirmation and rolls back the enclosing write", async () => {
  const { db, peer, upload, select, bind } = await fixture();
  const regular = await upload("Regular");
  const bold = await upload("Bold");
  select(bold, regular);
  const guard = bind();
  guard.requireCurrent();
  const scope = peer.raw.prepare("UPDATE font_versions SET scope=? WHERE id=?");
  scope.run("shared", regular.id);
  const name = defined(db.users.get(userId)).display_name;
  expect(() =>
    db.transaction(() => {
      db.raw
        .prepare("UPDATE users SET display_name='uncommitted' WHERE id=?")
        .run(userId);
      guard.requireInTransaction(db);
    }),
  ).toThrow(forbidden);
  expect(db.users.get(userId)?.display_name).toBe(name);
  expect(db.fonts.inspect(userId, regular.id).scope).toBe("shared");
  scope.run("private", regular.id);
  expect(guard.requireCurrent).toThrow(forbidden);
  const fresh = bind();
  peer.fonts.change(defined(peer.users.get(userId)), bold.id, "disable");
  expect(fresh.requireCurrent).toThrow(forbidden);
});

it("requires recorded revision pins and rejects omissions and changes by another connection", async () => {
  const { db, peer, upload, save, live, bind } = await fixture();
  const files = [await upload("Regular"), await upload("Bold")].sort((a, b) =>
    a.id.localeCompare(b.id),
  );
  const saved = save(files.map(({ id }) => id));
  live.input = saved;
  live.selected = files.slice(0, 1);
  expect(() => bind()).toThrow(forbidden);
  live.selected = files;
  const guard = bind();
  db.transaction(() => guard.requireInTransaction(db));
  peer.raw
    .prepare("DELETE FROM revision_fonts WHERE revision_id=? AND font_id=?")
    .run(saved.revisionId, defined(files[1]).id);
  expect(() => db.transaction(() => guard.requireInTransaction(db))).toThrow(
    forbidden,
  );
  live.selected = files.slice(0, 1);
  expect(() => bind()).toThrow(forbidden);
});
