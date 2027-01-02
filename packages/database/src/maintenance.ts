import { AsyncLocalStorage } from "node:async_hooks";
import {
  AppError,
  lockdownError,
  lockdownResponse,
} from "@latex-renderer/shared";
import type { RendererDatabase } from "./index.js";

type Database = Pick<RendererDatabase, "settings">;

export function maintenanceMode(db: Database) {
  try {
    const mode = db.settings.value<unknown>("maintenance_mode", null);
    if (mode === "normal" || mode === "reject-new-jobs" || mode === "read-only")
      return mode;
  } catch {
    // Access remains stopped until the setting can be read again.
  }
  return "lockdown" as const;
}

export function ordinaryUseAllowed(db: Database): boolean {
  return maintenanceMode(db) !== "lockdown";
}

function stopped() {
  return new AppError(lockdownError.code, lockdownError.message, 503);
}

// A generation change also fences work that spans a brief stop and restart.
// Capture the same initial value in the statement that claims auxiliary work.
export const claimGenerationSql = `COALESCE(
  (SELECT json_extract(value_json, '$') FROM system_settings WHERE key='lockdown_generation'), ''
)`;

export function lockdownGeneration(db: Database): string | undefined {
  try {
    const id = db.settings.value<unknown>("lockdown_generation", "");
    if (typeof id === "string" && ordinaryUseAllowed(db)) return id;
  } catch {
    // A missing setting is the initial generation. A failed read is a stop.
  }
  return undefined;
}

const requests = new AsyncLocalStorage<{
  db: Database;
  generation: string;
  stop: AbortController;
  client?: Request;
  guard?: TransferGuard;
}>();

export function requestGeneration(): string | undefined {
  return requests.getStore()?.generation;
}

export function assertRequestActive(): void {
  const request = requests.getStore();
  if (
    request &&
    (request.stop.signal.aborted ||
      lockdownGeneration(request.db) !== request.generation)
  ) {
    request.stop.abort(stopped());
    throw stopped();
  }
}

export function requestSignal(
  signal = new AbortController().signal,
  { includeClient = false } = {},
): AbortSignal {
  const request = requests.getStore();
  if (!request) return signal;
  const signals = [request.stop.signal, signal];
  if (includeClient && request.client) signals.push(request.client.signal);
  return AbortSignal.any(signals);
}

// One poll per active database, independent of chunk size and backpressure.
type Watch = (current: string | undefined) => void;
const watchers = new WeakMap<
  Database,
  { callbacks: Set<Watch>; timer: NodeJS.Timeout }
>();

export function watchRequest(
  onStop: () => void,
  onTick?: () => void,
): () => void {
  const request = requests.getStore();
  if (!request) return () => {};
  const { db } = request;
  let active = watchers.get(db);
  if (!active) {
    const callbacks = new Set<Watch>();
    const timer = setInterval(() => {
      const current = lockdownGeneration(db);
      for (const check of callbacks) check(current);
    }, 1000);
    timer.unref();
    active = { callbacks, timer };
    watchers.set(db, active);
  }
  const { callbacks, timer } = active;
  const release = () => {
    if (callbacks.delete(check) && !callbacks.size) {
      clearInterval(timer);
      watchers.delete(db);
    }
  };
  const check: Watch = (current) => {
    if (current !== request.generation) {
      release();
      onStop();
    } else onTick?.();
  };
  callbacks.add(check);
  return release;
}

export interface TransferGuard {
  check(): void;
  finish(completed: boolean): void;
}

export function guardResponse(guard: TransferGuard) {
  const current = requests.getStore();
  if (!current || current.guard) throw stopped();
  current.guard = guard;
}

function monitored(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  releaseResponse?: () => void,
  guard?: TransferGuard,
) {
  const reader = body.getReader();
  let finished = false;
  function finish(completed = false) {
    if (finished) return;
    finished = true;
    signal.removeEventListener("abort", abort);
    releaseResponse?.();
    guard?.finish(completed);
  }
  function fail(error: unknown) {
    if (finished) return;
    finish();
    output.error(error);
  }
  function abort() {
    fail(signal.reason);
    void reader.cancel(signal.reason).catch(() => {});
  }
  let output: ReadableStreamDefaultController<Uint8Array>;
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        output = controller;
        // A queued chunk can stop pull() indefinitely. A lost download lease
        // must also reject a paused consumer's closed promise and discard that chunk.
        void reader.closed.catch(fail);
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
      },
      async pull(controller) {
        try {
          const chunk = await reader.read();
          if (finished) return;
          guard?.check();
          if (!chunk.done) controller.enqueue(chunk.value);
          else {
            finish(true);
            controller.close();
          }
        } catch (error) {
          fail(error);
          if (guard) void reader.cancel(error).catch(() => {});
        }
      },
      cancel(reason) {
        finish();
        return reader.cancel(reason);
      },
    },
    // Let the handler check access and size before reading any upload bytes.
    releaseResponse && !guard ? undefined : { highWaterMark: 0 },
  );
}

/** Scope only ordinary HTTP handlers. Sign-in, administration and health
 * stay outside this scope, including their database transactions. */
export async function ordinaryRequest(
  db: Database,
  context: { req: { raw: Request }; res: Response },
  requestId: string,
  next: () => Promise<void>,
): Promise<void> {
  const initial = lockdownGeneration(db);
  const stop = new AbortController();
  if (initial !== undefined) {
    // The incoming Request owns its abort controller. Keep it alive through
    // the handler even when middleware replaces the request more than once.
    const client = context.req.raw;
    await requests.run({ db, generation: initial, stop, client }, async () => {
      const state = requests.getStore();
      const release = watchRequest(
        () => stop.abort(stopped()),
        () => {
          try {
            state?.guard?.check();
          } catch (error) {
            stop.abort(error);
          }
        },
      );
      const signal = requestSignal(client.signal);
      try {
        context.req.raw = new Request(client, {
          signal,
          ...(client.body && {
            body: monitored(client.body, signal),
            duplex: "half",
          }),
        });
        await next();
        assertRequestActive();
        const response = context.res;
        if (!response.body) release();
        else
          context.res = new Response(
            monitored(response.body, signal, release, state?.guard),
            response,
          );
      } catch (error) {
        release();
        state?.guard?.finish(false);
        // A stop that the watcher has not seen yet still decides the response.
        if (lockdownGeneration(db) !== initial) stop.abort(stopped());
        if (!stop.signal.aborted) throw error;
      } finally {
        // Background work can outlive the handler's async context.
        if (state) delete state.client;
      }
    });
    if (!stop.signal.aborted) return;
    // Hono carries existing headers forward on replacement. Discard cookies,
    // redirects, digests and lengths from a response that lost the race.
    void context.res.body?.cancel().catch(() => {});
    for (const key of [...context.res.headers.keys()])
      context.res.headers.delete(key);
  }
  context.res = lockdownResponse(requestId);
}
