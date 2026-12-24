import { describe, expect, it } from "vitest";
import {
  createStatusInterval,
  isHostResourceWait,
  longResourceWaitAfterMs,
} from "./status-interval.js";

const running = { status: "running", errorCode: null };
const queued = { status: "queued", errorCode: null };
const waiting = { status: "queued", errorCode: "HOST_RESOURCE_WAIT" };

function fixture() {
  const clock = { time: 1_000, random: 0 };
  return {
    clock,
    interval: createStatusInterval({
      now: () => clock.time,
      random: () => clock.random,
    }),
  };
}

describe("status interval", () => {
  it("recognizes only the typed state of a queued Job", () => {
    expect(isHostResourceWait(waiting)).toBe(true);
    expect(isHostResourceWait(queued)).toBe(false);
    expect(isHostResourceWait({ ...waiting, status: "failed" })).toBe(false);
    expect(isHostResourceWait({ status: "queued" })).toBe(false);
  });

  it("keeps the normal interval for ordinary states", () => {
    const { interval } = fixture();
    expect(interval(queued)).toBe(1_000);
    expect(interval(running)).toBe(1_000);
    expect(interval(running, 1_500)).toBe(1_500);
  });

  it.each([
    [0, 3_000, 10_000],
    [0.5, 4_000, 12_500],
    [1, 5_000, 15_000],
  ])("bounds the jitter for random value %s", (random, short, long) => {
    const { clock, interval } = fixture();
    clock.random = random;
    expect(interval(waiting)).toBe(short);
    clock.time += longResourceWaitAfterMs - 1;
    expect(interval(waiting)).toBe(short);
    clock.time += 1;
    expect(interval(waiting)).toBe(long);
  });

  it("returns to the normal interval on recovery and starts the next wait again", () => {
    const { clock, interval } = fixture();
    interval(waiting);
    clock.time += longResourceWaitAfterMs;
    expect(interval(waiting)).toBe(10_000);
    expect(interval(queued)).toBe(1_000);
    expect(interval(waiting)).toBe(3_000);
  });

  it("keeps the observed wait across a failed read", () => {
    const { clock, interval } = fixture();
    interval(waiting);
    clock.time += longResourceWaitAfterMs;
    expect(interval(undefined, 2_000)).toBe(2_000);
    expect(interval(waiting)).toBe(10_000);
  });

  it("uses the next longer step while the page is hidden", () => {
    const { clock, interval } = fixture();
    expect(interval(running, 1_500, true)).toBe(3_000);
    expect(interval(waiting, 1_500, true)).toBe(10_000);
    clock.time += longResourceWaitAfterMs;
    expect(interval(waiting, 1_500, true)).toBe(10_000);
    expect(interval(waiting, 1_500, false)).toBe(10_000);
  });

  it("never shortens a longer normal interval", () => {
    const { interval } = fixture();
    expect(interval(waiting, 8_000)).toBe(8_000);
  });
});
