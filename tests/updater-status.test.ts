import { japaneseAdminMessage } from "./helpers/admin-message.js";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import {
  UpdaterSlots,
  updaterEnvelope,
  UPDATER_FILES,
} from "../deploy/scripts/updater-slots.mjs";
import {
  updaterStatus,
  expectedUpdater,
  updateOutcome,
} from "../deploy/scripts/updater-status.mjs";
import { installAdmin } from "../apps/admin-web/src/browser/admin/controller.js";
import { updateOperationLabel } from "../apps/admin-web/src/browser/admin/updates.js";
import { adminCatalog } from "../apps/admin-web/src/admin-messages.js";

const roots: string[] = [];
afterEach(async () => {
  for (const path of roots.splice(0))
    await rm(path, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "updater-status-"));
  roots.push(root);
  const source = join(root, "source"),
    slots = new UpdaterSlots(join(root, "slots-root"));
  await mkdir(join(source, "deploy/scripts"), { recursive: true, mode: 0o755 });
  for (const path of UPDATER_FILES)
    await writeFile(join(source, path), `fixture ${path}`, { mode: 0o644 });
  await writeFile(
    join(source, "deploy/updater-files.json"),
    JSON.stringify(UPDATER_FILES),
    { mode: 0o644 },
  );
  const envelope = await updaterEnvelope(source, {
    version: "9.0.0",
    commit: "a".repeat(40),
  });
  const id = await slots.stage(source, envelope);
  await slots.nominate(id);
  return {
    source,
    slots,
    envelope,
    id,
    runningRoot: join(slots.root, "slots", id),
  };
}
it("reports the verified running controller without changing the journal", async () => {
  const f = await fixture(),
    before = await readFile(join(f.slots.root, "state.json"));
  expect(await updaterStatus(f)).toMatchObject({
    status: "ready",
    running: expectedUpdater(f.envelope),
  });
  expect(await readFile(join(f.slots.root, "state.json"))).toEqual(before);
});
it("does not call a nominated or pending activation complete", async () => {
  const f = await fixture();
  const id = await f.slots.stage(f.source, { ...f.envelope, version: "9.1.0" });
  await f.slots.nominate(id);
  expect(await updaterStatus(f)).toMatchObject({
    status: "activating",
    running: { slotId: f.id },
    candidateSlotId: id,
  });
  await f.slots.begin();
  expect(
    await updaterStatus({ ...f, runningRoot: join(f.slots.root, "slots", id) }),
  ).toMatchObject({ status: "activating", pending: true });
  await f.slots.finish();
  expect(
    await updaterStatus({ ...f, runningRoot: join(f.slots.root, "slots", id) }),
  ).toMatchObject({ status: "ready" });
});
it("fails closed on corrupt state, tampering or an application-directory controller", async () => {
  const f = await fixture();
  expect((await updaterStatus({ ...f, runningRoot: f.source })).status).toBe(
    "unavailable",
  );
  await writeFile(join(f.runningRoot, "package.json"), "tampered");
  expect((await updaterStatus(f)).status).toBe("unavailable");
  await writeFile(join(f.slots.root, "state.json"), "broken");
  expect((await updaterStatus(f)).status).toBe("unavailable");
});
it("detects a journal switch during a read", async () => {
  const f = await fixture(),
    state = await f.slots.state();
  vi.spyOn(f.slots, "state")
    .mockResolvedValueOnce(state)
    .mockResolvedValueOnce({ ...state, candidate: "b".repeat(64) });
  expect((await updaterStatus(f)).status).toBe("activating");
});
it("only reports combined success for an exact committed slot identity", async () => {
  const f = await fixture(),
    status = await updaterStatus(f);
  const operation = {
    status: "succeeded",
    type: "apply",
    expectedUpdater: expectedUpdater(f.envelope),
    finishedAt: new Date().toISOString(),
  };
  expect(updateOutcome(operation, status).complete).toBe(true);
  expect(
    updateOutcome(
      {
        ...operation,
        expectedUpdater: {
          ...operation.expectedUpdater,
          slotId: "b".repeat(64),
        },
      },
      status,
    ).complete,
  ).toBe(false);
  expect(
    updateOutcome({ ...operation, status: "failed" }, status).complete,
  ).toBe(false);
  expect(
    updateOutcome({ ...operation, expectedUpdater: null }, status).updater,
  ).toBe("legacy-unconfirmed");
  const activating = { ...status, status: "activating", candidateSlotId: f.id };
  expect(updateOutcome(operation, activating).updater).toBe("activating");
  expect(
    updateOutcome(operation, activating, Date.now() + 11 * 60_000).updater,
  ).toBe("needs-attention");
});
it("renders application success separately until controller activation is confirmed", () => {
  const label = (operation: Parameters<typeof updateOperationLabel>[1]) =>
    updateOperationLabel(japaneseAdminMessage, operation);
  expect(label({ status: "succeeded" })).toBe(
    japaneseAdminMessage("applicationUpdatedCheckUpdater"),
  );
  expect(
    label({
      status: "succeeded",
      outcome: {
        application: "succeeded",
        updater: "activating",
        complete: false,
      },
    }),
  ).toBe(japaneseAdminMessage("applicationUpdatedWaitingForUpdaterTo"));
  for (const updater of ["succeeded", "not-required"])
    expect(
      label({
        status: "succeeded",
        outcome: { application: "succeeded", updater, complete: true },
      }),
    ).toBe("正常に完了");
  for (const outcome of [
    { complete: true },
    { application: "succeeded", updater: "needs-attention", complete: true },
    { application: "succeeded", updater: "activating", complete: true },
    { application: "failed", updater: "succeeded", complete: true },
  ])
    expect(label({ status: "succeeded", outcome })).toBe(
      japaneseAdminMessage("applicationUpdatedCheckUpdater"),
    );
  expect(label({ status: "failed" })).toBe(japaneseAdminMessage("failed"));
  expect(
    label({ status: "failed", outcome: { application: "interrupted" } }),
  ).toBe("アプリケーション更新が中断されました");
});

