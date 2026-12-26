import type { Page } from "playwright";

/**
 * Hold the page's timers of one second or more instead of running them, so that
 * a test reads the requested delays and decides when one of them ends.
 */
export async function holdLongTimers(page: Page) {
  await page.evaluate(() => {
    const original = window.setTimeout.bind(window);
    const held: { delay: number; run: () => void }[] = [];
    Object.assign(window, { heldTimers: held });
    window.setTimeout = ((
      handler: (...values: unknown[]) => void,
      delay = 0,
      ...values: unknown[]
    ) => {
      if (delay < 1000) return original(handler, delay, ...values);
      held.push({ delay, run: () => handler(...values) });
      return 0;
    }) as typeof window.setTimeout;
  });
  return {
    /** Requested delays, oldest first. */
    delays: () =>
      page.evaluate(() =>
        (
          window as unknown as { heldTimers: { delay: number }[] }
        ).heldTimers.map(({ delay }) => delay),
      ),
    /** End the wait which was requested last. */
    endLast: () =>
      page.evaluate(() =>
        (
          window as unknown as { heldTimers: { run: () => void }[] }
        ).heldTimers
          .at(-1)
          ?.run(),
      ),
    /** Report the page as hidden or shown. */
    setHidden: (hidden: boolean) =>
      page.evaluate((value) => {
        Object.defineProperty(document, "hidden", {
          configurable: true,
          value,
        });
        document.dispatchEvent(new Event("visibilitychange"));
      }, hidden),
  };
}
