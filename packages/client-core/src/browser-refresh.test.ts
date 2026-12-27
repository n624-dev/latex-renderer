import { afterEach, beforeEach, it, expect, vi } from "vitest";
import {
  startRefresh,
  planRows,
  setupActivity,
  setupDeadlines,
  patchReadout,
  type RefreshMode,
  type RefreshEvent,
} from "./browser-refresh.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const tick = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
};
const reply = (n: number) =>
  Response.json(n, { headers: { ETag: `W/"${n}"` } });
const send = vi.fn<typeof fetch>();
let tab: EventTarget & { hidden: boolean };
function show(visible: boolean) {
  tab.hidden = !visible;
  tab.dispatchEvent(new Event("visibilitychange"));
}
function start(mode: RefreshMode = "list") {
  const change = vi.fn(),
    event = vi.fn<(event: RefreshEvent) => void>();
  const control = startRefresh({
    sources: [{ url: "/jobs", change, accept: (value) => Number(value) >= 1 }],
    mode,
    event,
  });
  return { ...control, change, event };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  tab = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", tab);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal(
    "fetch",
    send.mockReset().mockImplementation(() => Promise.resolve(reply(1))),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("uses each source's own transport and applies the shared request options", async () => {
  const read = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(2));
  const change = vi.fn();
  const page = startRefresh({
    mode: "list",
    event: vi.fn(),
    sources: [
      { url: "/public", change },
      { url: "/ticket", read, change },
    ],
  });
  await tick();
  expect(send).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledWith(
    "/ticket",
    expect.objectContaining({ cache: "no-store", redirect: "error" }),
  );
  expect(change.mock.calls).toEqual([[1], [2]]);
  page.stop();
});

it("uses the page transport for appended sources and reports unchanged reads separately", async () => {
  const change = vi.fn(),
    unchanged = vi.fn();
  const read = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(reply(1))
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
    .mockResolvedValueOnce(Response.json(2))
    .mockResolvedValueOnce(reply(1))
    .mockResolvedValueOnce(Response.json(2));
  const sources = [{ url: "/first", change, unchanged }];
  const page = startRefresh({ mode: "list", sources, read, event: vi.fn() });
  await tick();
  sources.push({ url: "/older", change, unchanged });
  await tick(5000);
  expect(unchanged).toHaveBeenCalledOnce();
  await tick(5000);
  expect(unchanged).toHaveBeenCalledTimes(3);
  expect(change.mock.calls).toEqual([[1], [2]]);
  expect(read.mock.calls.map(([url]) => url)).toEqual([
    "/first",
    "/first",
    "/older",
    "/first",
    "/older",
  ]);
  expect(send).not.toHaveBeenCalled();
  page.stop();
});

it("uses private validators and dispatches only accepted changes", async () => {
  send
    .mockResolvedValueOnce(reply(1))
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
    .mockResolvedValueOnce(reply(0))
    .mockResolvedValueOnce(reply(2));
  const page = start();
  await tick();
  await tick(5000);
  const init = send.mock.calls[1]?.[1];
  expect(init?.cache).toBe("no-store");
  const headers = new Headers(init?.headers);
  expect(headers.get("X-Background-Refresh")).toBe("1");
  expect(headers.get("X-Requested-With")).toBe("XMLHttpRequest");
  expect(headers.get("If-None-Match")).toBe('W/"1"');
  await tick(10000);
  await tick(15000);
  expect(page.change.mock.calls).toEqual([[1], [2]]);
  await tick(5000);
  expect(send).toHaveBeenCalledTimes(5);
});

it("waits for an aborted request to settle and ignores stale bodies after edits and tab changes", async () => {
  const pending = deferred<Response>();
  send.mockReturnValueOnce(pending.promise);
  const page = start();
  await tick();
  page.refresh();
  show(false);
  await tick(60000);
  show(true);
  page.refresh();
  expect(send.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
  pending.resolve(reply(9));
  await tick(1);
  expect(page.change.mock.calls).toEqual([[1]]);
  show(false);
  await tick(60000);
  expect(send).toHaveBeenCalledTimes(2);
  show(true);
  await tick();
  expect(send).toHaveBeenCalledTimes(3);
  page.stop();
  show(false);
  show(true);
  await tick(60000);
  expect(send).toHaveBeenCalledTimes(3);
});

it("serializes multiple sources and drops a late body after stop", async () => {
  const body = deferred<string>(),
    response = reply(8),
    change = vi.fn();
  vi.spyOn(response, "text").mockReturnValue(body.promise);
  send.mockResolvedValueOnce(response);
  const page = startRefresh({
    mode: "overview",
    event: vi.fn(),
    sources: [
      { url: "/one", change },
      { url: "/two", change },
    ],
  });
  await tick(10000);
  expect(send).toHaveBeenCalledTimes(1);
  page.stop();
  body.resolve("8");
  await tick();
  expect(change).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
});

it.each([
  [401, "signed-out"],
  [403, "forbidden"],
] as const)("stops on %i", async (status, state) => {
  send.mockResolvedValueOnce(new Response(null, { status }));
  const page = start();
  await tick();
  show(false);
  show(true);
  page.refresh();
  await tick(90000);
  expect(page.event.mock.calls).toEqual([
    [{ state, status, lastSuccess: undefined }],
  ]);
  expect(send).toHaveBeenCalledTimes(1);
});

it.each(["20", new Date(20000).toUTCString()])(
  "honors Retry-After %s across visibility and user refresh",
  async (value) => {
    send.mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { "Retry-After": value } }),
    );
    const page = start();
    await tick();
    show(false);
    show(true);
    page.refresh();
    await tick(19999);
    expect(send).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(page.change).toHaveBeenCalledTimes(1);
  },
);

