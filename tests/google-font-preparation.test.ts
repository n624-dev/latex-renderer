import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type { RequestOptions } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import { inspectionFrame } from "@latex-renderer/database/font-handoff";
import { sha256Hex } from "@latex-renderer/shared";
import * as dispatch from "../packages/renderer-core/src/font-dispatch.js";
import { prepareGoogleFonts } from "../packages/renderer-core/src/google-font-preparation.js";
import { googleFontFamily } from "../packages/renderer-core/src/google-fonts.js";
import { fixture } from "./fixtures/google-fonts.js";
import { runtime } from "./fixtures/official-font-pack.js";
import { blob } from "./helpers/font-evidence.js";
import { defined } from "./helpers/assert-defined.js";

const ip = "104.18.32.47";
const lookup = vi.fn(() => Promise.resolve([{ address: ip, family: 4 }]));
vi.mock("node:dns/promises", () => ({ lookup: () => lookup() }));
let respond: (path: string) => string;
vi.mock("node:https", async (original) => ({
  ...(await original<typeof import("node:https")>()),
  request(options: RequestOptions, receive: (response: Readable) => void) {
    const request = Object.assign(new EventEmitter(), {
      destroy(error: Error) {
        request.emit("error", error);
        request.emit("close");
      },
      end() {
        const body = respond(defined(options.path));
        const response = Object.assign(Readable.from([Buffer.from(body)]), {
          statusCode: 200,
          complete: true,
          headers: {},
          headersDistinct: {},
        });
        response.once("close", () => request.emit("close"));
        receive(response);
      },
    });
    queueMicrotask(() =>
      request.emit("socket", { authorized: true, remoteAddress: ip }),
    );
    return request;
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  lookup.mockClear();
});

let clock = 0;
function setup(names = ["Test-Bold", "Test-Regular"]) {
  clock += 120_000;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  const storageRoot = mkdtempSync(join(tmpdir(), "google-preparation-"));
  const db = new RendererDatabase(join(storageRoot, "db"));
  const controller = new AbortController();
  onTestFinished(() => {
    controller.abort();
    db.close();
    rmSync(storageRoot, { recursive: true, force: true });
  });
  db.migrate();
  db.users.insertInvitation({
    id: "user",
    role: "user",
    displayName: "User",
    createdBy: "test",
    timestamp: "date",
  });
  const source = fixture();
  const { review, bodies } = source;
  const replies = fixture().review.styles;
  const regular = defined(review.styles[0]);
  regular.record.path = "ofl/test/Regular.otf";
  regular.record.entry.filename = "Regular.otf";
  for (const { inspection } of [regular, defined(replies[0])]) {
    inspection.filename = "Regular.otf";
    defined(inspection.faces[0]).outlines = "cff";
  }
  bodies[0] = defined(bodies[0]).replace("Regular.ttf", "Regular.otf");
  review.metadata = blob(bodies[0]);
  for (const { record } of review.styles) {
    defined(record.entry.license).rights.subsetPdf = "allow";
    record.chargedBytes = 8192;
  }
  const input = source.approved();
  const view = googleFontFamily(input).forActor(() => "acquire", true);
  const grant = {
    preparationId: "operation",
    actor: { userId: "user", id: "user", type: "user" },
    credentialSha256: sha256Hex("credential"),
    approvedSha256: input.approvedSha256,
    expiresAt: Date.now() + 60_000,
    revoked: false,
  };
  type Owner = Parameters<typeof prepareGoogleFonts>[1];
  const state: NonNullable<ReturnType<Owner["current"]>> = {
    actor: { ...grant.actor },
    credentialSha256: grant.credentialSha256,
    authorize: () => "acquire",
    enabledSources: ["google-fonts"],
    administrator: false,
    scope: "private",
    phase: "preparation",
    origin: "document",
    inputDigest: sha256Hex("document"),
    runtimeDigest: runtime,
    thirdParty: false,
    outputs: ["pdf"],
    selected: [],
    scopes: new Set([
      "render:create",
      "render:project:read",
      "render:fonts:read",
      "render:fonts:write",
    ]),
    report: {
      engine: "lualatex",
      truncated: false,
      candidates: [],
      selectionIssues: [],
      unavailable: [],
      items: names.map((name, index) => ({
        name,
        path: "main.tex",
        line: index + 1,
        command: "\\setmainfont",
        status: "missing",
        runtime: "not_found",
        candidates: [],
      })),
    },
    local: {
      runtimeDigest: runtime,
      requests: new Map(
        names.map((name, index) => [index, { catalogue: view.matches(name) }]),
      ),
    },
  };
  const owner = {
    db,
    storageRoot,
    maxUserStorageBytes: 16384,
    current: () => state,
  };
  const run = () =>
    prepareGoogleFonts(
      "operation",
      owner,
      { current: () => grant, load: () => input },
      defined(process.geteuid?.()),
      controller.signal,
    );
  const paths: string[] = [];
  const prefix = "/google/fonts/" + review.commit + "/ofl/test/";
  const responses = [...bodies, "Regular" + review.commit];
  const recorded = new Map(
    ["METADATA.pb", "OFL.txt", "NOTICE", "Bold.ttf", "Regular.otf"].map(
      (name, i) => [prefix + name, defined(responses[i])],
    ),
  );
  const claim = () =>
    db.raw
      .prepare("SELECT released,reserved_bytes FROM font_preparation_claims")
      .get();
  const holds: unknown[] = [];
  respond = (path) => {
    paths.push(path);
    holds.push(claim());
    return defined(recorded.get(path));
  };
  // Separate recorded Worker observations from the authority's mutable input.
  const batch = vi
    .spyOn(dispatch, "dispatchFontFrames")
    .mockImplementation((_dir, _uid, inputs) =>
      Promise.resolve(
        inputs.map(({ declaration }) => {
          const { inspection } = defined(
            replies.find(
              ({ inspection }) => inspection.filename === declaration.filename,
            ),
          );
          return {
            inspection,
            frame: Buffer.from(
              inspectionFrame(
                inspection.filename.slice(-3),
                inspection.output,
                inspection.faces,
              ),
            ),
          };
        }),
      ),
    );
  async function preview() {
    const p = await run();
    if (typeof p === "string") throw new Error(p);
    return { ...p, accept: () => p.confirm(state.actor, p.digest) };
  }
  function empty() {
    expect(db.raw.prepare("SELECT * FROM font_versions").all()).toEqual([]);
    expect(db.fonts.pendingBytes()).toBe(0);
  }
  return {
    run,
    preview,
    grant,
    state,
    input,
    controller,
    batch,
    replies,
    db,
    storageRoot,
    paths,
    holds,
    claim,
    empty,
    recorded,
    prefix,
  };
}

it("claims before transfer, reads shared terms once and stages one ordered private batch", async () => {
  const f = setup();
  const p = await f.preview();
  const duplicate = await f.preview();
  expect(f.claim()).toBeUndefined();
  expect(lookup).not.toHaveBeenCalled();
  expect(p.plan.files.map((file) => file.reviewSha256)).toEqual([
    f.grant.approvedSha256,
    f.grant.approvedSha256,
  ]);
  expect(await p.accept()).toBe("attempted");
  expect(await duplicate.accept()).toBe("blocked");
  expect(f.paths).toEqual([...f.recorded.keys()]);
  expect(f.holds).toEqual(
    Array(5).fill({ released: 0, reserved_bytes: 16384 }),
  );
  expect(f.batch).toHaveBeenCalledOnce();
  expect(
    defined(f.batch.mock.calls[0])[2].map(({ bytes }) => bytes.toString()),
  ).toEqual(
    f.input.review.styles
      .slice()
      .reverse()
      .map(
        ({ record }) =>
          defined(record.entry.faces[0]).style + f.input.review.commit,
      ),
  );
  expect(
    f.db.raw
      .prepare(
        "SELECT state,scope,owner_user_id,filename FROM font_versions ORDER BY filename",
      )
      .all(),
  ).toEqual(
    ["Bold.ttf", "Regular.otf"].map((filename) => ({
      filename,
      state: "staging",
      scope: "private",
      owner_user_id: "user",
    })),
  );
  expect(f.db.fonts.list("user")).toEqual([]);
  const stored = (hash: string) =>
    existsSync(join(f.storageRoot, "fonts", hash));
  expect(stored(f.input.review.metadata.sha256)).toBe(false);
  for (const hash of f.input.evidence.keys()) expect(stored(hash)).toBe(true);
});

it("only retrieves the confirmed style and its own proof", async () => {
  const f = setup(["Test-Bold", "Test-Bold"]);
  expect(await (await f.preview()).accept()).toBe("attempted");
  expect(f.paths).toEqual([...f.recorded.keys()].slice(0, 4));
  expect(defined(f.batch.mock.calls[0])[2]).toHaveLength(1);
  const unused = defined(
    defined(f.input.review.styles[0]).record.entry.license,
  );
  expect(existsSync(join(f.storageRoot, "fonts", unused.evidence.sha256))).toBe(
    false,
  );
});

it.each([
  "owner",
  "credential",
  "expired",
  "revoked",
  "digest",
  "permission",
  "capacity",
  "policy",
  "plan",
])("blocks changed %s before DNS", async (change) => {
  const f = setup();
  const p = await f.preview();
  if (change === "owner") f.grant.actor.id = "other";
  if (change === "credential") f.state.credentialSha256 = sha256Hex("other");
  if (change === "expired") f.grant.expiresAt = Date.now() - 1;
  if (change === "revoked") f.grant.revoked = true;
  if (change === "digest") f.grant.approvedSha256 = sha256Hex("other");
  if (change === "permission") f.state.authorize = () => "read";
  if (change === "capacity") f.state.remainingBytes = 1;
  if (change === "policy") f.state.policy = "automatic";
  if (change === "plan")
    defined(p.plan.files[0]).entry.source.version = "c".repeat(40);
  expect(await p.accept()).toBe("blocked");
  expect(lookup).not.toHaveBeenCalled();
  expect(f.claim()).toBeUndefined();
  f.empty();
});

it("requires independent approval and local evidence even with a complete page", async () => {
  const f = setup();
  const digest = f.grant.approvedSha256;
  f.grant.approvedSha256 = sha256Hex("other");
  expect(await f.run()).toBe("blocked");
  f.grant.approvedSha256 = digest;
  f.input.evidence.clear();
  expect(await f.run()).toBe("blocked");
  expect(lookup).not.toHaveBeenCalled();
});

it.each(["cancel", "revoke", "licence", "original", "worker"])(
  "discards the whole attempt on %s",
  async (change) => {
    const f = setup();
    const p = await f.preview();
    if (change === "licence") f.recorded.set(f.prefix + "OFL.txt", "Changed\n");
    if (change === "original")
      f.recorded.set(f.prefix + "Regular.otf", "wrong");
    if (change === "worker")
      defined(defined(f.replies[0]).inspection.faces[0]).verticalMetrics = true;
    const read = respond;
    respond = (path) => {
      const body = read(path);
      if (path.endsWith("Bold.ttf")) {
        if (change === "cancel") f.controller.abort();
        if (change === "revoke") f.grant.revoked = true;
      }
      return body;
    };
    expect(await p.accept()).toBe(change === "cancel" ? "cancelled" : "failed");
    if (change === "cancel" || change === "revoke")
      expect(f.paths).toHaveLength(4);
    expect(f.batch).toHaveBeenCalledTimes(change === "worker" ? 1 : 0);
    expect(f.claim()).toMatchObject({ released: 1 });
    f.empty();
  },
);

it("binds the credential and approval window even across separate previews", async () => {
  const f = setup();
  const a = await f.preview();
  f.grant.credentialSha256 = f.state.credentialSha256 =
    sha256Hex("replacement");
  const b = await f.preview();
  f.grant.expiresAt += 1000;
  const c = await f.preview();
  expect(new Set([a.digest, b.digest, c.digest]).size).toBe(3);
  expect(await c.confirm(f.state.actor, b.digest)).toBe("blocked");
  expect(lookup).not.toHaveBeenCalled();
});

it("rechecks the grant after the Worker reply before exchanging the hold", async () => {
  const f = setup();
  const reply = defined(f.batch.getMockImplementation());
  f.batch.mockImplementationOnce(async (...args) => {
    const frames = await reply(...args);
    f.grant.revoked = true;
    return frames;
  });
  expect(await (await f.preview()).accept()).toBe("failed");
  expect(f.batch).toHaveBeenCalledOnce();
  expect(f.claim()).toMatchObject({ released: 1 });
  f.empty();
});
