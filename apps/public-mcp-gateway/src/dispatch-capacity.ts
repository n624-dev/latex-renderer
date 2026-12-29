import { recordCapacity, type CapacityLog } from "./request-context.js";

export class DispatchFailure extends Error {
  constructor(
    readonly code:
      | "LOCKDOWN"
      | "insufficient_scope"
      | "connection_revoked"
      | "connection_offline"
      | "operation_expired"
      | "outcome_unknown"
      | "agent_upgrade_required"
      | "attachment_unsupported"
      | "renderer_upgrade_required"
      | "reauthentication_required"
      | "renderer_unavailable"
      | "gateway_busy"
      | "invalid_reference"
      | "invalid_operation",
    readonly field?: string,
  ) {
    super(code);
  }
}

export function busy(reason: NonNullable<CapacityLog["capacityRefusal"]>) {
  recordCapacity({ capacityRefusal: reason });
  return new DispatchFailure("gateway_busy");
}

// Six bytes per escaped UTF-16 unit in both content and structuredContent.
// See the producer bounds and failure paths in docs/public-mcp-gateway.md.
const ordinaryMinimum = 160 * 1024;
const defaultTimeoutMs = 60_000;
export function ordinaryTool(name: string) {
  return (
    name === "check_renderer_availability" ||
    name === "get_authoring_guide" ||
    name === "list_authoring_profiles" ||
    name === "check_fonts" ||
    name === "read_render_log" ||
    name === "delete_render"
  );
}

function settings(env: NodeJS.ProcessEnv) {
  return function (
    key: string,
    fallback: number | undefined,
    min: number,
    max = Number.MAX_SAFE_INTEGER,
  ) {
    const name = "GATEWAY_" + key;
    const raw = env[name] ?? String(fallback);
    const value = Number(raw);
    if (
      !/^\d+$/.test(raw) ||
      !Number.isSafeInteger(value) ||
      value < min ||
      value > max
    )
      throw new Error(`${name} must be an integer in ${min}..${max}`);
    return value;
  };
}

export function gatewayCapacity(env: NodeJS.ProcessEnv) {
  const setting = settings(env);
  const maxResponseBytes = setting(
    "MAX_RESPONSE_BYTES",
    undefined,
    1,
    2_147_483_647,
  );
  const maxBodyBytes = setting("MAX_BODY_BYTES", undefined, 1);
  const timeoutMs = setting("TIMEOUT_MS", defaultTimeoutMs, 1, 2_147_483_647);
  return {
    maxResponseBytes,
    maxBodyBytes,
    timeoutMs,
    capacity: dispatchLimits(env, maxResponseBytes, timeoutMs, maxBodyBytes),
  };
}

export function dispatchLimits(
  env: NodeJS.ProcessEnv,
  maxResponseBytes = 24 * 1024 ** 2,
  timeoutMs = defaultTimeoutMs,
  maxBodyBytes = 8 * 1024 ** 2,
) {
  const setting = settings(env);
  const total = setting("MAX_OPERATIONS", 256, 0);
  const perProfile = setting(
    "MAX_OPERATIONS_PER_PROFILE",
    total ? Math.max(1, Math.min(32, total - 1)) : 32,
    0,
    total || undefined,
  );
  const queued = setting("MAX_QUEUED", 16, 1);
  const budget = setting(
    "LARGE_BUDGET_BYTES",
    Math.max(maxResponseBytes, 48 * 1024 ** 2),
    maxResponseBytes,
  );
  const large = Math.floor(budget / maxResponseBytes);
  const minimum = Math.min(ordinaryMinimum, maxResponseBytes);
  // Leave time for the SDK to deliver the reply.
  const deadline = Math.min(timeoutMs, 59_000);
  const maxWait = Math.floor(deadline / 2);
  return {
    total,
    perProfile,
    queued,
    queuedPerProfile: setting(
      "MAX_QUEUED_PER_PROFILE",
      Math.max(1, Math.min(4, queued - 1)),
      1,
      queued,
    ),
    waitMs: setting("QUEUE_WAIT_MS", Math.min(maxWait, 10_000), 0, maxWait),
    ordinaryBytes: setting(
      "ORDINARY_RESPONSE_BYTES",
      minimum,
      minimum,
      maxResponseBytes,
    ),
    large,
    largePerProfile: setting(
      "MAX_LARGE_PER_PROFILE",
      1,
      1,
      Math.min(large, total || Infinity, perProfile || Infinity),
    ),
    transfers: setting("MAX_TRANSFERS", 2, 1),
    cacheBytes: setting(
      "UPLOAD_CACHE_BYTES",
      Math.max(maxResponseBytes, 48 * 1024 ** 2),
      maxResponseBytes,
    ),
    cancellations: setting("MAX_CANCELLATIONS", 1, 1),
    smallBodyBytes: setting(
      "SMALL_BODY_BYTES",
      Math.min(maxBodyBytes, 8192),
      1,
      maxBodyBytes,
    ),
    bodyBudget: setting(
      "BODY_BUDGET_BYTES",
      Math.max(maxBodyBytes, 16 * 1024 ** 2),
      maxBodyBytes,
    ),
    timeoutMs: deadline,
  };
}
export type DispatchLimits = ReturnType<typeof dispatchLimits>;

type Mode = "ordinary" | "large" | "cancel";
interface Lease {
  release: () => void;
  promote: () => boolean;
}
interface Waiter {
  mode: Mode;
  admit(lease: Lease): void;
  expires: number;
  expire: () => void;
}

export class DispatchCapacity {
  readonly #active = new Set<{ profile: string; mode: Mode }>();
  readonly #waiting = new Map<string, Waiter[]>();
  #lastProfile?: string;
  #queued = 0;
  #cancelling = 0;

