export function runUpdateRefresh(options: {
  socketPath: string;
  token: string;
  maximumWaitMs: number;
  pollMs: number;
  lockWaitMs?: number;
  lockRetryMs?: number;
}): Promise<void>;
