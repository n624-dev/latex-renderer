import { localFontPreparationTiming } from "@latex-renderer/contracts/font-preparation";

// Offline adapter for one delivered preview. The owner stops it on settlement,
// cancellation or stdio close. Never infer remaining time from the Local clock.
export function startLocalFontRenewal(
  operation: AbortSignal,
  renew: (sequence: number, signal: AbortSignal) => Promise<void>,
) {
  const stop = new AbortController();
  const signal = AbortSignal.any([operation, stop.signal]);
  let sequence = 0;
  let pending = false;
  async function tick() {
    if (pending || signal.aborted) return;
    pending = true;
    try {
      await renew(++sequence, signal);
    } catch {
      stop.abort();
    } finally {
      pending = false;
    }
  }
  if (!signal.aborted) {
    const timer = setInterval(
      () => void tick(),
      localFontPreparationTiming.renewEveryMs,
    );
    timer.unref();
    signal.addEventListener("abort", () => clearInterval(timer), {
      once: true,
    });
  }
  return { signal, finish: () => stop.abort() };
}
