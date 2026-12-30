import { start as startReader } from "./helpers/font-load-reader.js";
import { personalRegistration } from "./helpers/local-font-registration.js";
import { ledgerTime } from "./fixtures/font-review-ledger.js";
import { describe, it, expect, onTestFinished, vi } from "vitest";
import {
  BrowserAuthenticationService,
  CSRF_COOKIE,
  SESSION_COOKIE,
} from "@latex-renderer/auth";
import {
  fontPreparationScopes,
  type FontCheckRequest,
} from "../packages/contracts/src/index.js";
import { fontPreparationViewSchema } from "../packages/contracts/src/font-preparation.js";
import {
  nowIso,
  sha256Hex,
  DEFAULT_RESOURCE_LIMITS,
} from "@latex-renderer/shared";
import {
  RendererFontStore,
  type OfflinePersonalFontSupply,
  type FontPreparationSnapshot,
} from "../packages/renderer-core/src/index.js";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import { mountOfflineWebFonts } from "../apps/admin-api/src/routes/offline-personal-fonts.js";
import { createInternalApp } from "../apps/internal-api/src/app.js";
import { mountOfflineRenderFonts } from "../apps/internal-api/src/offline-personal-fonts.js";
import { createRendererApp } from "../apps/renderer-api/src/app.js";
import { mountOfflineRendererFonts } from "../apps/renderer-api/src/routes/offline-personal-fonts.js";
import { RendererClient } from "../packages/api-client/src/index.js";
import { preparationInputDigest } from "../packages/renderer-core/src/font-preparation-observations.js";
import { sourcePipelineFixture } from "./helpers/source-pipeline.js";
import { reviewedSnapshot } from "./helpers/font-preparation-view.js";
import { defined } from "./helpers/assert-defined.js";
import { fontDeclaration, testFont } from "./helpers/fonts.js";

const userId = "pipeline_user";
const identity = { userId, scopes: ["mcp:read", "mcp:render"] } as const;
const publicOrigin = "https://renderer.invalid";
const attempted = { status: "attempted", publication: "unpublished" };
const rejected = { status: "stopped", reason: "rejected" };
type Surface = "web" | "render";