  constructor(readonly limits: DispatchLimits) {}

  #fits(profile: string, mode: Mode) {
    const { total, perProfile, large, largePerProfile } = this.limits;
    if (total && this.#active.size >= total) return false;
    if (!perProfile && mode === "ordinary") return true;
    let same = 0,
      heavy = 0,
      sameHeavy = 0;
    for (const slot of this.#active) {
      if (perProfile && slot.profile === profile && ++same >= perProfile)
        return false;
      if (mode === "large" && slot.mode === "large") {
        if (
          ++heavy >= large ||
          (slot.profile === profile && ++sameHeavy >= largePerProfile)
        )
          return false;
      }
    }
    return true;
  }

  #take(profile: string, mode: Mode): Lease {
    const slot = { profile, mode };
    this.#active.add(slot);
    this.#lastProfile = profile;
    return {
      release: () => {
        if (this.#active.delete(slot)) this.#drain();
      },
      // A complete agent frame cannot wait. Replace this call's own count.
      promote: () => {
        if (!this.#active.delete(slot)) return false;
        const fits = this.#fits(profile, "large");
        if (fits) slot.mode = "large";
        this.#active.add(slot);
        return fits;
      },
    };
  }

  // Rotate profiles after service. Skip ineligible work even within a
  // profile so an occupied large slot cannot block an ordinary read.
  #drain() {
    for (;;) {
      const profiles = [...this.#waiting.keys()];
      if (profiles.length > 1 && profiles[0] === this.#lastProfile)
        profiles.push(...profiles.splice(0, 1));
      const admitted = profiles.some((profile) => {
        const line = this.#waiting.get(profile);
        if (!line) return false;
        for (const waiter of line) {
          if (performance.now() >= waiter.expires) {
            waiter.expire();
            return true;
          }
          if (!this.#fits(profile, waiter.mode)) continue;
          waiter.admit(this.#take(profile, waiter.mode));
          this.#waiting.delete(profile);
          if (line.length) this.#waiting.set(profile, line);
          return true;
        }
        return false;
      });
      if (!admitted) return;
    }
  }

  acquire(
    profile: string,
    mode: Mode,
    signal: AbortSignal,
    deadline: number,
    advisory = false,
  ): Lease | Promise<Lease> {
    signal.throwIfAborted();
    if (mode === "cancel") {
      if (this.#cancelling >= this.limits.cancellations) throw busy("cancel");
      this.#cancelling++;
      let released = false;
      return {
        release: () => {
          if (!released) this.#cancelling--;
          released = true;
        },
        promote: () => true,
      };
    }
    if (this.#fits(profile, mode)) return this.#take(profile, mode);
    if (advisory) throw new DispatchFailure("gateway_busy");
    const { waitMs, queued, queuedPerProfile } = this.limits;
    if (!waitMs) throw busy("full");
    const line = this.#waiting.get(profile) ?? [];
    if (this.#queued >= queued) throw busy("queue");
    if (line.length >= queuedPerProfile) throw busy("profile");
    const now = performance.now();
    const wait = Math.min(waitMs, Math.floor((deadline - now) / 2));
    if (wait <= 0) throw busy("timeout");
    recordCapacity({ capacityWait: "queued" });
    return new Promise<Lease>((resolve, reject) => {
      const remove = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        line.splice(line.indexOf(waiter), 1);
        this.#queued--;
        if (!line.length) this.#waiting.delete(profile);
      };
      const abort = () => {
        remove();
        reject(new DispatchFailure("operation_expired"));
      };
      const waiter: Waiter = {
        mode,
        expires: now + wait,
        admit(lease) {
          remove();
          resolve(lease);
        },
        expire() {
          remove();
          reject(new DispatchFailure("gateway_busy"));
        },
      };
      const timer = setTimeout(waiter.expire, wait);
      signal.addEventListener("abort", abort, { once: true });
      line.push(waiter);
      this.#waiting.set(profile, line);
      this.#queued++;
    }).catch((error: unknown) => {
      // Resume in the waiter's own request context, including on a late timer.
      if (error instanceof DispatchFailure && error.code === "gateway_busy")
        throw busy("timeout");
      throw error;
    });
  }
}

// Charge actual bytes as the SDK reads them, including chunked requests.
// Keep small calls (in particular cancellation) available under body pressure.
export class RequestBodies {
  #used = 0;
  constructor(private readonly limits: DispatchLimits) {}

  async run(
    request: Request,
    handle: (input: Request) => Promise<Response>,
    hold?: (release: () => void) => void,
  ) {
    if (!request.body) return handle(request);
    const bodyState = { refused: false };
    let bytes = 0,
      charged = 0;
    const body = request.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform: (chunk, controller) => {
          bytes += chunk.byteLength;
          if (bytes > this.limits.smallBodyBytes) {
            const additional = bytes - charged;
            if (this.#used + additional > this.limits.bodyBudget) {
              bodyState.refused = true;
              controller.error(new Error("gateway_busy"));
              return;
            }
            this.#used += additional;
            charged = bytes;
          }
          controller.enqueue(chunk);
        },
      }),
      { signal: request.signal },
    );
    try {
      const response = await handle(
        new Request(request, { body, duplex: "half" } as RequestInit & {
          duplex: "half";
        }),
      );
      if (!bodyState.refused) return response;
    } catch (error) {
      if (!bodyState.refused) throw error;
    } finally {
      if (charged && hold)
        hold(() => {
          this.#used -= charged;
        });
      else this.#used -= charged;
    }
    recordCapacity({ capacityRefusal: "body" });
    return new Response(null, { status: 503 });
  }
}
