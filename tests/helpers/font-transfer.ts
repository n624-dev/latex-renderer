import { startFontServices } from "../../apps/admin-api/src/services/font-startup.js";
import { fontInputs } from "../../apps/admin-api/src/services/font-inputs.js";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, onTestFinished, vi } from "vitest";
import {
  AccessJwtVerifier,
  ApiKeyService,
  BrowserAuthenticationService,
  SESSION_COOKIE,
  CSRF_COOKIE,
} from "@latex-renderer/auth";
import { fontFetchPolicyKey, FontUpdates } from "@latex-renderer/database";
// Use the route's live contract instance, not a second copy from contracts/src.
import { selectableFontProviders } from "../../apps/admin-api/src/routes/font-transfers.js";
import {
  workerFontInspection,
  verifyFontInspection,
  inspectionFrame,
} from "@latex-renderer/database/font-handoff";
import { fontInspectionSchema } from "../../packages/contracts/src/font-supply.js";
import { DEFAULT_RESOURCE_LIMITS, sha256Hex } from "@latex-renderer/shared";
import {
  createAdminApp,
  type AdminDependencies,
} from "../../apps/admin-api/src/app.js";
import {
  nextFontRequest,
  processFontRequest,
} from "../../apps/renderer-worker/src/font-intake.js";
import type { WorkerConfig } from "../../apps/renderer-worker/src/config.js";
import * as reader from "../../apps/renderer-worker/src/font-inspection.js";
import { authority } from "./fontsource.js";
import { registration } from "./font-evidence.js";
import { defined } from "./assert-defined.js";

// Exercise the dormant adapter with real session, signature, policy and
// publication checks. Only the release's list of offered sources changes.
export function includeDebianInAdapterTest() {
  const offered = new Set(selectableFontProviders);
  offered.add("debian-main");
  const spy = vi
    .spyOn(selectableFontProviders, "has")
    .mockImplementation((id) => offered.has(id));
  onTestFinished(() => {
    spy.mockRestore();
  });
}