async function fixture(
  surface: Surface,
  mode: "inspection" | "registration" | "mismatch" = "inspection",
) {
  if (mode !== "inspection") {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(ledgerTime);
    onTestFinished(() => {
      vi.useRealTimers();
    });
  }
  const f = await sourcePipelineFixture(
    {},
    { listenForHttp: false, renderScopes: fontPreparationScopes },
  );
  onTestFinished(f.close);
  const { database, apiKeys, tickets, storage: storageRoot } = f;
  const source = await f.renders.createSource(identity, [
    { path: "main.tex", text: String.raw`\setmainfont{Demo}` },
  ]);
  const input = {
    sourceId: source.id,
    entrypoint: "main.tex",
    engine: "lualatex",
  } as const;
  const document = {
    source: defined(database.sources.get(source.id)),
    entrypoint: input.entrypoint,
  };
  const common = {
    database,
    apiKeys,
    tickets,
    storageRoot,
    rendererVersion: "test",
    maxQueueLength: 10,
    maxUserStorageBytes: 20 * 1024 ** 2,
    minFreeStorageBytes: 0,
    maxOutputBytes: 1024,
    rendererPublicUrl: publicOrigin,
    maxUploadBytes: DEFAULT_RESOURCE_LIMITS.maxUploadBytes,
    artifactRetentionHours: 1,
  };
  const browserAuth = new BrowserAuthenticationService({
    database,
    mode: "password",
    publicOrigin,
    passwordPepper: Buffer.alloc(32, 7),
  });
  const admin = {
    ...common,
    browserAuth,
    publicOrigin,
    allowedOrigins: new Set([publicOrigin]),
    writeEnabled: true,
    deploymentMode: "standalone" as const,
    activeTicketKid: "v1",
    verificationTicketKids: [],
  };
  const csrfToken = "c".repeat(43);
  function session(token: string) {
    database.browserAuth.insertSession({
      token_hash: sha256Hex(token),
      user_id: userId,
      auth_mode: "password",
      identity_id: null,
      user_security_version: defined(database.users.get(userId))
        .security_version,
      csrf_hash: sha256Hex(csrfToken),
      created_at: nowIso(),
      last_seen_at: nowIso(),
      idle_expires_at: new Date(Date.now() + 3600000).toISOString(),
      absolute_expires_at: new Date(Date.now() + 7200000).toISOString(),
      revoked_at: null,
    });
    return SESSION_COOKIE + "=" + token + "; " + CSRF_COOKIE + "=" + csrfToken;
  }
  const original = session("a".repeat(43));
  const control: {
    cookie: string;
    lose: boolean;
    deadline: number;
    ownerUserId: string;
    change(snapshot: FontPreparationSnapshot): void;
    wrongDocument: boolean;
    detachNext?: boolean;
    detached?: AbortSignal;
  } = {
    cookie: original,
    lose: false,
    deadline: Date.now() + 60000,
    ownerUserId: userId,
    change: () => undefined,
    wrongDocument: false,
  };
  const claim = vi.fn(() => true);
  const attempt = vi.fn<(plan: unknown, signal: AbortSignal) => Promise<void>>(
    () => Promise.resolve(),
  );
  const supply: OfflinePersonalFontSupply =
    mode === "inspection"
      ? {
          capacity: 6,
          open(request, preparationId, actor) {
            const { state } = reviewedSnapshot(actor);
            state.thirdParty = false;
            state.scopes = new Set(fontPreparationScopes);
            return {
              claim,
              attempt,
              current() {
                const snapshot = { ...state, deadline: control.deadline };
                control.change(snapshot);
                snapshot.inputDigest = preparationInputDigest(
                  control.wrongDocument
                    ? { ...input, entrypoint: "other.tex" }
                    : request,
                  document,
                  snapshot,
                );
                return {
                  preparationId,
                  ownerUserId: control.ownerUserId,
                  snapshot,
                };
              },
            };
          },
        }
      : personalRegistration(common, mode === "mismatch");
  const open = vi.spyOn(supply, "open");
  const web = createAdminApp(admin);
  const internal = createInternalApp(common);
  const renderer = createRendererApp(common);
  const app = surface === "web" ? web : renderer;
  app.use("*", async (c, next) => {
    if (control.detachNext) {
      // Model a lost intermediate Request abort follower without forcing GC.
      // Only the incoming request still sees the client's cancellation.
      control.detachNext = false;
      c.req.raw = new Request(c.req.raw, {
        signal: new AbortController().signal,
      });
      control.detached = c.req.raw.signal;
    }
    await next();
  });
  const renderMount = mountOfflineRenderFonts(internal, common, supply);
  mountOfflineRendererFonts(renderer, renderMount.handler);
  onTestFinished(renderMount.dispose);
  onTestFinished(mountOfflineWebFonts(web, admin, supply));
  const dispatch = vi.fn(async (url: URL, init: RequestInit) => {
    const headers = new Headers(init.headers);
    if (surface === "web") {
      headers.set("Cookie", control.cookie);
      headers.set("Origin", publicOrigin);
    }
    const response = await app.request(url.href, { ...init, headers });
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    if (control.lose) throw new Error("Lost reply");
    return response;
  });
  function issue(scopes: string[]) {
    const key = f.apiKeys.create("render");
    f.database.apiKeys.insert({
      ...key,
      serviceAccountId: "pipeline_account_0",
      name: key.id,
      scopes,
      createdAt: nowIso(),
      createdBy: "test",
    });
    return RendererClient.offlinePersonalFonts({ apiKey: key.token }, dispatch);
  }
  const auth = surface === "web" ? { csrfToken } : { apiKey: defined(f.token) };
  const client = RendererClient.offlinePersonalFonts(auth, dispatch);
  const preview = async (request: FontCheckRequest = input) =>
    fontPreparationViewSchema.parse(await client.preview(request));
  return {
    issue,
    open,
    web,
    f,
    client,
    preview,
    control,
    claim,
    attempt,
    input,
    dispatch,
    session,
    original,
    internal,
    admin,
    common,
    csrfToken,
  };
}