it("keeps the last value on disconnection and 503, announces loss and recovery once, and reports conflicts", async () => {
  send
    .mockResolvedValueOnce(reply(1))
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
    .mockResolvedValueOnce(new Response(null, { status: 409 }));
  const page = start();
  await tick(5000);
  await tick(10000);
  await tick(20000);
  expect(page.change).toHaveBeenCalledTimes(1);
  expect(page.event.mock.calls.map(([e]) => e.state)).toEqual([
    "stale",
    "offline",
    "recovered",
  ]);
  expect(page.event.mock.calls[1]?.[0].lastSuccess).toBe(0);
  page.refresh();
  await tick();
  expect(page.event).toHaveBeenCalledWith(
    expect.objectContaining({ state: "conflict", status: 409 }),
  );
});

it("sends a value again until the screen could apply it", async () => {
  const page = start();
  page.change.mockReturnValueOnce(false);
  await tick();
  page.refresh();
  await tick();
  expect(page.change).toHaveBeenCalledTimes(2);
  const headers = () => new Headers(send.mock.lastCall?.[1]?.headers);
  expect(headers().has("If-None-Match")).toBe(false);
  page.refresh();
  await tick();
  expect(headers().get("If-None-Match")).toBe('W/"1"');
  expect(page.change).toHaveBeenCalledTimes(2);
});

it("reports a lasting conflict once and not as a lost connection", async () => {
  send.mockImplementation(() =>
    Promise.resolve(new Response(null, { status: 409 })),
  );
  const page = start();
  await tick(60_000);
  expect(send.mock.calls.length).toBeGreaterThan(2);
  expect(page.event.mock.calls.map(([e]) => e.state)).toEqual(["conflict"]);
});

it("slows ten idle tabs after ten minutes and resumes immediately on activity", async () => {
  const pages = Array.from({ length: 10 }, () => start("overview"));
  await tick(600000);
  const count = send.mock.calls.length;
  await tick(59999);
  expect(send).toHaveBeenCalledTimes(count);
  tab.dispatchEvent(new Event("input"));
  await tick();
  expect(send).toHaveBeenCalledTimes(count + 10);
  for (const page of pages) page.stop();
});

it("refreshes forms on return without a periodic timer", async () => {
  start("return");
  await tick(900000);
  expect(send).toHaveBeenCalledTimes(1);
  window.dispatchEvent(new Event("focus"));
  await tick();
  expect(send).toHaveBeenCalledTimes(2);
});

it("coalesces returns during the initial read into one subsequent check", async () => {
  const initial = deferred<Response>();
  send.mockReturnValueOnce(initial.promise).mockResolvedValueOnce(reply(2));
  const page = start("return");
  await tick();
  window.dispatchEvent(new Event("focus"));
  window.dispatchEvent(new Event("focus"));
  await tick();
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
  initial.resolve(reply(1));
  await tick(60_000);
  expect(send).toHaveBeenCalledTimes(2);
  expect(
    new Headers(send.mock.calls[1]?.[1]?.headers).get("If-None-Match"),
  ).toBe('W/"1"');
  expect(page.change.mock.calls).toEqual([[1], [2]]);
  page.stop();
});

it("respects Retry-After when a return overlaps a failed check", async () => {
  const initial = deferred<Response>();
  send.mockReturnValueOnce(initial.promise);
  const page = start("return");
  await tick();
  window.dispatchEvent(new Event("focus"));
  initial.resolve(
    new Response(null, { status: 503, headers: { "Retry-After": "7" } }),
  );
  await tick(6999);
  expect(send).toHaveBeenCalledOnce();
  expect(page.event.mock.calls.map(([event]) => event.state)).toEqual([
    "stale",
  ]);
  await tick(1);
  expect(send).toHaveBeenCalledTimes(2);
  expect(page.change.mock.calls).toEqual([[1]]);
  page.stop();
});

it("holds new rows while interacting and preserves old order and missing rows", () => {
  const view = {
    atTop: true,
    focused: false,
    selected: false,
    dialogOpen: false,
  };
  for (const state of [
    { selected: true },
    { dialogOpen: true },
    { focused: true },
    { atTop: false },
  ]) {
    const plan = planRows(["b", "a"], [{ id: "c" }, { id: "b" }], {
      ...view,
      ...state,
    });
    expect(plan.existing).toEqual([
      { id: "b", row: { id: "b" } },
      { id: "a", row: undefined },
    ]);
    expect(plan.pending).toEqual([{ id: "c" }]);
    expect(plan.prepend).toEqual([]);
  }
  expect(planRows([], [{ id: "a" }], view).prepend).toEqual([{ id: "a" }]);
});

