import { randomBytes } from "node:crypto";
import { localFontPreparationTiming } from "@latex-renderer/contracts/font-preparation";
import type { RendererDatabase } from "@latex-renderer/database";
import { AppError, parseBearer, sha256Hex } from "@latex-renderer/shared";
import {
  bindLocalPersonalFontPreparation,
  type LocalFontOperation,
} from "./local-personal-font-preparation.js";

type Settings = Omit<
  Parameters<typeof bindLocalPersonalFontPreparation>[0],
  "current" | "signal"
>;
interface Plan extends Pick<
  LocalFontOperation,
  "request" | "planDigest" | "deadline"
> {
  preparationId: string;
}
type Proof = Pick<Plan, "preparationId" | "planDigest"> &
  Pick<LocalFontOperation, "connectionId" | "authorization">;
type Renewal = Proof & { sequence: number };

const opaqueId = () => randomBytes(32).toString("base64url");
const denied = () =>
  new AppError("FORBIDDEN", "Font is missing or unavailable", 403);

function fingerprint(authorization: string) {
  try {
    return sha256Hex(parseBearer(authorization));
  } catch {
    throw denied();
  }
}

function lifetimeClock(shutdown: AbortController) {
  let lastWall = 0;
  let lastTick = 0;
  let elapsedWall = 0;

  return function clock() {
    let wall: number;
    let tick: number;
    try {
      wall = Date.now();
      tick = Math.floor(performance.now());
    } catch {
      shutdown.abort();
      throw denied();
    }
    // A stalled wall clock cannot restore elapsed time, even when the
    // event loop was too busy to deliver a timer before the write lock.
    elapsedWall = Math.max(wall, elapsedWall + (tick - lastTick));
    if (
      !Number.isSafeInteger(wall) ||
      wall < lastWall ||
      !Number.isSafeInteger(tick) ||
      tick < lastTick ||
      !Number.isSafeInteger(elapsedWall) ||
      shutdown.signal.aborted
    ) {
      shutdown.abort();
      throw denied();
    }
    lastWall = wall;
    lastTick = tick;
    return elapsedWall;
  };
}

// Only live connections are kept here. The shared tool owns references,
// cancellation of individual operations and registration results.
export function createLocalFontConnections(disconnect: (id: string) => void) {
  const shutdown = new AbortController();
  const clock = lifetimeClock(shutdown);
  const sessions = new Map<
    string,
    {
      connectionId: string;
      binding: string;
      credential: string;
      signal: AbortSignal;
      check: () => number;
      close: () => void;
      renew: (next: number) => void;
    }
  >();
  function open(authorization: string, bind: (connectionId: string) => string) {
    const connectionId = opaqueId();
    const binding = bind(connectionId);
    const credential = fingerprint(authorization);
    const stop = new AbortController();
    let sequence = 0;
    let deadline = clock() + localFontPreparationTiming.lifetimeMs;
    let timer: NodeJS.Timeout;
    function close() {
      if (!sessions.delete(connectionId)) return;
      clearTimeout(timer);
      stop.abort();
      disconnect(connectionId);
    }
    function check() {
      const now = clock();
      if (stop.signal.aborted || now >= deadline) {
        close();
        throw denied();
      }
      return now;
    }
    function arm() {
      timer = setTimeout(close, deadline - check());
      timer.unref();
    }
    if (sessions.size >= 1024 || sessions.has(connectionId)) throw denied();
    const session = {
      connectionId,
      binding,
      credential,
      signal: stop.signal,
      check,
      close,
      renew(next: number) {
        const now = check();
        if (next !== sequence + 1) throw denied();
        sequence = next;
        deadline = now + localFontPreparationTiming.lifetimeMs;
        clearTimeout(timer);
        arm();
      },
    };
    sessions.set(connectionId, session);
    arm();
    return session;
  }
  shutdown.signal.addEventListener("abort", () => {
    for (const session of sessions.values()) session.close();
  });
  return {
    open,
    get(id: string, authorization: string) {
      const session = sessions.get(id);
      if (!session || session.credential !== fingerprint(authorization))
        throw denied();
      session.check();
      return session;
    },
    dispose: () => shutdown.abort(),
  };
}

