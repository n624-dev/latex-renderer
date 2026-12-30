import { createPublicKey } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import { Notifications } from "../apps/admin-api/src/services/notifications.js";
import { parsePackEvidence } from "../packages/database/src/font-pack-evidence.js";
import {
  checkPackArchive,
  packSwitchVerifier,
} from "../packages/renderer-core/src/font-pack-evidence.js";
import type { FontPackSource } from "../packages/renderer-core/src/font-pack-retrieval.js";
import {
  additionalPackMember,
  packGeneration,
} from "./fixtures/font-pack-generation.js";
import {
  fixtureKey,
  good,
  verifyFixture,
  verifyFixtureProof,
} from "./fixtures/official-font-pack.js";
import { defined } from "./helpers/assert-defined.js";
import { fontUpdateWorker, registration } from "./helpers/font-evidence.js";

const damage = "font_original_damaged";
const viewer = {
  type: "user",
  role: "owner",
  id: "owner",
  userId: "owner",
} as const;
const at = "2020-01-01T00:00:00.000Z";

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pack-recheck-"));
  const path = join(root, "db");
  const db = new RendererDatabase(path);
  db.migrate();
  const other = new RendererDatabase(path);
  const controller = new AbortController();
  onTestFinished(() => {
    controller.abort();
    other.close();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  for (const id of ["alice", "bob"])
    db.users.insertInvitation({
      id,
      displayName: id,
      role: "admin",
      createdBy: "test",
      timestamp: at,
    });
  const { start, updates, revision } = packGeneration(db, root);
  const op = start(1, [additionalPackMember()]);
  const ids = await op.stage();
  const first = defined(ids[0]);
  const fontId = defined(ids[1]);
  const activate = (candidate: typeof op, expectedActive: string | null) =>
    updates.switchSelection(
      root,
      {
        id: candidate.id,
        revision: revision(),
        action: "activate",
        expectedActive,
      },
      fontUpdateWorker(),
      packSwitchVerifier(candidate.source),
    );
  await activate(op, null);
  const pack = parsePackEvidence(
    db.raw.prepare("SELECT record_json FROM font_pack_evidence").get()
      ?.record_json,
  );
  const blob = (sha256: string) => join(root, "fonts", sha256);
  const notices = new Notifications(db);
  const finding = {
    cause: damage,
    target: fontId,
    at,
    result: "damaged",
  } as const;
  notices.observe(notices.beginPoll(), { fonts: [finding] });
  const incident = defined(notices.open(damage)).id;
  notices.markSeen(viewer, incident);
  const before = notices.get(viewer, incident);
  const verify = vi.fn<FontPackSource["verify"]>(verifyFixture);
  const approval = {
    operationId: op.id,
    pins: structuredClone(op.source.pins),
    verify,
  };
  const request = {
    fontId,
    signal: controller.signal,
    expiresAt: Date.now() + 60_000,
    authorizationRevision: (): number | undefined => 1,
    currentPack: (): typeof approval | undefined => approval,
  };
  const check = () => notices.recheckFont(root, "alice", request);
  const unchanged = () => expect(notices.get(viewer, incident)).toEqual(before);
  return {
    db,
    other,
    root,
    start,
    activate,
    op,
    updates,
    first,
    pack,
    blob,
    notices,
    finding,
    before,
    approval,
    request,
    check,
    unchanged,
    controller,
  };
}

it("requires fresh trust for the entire pack and resolves only the selected member", async () => {
  const f = await fixture();
  const { root, pack, notices, request, first, approval, before } = f;
  const target = request.fontId;
  notices.observe(notices.beginPoll(), {
    fonts: [
      { ...f.finding, target: first },
      { cause: "font_compatibility_changed", target, result: "changed", at },
      { cause: "font_auto_repair_failed", target, result: "failed", at },
    ],
  });
  const others = notices.list(viewer).filter((item) => item.id !== before.id);
  await checkPackArchive(root, pack);
  const ordinary = {
    fontId: target,
    signal: request.signal,
    expiresAt: request.expiresAt,
    authorizationRevision: request.authorizationRevision,
  };
  await expect(notices.recheckFont(root, "alice", ordinary)).rejects.toThrow();
  f.unchanged();
  approval.verify
    .mockImplementationOnce(verifyFixture)
    .mockImplementationOnce((_manifest, proof) =>
      verifyFixtureProof(proof, createPublicKey(fixtureKey(2))),
    );
  await expect(f.check()).rejects.toThrow(/signature/);
  f.unchanged();
  approval.verify.mockClear();
  for (const id of [first, target])
    expect(() => f.updates.repairBinding(id)).toThrow();
  await expect(f.check()).resolves.toMatchObject({
    findings: [],
    plan: null,
    repaired: [],
  });
  expect(approval.verify).toHaveBeenCalledTimes(2);
  expect(approval.verify).toHaveBeenCalledWith(
    expect.any(Uint8Array),
    good.detached.provenance,
    expect.any(AbortSignal),
  );
  const after = notices.get(viewer, before.id);
  expect(after.closedAt).toEqual(expect.any(String));
  expect(after.seenAt).toEqual(before.seenAt);
  expect(new Notifications(f.other).list(viewer)).toEqual(others);
});

it("still rechecks unsigned offline imports independently of pack approvals", async () => {
  const f = await fixture();
  const row = { ...registration(), origin: "offline-pack" };
  f.db.fonts.reserve(row);
  f.db.fonts.finish(row.id, "ready");
  f.notices.observe(f.notices.beginPoll(), {
    fonts: [{ ...f.finding, target: row.id }],
  });
  const id = defined(f.notices.open(damage)).id;
  await f.notices.recheckFont(f.root, "alice", {
    fontId: row.id,
    signal: f.request.signal,
    expiresAt: f.request.expiresAt,
    authorizationRevision: f.request.authorizationRevision,
  });
  expect(f.notices.get(viewer, id).closedAt).toEqual(expect.any(String));
  f.unchanged();
});

it("keeps damage open on a missing file, wrong size or same-length substitution anywhere in the graph", async () => {
  const f = await fixture();
  let time = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => ++time);
  onTestFinished(() => {
    clock.mockRestore();
  });
  for (const { sha256, size } of f.pack.blobs) {
    const path = f.blob(sha256);
    const bytes = readFileSync(path);
    writeFileSync(path, Buffer.alloc(size));
    expect((await f.check()).findings).toEqual([
      { id: f.request.fontId, kind: "damaged" },
    ]);
    f.unchanged();
    writeFileSync(path, bytes);
  }
  const proof = f.blob(good.pin.bundle.sha256);
  const saved = readFileSync(proof);
  writeFileSync(proof, saved.subarray(1));
  expect((await f.check()).findings).toEqual([
    { id: f.request.fontId, kind: "damaged" },
  ]);
  unlinkSync(proof);
  expect((await f.check()).findings).toEqual([
    { id: f.request.fontId, kind: "missing" },
  ]);
  expect(f.approval.verify).not.toHaveBeenCalled();
  f.unchanged();
  writeFileSync(proof, saved);
  expect((await f.check()).findings).toEqual([]);
  expect(f.notices.hasOpen(damage)).toBe(false);
});

