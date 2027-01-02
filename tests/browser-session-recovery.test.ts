import { withAdminJobTicket } from "../apps/admin-web/src/browser/admin-render/job-ticket.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  installSessionHistory,
  loginLink,
  recordSignIn,
} from "../apps/admin-web/src/browser/login-link.js";
import {
  sessionRecovery,
  sameIdentity,
  resumeControls,
} from "../apps/admin-web/src/browser/session-recovery.js";

function storage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), { hidden: false }),
  );
  vi.stubGlobal("localStorage", storage());
  vi.stubGlobal("sessionStorage", storage());
  installSessionHistory();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("only explains a 401 after sign-in in this tab and checks return paths", () => {
  const target = "/app/?x=a&y=b";
  const plain = "/login/?return_to=%2Fapp%2F%3Fx%3Da%26y%3Db";
  expect(loginLink(401, target)).toBe(plain);
  recordSignIn();
  installSessionHistory();
  expect(loginLink(403, target)).toBe(plain);
  expect(loginLink(401, target)).toBe(plain + "&reason=expired");
  expect(loginLink(401, "//other.invalid")).toBe(
    "/login/?return_to=%2Fapp%2F&reason=expired",
  );
  const first = sessionStorage;
  vi.stubGlobal("sessionStorage", storage());
  installSessionHistory();
  expect(loginLink(401, target)).toBe(plain);
  recordSignIn();
  recordSignIn(false);
  expect(loginLink(401, target)).toBe(plain);
  vi.stubGlobal("sessionStorage", first);
  installSessionHistory();
  expect(loginLink(401, target)).toBe(plain);
});

it("works without storage", () => {
  vi.stubGlobal("sessionStorage", undefined);
  expect(loginLink(401, "/")).not.toContain("reason");
  recordSignIn();
  expect(loginLink(401, "/")).toContain("reason=expired");
  recordSignIn(false);
  expect(loginLink(401, "/")).not.toContain("reason");
});

it.each([true, false])(
  "keeps the background marker through batch recovery and rejects a role change (background = %s)",
  async (background) => {
    const read = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          { error: { code: "CSRF_TOKEN_REQUIRED" } },
          { status: 403 },
        ),
      )
      .mockResolvedValueOnce(Response.json({ csrfToken: "new" }))
      .mockResolvedValueOnce(Response.json({ ...owner, role: "owner" }));
    const renew = vi.fn(),
      run = vi.fn<() => Promise<void>>();
    await expect(
      withAdminJobTicket(
        read,
        "https://renderer.invalid",
        "old",
        {
          jobId: "job",
          jobTicket: "ticket",
          expiresAt: "2000-01-01T00:00:00Z",
        },
        run,
        renew,
        owner,
        undefined,
        background,
      ),
    ).rejects.toMatchObject({ code: "SESSION_UNCONFIRMED" });
    expect(renew).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(3);
    for (const [, init] of read.mock.calls)
      expect(new Headers(init?.headers).get("X-Background-Refresh")).toBe(
        background ? "1" : null,
      );
  },
);

const owner = { userId: "a", role: "admin" };
it("requires a known user and role", () => {
  for (const me of [
    {},
    { role: "admin" },
    { userId: "a" },
    { userId: "a", role: "unknown" },
  ])
    expect(sameIdentity(me, me)).toBe(false);
});
const focus = async () => {
  window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(1);
};

it("renews before resuming once, rechecking both reads after failures and mismatches", async () => {
  const read = vi.fn<typeof fetch>();
  const steps: string[] = [];
  const page = { ...owner };
  const recover = sessionRecovery(
    page,
    "/admin/api/v1/me",
    (token) => steps.push(token),
    read,
  );
  page.role = "owner";
  const watcher = recover(() => steps.push("resume"));
  const token = () => Response.json({ csrfToken: "old" });
  for (const responses of [
    [new Response(null, { status: 401 })],
    [Response.json({ csrfToken: "" })],
    [Response.json({ csrfToken: "x", user: { id: "b", role: "admin" } })],
    [token(), Response.json({ ...owner, userId: "b" })],
    [token(), Response.json({ ...owner, role: "owner" })],
    [token(), new Response(null, { status: 503 })],
  ]) {
    for (const response of responses) read.mockResolvedValueOnce(response);
    await focus();
    expect(steps).toEqual([]);
  }
  read
    .mockResolvedValueOnce(Response.json({ csrfToken: "new" }))
    .mockResolvedValueOnce(Response.json(owner));
  document.dispatchEvent(new Event("visibilitychange"));
  await focus();
  await focus();
  expect(steps).toEqual(["new", "resume"]);
  for (const [, init] of read.mock.calls)
    expect(new Headers(init?.headers).get("X-Background-Refresh")).toBe("1");
  expect(read.mock.calls.slice(-2).map(([url]) => url)).toEqual([
    "/auth/session",
    "/admin/api/v1/me",
  ]);
  watcher.stop();
});

