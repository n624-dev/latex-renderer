import { getEventListeners } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFontPreparationReferences } from "../packages/renderer-core/src/font-preparation-references.js";
import {
  prepareFonts,
  type FontPreparationSnapshot,
} from "../packages/renderer-core/src/font-preparation.js";
import { defined } from "./helpers/assert-defined.js";
import { record } from "./helpers/font-review.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function fixture(capacity = 1) {
  const clock = { time: 100 };
  const create = () =>
    createFontPreparationReferences({ capacity, now: () => clock.time });
  const refs = create();
  const identity = {
    actor: { userId: "owner", type: "service_account", id: "service" },
    credentialId: "credential",
    connectionId: "connection",
  };
  const review = record(false);
  defined(review.entry.license).rights.subsetPdf = "allow";
  const runtimeDigest = "sha256:" + "1".repeat(64);
  const state: FontPreparationSnapshot = {
    actor: { ...identity.actor },
    scopes: new Set([
      "render:create",
      "render:project:read",
      "render:fonts:read",
      "render:fonts:write",
    ]),
    administrator: false,
    phase: "preparation",
    origin: "document",
    inputDigest: "2".repeat(64),
    runtimeDigest,
    enabledSources: ["github-releases"],
    scope: "private",
    thirdParty: false,
    outputs: ["pdf"],
    selected: [],
    remainingBytes: review.chargedBytes,
    report: {
      engine: "lualatex",
      truncated: false,
      unavailable: [],
      selectionIssues: [],
      candidates: [],
      items: [
        {
          path: "private.tex",
          line: 1,
          command: "\\setmainfont",
          name: "Demo",
          status: "missing",
          runtime: "not_found",
          candidates: [],
        },
      ],
    },
    local: {
      runtimeDigest,
      requests: new Map([
        [0, { catalogue: { complete: true, entries: [review.entry] } }],
      ]),
    },
    reviewed: () => ({ ...review, archive: true }),
  };
  const release = vi.fn();
  const spent = new Set<string>();
  const boundary: Parameters<typeof prepareFonts>[1] = {
    current: () => state,
    claim(id, request, valid) {
      if (spent.has(id) || request.charge !== review.chargedBytes || !valid())
        return false;
      spent.add(id);
      return { release };
    },
    attempt: () => Promise.resolve(),
  };
  const response = new AbortController();
  const confirmation = new AbortController();
  const authenticate = () => identity;
  const input = {
    authenticate,
    preparationId: "internal-preparation",
    expiresAt: 200,
    signal: response.signal,
    async preview(id: string, signal: AbortSignal) {
      const result = await prepareFonts(id, boundary, signal);
      return typeof result === "string" ? undefined : result;
    },
  };
  const issue = async () => defined(await refs.issue(input));
  const request = { authenticate, signal: confirmation.signal };
  const confirm = (ticket: Awaited<ReturnType<typeof issue>>) =>
    refs.confirm(ticket.reference, ticket.digest, request);
  return {
    refs,
    create,
    clock,
    identity,
    state,
    boundary,
    release,
    spent,
    input,
    request,
    issue,
    confirm,
    response,
    confirmation,
  };
}

