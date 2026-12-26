import {
  createStatusInterval,
  type ObservedJobStatus,
} from "@latex-renderer/client-core/status-interval";

/** Ends the running wait of a Job. */
const waits = new Map<string, () => void>();
/** Jobs to check again although no wait was running when this was asked for. */
const requested = new Set<string>();

/** Read the status of a followed Job without delay, for example after a cancel. */
export function checkJobStatusNow(jobId: string): void {
  const finish = waits.get(jobId);
  if (finish) finish();
  else requested.add(jobId);
}

/**
 * Create the wait between two status reads of one Job. It becomes longer while
 * the Job waits for host resources and while the page is hidden. It ends early
 * when the page is shown again or checkJobStatusNow is called.
 */
export function jobStatusWait(
  jobId: string,
  options?: Parameters<typeof createStatusInterval>[0],
): (job: ObservedJobStatus | undefined, normalMs: number) => Promise<void> {
  const interval = createStatusInterval(options);
  return (job, normalMs) => {
    const milliseconds = interval(job, normalMs, document.hidden);
    if (requested.delete(jobId)) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        document.removeEventListener("visibilitychange", shown);
        if (waits.get(jobId) === finish) waits.delete(jobId);
        resolve();
      };
      const shown = () => {
        if (!document.hidden) finish();
      };
      const timer = setTimeout(finish, milliseconds);
      document.addEventListener("visibilitychange", shown);
      waits.set(jobId, finish);
    });
  };
}
