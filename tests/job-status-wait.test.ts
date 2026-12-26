import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkJobStatusNow,
  jobStatusWait,
} from "../apps/admin-web/src/browser/job-status-wait.js";

const waiting = { status: "queued", errorCode: "HOST_RESOURCE_WAIT" };
const running = { status: "running", errorCode: null };

class Page extends EventTarget {
  hidden = false;
  show(visible: boolean) {
    this.hidden = !visible;
    this.dispatchEvent(new Event("visibilitychange"));
  }
}

describe("Web wait between two Job status reads", () => {
  let page: Page;
  beforeEach(() => {
    vi.useFakeTimers();
    page = new Page();
    vi.stubGlobal("document", page);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // The first value of random: () => 0 is the shortest delay of each step.
  const waitFor = (id: string) => jobStatusWait(id, { random: () => 0 });
  function observe(promise: Promise<void>) {
    const state = { done: false };
    void promise.then(() => {
      state.done = true;
    });
    return state;
  }

  it("waits longer only while the Job waits for resources", async () => {
    const wait = waitFor("job_a");
    const normal = observe(wait(running, 1500));
    await vi.advanceTimersByTimeAsync(1499);
    expect(normal.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(normal.done).toBe(true);

    const resource = observe(wait(waiting, 1500));
    await vi.advanceTimersByTimeAsync(2999);
    expect(resource.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(resource.done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("checks at once when the page is shown again, but not when it is hidden", async () => {
    page.hidden = true;
    const state = observe(waitFor("job_a")(waiting, 1500));
    await vi.advanceTimersByTimeAsync(9_000);
    page.show(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.done).toBe(false);
    page.show(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("checks only the requested Job at once", async () => {
    const first = observe(waitFor("job_a")(waiting, 1500)),
      second = observe(waitFor("job_b")(waiting, 1500));
    checkJobStatusNow("job_a");
    await vi.advanceTimersByTimeAsync(0);
    expect(first.done).toBe(true);
    expect(second.done).toBe(false);
  });

  it("skips one wait when the check is requested during a status read", async () => {
    const wait = waitFor("job_c");
    checkJobStatusNow("job_c");
    await wait(waiting, 1500);
    const next = observe(wait(waiting, 1500));
    await vi.advanceTimersByTimeAsync(2999);
    expect(next.done).toBe(false);
  });
});