it("keeps the capability private across normal preview completion and uses fresh authorization", async () => {
  const f = fixture();
  f.identity.actor = f.state.actor = {
    type: "user",
    id: "owner",
    userId: "owner",
  };
  const ticket = await f.issue();
  expect(Object.keys(ticket).sort()).toEqual([
    "digest",
    "expiresAt",
    "reference",
  ]);
  expect(ticket.reference).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(ticket.digest).toMatch(/^[a-f0-9]{64}$/);
  expect(ticket.expiresAt).toBe(200);
  expect(getEventListeners(f.response.signal, "abort")).toHaveLength(0);
  f.response.abort();
  f.clock.time = 199;
  f.request.authenticate = vi.fn(f.request.authenticate);
  expect(await f.confirm(ticket)).toBe("attempted");
  expect(f.request.authenticate).toHaveBeenCalledOnce();
  expect(await f.confirm(ticket)).toBe("blocked");
  expect(f.release).toHaveBeenCalledOnce();
  expect(getEventListeners(f.confirmation.signal, "abort")).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  "user",
  "account",
  "type",
  "credential",
  "connection",
  "revoked",
  "error",
  "digest",
  "document",
  "permissions",
])("consumes a rejected confirmation on %s mismatch", async (reason) => {
  const f = fixture();
  const ticket = await f.issue();
  const original = structuredClone(f.identity);
  const scopes = f.state.scopes;
  let accepted = ticket.digest;
  switch (reason) {
    case "user":
      f.identity.actor.userId = "other";
      break;
    case "account":
      f.identity.actor.id = "other";
      break;
    case "type":
      f.identity.actor = { userId: "owner", type: "user", id: "owner" };
      break;
    case "credential":
      f.identity.credentialId = "other";
      break;
    case "connection":
      f.identity.connectionId = "other";
      break;
    case "digest":
      accepted = "0".repeat(64);
      break;
    case "document":
      f.state.inputDigest = "3".repeat(64);
      break;
    case "permissions":
      f.state.scopes = new Set();
      break;
  }
  expect(
    await f.refs.confirm(ticket.reference, accepted, {
      signal: f.confirmation.signal,
      authenticate() {
        if (reason === "error") throw new Error("unavailable");
        return reason === "revoked" ? undefined : f.identity;
      },
    }),
  ).toBe("blocked");
  Object.assign(f.identity, original);
  f.state.inputDigest = "2".repeat(64);
  f.state.scopes = scopes;
  expect(await f.confirm(ticket)).toBe("blocked");
  expect(f.spent.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it("reserves before preview, rejects mismatched plans and releases interrupted previews", async () => {
  const f = fixture();
  const issuing = f.refs.issue(f.input);
  const competing = f.refs.issue(f.input);
  f.response.abort();
  expect(await issuing).toBeUndefined();
  expect(await competing).toBeUndefined();
  const input = { ...f.input, signal: new AbortController().signal };
  expect(
    await f.refs.issue({
      ...input,
      preview: (_, signal) => input.preview("other", signal),
    }),
  ).toBeUndefined();
  f.state.actor.id = "other";
  expect(await f.refs.issue(input)).toBeUndefined();
  expect(
    await f.refs.issue({
      ...input,
      preview: () => Promise.reject(new Error("private")),
    }),
  ).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

it("bounds waiting entries and isolates cancellation and connection loss", async () => {
  const f = fixture(2);
  const first = await f.issue();
  f.identity.connectionId = "second";
  const second = await f.issue();
  expect(second.reference).not.toBe(first.reference);
  expect(second.digest).toBe(first.digest);
  expect(await f.refs.issue(f.input)).toBeUndefined();
  f.refs.cancel(first.reference, f.request.authenticate);
  expect(await f.refs.issue(f.input)).toBeUndefined();
  f.refs.disconnect("connection");
  expect(await f.confirm(first)).toBe("blocked");
  const replacement = await f.issue();
  f.refs.cancel(replacement.reference, f.request.authenticate);
  expect(await f.confirm(replacement)).toBe("blocked");
  expect(await f.confirm(second)).toBe("attempted");
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["cancel", "disconnect", "request", "expiry", "dispose"])(
  "keeps one in-flight slot through %s and preserves the spent preparation",
  async (reason) => {
    const f = fixture();
    let settle: () => void = () => {
      throw new Error("attempt missing");
    };
    let active: AbortSignal | undefined;
    f.boundary.attempt = (_, signal) =>
      new Promise<void>((resolve) => {
        active = signal;
        settle = () => {
          resolve();
        };
      });
    const ticket = await f.issue();
    const running = f.confirm(ticket);
    expect(await f.confirm(ticket)).toBe("blocked");
    expect(defined(active).aborted).toBe(false);
    switch (reason) {
      case "cancel":
        f.refs.cancel(ticket.reference, f.request.authenticate);
        break;
      case "disconnect":
        f.refs.disconnect("connection");
        break;
      case "request":
        f.confirmation.abort();
        break;
      case "expiry":
        vi.advanceTimersByTime(100);
        break;
      case "dispose":
        f.refs.dispose();
        break;
    }
    expect(defined(active).aborted).toBe(true);
    expect(f.release).not.toHaveBeenCalled();
    expect(await f.refs.issue(f.input)).toBeUndefined();
    settle();
    expect(await running).toBe("cancelled");
    expect(f.release).toHaveBeenCalledOnce();
    expect(getEventListeners(f.confirmation.signal, "abort")).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    const next = reason === "dispose" ? f.create() : f.refs;
    const retry = defined(await next.issue(f.input));
    expect(
      await next.confirm(retry.reference, retry.digest, {
        ...f.request,
        signal: new AbortController().signal,
      }),
    ).toBe("blocked");
    expect(f.release).toHaveBeenCalledOnce();
  },
);

it("expires inclusively without a timer tick and reclaims idle slots", async () => {
  const f = fixture();
  const ticket = await f.issue();
  f.clock.time = 200;
  expect(await f.confirm(ticket)).toBe("blocked");
  f.input.expiresAt = 201;
  await f.issue();
  f.clock.time = 201;
  f.input.expiresAt = 202;
  const next = await f.issue();
  vi.advanceTimersByTime(1);
  expect(await f.confirm(next)).toBe("blocked");
  expect(f.spent.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it("fails closed across clock rollback, disposal and process replacement", async () => {
  const f = fixture(2);
  const ticket = await f.issue();
  f.clock.time++;
  const other = await f.issue();
  f.clock.time--;
  expect(await f.confirm(ticket)).toBe("blocked");
  f.clock.time++;
  expect(await f.confirm(other)).toBe("blocked");
  expect(await f.refs.issue(f.input)).toBeUndefined();
  const fresh = f.create();
  expect(await fresh.confirm(ticket.reference, ticket.digest, f.request)).toBe(
    "blocked",
  );
  const pending = defined(await fresh.issue(f.input));
  fresh.dispose();
  expect(
    await fresh.confirm(pending.reference, pending.digest, f.request),
  ).toBe("blocked");
  expect(vi.getTimerCount()).toBe(0);
});

it("requires safe positive capacity and an integral future deadline", async () => {
  for (const capacity of [
    0,
    -1,
    0.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
  ])
    expect(() => createFontPreparationReferences({ capacity })).toThrow(
      RangeError,
    );
  const f = fixture();
  for (const expiresAt of [
    99,
    100,
    101.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
  ])
    expect(await f.refs.issue({ ...f.input, expiresAt })).toBeUndefined();
  f.identity.credentialId = " ";
  expect(await f.refs.issue(f.input)).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

it("rechecks authentication after planning and rejects an already cancelled confirmation", async () => {
  const f = fixture();
  const pending = f.refs.issue(f.input);
  f.identity.credentialId = "replacement";
  expect(await pending).toBeUndefined();
  const ticket = await f.issue();
  f.confirmation.abort();
  expect(await f.confirm(ticket)).toBe("cancelled");
  expect(await f.confirm(ticket)).toBe("blocked");
  expect(f.spent.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it("takes the reference before a reentrant authenticator and checks expiry again after it", async () => {
  const f = fixture();
  const ticket = await f.issue();
  const concurrent: Promise<string>[] = [];
  expect(
    await f.refs.confirm(ticket.reference, ticket.digest, {
      signal: f.confirmation.signal,
      authenticate() {
        concurrent.push(f.confirm(ticket));
        f.clock.time = ticket.expiresAt;
        return f.identity;
      },
    }),
  ).toBe("blocked");
  expect(await Promise.all(concurrent)).toEqual(["blocked"]);
  expect(f.spent.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it("does not turn a long deadline into an immediate timeout", async () => {
  const f = fixture();
  f.input.expiresAt += 0x7fffffff;
  const ticket = await f.issue();
  vi.advanceTimersByTime(0x7fffffff);
  expect(await f.confirm(ticket)).toBe("attempted");
  expect(vi.getTimerCount()).toBe(0);
});

it("does not start a preview when authentication aborts the request", async () => {
  const f = fixture();
  const preview = vi.fn(() => Promise.resolve(undefined));
  const result = await f.refs.issue({
    ...f.input,
    preview,
    authenticate: () => {
      f.response.abort();
      return f.identity;
    },
  });
  expect(result).toBeUndefined();
  expect(preview).not.toHaveBeenCalled();
});