describe.each(["web", "render"] as const)(
  "%s personal font HTTP",
  (surface) => {
    it("rejects a sibling credential before registration and consumes the view", async () => {
      const { f, client, preview, session, original, control, issue } =
        await fixture(surface, "registration");
      const view = await preview();
      if (surface === "web") control.cookie = session("d".repeat(43));
      const other =
        surface === "web" ? client : issue([...fontPreparationScopes]);
      expect(await other.confirm(view)).toEqual(rejected);
      control.cookie = original;
      expect(await client.confirm(view)).toEqual(rejected);
      expect(await client.result(view)).toBe("unknown");
      expect(
        f.database.raw.prepare("SELECT 1 FROM font_preparation_claims").all(),
      ).toEqual([]);
    });

    it.each([
      "commit",
      "commit with selection",
      "lost reply",
      "cancel",
      "cancel with detached request",
      "expiry",
      "revoked",
      "permission",
      "document",
      "selection",
      "worker mismatch",
    ] as const)(
      "checks SQLite registration through the final write (%s)",
      async (fault) => {
        const {
          f,
          preview,
          client,
          control,
          dispatch,
          session,
          original,
          issue,
          input,
          csrfToken,
        } = await fixture(
          surface,
          fault === "worker mismatch" ? "mismatch" : "registration",
        );
        const { raw } = f.database;
        let request: FontCheckRequest = input;
        if (fault === "selection" || fault === "commit with selection") {
          const store = new RendererFontStore(
            f.database,
            f.storage,
            20 * 1024 ** 2,
            0,
          );
          const { id } = await store.upload(
            userId,
            fontDeclaration,
            testFont("Regular"),
          );
          const projectId = f.renders.createProject(identity, "Test").id;
          const revisionId = f.renders.attachProjectRevision(identity, {
            ...input,
            projectId,
            displayName: "Test",
            originalFilename: "main.tex",
            outputs: ["pdf"],
            fontIds: [id],
          }).id;
          request = { projectId, revisionId };
        }
        const saved =
          "revisionId" in request
            ? f.database.fonts.revisionSelection(request.revisionId, userId)
            : undefined;
        const view = await preview(request);
        if (saved) {
          expect(saved.fonts.size).toBe(1);
          expect(view.details.selectedFiles).toBe(1);
          expect(view.details.batchFaces).toBe(2);
        }
        expect(await client.result(view)).toBe("unknown");
        const stop = new AbortController();
        const cancel =
          fault === "cancel" || fault === "cancel with detached request";
        let writes = 0;
        raw.function("at_commit", () => {
          writes++;
          if (cancel) stop.abort();
          if (fault === "expiry") vi.setSystemTime(view.expiresAt);
          return 0;
        });
        const revoke =
          surface === "web"
            ? "UPDATE web_sessions SET revoked_at=created_at;"
            : "UPDATE api_keys SET revoked_at=created_at;";
        const permission =
          surface === "web"
            ? "UPDATE web_sessions SET csrf_hash='" +
              sha256Hex("changed") +
              "';"
            : "UPDATE api_keys SET scopes_json='[]';";
        raw.exec(`CREATE TEMP TRIGGER at_commit AFTER DELETE ON font_preparation_dispatches
        WHEN EXISTS(SELECT 1 FROM font_preparation_commits)
        BEGIN
          ${fault === "revoked" ? revoke : ""}
          ${fault === "permission" ? permission : ""}
          ${fault === "document" ? "UPDATE sources SET paths_json='[]';" : ""}
          ${fault === "selection" ? "DELETE FROM revision_fonts;" : ""}
          SELECT at_commit();
        END`);
        control.lose = fault === "lost reply";
        control.detachNext = fault === "cancel with detached request";
        const result = await client.confirm(view, stop.signal);
        if (fault === "cancel with detached request")
          expect(defined(control.detached).aborted).toBe(false);
        expect(dispatch).toHaveBeenCalledTimes(3);
        control.lose = false;
        const success =
          fault === "commit" ||
          fault === "commit with selection" ||
          fault === "lost reply";
        expect(writes).toBe(fault === "worker mismatch" ? 0 : 1);
        expect(startReader).toHaveBeenCalledTimes(
          fault === "worker mismatch" ? 0 : 1,
        );
        if (success && fault !== "lost reply")
          expect(result).toEqual(attempted);
        else if (cancel)
          expect(result).toEqual({ status: "unknown", reason: "cancelled" });
        else expect(result.status).toBe("unknown");
        expect(
          raw
            .prepare(
              "SELECT state,scope,owner_user_id FROM font_versions WHERE origin='github-releases'",
            )
            .all(),
        ).toEqual([
          {
            state: success ? "ready" : "staging",
            scope: "private",
            owner_user_id: userId,
          },
        ]);
        expect(
          raw.prepare("SELECT state FROM font_preparation_approvals").all(),
        ).toEqual(
          fault === "worker mismatch"
            ? []
            : [{ state: success ? "consumed" : "revoked" }],
        );
        expect(
          raw.prepare("SELECT 1 FROM font_preparation_dispatches").all(),
        ).toEqual([]);
        if ("revisionId" in request)
          expect(
            f.database.fonts.revisionSelection(request.revisionId, userId),
          ).toEqual(saved);
        expect(await client.confirm(view)).toEqual(rejected);
        expect(await client.result(view)).toBe(
          success ? "committed" : "unknown",
        );
        const commits = raw
          .prepare("SELECT * FROM font_preparation_commits")
          .all();
        expect(commits).toHaveLength(success ? 1 : 0);
        if (!success) return;
        const serialized = JSON.stringify(commits);
        for (const secret of [
          view.reference,
          sha256Hex("a".repeat(43)),
          csrfToken,
          defined(f.token),
        ])
          expect(serialized).not.toContain(secret);
        expect(
          await client.result({ ...view, digest: sha256Hex("wrong") }),
        ).toBe("unknown");
        if (surface === "web") {
          control.cookie = session("b".repeat(43));
          expect(await client.result(view)).toBe("unknown");
          control.cookie = original;
          expect(
            await RendererClient.offlinePersonalFonts(
              { csrfToken: "wrong" },
              dispatch,
            ).result(view),
          ).toBe("unknown");
        } else
          expect(await issue([...fontPreparationScopes]).result(view)).toBe(
            "unknown",
          );
        vi.setSystemTime(view.expiresAt);
        expect(await client.result(view)).toBe("committed");
        vi.setSystemTime(ledgerTime + 120000);
        expect(await client.result(view)).toBe("unknown");
        expect(
          raw.prepare("SELECT * FROM font_preparation_commits").all(),
        ).toEqual(commits);
      },
    );

    it("keeps ordinary diagnosis independent of preparation", async () => {
      const { web, internal, f, csrfToken, original, input, open } =
        await fixture(surface);
      const headers = new Headers({ "Content-Type": "application/json" });
      if (surface === "web") {
        headers.set("Cookie", original);
        headers.set("Origin", publicOrigin);
        headers.set("X-CSRF-Token", csrfToken);
      } else headers.set("Authorization", "Bearer " + defined(f.token));
      const init = {
        method: "POST",
        headers,
        body: JSON.stringify({ ...input, diagnosis: {} }),
      };
      const response =
        surface === "web"
          ? await web.request("/app/api/v1/fonts/check", init)
          : await internal.request("/internal/v1/fonts/check", init);
      expect(response.status).toBe(200);
      expect(await response.json()).toHaveProperty("diagnosis");
      expect(open).not.toHaveBeenCalled();
    });

    it("shows only reviewed details and consumes the unchanged view once", async () => {
      const { preview, client, claim, attempt, f } = await fixture(surface);
      const before = f.database.jobs.storageUsageForUser(userId);
      const view = await preview();
      expect(view.details).toMatchObject({
        scope: "private",
        thirdPartyRender: false,
        files: [{ faces: [{ requested: true }] }],
      });
      expect(JSON.stringify(view)).not.toMatch(
        /internal-item|secret.example|pipeline_|private\/input|main\.tex|lrk_/,
      );
      expect(claim).not.toHaveBeenCalled();
      expect(await client.confirm(view)).toEqual(attempted);
      expect(await client.result(view)).toBe("unknown");
      expect(await client.confirm(view)).toEqual(rejected);
      expect(attempt).toHaveBeenCalledTimes(1);
      expect(f.database.fonts.list(userId)).toEqual([]);
      expect(f.database.jobs.storageUsageForUser(userId)).toBe(before);
    });

    it("consumes altered or malformed views and rejects changed live plans", async () => {
      const { client, preview, control, claim } = await fixture(surface);
      for (const edit of [{ chargedBytes: 1 }, { unexpected: true }]) {
        const view = await preview();
        expect(
          await client.confirm({
            ...view,
            details: { ...view.details, ...edit },
          }),
        ).toEqual(rejected);
        expect(await client.confirm(view)).toEqual(rejected);
      }
      const view = await preview();
      control.change = (s) => {
        s.authorizationDigest = "f".repeat(64);
      };
      expect(await client.confirm(view)).toEqual(rejected);
      expect(claim).not.toHaveBeenCalled();
    });

    it.each(["manual", "automatic"] as const)(
      "rejects a change to %s after preview",
      async (policy) => {
        const { preview, client, claim, control } = await fixture(surface);
        const view = await preview();
        control.change = (snapshot) => {
          snapshot.policy = policy;
        };
        expect(await client.confirm(view)).toEqual(rejected);
        expect(claim).not.toHaveBeenCalled();
      },
    );

    it("cancels one pending reference and expires at the deadline", async () => {
      const { preview, client, attempt, control } = await fixture(surface);
      const a = await preview(),
        b = await preview(),
        c = await preview();
      expect(await client.cancel(a.reference)).toEqual({
        status: "cancellation_requested",
      });
      expect(await client.confirm(a)).toEqual(rejected);
      expect(await client.confirm(b)).toEqual(attempted);
      const clock = vi.spyOn(Date, "now").mockReturnValue(control.deadline);
      try {
        expect(await client.confirm(c)).toEqual(rejected);
      } finally {
        clock.mockRestore();
      }
      expect(attempt).toHaveBeenCalledTimes(1);
    });

    it("stops an in-flight attempt without reporting rollback", async () => {
      const { preview, client, attempt } = await fixture(surface);
      const view = await preview();
      let notify!: () => void;
      const started = new Promise<void>((resolve) => {
        notify = resolve;
      });
      attempt.mockImplementationOnce(
        (_plan, signal) =>
          new Promise<void>((resolve) => {
            signal.addEventListener("abort", () => resolve(), { once: true });
            notify();
          }),
      );
      const result = client.confirm(view);
      await started;
      expect(await client.confirm(view)).toEqual(rejected);
      await client.cancel(view.reference);
      expect(await result).toEqual({ status: "unknown", reason: "cancelled" });
      expect(attempt).toHaveBeenCalledTimes(1);
    });

    it("does not retry or infer registration after losing the reply", async () => {
      const { preview, client, attempt, control, dispatch } =
        await fixture(surface);
      const view = await preview();
      control.lose = true;
      expect(await client.confirm(view)).toEqual({
        status: "unknown",
        reason: "failed",
      });
      expect(dispatch).toHaveBeenCalledTimes(2);
      control.lose = false;
      expect(await client.confirm(view)).toEqual(rejected);
      expect(attempt).toHaveBeenCalledTimes(1);
    });

    it("blocks other owners, shared use, third parties and both non-confirmation policies", async () => {
      const { client, input, control, claim, f } = await fixture(surface);
      control.wrongDocument = true;
      expect(await client.preview(input)).toMatchObject({ status: "stopped" });
      control.wrongDocument = false;
      control.ownerUserId = "pipeline_other";
      expect(await client.preview(input)).toMatchObject({ status: "stopped" });
      control.ownerUserId = userId;
      for (const patch of [
        { scope: "shared" },
        { thirdParty: true },
        { policy: "automatic" },
        { policy: "manual" },
      ]) {
        control.change = (s) => Object.assign(s, patch);
        expect(await client.preview(input)).toMatchObject({
          status: "stopped",
        });
      }
      control.change = () => undefined;
      const foreign = await f.renders.createSource(
        { ...identity, userId: "pipeline_other" },
        [{ path: "main.tex", text: "other" }],
      );
      expect(
        await client.preview({ ...input, sourceId: foreign.id }),
      ).toMatchObject({ status: "stopped" });
      expect(claim).not.toHaveBeenCalled();
    });

    it("checks the entire saved selection, even outside the report, again at confirmation", async () => {
      const { f, preview, client, input, control, claim } =
        await fixture(surface);
      const store = new RendererFontStore(
        f.database,
        f.storage,
        20 * 1024 ** 2,
        0,
      );
      const { id, sha256, size } = await store.upload(
        userId,
        fontDeclaration,
        testFont("Regular"),
      );
      const projectId = f.renders.createProject(identity, "Test").id;
      const revisionId = f.renders.attachProjectRevision(identity, {
        ...input,
        projectId,
        displayName: "Test",
        originalFilename: "main.tex",
        outputs: ["pdf"],
        fontIds: [id],
      }).id;
      const saved = { projectId, revisionId };
      expect(await client.preview(saved)).toMatchObject({ status: "stopped" });
      control.change = (s) => {
        s.selected = [{ id, output: { sha256, size } }];
        s.selectedFaceCount = 1;
      };
      const view = await preview(saved);
      expect(view.details.selectedFiles).toBe(1);
      f.database.raw
        .prepare("DELETE FROM revision_fonts WHERE revision_id=?")
        .run(revisionId);
      expect(await client.confirm(view)).toEqual(rejected);
      expect(claim).not.toHaveBeenCalled();
    });
  },
);

