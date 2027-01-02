import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  FontUpdates,
  withFontUpdateOwner,
  reconcileFontUpdate,
} from "@latex-renderer/database";
import { runFixtureUpdate } from "../deploy/ci/test-hosts/stable-font-operation.mjs";
import {
  readerEvidence,
  workerFailures,
} from "../deploy/ci/test-hosts/stable-font-diagnostic.mjs";
import { authority } from "./helpers/fontsource.js";
import { unpackedRegistration } from "./helpers/font-evidence.js";
import { defined } from "./helpers/assert-defined.js";

it("releases the shared registration slot after an installed load fails, even across API startup", async () => {
  const { db, path } = authority();
  const root = dirname(path);
  const updates = new FontUpdates(db.raw);
  const item = unpackedRegistration("owner");
  const pin = defined(item.record.source);
  const target = (name: string) => {
    const id = updates.create("owner", "google-fonts", name);
    updates.configure(id, 0, {
      enabled: true,
      normal: false,
      security: false,
      pin: null,
    });
    return id;
  };
  const fixture = target("sample");
  const targetId = target("other");
  const next = { ...pin, itemId: "other" };
  const request = {
    id: "updop_ci_1",
    type: "apply",
    priority: "normal",
    pin,
  } as const;
  const admit = vi.fn(
    (id: string, at: string, _grant: string, directoryId: string) => {
      updates.start(
        targetId,
        1,
        { ...request, id, pin: next, directoryId },
        at,
      );
      return id;
    },
  );
  // The common Web/MCP owner check runs before the new Worker request.
  const register = () =>
    withFontUpdateOwner(
      db,
      root,
      {
        targetId,
        revision: 1,
        ownerId: "owner",
        securityVersion: 1,
        type: "apply",
        pin: next,
        reviewSha256: next.artifact.sha256,
      },
      admit,
      (id) => {
        updates.fail(id, "validation");
        return Promise.resolve(id);
      },
    );
  let rejectedBeforeAdmission = false;
  let startup: string | undefined;
  // As on the host, the staging directory exists before the API starts.
  mkdirSync(join(root, "fonts"));
  const load = vi.fn(async () => {
    updates.stage(request.id, [item]);
    updates.finishStage(request.id, [item.row.id]);
    startup = (await reconcileFontUpdate(db, root, () => undefined)).status;
    try {
      await register();
    } catch {
      rejectedBeforeAdmission = !admit.mock.calls.length;
    }
    throw new Error("private");
  });
  await expect(
    runFixtureUpdate(db, updates, fixture, 1, request, load),
  ).rejects.toThrow("stable-font fixture-activation-failed");
  expect(load).toHaveBeenCalledOnce();
  expect(startup).toBe("blocked");
  expect(rejectedBeforeAdmission).toBe(true);
  expect(
    db.raw
      .prepare("SELECT status,error FROM font_update_operations WHERE id=?")
      .get(request.id),
  ).toMatchObject({ status: "failed", error: "validation" });
  expect(
    db.raw
      .prepare("SELECT state FROM font_versions WHERE id=?")
      .get(item.row.id),
  ).toMatchObject({ state: "deleting" });
  await expect(register()).resolves.toEqual(expect.any(String));
  expect(admit).toHaveBeenCalledOnce();
});

it("does not release another operation when the fixture start fails", async () => {
  const { db } = authority();
  const updates = new FontUpdates(db.raw);
  const target = updates.create("owner", "google-fonts", "sample");
  updates.configure(target, 0, {
    enabled: true,
    normal: false,
    security: false,
    pin: null,
  });
  const pin = defined(unpackedRegistration("owner").record.source);
  const request = {
    id: "updop_ci_1",
    type: "apply",
    priority: "normal",
    pin,
  } as const;
  updates.start(target, 1, request);
  const run = vi.fn();
  await expect(
    runFixtureUpdate(db, updates, target, 1, request, run),
  ).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  expect(
    db.raw
      .prepare("SELECT status FROM font_update_operations WHERE id=?")
      .get(request.id)?.status,
  ).toBe("running");
});

it("separates Axis exit 70 from inspection and readiness codes", () => {
  const ok = ["create", "start", "die 0", "destroy"];
  const failed = ["create", "start", "die 70", "destroy"];
  const axis = [...ok, ...ok, ...failed];
  expect(readerEvidence(axis)).toEqual({
    events: axis,
    readerFailure: "axis-load-exit70",
  });
  expect(readerEvidence([...ok, ...axis])).toEqual({ events: axis });
  expect(readerEvidence(failed)).toEqual({ events: failed });
  const rows = (...codes: string[]) =>
    codes
      .map((code, i) =>
        JSON.stringify({ MESSAGE: "font-ci " + code, __CURSOR: String(i) }),
      )
      .join("\n");
  const read = vi
    .fn<(args: string[]) => string>(() => "")
    .mockReturnValueOnce(JSON.stringify({ __CURSOR: "start" }))
    .mockReturnValueOnce(
      rows(
        "probe-exit70",
        "challenge",
        "exchange",
        "ready-check",
        "ready-schema",
      ),
    )
    .mockReturnValueOnce(
      rows("inspect-exit70", "exchange", "dispatch", "private"),
    )
    .mockReturnValueOnce(
      rows("ready-schema-runtime", "ready-worker", "ready-worker\nprivate"),
    );
  const collect = workerFailures(read);
  expect(collect()).toEqual([
    "probe-exit70",
    "challenge",
    "exchange",
    "ready-check",
    "ready-schema",
  ]);
  expect(collect()).toEqual(["inspect-exit70", "exchange", "dispatch"]);
  expect(collect()).toEqual(["ready-schema-runtime", "ready-worker"]);
  expect(read.mock.calls[3]?.[0]).toEqual(
    expect.arrayContaining([
      "--after-cursor=3",
      "_SYSTEMD_UNIT=latex-renderer-worker.service",
      "MESSAGE=font-ci ready-runtime",
    ]),
  );
});
