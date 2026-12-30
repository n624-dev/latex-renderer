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
  new AppError("FORBIDDEN", "Personal font access denied", 403);

function fingerprint(authorization: string) {
  try {
    return sha256Hex(parseBearer(authorization));
  } catch {
    throw denied();
  }
}

// Offline, one instance per originating API. This index can only renew a
// live operation. Confirmation and admission still belong to the B11 caller.
export function createLocalFontLifetimes(settings: Settings) {
  const shutdown = new AbortController();
  const renewals = new Map<string, (request: Renewal) => void>();
  let lastWall = 0;
  let lastTick = 0;
  let elapsedWall = 0;

  function clock() {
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
  }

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
