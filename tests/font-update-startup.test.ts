import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { FontUpdates, withFontUpdateOwner } from "@latex-renderer/database";
import { reconcileFontUpdateOnStartup } from "../deploy/scripts/font-update-startup.mjs";
import { day, policy, start } from "./fixtures/scheduled-font-update.js";
import { defined } from "./helpers/assert-defined.js";
import { approvalFor, release } from "./helpers/font-review.js";
import { authority } from "./helpers/fontsource.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function fixture() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  const store = authority();
  const root = dirname(store.path);
  const updates = new FontUpdates(store.db.raw);
  const review = { ...release(), observedAt: start, expiresAt: start + day };
  const { pin, sha256 } = approvalFor(review);
  const targetId = updates.create("owner", pin.source, pin.itemId);
  const { revision } = updates.configure(targetId, 0, policy);
  const history = () => new FontUpdates(store.db.raw).history(targetId);
  const interrupt = async (during?: (id: string) => Promise<void>) => {
    await expect(
      withFontUpdateOwner(
        store.db,
        root,
        {
          ownerId: "owner",
          securityVersion: 1,
          targetId,
          revision,
          type: "apply",
          pin,
          reviewSha256: sha256,
        },
        (id, at, _grantId, directoryId) => {
          updates.start(
            targetId,
            revision,
            { id, type: "apply", priority: "normal", pin, directoryId },
            at,
          );
          return id;
        },
        async (id) => {
          await during?.(id);
          throw new Error("simulated interruption");
        },
      ),
    ).rejects.toThrow("simulated interruption");
    return defined(history()[0]).id;
  };
  return { store, root, history, interrupt };
}

it("only probes the running index on a fresh database without a fonts directory", async () => {
  const { db, path } = authority();
  const root = dirname(path);
  const prepare = vi.spyOn(db.raw, "prepare");
  const exec = vi.spyOn(db.raw, "exec");
  expect(await reconcileFontUpdateOnStartup(db, root)).toEqual({
    status: "idle",
  });
  expect(exec).not.toHaveBeenCalled();
  expect(prepare).toHaveBeenCalledOnce();
  const sql = defined(prepare.mock.lastCall)[0];
  const plan = db.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all();
  expect(plan.map(({ detail }) => detail)).toContainEqual(
    expect.stringContaining("idx_font_update_running"),
  );
  expect(existsSync(join(root, "fonts"))).toBe(false);
});

it("keeps a matching interrupted operation when independent approval is unknown", async () => {
  const { store, root, history, interrupt } = fixture();
  await interrupt();
  const before = history();
  store.restart();
  expect(await reconcileFontUpdateOnStartup(store.db, root)).toEqual({
    status: "blocked",
  });
  expect(history()).toEqual(before);
  expect(store.db.raw.isTransaction).toBe(false);
});

it("leaves even an expired operation with its live owner", async () => {
  const { store, root, history, interrupt } = fixture();
  const peer = store.open();
  onTestFinished(() => peer.close());
  await interrupt(async (id) => {
    vi.setSystemTime(start + day);
    expect(await reconcileFontUpdateOnStartup(peer, root)).toEqual({
      status: "busy",
    });
    expect(history()).toMatchObject([{ id, status: "running", error: null }]);
  });
});

it("cannot infer cancellation from elapsed time without a live source", async () => {
  const { store, root, history, interrupt } = fixture();
  const id = await interrupt();
  store.restart();
  vi.setSystemTime(start + day);
  for (let i = 0; i < 2; i++)
    expect(await reconcileFontUpdateOnStartup(store.db, root)).toEqual({
      status: "blocked",
    });
  expect(history()).toMatchObject([{ id, status: "running", error: null }]);
});

it("requires the original ownership binding even when the directory matches after restart", async () => {
  const { store, root, history, interrupt } = fixture();
  const id = await interrupt();
  vi.setSystemTime(start + day);
  // Keep the revision and pin valid but change one field bound into the ID.
  store.db.raw.exec("UPDATE font_update_targets SET security_updates=1");
  expect(await reconcileFontUpdateOnStartup(store.db, root)).toEqual({
    status: "blocked",
  });
  expect(history()).toMatchObject([{ id, status: "running", error: null }]);
  expect(store.db.raw.isTransaction).toBe(false);
});

it("keeps the database usable when the initial probe fails", async () => {
  const { db, path } = authority();
  vi.spyOn(db.raw, "prepare").mockImplementationOnce(() => {
    throw new Error("unreadable operations");
  });
  expect(await reconcileFontUpdateOnStartup(db, dirname(path))).toEqual({
    status: "blocked",
  });
  expect(db.users.get("owner")?.status).toBe("active");
});
