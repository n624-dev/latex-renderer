import { randomBytes } from "node:crypto";
import {
  fontPreparationDigest,
  type prepareFonts,
} from "./font-preparation.js";

type Preview = Exclude<Awaited<ReturnType<typeof prepareFonts>>, string>;
type Actor = Preview["plan"]["actor"];
type Identity = {
  actor: Actor;
  credentialId: string;
  connectionId: string;
};
type Authenticate = () => Identity | undefined;
type Request = {
  authenticate: Authenticate;
  signal: AbortSignal;
};

function identifier(value: string) {
  return typeof value === "string" && value.trim().length > 0;
}

function authenticate(read: Authenticate) {
  try {
    const identity = read();
    if (!identity) return;
    const {
      actor: { userId, type, id },
      credentialId,
      connectionId,
    } = identity;
    if (
      [userId, id, credentialId, connectionId].every(identifier) &&
      (type === "service_account" || (type === "user" && userId === id))
    )
      return { actor: { userId, type, id }, credentialId, connectionId };
  } catch {
    return;
  }
}

function sameActor(a: Actor, b: Actor) {
  return a.userId === b.userId && a.type === b.type && a.id === b.id;
}

function matches(owner: Identity, read: Authenticate) {
  const current = authenticate(read);
  return (
    !!current &&
    sameActor(current.actor, owner.actor) &&
    current.credentialId === owner.credentialId &&
    current.connectionId === owner.connectionId
  );
}

interface Entry {
  owner: Identity;
  expiresAt: number;
  stop: AbortController;
  timer?: NodeJS.Timeout;
  // Only a waiting entry can be taken. Issuing and confirming retain a slot
  // until the underlying operation has settled, even after cancellation.
  waiting?: Pick<Preview, "confirm" | "digest"> & { binding?: string };
}

export function createFontPreparationReferences({
  capacity,
  now = Date.now,
}: {
  capacity: number;
  now?: () => number;
}) {
  if (!Number.isSafeInteger(capacity) || capacity <= 0)
    throw new RangeError("Invalid font preparation capacity");
  const entries = new Map<string, Entry>();
  let last = 0;
  let closed = false;

  function stop(key: string, entry: Entry) {
    clearTimeout(entry.timer);
    if (entry.waiting) entries.delete(key);
    entry.stop.abort();
  }

  function dispose() {
    closed = true;
    for (const [key, entry] of entries) stop(key, entry);
  }

  function clock() {
    if (closed) return;
    try {
      const value = now();
      if (Number.isSafeInteger(value) && value >= last) {
        last = value;
        return value;
      }
    } catch {
      // No reference survives a lost or regressing clock.
    }
    dispose();
  }

  function live(key: string, entry: Entry) {
    const time = clock();
    if (time === undefined || time >= entry.expiresAt) stop(key, entry);
    return !entry.stop.signal.aborted;
  }

  function arm(key: string, entry: Entry, remaining: number) {
    // Node clamps larger delays to one millisecond. Never extend the initial
    // elapsed-time budget if the wall clock stalls.
    const delay = Math.min(remaining, 0x7fffffff);
    entry.timer = setTimeout(() => {
      const time = clock();
      if (time === undefined || time >= entry.expiresAt || remaining === delay)
        stop(key, entry);
      else arm(key, entry, Math.min(remaining - delay, entry.expiresAt - time));
    }, delay);
    entry.timer.unref();
  }

  async function issue({
    preparationId,
    expiresAt,
    authenticate: read,
    signal,
    preview,
  }: Request & {
    preparationId: string;
    expiresAt: number;
    // Trusted confirmation-only adapter. It must exclude automatic policy
    // before planning and forward this operation signal to prepareFonts.
    preview: (
      id: string,
      signal: AbortSignal,
      owns: (actor: Actor) => boolean,
    ) => Promise<(Preview & { binding?: string }) | undefined>;
  }) {
    const cancelled = () => signal.aborted;
    if (
      !identifier(preparationId) ||
      !Number.isSafeInteger(expiresAt) ||
      cancelled()
    )
      return;
    const owner = authenticate(read);
    const time = clock();
    if (!owner || time === undefined || expiresAt <= time) return;
    for (const [key, entry] of entries)
      if (time >= entry.expiresAt) stop(key, entry);
    if (closed || entries.size >= capacity || cancelled()) return;
    const reference = randomBytes(32).toString("base64url");
    if (entries.has(reference)) return;
    const entry: Entry = { owner, expiresAt, stop: new AbortController() };
    entries.set(reference, entry);
    const abort = () => stop(reference, entry);
    signal.addEventListener("abort", abort, { once: true });
    try {
      arm(reference, entry, expiresAt - time);
      const result = await preview(preparationId, entry.stop.signal, (actor) =>
        sameActor(actor, owner.actor),
      );
      if (
        !result ||
        entry.stop.signal.aborted ||
        result.plan.policy !== "confirm" ||
        result.plan.preparationId !== preparationId ||
        !sameActor(result.plan.actor, owner.actor) ||
        fontPreparationDigest(result.plan) !== result.digest ||
        !matches(owner, read) ||
        !live(reference, entry)
      )
        return;
      const { digest, confirm, binding } = result;
      entry.waiting = {
        digest,
        confirm,
        ...(binding !== undefined && { binding }),
      };
      return { reference, digest, expiresAt };
    } catch {
      return;
    } finally {
      signal.removeEventListener("abort", abort);
      if (!entry.waiting) {
        entries.delete(reference);
        abort();
      }
    }
  }

  async function confirm(
    reference: string,
    accepted: string,
    { authenticate: read, signal }: Request,
    binding?: string,
  ): ReturnType<Preview["confirm"]> {
    const entry = entries.get(reference);
    if (!entry?.waiting) return "blocked";
    const pending = entry.waiting;
    // Consume before authentication or any other callback can reenter.
    delete entry.waiting;
    const abort = () => stop(reference, entry);
    signal.addEventListener("abort", abort, { once: true });
    try {
      if (signal.aborted) return "cancelled";
      if (
        !live(reference, entry) ||
        accepted !== pending.digest ||
        binding !== pending.binding ||
        !matches(entry.owner, read) ||
        !live(reference, entry)
      )
        return "blocked";
      const result = await pending.confirm(entry.owner.actor, accepted);
      return live(reference, entry) ? result : "cancelled";
    } catch {
      return "failed";
    } finally {
      signal.removeEventListener("abort", abort);
      entries.delete(reference);
      clearTimeout(entry.timer);
    }
  }

  function cancel(reference: string, read: Authenticate) {
    const entry = entries.get(reference);
    if (entry && matches(entry.owner, read)) stop(reference, entry);
  }

  function disconnect(connectionId: string) {
    for (const [key, entry] of entries)
      if (entry.owner.connectionId === connectionId) stop(key, entry);
  }

  return { issue, confirm, cancel, disconnect, dispose };
}
