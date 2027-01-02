import { expect, it, vi } from "vitest";
import { fontLookupSchema } from "../packages/contracts/src/font-supply.js";
import {
  matchesFontLookup,
  familyItemId,
} from "../packages/database/src/index.js";
import { workerFontInspection } from "../packages/database/src/font-handoff.js";
import { connectFontRuntime } from "../apps/admin-api/src/services/font-runtime.js";
import { UpdateManagerClient } from "../apps/admin-api/src/services/update-manager.js";
import { transferFixture } from "./helpers/font-transfer.js";
import { debianFixture } from "./helpers/debian-font.js";
import { defined } from "./helpers/assert-defined.js";

it("keeps the service receiver when checking Debian trust and releasing the startup pin", async () => {
  const f = await transferFixture("admin");
  let closed = false;
  const services = {
    debian: debianFixture(Date.now()).policy,
    trusted: true,
    trustCurrent() {
      return this.trusted;
    },
    close() {
      closed = this === services;
      return Promise.resolve();
    },
  };
  const runtime = defined(connectFontRuntime(f.deps, services));
  expect(f.deps.fontFamilyIntake?.debian).toBe(services.debian);
  services.trusted = false;
  expect(f.deps.fontFamilyIntake?.debian).toBeUndefined();
  await runtime.stop();
  expect(closed).toBe(true);
});

it("keeps approved intake separate from the saved server policy and fails closed without a peer", async () => {
  const f = await transferFixture("admin");
  const wiring = () => f.deps.fontFamilyIntake;
  delete f.deps.fontFamilyIntake;
  f.policy();
  const status = async (): Promise<unknown> =>
    (await f.request("GET", "families")).json();
  expect(workerFontInspection(0)).toEqual({ apiUid: 0 });
  expect(connectFontRuntime(f.deps, undefined)).toBeUndefined();
  expect(await status()).toMatchObject({ local: false, providers: [] });
  const inspection = defined(f.deps.fontInspection);
  delete f.deps.fontInspection;
  const unavailable = defined(connectFontRuntime(f.deps, {}));
  expect(await status()).toMatchObject({ local: false, providers: [] });
  await unavailable.stop();
  f.deps.fontInspection = inspection;
  f.deps.writeEnabled = false;
  expect(connectFontRuntime(f.deps, {})).toBeUndefined();
  f.deps.writeEnabled = true;
  const runtime = defined(connectFontRuntime(f.deps, {}));
  runtime.start();
  const page = (await status()) as { local: boolean; providers: string[] };
  expect(page.local).toBe(true);
  expect(page.providers).toContain("google-fonts");
  expect(page.providers).not.toContain("debian-main");
  expect(f.deps.fontUpdateActivity).toBeUndefined();
  const release = defined(wiring()?.hold?.());
  expect(runtime.busyUntil()).toBeGreaterThan(Date.now());
  release();
  expect(runtime.busyUntil()).toBe(0);
  await runtime.stop();
  expect(await status()).toMatchObject({ local: false, providers: [] });
});

it("joins a pending state read on shutdown without waking the Worker", async () => {
  const f = await transferFixture("admin");
  const manager = new UpdateManagerClient(
    "/run/latex-renderer/test.sock",
    "x".repeat(32),
  );
  f.policy();
  f.deps.updateManager = manager;
  let resolve: (() => void) | undefined;
  const result = new Promise<unknown>((done) => {
    resolve = () => done(null);
  });
  const state = vi.spyOn(manager, "state").mockReturnValue(result);
  const runtime = defined(connectFontRuntime(f.deps, { updates: true }));
  runtime.start();
  runtime.start();
  const pending = runtime.tick();
  expect(runtime.busyUntil()).toBeGreaterThan(Date.now());
  expect(runtime.stop()).toBe(pending);
  defined<() => void>(resolve)();
  await pending;
  await runtime.tick();
  expect(state).toHaveBeenCalledOnce();
  expect(f.deps.fontFamilyIntake).toBeUndefined();
  expect(f.fetched).not.toHaveBeenCalled();
  expect(runtime.busyUntil()).toBe(0);
});

it("accepts a legacy key only for its precise original namespace and group", () => {
  const id = familyItemId("45", ["A", "B"]);
  const key = { source: "github-releases", repositoryId: 45 } as const;
  expect(matchesFontLookup(key, ["B", "A"], id)).toBe(true);
  expect(matchesFontLookup({ ...key, repositoryId: 46 }, ["B", "A"], id)).toBe(
    false,
  );
  expect(matchesFontLookup(key, ["A"], id)).toBe(false);
  for (const value of [
    { ...key, url: "https://example.test/fonts" },
    { source: "google-fonts", family: "../fonts" },
    { source: "debian-main", packageName: "pool/font" },
    { source: "fontsource", id: "demo", subset: "../latin", format: "woff2" },
  ])
    expect(fontLookupSchema.safeParse(value).success).toBe(false);
});
