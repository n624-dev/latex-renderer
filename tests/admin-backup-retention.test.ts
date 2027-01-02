import { EventEmitter } from "node:events";
import { RendererDatabase } from "@latex-renderer/database";
import { AppError } from "@latex-renderer/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import {
  createBackupControls,
  type RetirementGuard,
} from "../apps/admin-api/src/routes/backups.js";
import { processIdentity } from "../deploy/scripts/management-work.mjs";
import { responseContract } from "./helpers/openapi-response.js";

const conform = responseContract("admin");
const { connect } = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock("node:net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:net")>()),
  createConnection: connect,
}));

const route = "/admin/api/v1/backups/retention";
const policyKey = "backup_retention_policy";
const limits = { maxAgeDays: 7, maxGenerations: 2, maxTotalBytes: 0 };
const previewToken = "a".repeat(64);
const archive = {
  name: "latex-renderer-2026-11-28T00-00-00.000Z.tar.age",
  bytes: 10,
};
const plan = {
  configured: false,
  keep: [archive.name],
  protected: [archive.name],
  delete: [],
  keptBytes: archive.bytes,
  deletedBytes: 0,
  warnings: [],
};
const status = {
  archives: [archive],
  policy: null,
  schedule: "every-12-hours",
  freeBytes: 44,
  latestBackup: {
    archive: archive.name,
    modifiedAt: "2026-11-28T00:02:00.000Z",
  },
  candidates: { maxAgeDays: 1, maxGenerations: 1, maxTotalBytes: 11 },
  lastRun: null,
  latestVerification: null,
  plan,
  proposedPlan: {
    ...plan,
    configured: true,
    warnings: ["PROTECTED_OVER_BYTES"],
  },
  previewToken,
};
const prune = {
  status: "succeeded",
  deleted: [],
  warnings: ["PROTECTED_OVER_BYTES"],
};

class FakeSocket extends EventEmitter {
  setEncoding = vi.fn();
  setTimeout = vi.fn((timeoutMs: number, onTimeout: () => void) => {
    const timer = setTimeout(onTimeout, timeoutMs);
    this.once("close", () => clearTimeout(timer));
  });
  // The service ends and closes the connection right after its answer.
  end = vi.fn(() => queueMicrotask(() => this.emit("close")));
  destroy = vi.fn(() => queueMicrotask(() => this.emit("close")));

  constructor(private readonly respond: (line: string) => object | Error) {
    super();
  }

  write(line: string) {
    const result = this.respond(line);
    if (result instanceof Error) this.emit("error", result);
    else this.emit("data", JSON.stringify(result) + "\n");
  }
}