it.each(["succeeded", "interrupted", "contradictory", "partial"] as const)(
  "aborts on pagehide and reports %s after reconnecting",
  exerciseUpdateReconnect,
);

async function exerciseUpdateReconnect(
  result: "succeeded" | "interrupted" | "contradictory" | "partial",
) {
  vi.useFakeTimers();
  class ElementFixture {
    readonly dataset: Record<string, string> = {};
    private readonly attributes = new Map<string, string>();
    hidden = false;
    className = "";
    open = false;
    innerHTML = "";
    textContent = "";
    children: ElementFixture[] = [];
    isConnected = true;
    constructor(readonly tag: string) {}
    get firstElementChild() {
      return this.children[0];
    }
    get childNodes() {
      return this.children;
    }
    append(...children: ElementFixture[]) {
      this.children.push(...children);
    }
    replaceChildren(...children: ElementFixture[]) {
      this.children = children;
    }
    querySelector(selector: string): ElementFixture | null {
      for (const child of this.children) {
        if (child.tag === selector || "." + child.className === selector)
          return child;
        const match = child.querySelector(selector);
        if (match) return match;
      }
      return null;
    }
    classList = { toggle: vi.fn(), remove: vi.fn() };
    before = vi.fn<(bar: ElementFixture) => void>();
    remove = vi.fn();
    addEventListener() {}
    hasAttribute(name: string) {
      return this.attributes.has(name);
    }
    setAttribute(name: string, value: string) {
      this.attributes.set(name, value);
    }
    removeAttribute(name: string) {
      this.attributes.delete(name);
    }
    toggleAttribute(name: string, force = !this.hasAttribute(name)) {
      if (!force) this.removeAttribute(name);
      else if (!this.hasAttribute(name)) this.setAttribute(name, "");
      return force;
    }
  }
  const content = new ElementFixture("#content");
  const target = new ElementFixture("#update-operation");
  const info = new ElementFixture("#update-info");
  content.append(target, info);
  const template = { innerHTML: "", content: { childNodes: [] } };
  const elements = new Map(
    [
      content,
      target,
      info,
      new ElementFixture("#error"),
      new ElementFixture("#success"),
      new ElementFixture("#identity"),
      new ElementFixture("#updated"),
    ].map((element) => [element.tag, element]),
  );
  const catalog = adminCatalog("en");
  const operation = { id: "op-fixture", status: "running", log: "Installing" };
  const interrupted = result === "interrupted";
  const interruption =
    "Update Manager restarted while this operation was running";
  const completed = interrupted
    ? {
        ...operation,
        status: "failed",
        outcome: { application: "interrupted", complete: false },
        error: interruption,
      }
    : {
        ...operation,
        status: "succeeded",
        log: "Done",
        outcome:
          result === "partial"
            ? { complete: true }
            : {
                application: "succeeded",
                updater:
                  result === "succeeded" ? "succeeded" : "needs-attention",
                complete: true,
              },
      };
  const polls: AbortSignal[] = [];
  let finished = false;
  // Separate the end of progress polling from the subsequent state read.
  let releaseState = () => {};
  const finalState = new Promise<void>((resolve) => {
    releaseState = resolve;
  });
  let stateReads = 0;
  const startPage = () => {
    const events = new EventTarget();
    vi.stubGlobal("addEventListener", events.addEventListener.bind(events));
    vi.stubGlobal("window", events);
    installAdmin(catalog);
    return events;
  };
  try {
    vi.stubGlobal("document", {
      documentElement: { lang: "en" },
      body: { dataset: { page: "updates" } },
      getSelection: () => null,
      removeEventListener: () => {},
      addEventListener: () => {},
      querySelectorAll: () => [],
      querySelector: (selector: string) => elements.get(selector) ?? null,
      createElement: (tag: string) =>
        tag === "template" ? template : new ElementFixture(tag),
    });
    vi.stubGlobal("location", {
      href: "https://renderer.invalid/admin/updates/",
    });
    vi.stubGlobal("fetch", (path: string, options: RequestInit) => {
      if (path === "/auth/session")
        return Promise.resolve(Response.json({ csrfToken: "fixture" }));
      if (path === "/admin/api/v1/me")
        return Promise.resolve(
          Response.json({ role: "owner", userId: "user_owner" }),
        );
      if (path === "/admin/api/v1/updates/state") {
        stateReads++;
        if (finished)
          return finalState.then(() =>
            Response.json({
              activeOperationId: null,
              lastOperationId: operation.id,
              lastOperationOutcome: interrupted ? "interrupted" : "succeeded",
              lastError: interrupted ? interruption : null,
              installed: { version: "9.0.0" },
            }),
          );
        return Promise.resolve(
          Response.json({
            activeOperationId: operation.id,
            policy: { channel: "stable", mode: "notify" },
            policyReason: interrupted ? "rollback" : "preflight",
          }),
        );
      }
      if (
        path !== "/admin/api/v1/updates/operations/op-fixture" ||
        !options.signal
      )
        throw new Error(`Unexpected fixture request ${path}`);
      const { signal } = options;
      polls.push(signal);
      if (polls.length === 2)
        return new Promise((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(new DOMException("Poll aborted", "AbortError")),
            { once: true },
          );
        });
      if (polls.length === 4) finished = true;
      return Promise.resolve(Response.json(finished ? completed : operation));
    });

    const first = startPage();
    await vi.advanceTimersByTimeAsync(1500);
    expect(content.before).toHaveBeenCalledTimes(1);
    expect(content.innerHTML).toContain(
      interrupted ? catalog.policyRollback : catalog.policyPreflight,
    );
    expect(polls).toHaveLength(2);
    expect(polls[0]).not.toBe(polls[1]);
    first.dispatchEvent(new Event("pagehide"));
    expect(polls[1]?.aborted).toBe(true);
    expect(content.before.mock.calls[0]?.[0].remove).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(polls).toHaveLength(2);
    expect(stateReads).toBe(1);

    startPage();
    await vi.advanceTimersByTimeAsync(1500);
    expect(content.before).toHaveBeenCalledTimes(2);
    expect(polls).toHaveLength(4);
    expect(polls[2]).not.toBe(polls[3]);
    expect(polls[3]?.aborted).toBe(true);
    const checkResult = () => {
      expect(target.querySelector("pre")?.textContent).toBe(completed.log);
      expect(target.querySelector("strong")?.textContent).toBe(
        interrupted
          ? catalog.applicationUpdateInterrupted
          : result === "succeeded"
            ? catalog.completedSuccessfully
            : catalog.applicationUpdatedCheckUpdater,
      );
      expect(elements.get("#success")?.textContent).toBe(
        result === "succeeded"
          ? catalog.confirmedThatTheApplicationAndUpdater
          : "",
      );
      expect(elements.get("#error")?.textContent).toBe(
        interrupted || result === "succeeded"
          ? ""
          : catalog.theApplicationHasBeenUpdatedUpdater,
      );
    };
    checkResult();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(polls).toHaveLength(4);
    expect(stateReads).toBe(3);
    releaseState();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(template.innerHTML).toContain("v9.0.0");
    // Only an incomplete result requires one more check against the idle state.
    expect(polls).toHaveLength(
      result === "partial" || result === "contradictory" ? 5 : 4,
    );
    expect(stateReads).toBe(3);
    checkResult();
    if (interrupted) {
      const details = target.querySelector("details");
      expect(details?.open).toBe(true);
      expect(details?.querySelector(".operation-error")?.textContent).toBe(
        interruption,
      );
    }
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
}