it.each([
  "unapproved",
  "wrong operation",
  "missing pin",
  "different commit",
  "invalid dependency",
  "missing index",
  "conflicting pin",
  "lost member",
  "disabled sibling",
  "disabled target",
  "foreign owner",
  "stale generation",
] as const)("rejects %s without resolving damage", async (mode) => {
  const f = await fixture();
  const { db, request, approval, first, notices, root, op } = f;
  if (mode === "unapproved") request.currentPack = () => undefined;
  if (mode === "wrong operation") approval.operationId = "updop_other";
  if (mode === "missing pin") approval.pins = [op.current.pin];
  if (mode === "different commit")
    defined(approval.pins[1]).sourceCommit = "c".repeat(40);
  if (mode === "invalid dependency")
    approval.verify
      .mockImplementationOnce(verifyFixture)
      .mockImplementationOnce(async (manifest, proof) => ({
        ...(await verifyFixture(manifest, proof)),
        signerWorkflow: "untrusted",
      }));
  if (mode === "missing index")
    db.raw.exec(
      "DROP TRIGGER retain_font_pack_evidence; DELETE FROM font_pack_evidence",
    );
  if (mode === "conflicting pin") {
    const dependency = packGeneration(db, root, "alice", true).start();
    await dependency.stage();
    db.raw.exec("DROP TRIGGER immutable_font_pack_evidence");
    db.raw
      .prepare(
        "UPDATE font_pack_evidence SET record_json=json_set(record_json,'$.releases[0].pin.sourceCommit',?) WHERE operation_id=?",
      )
      .run("c".repeat(40), dependency.id);
  }
  if (mode === "lost member") {
    db.raw
      .prepare("DELETE FROM font_update_registrations WHERE font_id=?")
      .run(request.fontId);
    request.currentPack = () => undefined;
  }
  if (mode === "disabled sibling")
    db.raw
      .prepare("UPDATE font_versions SET state='disabled' WHERE id=?")
      .run(first);
  if (mode === "disabled target")
    db.raw.exec("UPDATE font_update_targets SET enabled=0");
  if (mode === "foreign owner")
    db.raw
      .prepare("UPDATE font_versions SET scope='shared' WHERE id=?")
      .run(request.fontId);
  if (mode === "stale generation") {
    const next = f.start(2, [additionalPackMember()]);
    const ids = await next.stage();
    await expect(
      notices.recheckFont(root, "alice", {
        ...request,
        fontId: defined(ids[1]),
        currentPack: () => ({
          ...approval,
          operationId: next.id,
          pins: next.source.pins,
        }),
      }),
    ).rejects.toThrow();
    await f.activate(next, op.id);
  }
  await expect(
    notices.recheckFont(
      root,
      mode === "foreign owner" ? "bob" : "alice",
      request,
    ),
  ).rejects.toThrow();
  if (mode === "invalid dependency")
    expect(approval.verify).toHaveBeenCalledTimes(2);
  f.unchanged();
});

