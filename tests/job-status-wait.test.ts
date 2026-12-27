import { waitForJobStatus } from "@latex-renderer/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const never = () => new AbortController().signal;

it("returns the first status even if reading it takes longer than the wait", async () => {
  const read = vi.fn(
    () =>
      new Promise<string>((resolve) =>
        setTimeout(() => resolve("running"), 3000),
      ),
  );
  const waiting = waitForJobStatus(read, (status) => status, 1, never());
  await vi.advanceTimersByTimeAsync(5000);
  await expect(waiting).resolves.toBe("running");
  expect(read).toHaveBeenCalledTimes(1);
});

it("returns early when the job ends and stops with the caller", async () => {
  const states = ["queued", "running", "succeeded"];
  const waiting = waitForJobStatus(
    () => Promise.resolve(states.shift() ?? "missing"),
    (status) => status,
    10,
    never(),
  );
  await vi.advanceTimersByTimeAsync(2500);
  await expect(waiting).resolves.toBe("succeeded");

  const caller = new AbortController();
  const stopped = waitForJobStatus(
    () => Promise.resolve("running"),
    (status) => status,
    10,
    caller.signal,
  );
  const outcome = expect(stopped).rejects.toThrow("caller left");
  await vi.advanceTimersByTimeAsync(1500);
  caller.abort(new Error("caller left"));
  await outcome;
});