it("requires the original browser session, origin and CSRF token", async () => {
  const {
    web,
    control,
    client,
    preview,
    input,
    session,
    original,
    dispatch,
    claim,
    csrfToken,
  } = await fixture("web");
  const view = await preview();
  await expect(
    RendererClient.offlinePersonalFonts(
      { csrfToken: "wrong" },
      dispatch,
    ).preview(input),
  ).rejects.toMatchObject({ status: 403 });
  control.cookie = "";
  await expect(client.preview(input)).rejects.toMatchObject({ status: 401 });
  control.cookie = session("b".repeat(43));
  expect(await client.confirm(view)).toEqual(rejected);
  control.cookie = original;
  expect(await client.confirm(view)).toEqual(rejected);
  const noOrigin = RendererClient.offlinePersonalFonts(
    { csrfToken },
    async (url, init) => {
      const headers = new Headers(init.headers);
      headers.set("Cookie", original);
      return web.request(url.href, { ...init, headers });
    },
  );
  await expect(noOrigin.preview(input)).rejects.toMatchObject({ status: 403 });
  expect(claim).not.toHaveBeenCalled();
});

it("requires exactly the ordinary preparation grants and binds the individual key", async () => {
  const setup = await fixture("render");
  const { f, client, preview, input, claim, internal, issue } = setup;
  const view = await preview();
  for (const missing of fontPreparationScopes) {
    const key = issue([
      ...fontPreparationScopes.filter((scope) => scope !== missing),
      "render:fonts:prepare",
    ]);
    await expect(key.preview(input)).rejects.toMatchObject({
      code: "INSUFFICIENT_SCOPE",
    });
  }
  const sibling = issue([...fontPreparationScopes]);
  expect(await sibling.confirm(view)).toEqual(rejected);
  expect(await client.confirm(view)).toEqual(rejected);
  expect(claim).not.toHaveBeenCalled();
  const viaInternal = RendererClient.offlinePersonalFonts(
    { apiKey: defined(f.token) },
    async (url, init) =>
      internal.request(url.pathname.replace("/api/", "/internal/"), init),
  );
  expect(await viaInternal.confirm(await preview())).toEqual(attempted);
});

it("keeps both product apps and the internal router unmounted", async () => {
  const { admin, common } = await fixture("web");
  for (const [app, prefix] of [
    [createAdminApp(admin), "/app/api/v1"],
    [createInternalApp(common), "/internal/v1"],
    [createRendererApp(common), "/api/v1"],
  ] as const) {
    expect(
      (
        await app.request(prefix + "/fonts/personal-preparation", {
          method: "POST",
        })
      ).status,
    ).toBe(404);
  }
});