describe("admin backup retention routes", () => {
  let database: RendererDatabase;
  let app: ReturnType<typeof createAdminApp>;
  let role: "owner" | "admin";
  let scopes: Set<string>;
  let respond: ReturnType<typeof vi.fn<(line: string) => object | Error>>;
  const statusRequest = 'retention {"minFreeStorageBytes":10}\n';
  const previewRequest = `retention ${JSON.stringify({ minFreeStorageBytes: 10, proposedPolicy: limits })}\n`;
  const authenticate = vi.fn((_token: string, scope: string) => {
    if (!scopes.has(scope))
      throw new AppError("INSUFFICIENT_SCOPE", "Missing scope", 403);
    return { keyKind: "admin", apiKeyId: "key_owner", userId: "user_owner" };
  });
  const csrf = vi.fn((request: Request) => {
    if (request.headers.get("X-CSRF-Token") !== "fixture")
      throw new AppError("CSRF_REQUIRED", "CSRF token required", 403);
  });

  beforeEach(() => {
    role = "owner";
    scopes = new Set(["admin:system:read", "admin:system:write"]);
    authenticate.mockClear();
    csrf.mockClear();
    database = new RendererDatabase(":memory:");
    database.migrate();
    vi.spyOn(database.users, "get").mockImplementation(
      () => ({ role, status: "active" }) as never,
    );
    respond = vi.fn((line: string) => {
      if (line === "prune\n") return prune;
      if (line.startsWith("retention ")) return status;
      const idle = { active: "inactive", result: "success" };
      return { backup: idle, verification: idle, latestVerification: null };
    });
    connect.mockReset().mockImplementation(() => {
      const socket = new FakeSocket(respond);
      queueMicrotask(() => socket.emit("connect"));
      return socket;
    });
    app = createAdminApp({
      database,
      apiKeys: { authenticate } as never,
      browserAuth: {
        authenticate: () =>
          Promise.resolve({
            user: { id: "user_owner", role, status: "active" },
            authMode: "password",
          }),
        requireMutationCsrf: csrf,
      } as never,
      deploymentMode: "standalone",
      publicOrigin: "https://latex.example.com",
      allowedOrigins: new Set(["https://latex.example.com"]),
      writeEnabled: true,
      storageRoot: process.cwd(),
      rendererVersion: "test",
      maxOutputBytes: 1,
      maxQueueLength: 1,
      maxUserStorageBytes: 1,
      minFreeStorageBytes: 10,
      activeTicketKid: "v2",
      verificationTicketKids: [],
    });
  });

  afterEach(() => database.close());

  const get = (query = "") =>
    app.request(route + query, {
      headers: { Authorization: "Bearer fixture" },
    });

  const post = (
    body: unknown,
    headers: Record<string, string> = { Authorization: "Bearer fixture" },
  ) =>
    app.request(route, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });

  it("requires an owner, distinct read and write scopes, and browser mutation CSRF", async () => {
    role = "admin";
    await expect(
      conform("GET /backups/retention", await get(), 403),
    ).resolves.toMatchObject({ error: { code: "OWNER_REQUIRED" } });
    expect((await post({ ...limits, reason: "test" })).status).toBe(403);
    role = "owner";
    scopes.delete("admin:system:read");
    expect((await get()).status).toBe(403);
    scopes.add("admin:system:read");
    scopes.delete("admin:system:write");
    expect((await post({ ...limits, reason: "test" })).status).toBe(403);
    expect(
      (
        await post(
          { ...limits, reason: "test" },
          {
            Origin: "https://latex.example.com",
          },
        )
      ).status,
    ).toBe(403);
    expect(csrf).toHaveBeenCalledTimes(1);
    expect(connect).not.toHaveBeenCalled();
  });

  it("holds a separate retirement read open until release and rejects an old control", async () => {
    const controls = createBackupControls(0);
    const socket = Object.assign(
      new FakeSocket(() => ({ holder: processIdentity() })),
      { writable: true },
    );
    const ordinary = controls.status();
    connect.mockImplementationOnce(() => {
      queueMicrotask(() => socket.emit("connect"));
      return socket;
    });
    const write = vi.spyOn(socket, "write");
    const holds: RetirementGuard[] = [];
    await controls.status((guard) => holds.push(guard));
    await ordinary;
    expect(write).toHaveBeenCalledWith("status retirement\n");
    expect(socket.end).not.toHaveBeenCalled();
    expect(holds[0]?.current()).toBe(true);
    socket.writable = false;
    expect(holds[0]?.current()).toBe(false);
    holds[0]?.release();
    expect(socket.end).toHaveBeenCalledOnce();
    await expect(
      controls.status((guard) => holds.push(guard)),
    ).rejects.toThrow();
    expect(holds).toHaveLength(1);
  });

  it("projects only confirmed backup details on owner status reads", async () => {
    const idle = { active: "inactive", result: "success" };
    const running = { active: "activating", result: "success" };
    const nextBackupAt = "2030-01-01T02:27:43.000Z";
    const base = {
      backup: running,
      verification: idle,
      latestVerification: null,
      nextRuns: { backup: "waiting" },
    };
    async function read(fields: object) {
      respond.mockReturnValueOnce({ ...base, auditOperations: [], ...fields });
      return conform(
        "GET /backups/status",
        await app.request("/admin/api/v1/backups/status", {
          headers: { Authorization: "Bearer fixture" },
        }),
        200,
      );
    }
    for (const backupFailure of [
      "insufficient_space",
      "timeout",
      "mismatch",
      "key",
      "conflict",
      "data_growth",
      "other",
    ]) {
      const fields = { backupFailure, nextBackupAt };
      expect(
        await read({
          ...fields,
          backup: { ...running, invocationId: "private" },
        }),
      ).toEqual({ ...base, ...fields });
    }
    expect(await read({})).toEqual(base);
    for (const automaticVerification of [
      "after_backup",
      "waiting",
      "no_key",
      "disabled",
      "unknown",
    ]) {
      expect(await read({ automaticVerification })).toEqual({
        ...base,
        automaticVerification,
      });
    }
    expect(
      await read({
        automaticVerification: "private",
        verificationOutcome: "unknown",
      }),
    ).toEqual(base);
    expect(await read({ verificationOutcome: "failed" })).toEqual({
      ...base,
      verificationOutcome: "failed",
    });
    const details = { backupFailure: "data_growth", nextBackupAt };
    const privateFields = {
      bytes: 123456,
      count: 23,
      path: "/private/archive",
      filename: "secret.db",
      errorText: "private error",
      keyId: "private key",
      user: "private user",
      project: "private project",
    };
    const active = { active: "active", result: "success" };
    expect(
      await read({
        ...details,
        ...privateFields,
        backup: { ...active, ...privateFields },
        nextRuns: { backup: nextBackupAt, ...privateFields },
      }),
    ).toEqual({
      ...base,
      ...details,
      backup: active,
      nextRuns: { backup: nextBackupAt },
    });
    expect(await read({ ...details, backup: idle })).toEqual({
      ...base,
      backup: idle,
      nextBackupAt,
    });
    expect(
      await read({ backupFailure: { ...details, ...privateFields } }),
    ).toEqual(base);
    expect(
      await read({ backup: idle, backupFailure: "key", nextBackupAt }),
    ).toEqual({ ...base, backup: idle, nextBackupAt });
    expect(await read({ backupFailure: "/private/key", nextBackupAt })).toEqual(
      { ...base, nextBackupAt },
    );
    expect(
      await read({
        backupFailure: "other",
        nextBackupAt: "2030-02-30T00:00:00.000Z",
      }),
    ).toEqual({ ...base, backupFailure: "other" });
    expect(
      await read({
        backupFailure: ["timeout"],
        nextBackupAt: "2030-01-01T00:00:00+02:00",
      }),
    ).toEqual(base);
  });

  it.each([
    ["GET", "status", 200],
    ["POST", "create", 202],
    ["POST", "verify", 202],
  ] as const)(
    "validates %s backup %s success, owner denial, and control failure",
    async (method, action, expected) => {
      const path = `/backups/${action}`;
      const snapshot = {
        ...(action === "status"
          ? {
              nextRuns: {
                backup: "2030-01-01T02:27:43.000Z",
                verification: null,
                cleanup: "waiting",
              },
            }
          : {}),
        backup: { active: "inactive", result: "success" },
        verification: { active: "inactive", result: "success" },
        latestVerification: null,
      };
      respond.mockReturnValue(
        action === "status"
          ? snapshot
          : {
              ...snapshot,
              backupFailure: "other",
              nextBackupAt: "2030-01-01T02:27:43.000Z",
            },
      );
      const request = () =>
        app.request(`/admin/api/v1${path}`, {
          method,
          headers: { Authorization: "Bearer fixture" },
        });
      await expect(
        conform(`${method} ${path}`, await request(), expected),
      ).resolves.toEqual(snapshot);
      expect(respond).toHaveBeenLastCalledWith(`${action}\n`);
      role = "admin";
      await expect(
        conform(`${method} ${path}`, await request(), 403),
      ).resolves.toMatchObject({
        error: { code: "OWNER_REQUIRED" },
      });
      expect(respond).toHaveBeenCalledTimes(1);
      role = "owner";
      respond.mockReturnValueOnce(new Error("Control socket unavailable"));
      await conform(`${method} ${path}`, await request(), 503);
    },
  );

  it("shares a running read, but not with other limits or after a change", async () => {
    const connected: (() => void)[] = [];
    connect.mockImplementation(() => {
      const socket = new FakeSocket(respond);
      connected.push(() => socket.emit("connect"));
      return socket;
    });
    const send = (method: string, action: string) =>
      app.request(`/admin/api/v1/backups/${action}`, {
        method,
        headers: { Authorization: "Bearer fixture" },
      });
    const opened = (count: number) =>
      vi.waitFor(() => expect(connected).toHaveLength(count));
    const authenticated = (count: number) =>
      vi.waitFor(() => expect(authenticate).toHaveBeenCalledTimes(count));

    const reloads = Array.from({ length: 6 }, () => send("GET", "status"));
    await authenticated(6);
    await opened(1);
    const retention = [get(), get()];
    await opened(2);
    // Two reads are running, so the next one waits.
    const preview = get("?maxAgeDays=7&maxGenerations=2&maxTotalBytes=0");
    await authenticated(9);

    // The change starts at once and is still running when the status is read.
    const create = send("POST", "create");
    await opened(3);
    const during = send("GET", "status");
    // Another change waits, so the socket never has more than three controls.
    const verify = send("POST", "verify");
    await authenticated(12);
    expect(connected).toHaveLength(3);
    connected[2]?.();
    expect((await create).status).toBe(202);
    await opened(4);
    connected[3]?.();
    expect((await verify).status).toBe(202);
    const later = send("GET", "status");
    await authenticated(13);
    expect(connected).toHaveLength(4);

    // Each finished read lets the next one start.
    for (const [finished, count] of [
      [0, 5],
      [1, 6],
      [4, 7],
    ] as const) {
      connected[finished]?.();
      await opened(count);
    }
    connected[5]?.();
    for (const response of await Promise.all([
      ...reloads,
      ...retention,
      preview,
      during,
    ]))
      expect(response.status).toBe(200);
    // Finishing the old read keeps the newer one shared.
    const shared = send("GET", "status");
    await authenticated(14);
    connected[6]?.();
    expect((await later).status).toBe(200);
    expect((await shared).status).toBe(200);
    expect(connected).toHaveLength(7);

    // A completed or failed read is not reused.
    respond.mockReturnValueOnce(new Error("Control socket unavailable"));
    const failed = send("GET", "status");
    await opened(8);
    connected[7]?.();
    expect((await failed).status).toBe(503);
    const retry = send("GET", "status");
    await opened(9);
    connected[8]?.();
    expect((await retry).status).toBe(200);
  });

  it("refuses a read at once when too many are waiting", async () => {
    const connected: (() => void)[] = [];
    connect.mockImplementation(() => {
      const socket = new FakeSocket(respond);
      connected.push(() => socket.emit("connect"));
      return socket;
    });
    const preview = async (days: number) =>
      await get(`?maxAgeDays=${days}&maxGenerations=2&maxTotalBytes=0`);
    // Two run and sixteen wait.
    const accepted = Array.from({ length: 18 }, (_, day) => preview(day + 1));
    await vi.waitFor(() => expect(authenticate).toHaveBeenCalledTimes(18));
    await vi.waitFor(() => expect(connected).toHaveLength(2));
    expect((await preview(19)).status).toBe(503);
    expect(connected).toHaveLength(2);
    for (let index = 0; index < 18; index++) {
      await vi.waitFor(() => expect(connected.length).toBeGreaterThan(index));
      connected[index]?.();
    }
    for (const response of await Promise.all(accepted))
      expect(response.status).toBe(200);
  });

  it("stops waiting for a turn after the control time limit", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const sockets: FakeSocket[] = [];
      connect.mockImplementation(() => {
        const socket = new FakeSocket(respond);
        sockets.push(socket);
        return socket;
      });
      const query = (days: number) =>
        get(`?maxAgeDays=${String(days)}&maxGenerations=2&maxTotalBytes=0`);
      const settle = () => vi.advanceTimersByTimeAsync(0);
      const running = [query(1), query(2)];
      const expired = query(3);
      await vi.waitFor(() => expect(authenticate).toHaveBeenCalledTimes(3));
      await vi.advanceTimersByTimeAsync(60_000);
      const next = query(4);
      await vi.waitFor(() => expect(authenticate).toHaveBeenCalledTimes(4));
      await settle();
      expect(sockets).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(40_000);
      for (const response of [...running, expired])
        expect((await response).status).toBe(503);
      await vi.waitFor(() => expect(sockets).toHaveLength(3));
      // The expired request is skipped, and waiting used part of the limit.
      expect(respond.mock.calls.flat().join()).not.toContain('"maxAgeDays":3');
      const timeout = sockets[2]?.setTimeout.mock.calls[0]?.[0] as number;
      // vi.waitFor moves the fake clock while it polls, so about 60 seconds.
      expect(timeout).toBeGreaterThan(50_000);
      expect(timeout).toBeLessThan(80_000);
      sockets[2]?.emit("connect");
      expect((await next).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives a waiting change its full time and drops reads from before it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const sockets: FakeSocket[] = [];
      connect.mockImplementation(() => {
        const socket = new FakeSocket(respond);
        sockets.push(socket);
        return socket;
      });
      const send = (method: string, action: string) =>
        app.request(`/admin/api/v1/backups/${action}`, {
          method,
          headers: { Authorization: "Bearer fixture" },
        });
      const opened = (count: number) =>
        vi.waitFor(() => expect(sockets).toHaveLength(count));
      const create = send("POST", "create");
      await opened(1);
      const verify = send("POST", "verify");
      await vi.waitFor(() => expect(authenticate).toHaveBeenCalledTimes(2));
      // This read starts while the second change waits.
      const before = send("GET", "status");
      await opened(2);
      await vi.advanceTimersByTimeAsync(10_000);
      sockets[0]?.emit("connect");
      expect((await create).status).toBe(202);
      await opened(3);
      expect(sockets[2]?.setTimeout.mock.calls[0]?.[0]).toBe(100_000);
      const during = send("GET", "status");
      await opened(4);

      // A change that cannot start soon is refused without being sent.
      const late = send("POST", "create");
      await vi.waitFor(() => expect(authenticate).toHaveBeenCalledTimes(5));
      await vi.advanceTimersByTimeAsync(15_000);
      expect((await late).status).toBe(503);
      expect(sockets).toHaveLength(4);
      for (const socket of sockets.slice(1)) socket.emit("connect");
      expect((await verify).status).toBe(202);
      expect((await before).status).toBe(200);
      expect((await during).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts a control until its connection is closed, for both API prefixes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const sockets: FakeSocket[] = [];
      connect.mockImplementation(() => {
        const socket = new FakeSocket(respond);
        socket.end.mockImplementation(() => undefined);
        sockets.push(socket);
        return socket;
      });
      const query = (days: number, prefix = "/admin/api/v1") =>
        app.request(
          `${prefix}/backups/retention?maxAgeDays=${String(days)}&maxGenerations=2&maxTotalBytes=0`,
          { headers: { Authorization: "Bearer fixture" } },
        );
      const settle = () => vi.advanceTimersByTimeAsync(0);
      const first = query(1);
      const second = query(2, "/admin/v1");
      const third = query(3, "/admin/v1");
      const fourth = query(4);
      await vi.waitFor(() => expect(authenticate).toHaveBeenCalledTimes(4));
      await settle();
      expect(sockets).toHaveLength(2);
      // The answer is returned at once, but the service is still ending.
      sockets[0]?.emit("connect");
      expect((await first).status).toBe(200);
      await settle();
      expect(sockets).toHaveLength(2);
      sockets[0]?.emit("close");
      await settle();
      expect(sockets).toHaveLength(3);
      // A service that never closes the connection cannot keep its turn.
      sockets[1]?.emit("connect");
      expect((await second).status).toBe(200);
      await vi.advanceTimersByTimeAsync(99_000);
      expect(sockets).toHaveLength(3);
      const fifth = query(5);
      sockets[2]?.emit("connect");
      expect((await third).status).toBe(200);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(sockets[1]?.destroy).toHaveBeenCalledOnce();
      expect((await fourth).status).toBe(503);
      expect(sockets).toHaveLength(4);
      sockets[3]?.emit("connect");
      expect((await fifth).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads the confirmed limits again while old backups are pruned", async () => {
    const connected: (() => void)[] = [];
    connect.mockImplementation(() => {
      const socket = new FakeSocket(respond);
      connected.push(() => socket.emit("connect"));
      return socket;
    });
    const opened = (count: number) =>
      vi.waitFor(() => expect(connected).toHaveLength(count));
    const before = get();
    await opened(1);
    const confirm = post({ ...limits, reason: "test", previewToken });
    await opened(2);
    connected[1]?.();
    await opened(3);
    expect(database.settings.get(policyKey)).toBeDefined();
    const during = get();
    await opened(4);
    for (const connect of [0, 2, 3]) connected[connect]?.();
    for (const response of await Promise.all([before, confirm, during]))
      expect(response.status).toBe(200);
  });

  it("forwards the configured reserve and the proposed policy and returns the socket plan", async () => {
    await expect(
      conform("GET /backups/retention", await get(), 200),
    ).resolves.toEqual(status);
    expect(respond).toHaveBeenLastCalledWith(statusRequest);
    const preview = await get("?maxAgeDays=7&maxGenerations=2&maxTotalBytes=0");
    await expect(
      conform("GET /backups/retention", preview, 200),
    ).resolves.toEqual(status);
    expect(respond).toHaveBeenLastCalledWith(previewRequest);
    expect(authenticate).toHaveBeenCalledWith("fixture", "admin:system:read");
    expect(database.settings.get(policyKey)).toBeUndefined();
  });

  it("rejects missing, repeated, unknown, and out-of-range query limits", async () => {
    for (const query of [
      "?maxAgeDays=7",
      "?maxAgeDays=7&maxGenerations=2&maxTotalBytes=0&maxAgeDays=7",
      "?maxAgeDays=7&maxGenerations=2&maxTotalBytes=0&unknown=x",
      "?maxAgeDays=7&maxGenerations=0&maxTotalBytes=1",
      "?maxAgeDays=7&maxGenerations=2&maxTotalBytes=9007199254740992",
      "?maxAgeDays=7&maxGenerations=2&maxTotalBytes=1e4",
    ])
      expect((await get(query)).status).toBe(400);
    expect(connect).not.toHaveBeenCalled();
  });

  it("rejects malformed policies and reasons before touching the socket or settings", async () => {
    for (const invalid of [
      limits,
      { ...limits, reason: " " },
      { ...limits, reason: "x".repeat(501) },
      { ...limits, maxAgeDays: 0, reason: "test" },
      { ...limits, maxGenerations: "2", reason: "test" },
      { ...limits, maxTotalBytes: -1, reason: "test" },
      { ...limits, reason: "test", confirmedBy: "untrusted" },
    ])
      expect((await post(invalid)).status).toBe(400);
    expect(connect).not.toHaveBeenCalled();
    expect(database.settings.get(policyKey)).toBeUndefined();
  });

  it("requires an archive before first confirmation", async () => {
    respond.mockReturnValueOnce({ ...status, archives: [], candidates: null });
    await conform(
      "POST /backups/retention",
      await post({ ...limits, reason: "test" }),
      409,
    );
    expect(database.settings.get(policyKey)).toBeUndefined();
    expect(respond.mock.calls).toEqual([[previewRequest]]);
  });

  it.each([undefined, "b".repeat(64)])(
    "rejects a destructive confirmation with a missing or stale token (%s)",
    async (token) => {
      respond.mockReturnValueOnce({
        ...status,
        proposedPlan: { delete: [archive.name] },
      });
      const response = await post({
        ...limits,
        reason: "test",
        previewToken: token,
      });
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: "RETENTION_CONFIRMATION_REQUIRED" },
      });
      expect(respond.mock.calls).toEqual([[previewRequest]]);
      expect(database.settings.get(policyKey)).toBeUndefined();
    },
  );

  it("saves and audits the confirmation before invoking prune", async () => {
    respond
      .mockReturnValueOnce({
        ...status,
        proposedPlan: { delete: [archive.name] },
      })
      .mockImplementationOnce(() => {
        expect(database.settings.get(policyKey)?.updated_by).toBe("key_owner");
        expect(
          database.raw
            .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = ?")
            .get("backup.retention.confirmed"),
        ).toMatchObject({ n: 1 });
        return prune;
      });
    const response = await post({
      ...limits,
      reason: "  Storage budget  ",
      previewToken,
    });
    const confirmed = {
      ...limits,
      confirmedBy: "key_owner",
      confirmedAt: expect.any(String) as unknown,
    };
    await expect(
      conform("POST /backups/retention", response, 200),
    ).resolves.toEqual({
      policy: confirmed,
      prune,
    });
    expect(database.settings.value<unknown>(policyKey, null)).toEqual({
      ...confirmed,
      previewToken,
    });
    const audit = database.raw
      .prepare("SELECT * FROM audit_logs WHERE action = ?")
      .get("backup.retention.confirmed") as {
      metadata_json: string;
      actor_id: string;
    };
    expect(audit.actor_id).toBe("key_owner");
    expect(JSON.parse(audit.metadata_json)).toEqual({
      ...confirmed,
      reason: "Storage budget",
      previewToken,
    });
    expect(respond.mock.calls).toEqual([[previewRequest], ["prune\n"]]);
    expect(authenticate).toHaveBeenCalledWith("fixture", "admin:system:write");
  });

  it.each([
    {
      result: new Error("socket unavailable"),
      warnings: ["BACKUP_CONTROL_UNAVAILABLE"],
    },
    {
      result: {
        status: "failed",
        deleted: [archive.name],
        warnings: ["PRUNE_FAILED"],
      },
      warnings: ["PRUNE_FAILED"],
    },
  ])(
    "preserves the policy and reports prune failure $warnings",
    async ({ result, warnings }) => {
      respond.mockReturnValueOnce(status).mockReturnValueOnce(result);
      const response = await post({ ...limits, reason: "test" });
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        prune: { status: "failed", warnings },
      });
      expect(database.settings.value<unknown>(policyKey, null)).toMatchObject(
        limits,
      );
    },
  );
});