it("limits setup activity and sends the trailing interaction, never a periodic heartbeat", async () => {
  const sendActivity = vi.fn(),
    activity = setupActivity(sendActivity);
  for (let i = 0; i < 66; i++) {
    activity.interact();
    await tick(10000);
  }
  expect(sendActivity).toHaveBeenCalledTimes(12);
  await tick(600000);
  expect(sendActivity).toHaveBeenCalledTimes(12);
  activity.keepAlive();
  activity.interact();
  activity.cancel();
  await tick(60000);
  expect(sendActivity).toHaveBeenCalledTimes(13);
});

it("warns two minutes before idle expiry and retains the original absolute deadline", () => {
  const deadline = setupDeadlines();
  const minute = 60000;
  const observe = (n: number) =>
    deadline.observe(
      new Headers({
        "X-Setup-Lifetime-Ms": String((30 - n) * minute),
        "X-Setup-Idle-Ms": String(10 * minute),
      }),
      n * minute,
    );
  observe(0);
  expect(deadline.remaining(7 * minute).warning).toBe(false);
  expect(deadline.remaining(8 * minute)).toEqual({
    ms: 120000,
    warning: true,
    canContinue: true,
  });
  expect(deadline.remaining(10 * minute).ms).toBe(0);
  for (const n of [9, 18, 27, 29]) observe(n);
  observe(1);
  expect(deadline.remaining(29 * minute)).toEqual({
    ms: minute,
    warning: true,
    canContinue: false,
  });
  expect(deadline.remaining(30 * minute).ms).toBe(0);
});

it("defers focused, selected, nested, dialog and editable fields and restores ancestor scroll", () => {
  const container = { scrollTop: 40, scrollLeft: 8, parentElement: null };
  const field = {
    childElementCount: 0,
    isContentEditable: false,
    ownerDocument: {
      activeElement: {},
      getSelection: () => ({ containsNode: () => false }),
    },
    contains: () => false,
    closest: (): object | null => null,
    parentElement: container,
    get textContent() {
      return "before";
    },
    set textContent(text: string) {
      expect(text).toBe("updated");
      container.scrollTop = 0;
      container.scrollLeft = 0;
    },
  };
  const patch = () => patchReadout(field as unknown as HTMLElement, "updated");
  expect(patch()).toBe(true);
  expect(container).toMatchObject({ scrollTop: 40, scrollLeft: 8 });
  for (const blocked of [
    { childElementCount: 1 },
    { isContentEditable: true },
    { closest: () => ({}) },
    { contains: () => true },
    { ownerDocument: { getSelection: () => ({ containsNode: () => true }) } },
  ]) {
    expect(
      patchReadout(
        { ...field, ...blocked } as unknown as HTMLElement,
        "updated",
      ),
    ).toBe(false);
  }
});
it("retains the resource-wait interval on unchanged progress and wakes on cancel", async () => {
  const control = startRefresh({
    mode: "progress",
    event: vi.fn(),
    sources: [{ url: "/job", change: vi.fn() }],
    minimumDelay: () => 4000,
  });
  await tick();
  await tick(3999);
  expect(send).toHaveBeenCalledTimes(1);
  await tick(1);
  await tick(3999);
  expect(send).toHaveBeenCalledTimes(2);
  control.refresh();
  await tick();
  expect(send).toHaveBeenCalledTimes(3);
  control.stop();
});

it("retries a deferred value on forms without another return", async () => {
  const page = start("return");
  page.change.mockReturnValueOnce(false);
  await tick();
  expect(page.change).toHaveBeenCalledTimes(1);
  await tick(2100);
  expect(page.change).toHaveBeenCalledTimes(2);
  await tick(900000);
  expect(send).toHaveBeenCalledTimes(2);
});

it("counts an initial 503 towards backoff and respects Retry-After on return", async () => {
  send.mockRejectedValueOnce(new TypeError("offline"));
  const change = vi.fn();
  const controller = startRefresh({
    mode: "return",
    initialFailure: new Response(null, {
      status: 503,
      headers: { "Retry-After": "3" },
    }),
    sources: [{ url: "/state", change }],
    event: vi.fn(),
  });
  show(false);
  show(true);
  await tick(2999);
  expect(send).not.toHaveBeenCalled();
  await tick(1);
  expect(send).toHaveBeenCalledTimes(1);
  await tick(3999);
  expect(send).toHaveBeenCalledTimes(1);
  await tick(1);
  expect(change).toHaveBeenCalledWith(1);
  controller.stop();
});

it("uses a foreground read as the initial snapshot time and still checks on return", async () => {
  const controller = startRefresh({
    mode: "system",
    initialSuccess: Date.now(),
    sources: [{ url: "/system", change: vi.fn() }],
    event: vi.fn(),
  });
  await tick(29999);
  expect(send).not.toHaveBeenCalled();
  await tick(1);
  expect(send).toHaveBeenCalledTimes(1);
  show(false);
  show(true);
  await tick();
  expect(send).toHaveBeenCalledTimes(2);
  controller.stop();
});
