import { attachmentTimeoutMs } from "@latex-renderer/shared/attachment-download";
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

export const defaultThreshold = 160 * 1024;
const defaultTimeoutMs = 60_000;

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
  const transfers = setting("MAX_TRANSFERS", 2, 1);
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
  const threshold = Math.min(defaultThreshold, maxResponseBytes);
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
      threshold,
      1,
      maxResponseBytes,
    ),
    budget,
    profileBudget: setting(
      "LARGE_BUDGET_BYTES_PER_PROFILE",
      Math.max(maxResponseBytes, Math.floor(budget / 2)),
      maxResponseBytes,
      budget,
    ),
    deliveryMs: setting(
      "REPLY_DELIVERY_MS",
      defaultTimeoutMs,
      1,
      2_147_483_647,
    ),
    transfers,
    attachmentTransfers: setting(
      "MAX_ATTACHMENT_TRANSFERS",
      env.GATEWAY_MAX_TRANSFERS === undefined ? 8 : transfers,
      1,
    ),
    attachmentTimeoutMs: setting(
      "ATTACHMENT_TIMEOUT_MS",
      attachmentTimeoutMs,
      1,
      600_000,
    ),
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

function isContinuation(mode: DispatchMode | "stream") {
  return typeof mode === "object" && mode.buffered;
}

interface Reader {
  buffered: number;
  bound: number;
  readonly continuation: boolean;
  grant(): void;
}

export class ResponseBudget {
  readonly #total = { committed: 0, parked: 0, streams: 0 };
  readonly #profiles = new Map<
    string,
    { committed: number; parked: number; streams: number }
  >();
  readonly #listeners = new Set<() => void>();
  readonly #waiting = new Map<string, Reader[]>();
  #last?: string;

  constructor(
    private readonly limits: DispatchLimits,
    private readonly wake: () => void,
  ) {}

  get used() {
    return this.#total.committed + this.#total.parked + this.#total.streams;
  }

  canContinue(profile: string) {
    return !this.#total.committed && !!this.#profiles.get(profile)?.streams;
  }

  full(profile?: string, continuation = false) {
    if (continuation && profile !== undefined && this.canContinue(profile))
      return false;
    return (
      this.used >= this.limits.budget ||
      (profile !== undefined && this.profileFull(profile))
    );
  }

  profileFull(profile: string) {
    const own = this.#profiles.get(profile);
    if (!own) return false;
    return (
      own.committed + own.parked + own.streams >= this.limits.profileBudget
    );
  }

  subscribe(refresh: () => void) {
    this.#listeners.add(refresh);
    refresh();
    return () => this.#listeners.delete(refresh);
  }