// Offline, one instance per originating API. This index can only renew a
// live operation. Confirmation and admission still belong to the B11 caller.
export function createLocalFontLifetimes(settings: Settings) {
  const shutdown = new AbortController();
  const clock = lifetimeClock(shutdown);
  const renewals = new Map<string, (request: Renewal) => void>();

  function connect() {
    clock();
    const connectionId = opaqueId();
    const connection = new AbortController();

    // Only for a new server preview. Never recreate one from a reference,
    // an update, a confirmation or a result lookup.
    function prepare(
      authorization: string,
      preview: AbortSignal,
      current: (preparationId: string) => Plan | undefined,
    ) {
      const preparationId = opaqueId();
      const credential = fingerprint(authorization);
      const stop = new AbortController();
      const signal = AbortSignal.any([
        stop.signal,
        connection.signal,
        shutdown.signal,
      ]);
      let expiresAt = clock() + localFontPreparationTiming.lifetimeMs;
      let timer: NodeJS.Timeout | undefined;
      let confirmation: AbortSignal | undefined;
      let phase: "preview" | "waiting" | "acquiring" | "checked" = "preview";
      let sequence = 0;
      let busy = false;

      const cancel = () => stop.abort();
      function remove() {
        clearTimeout(timer);
        preview.removeEventListener("abort", cancel);
        confirmation?.removeEventListener("abort", cancel);
        signal.removeEventListener("abort", remove);
        renewals.delete(preparationId);
      }
      function live() {
        const now = clock();
        if (signal.aborted || phase === "checked" || now >= expiresAt) {
          cancel();
          throw denied();
        }
        return now;
      }
      function arm() {
        clearTimeout(timer);
        timer = setTimeout(cancel, expiresAt - live());
        timer.unref();
      }

      // Supply only this call's bearer to the original personal binding.
      let bearer: string | undefined;
      function check<T>(header: string, run: () => T) {
        if (busy) throw denied();
        busy = true;
        try {
          live();
          bearer = header;
          const result = run();
          live();
          return result;
        } catch (error) {
          cancel();
          throw error;
        } finally {
          bearer = undefined;
          busy = false;
        }
      }

      if (preview.aborted || signal.aborted || renewals.has(preparationId))
        throw denied();
      signal.addEventListener("abort", remove, { once: true });
      preview.addEventListener("abort", cancel, { once: true });
      const plan = check(authorization, () => {
        let original:
          | (Pick<Plan, "planDigest" | "deadline"> & { userId: string })
          | undefined;
        const begin = bindLocalPersonalFontPreparation({
          ...settings,
          signal,
          current() {
            const value = current(preparationId);
            if (!bearer || value?.preparationId !== preparationId) return;
            original ??= {
              planDigest: value.planDigest,
              deadline: value.deadline,
              userId: value.request.ownerUserId,
            };
            return { ...value, connectionId, authorization: bearer };
          },
        });
        if (!original) throw denied();
        return { ...original, begin };
      });
      const { planDigest, deadline, userId } = plan;
      expiresAt = Math.min(expiresAt, deadline);
      arm();

      function match(request: Proof) {
        if (
          request.connectionId !== connectionId ||
          request.preparationId !== preparationId ||
          request.planDigest !== planDigest ||
          fingerprint(request.authorization) !== credential
        )
          throw denied();
      }
      renewals.set(preparationId, (request) => {
        match(request);
        const received = live();
        if (phase === "preview" || request.sequence !== sequence + 1)
          throw denied();
        check(request.authorization, () => plan.begin.requireCurrent());
        sequence = request.sequence;
        expiresAt = Math.min(
          deadline,
          received + localFontPreparationTiming.lifetimeMs,
        );
        arm();
      });

      function previewDelivered() {
        live();
        if (phase !== "preview") throw denied();
        preview.removeEventListener("abort", cancel);
        phase = "waiting";
      }
      function begin(request: Proof, requestSignal: AbortSignal) {
        match(request);
        if (phase !== "waiting") throw denied();
        phase = "acquiring";
        confirmation = requestSignal;
        confirmation.addEventListener("abort", cancel, { once: true });
        if (confirmation.aborted) cancel();
        const final = check(request.authorization, plan.begin);
        return function requireInTransaction(
          db: RendererDatabase,
          proof: Proof,
        ) {
          check(proof.authorization, () => {
            match(proof);
            final(db);
          });
          phase = "checked";
          remove();
        };
      }
      return {
        ticket: Object.freeze({ connectionId, preparationId, planDigest }),
        signal,
        previewDelivered,
        begin,
        cancel,
        // Only the response owner calls this on loss. The last successful
        // check proves neither commit nor rollback. No authority to resume.
        responseLost() {
          cancel();
          if (phase === "checked")
            return {
              status: "unknown" as const,
              lookup: { userId, preparationId, planDigest },
            };
        },
      };
    }
    return { connectionId, prepare, disconnect: () => connection.abort() };
  }

  return {
    connect,
    renew(request: Renewal) {
      const renew = renewals.get(request.preparationId);
      if (!renew) throw denied();
      renew(request);
    },
    dispose: () => shutdown.abort(),
  };
}