it("allows cookie repair only for the session read after a rejected write", async () => {
  const read = vi.fn<typeof fetch>().mockImplementation((url, init) => {
    const background = new Headers(init?.headers).get("X-Background-Refresh");
    if (url === "/auth/session")
      return Promise.resolve(
        background === "1"
          ? new Response(null, { status: 401 })
          : Response.json({ csrfToken: "repaired" }),
      );
    return Promise.resolve(Response.json(owner));
  });
  const renew = vi.fn(),
    resume = vi.fn();
  const recover = sessionRecovery(owner, "/app/api/v1/me", renew, read);
  recover(resume, undefined, true).refresh();
  await vi.advanceTimersByTimeAsync(1);
  expect(renew).toHaveBeenCalledWith("repaired", owner);
  expect(resume).toHaveBeenCalledOnce();
  expect(
    new Headers(read.mock.calls[1]?.[1]?.headers).get("X-Background-Refresh"),
  ).toBe("1");
});

it.each([401, 403, 503])(
  "finishes a one-time session check after HTTP %i",
  async (status) => {
    const read = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status }));
    const renew = vi.fn(),
      resume = vi.fn(),
      denied = vi.fn();
    const recover = sessionRecovery(owner, "/app/api/v1/me", renew, read);
    recover(resume, denied, true).refresh();
    await vi.advanceTimersByTimeAsync(5000);
    await focus();
    expect(denied).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledOnce();
    expect(renew).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
  },
);

it("uses one history check to resume an expired page and its suspended reader", async () => {
  const read = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        csrfToken: "restored",
        user: { id: owner.userId, role: owner.role },
      }),
    )
    .mockResolvedValueOnce(Response.json(owner));
  const resume = vi.fn(),
    renew = vi.fn();
  const recover = sessionRecovery(owner, "/admin/api/v1/me", renew, read);
  recover(resume);
  window.dispatchEvent(
    Object.assign(new Event("pagehide"), { persisted: true }),
  );
  await focus();
  expect(read).not.toHaveBeenCalled();
  expect(resume).not.toHaveBeenCalled();
  recover(
    () => window.dispatchEvent(new Event("renderer:session-restored")),
    undefined,
    "history",
  ).refresh();
  await vi.advanceTimersByTimeAsync(1);
  await focus();
  expect(read.mock.calls.map(([url]) => url)).toEqual([
    "/auth/session",
    "/admin/api/v1/me",
  ]);
  expect(renew).toHaveBeenCalledWith("restored", owner);
  expect(resume).toHaveBeenCalledOnce();
});

it("does not resume a stopped or forbidden page", async () => {
  const read = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  const resume = vi.fn(),
    denied = vi.fn(),
    renew = vi.fn();
  const recover = sessionRecovery(owner, "/app/api/v1/me", renew, read);
  recover(resume, denied);
  await focus();
  expect(denied).toHaveBeenCalledOnce();
  recover(resume).stop();
  await focus();
  expect(read).toHaveBeenCalledOnce();
  expect(renew).not.toHaveBeenCalled();
  expect(resume).not.toHaveBeenCalled();
});

it("keeps invalid controls, blocked receipts and changed dialogs disabled", () => {
  class Button {
    dataset = { paused: "" };
    disabled = true;
    constructor(
      readonly ancestor: string,
      readonly invalid = false,
    ) {}
    hasAttribute(name: string) {
      return name === "data-invalid" && this.invalid;
    }
    closest(selector: string) {
      return this.ancestor && selector.includes(this.ancestor);
    }
  }
  const buttons = [
    new Button(""),
    new Button("[data-blocked]"),
    new Button("[data-changed]"),
    new Button("", true),
  ];
  vi.stubGlobal("HTMLButtonElement", Button);
  vi.stubGlobal("document", { querySelectorAll: () => buttons });
  resumeControls();
  expect(buttons.map((b) => b.disabled)).toEqual([false, true, true, true]);
  for (const button of buttons)
    expect(button.dataset).not.toHaveProperty("paused");
});