  #change(
    profile: string,
    kind: "committed" | "parked" | "streams",
    delta: number,
  ) {
    if (!delta) return;
    const own = this.#profiles.get(profile) ?? {
      committed: 0,
      parked: 0,
      streams: 0,
    };
    this.#total[kind] += delta;
    own[kind] += delta;
    if (own.committed || own.parked || own.streams)
      this.#profiles.set(profile, own);
    else this.#profiles.delete(profile);
  }

  #notify() {
    for (const refresh of this.#listeners) refresh();
  }

  // Each owner replaces its own byte count. A late callback cannot revive it.
  stream(profile: string) {
    let held = 0;
    let closed = false;
    const resize = (bytes: number) => {
      if (closed) return;
      const delta = bytes - held;
      held = bytes;
      this.#change(profile, "streams", delta);
      // An in-flight transfer check can become a continuation on first input.
      if (delta < 0 || (delta > 0 && delta === bytes && this.#waiting.size))
        this.#drain();
      else if (delta > 0) this.#notify();
    };
    return {
      resize,
      get buffered() {
        return held > 0;
      },
      release: () => {
        resize(0);
        closed = true;
      },
    };
  }

  // Each dispatch owns one account. Stream pulls report incremental wire
  // lengths. Other HTTPS calls wait once, then settle at the final length.
  open(profile: string, mode: DispatchMode | "stream" = "work") {
    let held = 0;
    let closed = false;
    let cancel: (() => void) | undefined;
    let buffers: TransferBuffer[] | undefined;
    const chunk = mode === "stream" ? this.stream(profile) : undefined;
    const threshold = this.limits.ordinaryBytes;
    const complete = (bytes: number) => {
      if (closed) return;
      if (chunk) return chunk.resize(bytes);
      const next = bytes > threshold ? bytes : 0;
      const delta = next - held;
      held = next;
      this.#change(profile, "committed", delta);
      if (delta > 0) this.#notify();
      if (delta < 0) this.#drain();
    };
    return {
      complete,
      profile,
      get continuation() {
        return isContinuation(mode);
      },
      streamBuffer: () => {
        const buffer = this.stream(profile);
        (buffers ??= []).push(buffer);
        return buffer;
      },
      get buffering() {
        return buffers?.some((buffer) => buffer.buffered);
      },
      get charged() {
        return held > 0;
      },
      read: (
        received: number | "cached",
        bound: number,
        signal: AbortSignal,
      ) => {
        // A cached receipt has a known size but no new bytes in memory until
        // the reader is admitted and decodes its own copy.
        const buffered = received === "cached" ? 0 : received;
        if (chunk) return chunk.resize(buffered);
        const size = received === "cached" ? bound : received;
        if (closed || size <= threshold || held) return;
        signal.throwIfAborted();
        // The separate cancellation limit covers up to one full reply
        // per slot, even when the operation being cancelled holds the budget.
        if (mode === "cancel") return complete(bound);
        if (!this.#waiting.size && this.#fits(profile, bound, 0)) {
          this.#last = profile;
          complete(bound);
          return;
        }
        return new Promise<void>((resolve, reject) => {
          const line = this.#waiting.get(profile) ?? [];
          const remove = () => {
            signal.removeEventListener("abort", abort);
            cancel = undefined;
            this.#change(profile, "parked", -buffered);
            line.splice(line.indexOf(reader), 1);
            if (!line.length) this.#waiting.delete(profile);
          };
          const abort = () => {
            remove();
            reject(new DispatchFailure("operation_expired"));
            this.#drain();
          };
          const reader: Reader = {
            buffered,
            bound,
            get continuation() {
              return isContinuation(mode);
            },
            grant: () => {
              remove();
              complete(bound);
              resolve();
            },
          };
          cancel = abort;
          signal.addEventListener("abort", abort, { once: true });
          this.#change(profile, "parked", buffered);
          line.push(reader);
          this.#waiting.set(profile, line);
          this.#drain();
          if (!held) recordCapacity({ capacityWait: "queued" });
        });
      },
      release: () => {
        if (closed) return;
        closed = true;
        cancel?.();
        chunk?.release();
        this.#change(profile, "committed", -held);
        held = 0;
        this.#drain();
      },
    };
  }

  #fits(profile: string, bound: number, buffered: number) {
    const own = this.#profiles.get(profile);
    const used = own ? own.committed + own.parked + own.streams : 0;
    return (
      this.used - buffered + bound <= this.limits.budget &&
      used - buffered + bound <= this.limits.profileBudget
    );
  }

  #drain() {
    while (this.#waiting.size) {
      const profiles = [...this.#waiting.keys()];
      if (profiles.length > 1 && profiles[0] === this.#last)
        profiles.push(...profiles.splice(0, 1));
      // Try every fitting reader before breaking a cycle. A cached copy
      // holds no prefix, so it can neither break a cycle nor block a later read.
      const grant = (eligible: (profile: string, reader: Reader) => boolean) =>
        profiles.some((profile) => {
          const line = this.#waiting.get(profile);
          const reader = line?.find((candidate) =>
            eligible(profile, candidate),
          );
          if (!line || !reader) return false;
          this.#last = profile;
          reader.grant();
          this.#waiting.delete(profile);
          if (line.length) this.#waiting.set(profile, line);
          return true;
        });
      // With no committed reply to drain, let one prefix finish at budget == R,
      // or let an active transfer advance to release its buffers.
      if (grant((id, reader) => this.#fits(id, reader.bound, reader.buffered)))
        continue;
      if (this.#total.committed) break;
      const advanced = grant((id, reader) => {
        if (!reader.buffered) return false;
        if (this.#total.streams)
          return reader.continuation && this.canContinue(id);
        return this.#total.parked > reader.buffered;
      });
      if (!advanced) break;
    }
    this.#notify();
    this.wake();
  }
}
export type ReplyAccount = ReturnType<ResponseBudget["open"]>;

export type TransferBuffer = { readonly buffered: boolean };
export type DispatchMode = "work" | "cancel" | TransferBuffer;
interface Lease {
  release: () => void;
}
interface Waiter {
  mode: DispatchMode;
  admit(lease: Lease): void;
  expires: number;
  expire: () => void;
}

export class DispatchCapacity {
  readonly #active = new Set<{ profile: string }>();
  readonly #waiting = new Map<string, Waiter[]>();
  #lastProfile?: string;
  #queued = 0;
  #cancelling = 0;

  readonly replies: ResponseBudget;
  constructor(readonly limits: DispatchLimits) {
    this.replies = new ResponseBudget(limits, () => this.#drain());
  }

  #fits(profile: string, mode: DispatchMode) {
    const { total, perProfile } = this.limits;
    if (
      (total && this.#active.size >= total) ||
      this.replies.full(profile, isContinuation(mode))
    )
      return false;
    if (!perProfile) return true;
    let same = 0;
    for (const slot of this.#active)
      if (slot.profile === profile && ++same >= perProfile) return false;
    return true;
  }

  #take(profile: string): Lease {
    const slot = { profile };
    this.#active.add(slot);
    this.#lastProfile = profile;
    return {
      release: () => {
        if (this.#active.delete(slot)) this.#drain();
      },
    };
  }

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
          waiter.admit(this.#take(profile));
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
    mode: DispatchMode,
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
      };
    }
    if (this.#fits(profile, mode)) return this.#take(profile);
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
