import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { verifyReturnDestination } from "../deploy/scripts/public-address-return-health.mjs";
import type { ConfirmDestination } from "../deploy/scripts/public-address-return-store.mjs";
import { generateManagedIngressFiles } from "../packages/server-setup-core/src/ingress-management.mjs";
import { installation, pendingReturn } from "./fixtures/installation-return.js";
import { custom } from "./fixtures/online-ingress.js";
import {
  certificate,
  destinationFixture,
} from "./fixtures/return-destination.js";

beforeEach(() => {
  vi.useFakeTimers({
    now: Date.UTC(2026, 1, 1),
    toFake: ["Date", "performance", "setTimeout", "clearTimeout"],
  });
});
afterEach(() => {
  vi.useRealTimers();
});

async function fixture() {
  const base = installation();
  const origin = "https://new.example.test:8443";
  Object.assign(
    base.after,
    generateManagedIngressFiles({
      ...custom,
      publicOrigin: origin,
    }),
    { certificate },
  );
  Object.assign(base.before, { certificate });
  const journal = {
    ...(await pendingReturn(base)),
    phase: "owner-ready" as const,
  };
  const { observer, proof, worker } = destinationFixture();
  const confirm = vi.fn<ConfirmDestination>((review) =>
    Promise.resolve(review.confirmationSha256),
  );
  const installed = vi.fn<() => Promise<void>>(() => Promise.resolve());
  const start = { wall: Date.now(), monotonic: performance.now() };
  const verify = () =>
    verifyReturnDestination(
      journal,
      { observer, ownerSha256: "f".repeat(64), confirm },
      start,
      installed,
    );
  return { journal, verify, confirm, observer, proof, start, origin, worker };
}

it("spends one window across activation, owner actions, local confirmation and a single rename", async () => {
  const f = await fixture();
  vi.advanceTimersByTime(90000);
  f.confirm.mockImplementationOnce((review) => {
    vi.advanceTimersByTime(209999);
    return Promise.resolve(review.confirmationSha256);
  });
  const gate = await f.verify();
  if (!gate) throw new Error("Missing commit guard");
  const challenge = f.observer.attest.mock.calls[0]?.[0];
  const decision = f.confirm.mock.calls[0]?.[0];
  expect(challenge?.issuedAt).toBe(f.start.wall + 90000);
  expect(decision?.confirmationSha256).toMatch(/^[a-f0-9]{64}$/);
  expect(decision).toEqual({
    currentOrigin: "https://old.example.test:8443",
    destinationOrigin: f.origin,
    accessScope: "local",
    generation: f.journal.id,
    methods: ["password"],
    adminRead: f.origin + "/admin/api/v1/me",
    expiresAt: f.start.wall + 300000,
    confirmationSha256: decision?.confirmationSha256,
  });
  expect(Object.isFrozen(decision)).toBe(true);
  expect(Object.isFrozen(decision?.methods)).toBe(true);
  expect(decision?.confirmationSha256).not.toBe(challenge?.challengeSha256);
  await gate.beforeRename();
  gate.atRename();
  expect(() => gate.atRename()).toThrow();
  await expect(gate.beforeRename()).rejects.toThrow();
  expect(f.confirm).toHaveBeenCalledOnce();
  expect(f.observer.attest.mock.calls.map((call) => call[2])).toEqual([
    "collect",
    "recheck",
    "recheck",
    "recheck",
  ]);
  for (const [target] of f.observer.attest.mock.calls)
    expect(target).toBe(challenge);
});

it("rejects a previous decision even for the same target, owner and generation", async () => {
  const f = await fixture();
  await f.verify();
  const prior = f.confirm.mock.calls[0]?.[0];
  if (!prior) throw new Error("Missing confirmation");
  f.confirm.mockResolvedValueOnce(prior.confirmationSha256);
  await expect(f.verify()).rejects.toThrow();
  expect(f.confirm.mock.calls[1]?.[0].confirmationSha256).not.toBe(
    prior.confirmationSha256,
  );
});

it.each(["activation", "confirmation", "rename", "wall clock", "monotonic"])(
  "expires at five minutes during %s without resetting the window",
  async (boundary) => {
    const f = await fixture();
    if (boundary === "activation") {
      vi.advanceTimersByTime(300000);
      await expect(f.verify()).rejects.toThrow();
      expect(f.observer.attest).not.toHaveBeenCalled();
    } else if (boundary === "confirmation") {
      f.confirm.mockImplementationOnce(() => {
        vi.advanceTimersByTime(300000);
        return new Promise<never>(() => {});
      });
      await expect(f.verify()).rejects.toThrow();
      expect(f.confirm.mock.calls[0]?.[1].aborted).toBe(true);
    } else {
      const gate = await f.verify();
      if (!gate) throw new Error("Missing commit guard");
      await gate.beforeRename();
      if (boundary === "wall clock") vi.setSystemTime(f.start.wall + 300000);
      else {
        vi.advanceTimersByTime(300000);
        if (boundary === "monotonic") vi.setSystemTime(f.start.wall);
      }
      expect(() => gate.atRename()).toThrow();
    }
  },
);

it.each([
  "stale login",
  "future login",
  "foreign challenge",
  "stale session",
  "wrong owner",
  "wrong route",
  "write",
  "refusal",
  "non-owner",
  "oral",
])("rejects %s before asking the local administrator", async (fault) => {
  const f = await fixture();
  f.observer.attest.mockImplementationOnce((challenge) => {
    const evidence = f.proof(challenge);
    const password = { ...evidence.password };
    const admin = { ...evidence.admin };
    if (fault === "stale login") password.at = challenge.issuedAt - 1;
    if (fault === "future login") password.at = challenge.issuedAt + 1;
    if (fault === "foreign challenge")
      password.challengeSha256 = "c".repeat(64);
    if (fault === "stale session") admin.sessionSha256 = "a".repeat(64);
    if (fault === "wrong owner") admin.ownerIdSha256 = "b".repeat(64);
    if (fault === "wrong route")
      admin.url = "https://old.example.test:8443/admin/api/v1/me";
    if (fault === "write") Object.assign(admin, { method: "POST" });
    if (fault === "refusal") Object.assign(admin, { status: 401 });
    if (fault === "non-owner") Object.assign(admin, { role: "admin" });
    return Promise.resolve(
      fault === "oral" ? true : { ...evidence, password, admin },
    );
  });
  await expect(f.verify()).rejects.toThrow();
  expect(f.confirm).not.toHaveBeenCalled();
});

it.each(["revocation", "replacement", "restart"])(
  "rechecks %s after local confirmation at the commit guard",
  async (fault) => {
    const f = await fixture();
    const gate = await f.verify();
    if (!gate) throw new Error("Missing commit guard");
    if (fault === "restart") f.worker.generationSha256 = "0".repeat(64);
    else
      f.observer.attest.mockImplementationOnce((challenge) => {
        const evidence = f.proof(challenge);
        const sessionSha256 = "c".repeat(64);
        return Promise.resolve(
          fault === "revocation"
            ? null
            : {
                ...evidence,
                password: { ...evidence.password, sessionSha256 },
                admin: { ...evidence.admin, sessionSha256 },
              },
        );
      });
    await expect(gate.beforeRename()).rejects.toThrow();
    await expect(gate.beforeRename()).rejects.toThrow();
    expect(() => gate.atRename()).toThrow();
  },
);