it.each([
  "cancel",
  "newer finding",
  "lockdown generation",
  "security version",
  "policy",
  "authority",
  "revocation",
  "pins",
  "identity",
  "deadline",
  "late cancellation",
  "membership",
] as const)("discards the observation after a change to %s", async (mode) => {
  const f = await fixture();
  const { other, approval, request, controller } = f;
  const previous = other.settings.get("admin_notifications")?.value_json;
  let approved = true;
  request.currentPack = () => (approved ? approval : undefined);
  approval.verify.mockImplementationOnce(async (manifest, proof) => {
    const claims = await verifyFixture(manifest, proof);
    if (mode === "cancel") controller.abort();
    if (mode === "newer finding") {
      const concurrent = new Notifications(other);
      concurrent.observe(concurrent.beginPoll(), {
        fonts: [{ ...f.finding, at: "2021-01-01T00:00:00.000Z" }],
      });
    }
    if (mode === "lockdown generation")
      other.settings.upsert("lockdown_generation", "changed", "system", at);
    if (mode === "security version")
      other.raw.exec(
        "UPDATE users SET security_version=security_version+1 WHERE id='alice'",
      );
    if (mode === "policy")
      other.raw.exec("UPDATE font_update_targets SET revision=revision+1");
    if (mode === "authority") request.authorizationRevision = () => undefined;
    if (mode === "revocation") approved = false;
    if (mode === "pins")
      defined(approval.pins[1]).sourceCommit = "c".repeat(40);
    return claims;
  });
  let calls = 0;
  request.authorizationRevision = () => {
    if (++calls === 3) {
      if (mode === "late cancellation") controller.abort();
      if (mode === "membership")
        f.db.raw
          .prepare("DELETE FROM font_update_registrations WHERE font_id=?")
          .run(f.first);
      if (mode === "deadline") {
        const clock = vi.spyOn(Date, "now").mockReturnValue(request.expiresAt);
        onTestFinished(() => {
          clock.mockRestore();
        });
      }
      if (mode === "identity") {
        const path = f.blob(good.pin.bundle.sha256);
        renameSync(path, path + ".saved");
        writeFileSync(path, good.detached.provenance);
      }
    }
    return 1;
  };
  await expect(f.check()).rejects.toThrow();
  expect(approval.verify).toHaveBeenCalledTimes(mode === "cancel" ? 1 : 2);
  if (mode !== "newer finding")
    expect(other.settings.get("admin_notifications")?.value_json).toBe(
      previous,
    );
  f.unchanged();
});
