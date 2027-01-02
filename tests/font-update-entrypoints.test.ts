import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { runWorker } from "../apps/renderer-worker/src/worker.js";
import { reconcileFontUpdateOnStartup } from "../deploy/scripts/font-update-startup.mjs";
import { startHttpService } from "../deploy/scripts/http-idle-server.mjs";
import { workerWakeListener } from "../deploy/scripts/worker-demand.mjs";
import {
  fontPeerUid,
  workerFontInspection,
} from "../packages/database/src/font-handoff.js";
import { defined } from "./helpers/assert-defined.js";

const local = vi.hoisted(() => ({ passwd: "" }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    readFileSync(...args: Parameters<typeof fs.readFileSync>) {
      return args[0] === "/etc/passwd"
        ? local.passwd
        : fs.readFileSync(...args);
    },
  };
});

vi.mock("../deploy/scripts/font-update-startup.mjs", () => ({
  reconcileFontUpdateOnStartup: vi.fn(),
}));
vi.mock(import("../deploy/scripts/http-idle-server.mjs"), async (original) => ({
  ...(await original()),
  startHttpService: vi.fn(),
}));
vi.mock(import("../deploy/scripts/worker-demand.mjs"), async (original) => ({
  ...(await original()),
  workerWakeListener: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../apps/renderer-worker/src/config.js", () => ({
  loadWorkerConfig: () => ({
    databasePath: ":memory:",
    storageRoot: "/worker-storage",
  }),
}));
vi.mock("../apps/renderer-worker/src/worker.js", () => ({
  runWorker: vi.fn().mockResolvedValue(undefined),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("binds each service only to its distinct local peer", () => {
  const api = "latex-renderer:x:123:123::/:/bin/false\n";
  const worker = "latex-render-worker:x:456:123::/:/bin/false\n";
  local.passwd = api + worker;
  const uid = vi.spyOn(process, "getuid").mockReturnValue(123);
  const effective = vi.spyOn(process, "geteuid").mockReturnValue(123);
  expect(fontPeerUid("api")).toBe(456);
  expect(fontPeerUid("worker")).toBe(0);
  effective.mockReturnValue(456);
  expect(fontPeerUid("worker")).toBe(0);
  uid.mockReturnValue(456);
  expect(fontPeerUid("worker")).toBe(123);
  expect(workerFontInspection()).toEqual({ apiUid: 123, familyIntake: true });
  for (const invalid of [
    "",
    worker,
    api + api + worker,
    api + worker + api.replace("latex-renderer", "other"),
    api.replace("123", "0") + worker,
    api.replace("123", "456") + worker,
  ]) {
    local.passwd = invalid;
    expect(fontPeerUid("worker")).toBe(0);
  }
  local.passwd = "";
});

function observeStartup(root: string, status: "blocked" | "busy") {
  const settled = vi.fn();
  vi.mocked(reconcileFontUpdateOnStartup).mockImplementation(
    async (db, storageRoot) => {
      expect(storageRoot).toBe(root);
      expect(db.raw.isTransaction).toBe(false);
      expect(
        db.raw.prepare("SELECT 1 FROM font_update_operations").get(),
      ).toBeUndefined();
      await setImmediate();
      settled();
      return { status };
    },
  );
  return settled;
}

it("Admin alone awaits reconciliation after migration and serves even if blocked", async () => {
  const root = mkdtempSync(join(tmpdir(), "admin-font-startup-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const key = join(root, "fixture");
  writeFileSync(key, Buffer.alloc(32, 1), { mode: 0o600 });
  for (const name of [
    "CREDENTIALS_DIRECTORY",
    "TICKET_SIGNING_KEY_DIR",
    "IMAGE_MANAGER_URL",
    "UPDATE_MANAGER_SOCKET",
  ])
    vi.stubEnv(name, undefined);
  vi.stubEnv("ADMIN_API_ENABLED", "true");
  vi.stubEnv("DATABASE_PATH", ":memory:");
  vi.stubEnv("STORAGE_ROOT", root);
  vi.stubEnv("RENDERER_IMAGE", "fixture");
  vi.stubEnv("DEPLOYMENT_MODE", "standalone");
  vi.stubEnv("PUBLIC_ORIGIN", "https://renderer.example.test");
  vi.stubEnv("AUTH_MODE", "password");
  vi.stubEnv("AUTH_PASSWORD_PEPPER_FILE", key);
  vi.stubEnv("API_KEY_PEPPER_FILE", key);
  vi.stubEnv("TICKET_SIGNING_KEY_FILE", key);
  const settled = observeStartup(root, "blocked");
  await import("../apps/admin-api/src/server.js");
  const [, options] = defined(vi.mocked(startHttpService).mock.lastCall);
  await options.onIdle?.();
  expect(reconcileFontUpdateOnStartup).toHaveBeenCalledOnce();
  expect(settled).toHaveBeenCalledBefore(vi.mocked(startHttpService));
  expect(runWorker).not.toHaveBeenCalled();
});

it("Worker alone awaits reconciliation after migration and starts even if busy", async () => {
  const settled = observeStartup("/worker-storage", "busy");
  await import("../apps/renderer-worker/src/index.js");
  expect(reconcileFontUpdateOnStartup).toHaveBeenCalledOnce();
  expect(settled).toHaveBeenCalledBefore(vi.mocked(workerWakeListener));
  expect(workerWakeListener).toHaveBeenCalledBefore(vi.mocked(runWorker));
  const [db] = defined(vi.mocked(reconcileFontUpdateOnStartup).mock.lastCall);
  expect(vi.mocked(runWorker).mock.lastCall?.[0]).toBe(db);
  expect(vi.mocked(runWorker).mock.lastCall?.[1].fontInspection).toEqual({
    apiUid: 0,
  });
  expect(startHttpService).not.toHaveBeenCalled();
});