export async function transferFixture(
  role: "user" | "admin" = "user",
  startup?: (deps: AdminDependencies) => void,
) {
  const state = authority(),
    { db, path } = state,
    root = dirname(path),
    uid = defined(process.geteuid?.());
  const worker = state.open();
  const controller = new AbortController();
  onTestFinished(() => {
    controller.abort();
    worker.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  vi.stubEnv("WORKER_IDLE_ENABLED", "false");
  vi.stubEnv("RENDERER_RUNTIME_MODE", "classic");
  const timestamp = new Date().toISOString();
  db.users.insertInvitation({
    id: "alice",
    role,
    displayName: "Alice",
    createdBy: "test",
    timestamp,
  });
  const origin = "https://latex.example.test";
  const access = new AccessJwtVerifier("https://team.example.test", "test");
  vi.spyOn(access, "verify").mockImplementation((subject) =>
    Promise.resolve({
      provider: "cloudflare-access" as const,
      issuer: access.issuer,
      subject,
      payload: { sub: subject },
    }),
  );
  const browserAuth = new BrowserAuthenticationService({
    database: db,
    mode: "cloudflare-access",
    publicOrigin: origin,
    access,
  });
  for (const userId of ["alice", "owner"])
    browserAuth.createExternalIdentity({ userId, subject: userId });
  async function session(userId: "alice" | "owner" = "alice") {
    const result = await browserAuth.establishSession(
      new Request(origin + "/auth/session", {
        headers: { "Cf-Access-Jwt-Assertion": userId },
      }),
    );
    return {
      Cookie:
        SESSION_COOKIE +
        "=" +
        result.token +
        "; " +
        CSRF_COOKIE +
        "=" +
        result.csrfToken,
      Origin: origin,
      "X-CSRF-Token": result.csrfToken,
    };
  }
  const headers = await session();
  const deps: AdminDependencies = {
    database: db,
    browserAuth,
    apiKeys: new ApiKeyService(
      db,
      new Map([["v1", Buffer.alloc(32, 1)]]),
      "v1",
    ),
    deploymentMode: "cloudflare",
    publicOrigin: origin,
    allowedOrigins: new Set([origin]),
    writeEnabled: true,
    storageRoot: root,
    rendererVersion: "test",
    maxOutputBytes: 1,
    maxQueueLength: 1,
    maxUserStorageBytes: 2 ** 24,
    minFreeStorageBytes: 1,
    activeTicketKid: "v1",
    verificationTicketKids: [],
    fontInspection: { workerUid: uid },
    fontFamilyIntake: {},
  };
  let runtime: Awaited<ReturnType<typeof startFontServices>>;
  if (startup) {
    delete deps.fontInspection;
    delete deps.fontFamilyIntake;
    startup(deps);
    runtime = defined(
      await startFontServices(
        deps,
        join(root, "missing-coordination"),
        uid,
        fontInputs(root, uid),
      ),
    );
    onTestFinished(async () => {
      await runtime?.stop();
    });
  }
  const app = createAdminApp(deps);
  runtime?.start();
  const image = "sha256:" + "a".repeat(64);
  const config: WorkerConfig = {
    ...DEFAULT_RESOURCE_LIMITS,
    databasePath: path,
    storageRoot: root,
    fontInspection: workerFontInspection(uid),
    image,
    workerId: "worker",
    seccompProfile: "test",
    apparmorProfile: undefined,
    maxOutputBytes: 1024,
    maxOutputFileCount: 10,
    maxOutputDirectoryCount: 10,
    maxLogBytes: 1024,
    maxSvgObjects: 10,
    maxSvgBytes: 1024,
    maxSvgTotalBytes: 1024,
    svgConversionTimeoutSeconds: 1,
    containerUid: 10000,
    containerGid: 10000,
    jobTimeoutMs: 60000,
    imageManagerStatePath: join(root, "state.json"),
    rendererEnvironmentFile: join(root, "renderer.env"),
    runtimeActivationJournal: join(root, "activating"),
  };
  writeFileSync(
    defined(config.imageManagerStatePath),
    JSON.stringify({ current: { runtimeImageId: image } }),
  );
  writeFileSync(
    defined(config.rendererEnvironmentFile),
    "RENDERER_IMAGE=" + image,
  );
  db.settings.upsert(
    "worker_heartbeat",
    { workerId: "worker", at: timestamp, stopping: false },
    "worker",
    timestamp,
  );
  function policy(revision = 1, allowUsers = true) {
    db.settings.upsert(
      fontFetchPolicyKey,
      {
        enabled: true,
        allowUsers,
        providers: [
          "github-releases",
          "google-fonts",
          "fontsource",
          "debian-main",
        ],
        revision,
      },
      "owner",
      timestamp,
    );
  }
  function saveWeekly(scope: "shared" | "private") {
    const target = defined(db.fonts.families("alice", scope, "", 1)[0]?.update);
    const saved = new FontUpdates(db.raw).configure(
      target.targetId,
      target.revision,
      {
        enabled: true,
        normal: true,
        security: false,
        pin: "preserve",
      },
    );
    return { id: saved.id, revision: saved.revision };
  }
  const request = (
    method: string,
    path: string,
    body?: object,
    credentials = headers,
  ) =>
    app.request("/app/api/v1/fonts/" + path, {
      method,
      headers: {
        ...credentials,
        "Content-Type":
          body instanceof Blob
            ? "application/octet-stream"
            : "application/json",
      },
      ...(body && { body: body instanceof Blob ? body : JSON.stringify(body) }),
    });
  const frame = (bytes: Buffer) => {
    const family = bytes.toString() === "second" ? "Other" : "Test";
    return Buffer.from(
      inspectionFrame("ttf", { size: bytes.length, sha256: sha256Hex(bytes) }, [
        {
          ...defined(
            fontInspectionSchema.shape.faces.parse(
              JSON.parse(registration().faces),
            )[0],
          ),
          family,
          ...(family === "Other" && {
            fsType: 2,
            licenseName: "Example",
            licenseText: "<terms>",
          }),
          postScriptName: family + "-Regular",
        },
      ]),
    );
  };
  const inspect = vi
    .spyOn(reader, "inspectFontIsolated")
    .mockImplementation((_, filename, bytes) =>
      Promise.resolve({
        bytes,
        ...verifyFontInspection(filename, bytes, frame(bytes)),
      }),
    );
  const fetched = vi
    .spyOn(reader, "inspectFetchedFontIsolated")
    .mockImplementation((_config, _file, bytes) =>
      Promise.resolve(frame(bytes)),
    );
  const hook = vi.fn(() => {});
  const load = vi
    .spyOn(reader, "loadFontsIsolated")
    .mockImplementation(
      async (_config, files, _signal, _journal, challenge) => {
        await challenge(Buffer.from("cache"));
        hook();
        return files.map(({ filename, bytes }) =>
          verifyFontInspection(filename, bytes, frame(bytes)),
        );
      },
    );
  async function processNext() {
    const candidate = await vi.waitFor(
      async () => defined(await nextFontRequest(root, uid)),
      { timeout: 3500 },
    );
    await processFontRequest(worker, config, candidate, controller.signal);
  }
  async function status(id: string, expected: string, credentials = headers) {
    return vi.waitFor(
      async () => {
        const response = await request(
          "GET",
          "transfers/" + id,
          undefined,
          credentials,
        );
        const view = (await response.json()) as {
          state: string;
          error?: string;
          fontId?: string;
        };
        expect(view.state).toBe(expected);
        return view;
      },
      { timeout: 3500, interval: 100 },
    );
  }
  return {
    app,
    runtime,
    request,
    headers,
    session,
    db,
    config,
    deps,
    processNext,
    inspect,
    fetched,
    load,
    hook,
    status,
    policy,
    saveWeekly,
  };
}
