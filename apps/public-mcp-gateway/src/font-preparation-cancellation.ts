// The per-call deadline is shared with the live relay. Evidence below is test-only.
import { isDeepStrictEqual } from "node:util";
import type {
  ConnectionAuthorization,
  TransportEndpoint,
} from "./connections.js";

const maxLifetimeMs = 30_000;

interface Issue {
  issuedAt: number;
  // Earliest pre-existing limit in Gateway time, captured before forwarding.
  expiresAt: number;
}

function timestamp(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function fontRegistrationDeadline({ issuedAt, expiresAt }: Issue) {
  if (!timestamp(issuedAt) || !timestamp(expiresAt) || expiresAt <= issuedAt)
    throw new RangeError("Invalid font registration window");
  return Object.freeze({
    issuedAt,
    deadline: Math.min(expiresAt, issuedAt + maxLifetimeMs),
  });
}

type RegistrationWindow = ReturnType<typeof fontRegistrationDeadline>;

interface ClockSample {
  apiEpoch: string;
  wallMs: number;
  // Same origin for this API lifetime, including time spent suspended.
  continuousMs: number;
  // Trusted bound on the difference from the issuing clock, or no evidence.
  maxSkewMs: number | null;
}

// One instance per original API call. Test before acquisition, inspection
// and inside the final transaction. A pass applies only to this instant.
export function observeFontRegistrationDeadline(
  { issuedAt, deadline }: RegistrationWindow,
  originalEpoch: string,
) {
  let closed =
    !originalEpoch.trim() ||
    !timestamp(issuedAt) ||
    !timestamp(deadline) ||
    deadline <= issuedAt ||
    deadline - issuedAt > maxLifetimeMs;
  let lastWall = 0;
  let lastContinuous: number | undefined;
  let upper = 0;

  return (sample: ClockSample | undefined): boolean => {
    if (closed) return false;
    closed = true;
    if (!sample || sample.apiEpoch !== originalEpoch) return false;
    const { wallMs, continuousMs, maxSkewMs } = sample;
    if (
      maxSkewMs === null ||
      !timestamp(maxSkewMs) ||
      !timestamp(wallMs) ||
      !timestamp(continuousMs) ||
      wallMs < lastWall ||
      (lastContinuous !== undefined && continuousMs < lastContinuous)
    )
      return false;

    // Charge transit on the first observation. Never regain budget when the
    // skew estimate shrinks or the wall clock advances less than elapsed time.
    const latest = wallMs + maxSkewMs;
    if (!Number.isSafeInteger(latest) || latest < issuedAt) return false;
    upper =
      lastContinuous === undefined
        ? latest
        : Math.max(latest, upper + (continuousMs - lastContinuous));
    if (upper >= deadline) return false;
    lastWall = wallMs;
    lastContinuous = continuousMs;
    closed = false;
    return true;
  };
}

type Destination = Pick<
  ConnectionAuthorization,
  "id" | "instanceId" | "profileId" | "transportId" | "localGrantId"
>;

// Trusted internal correlation, captured at the actual start. Never send
// the Gateway authorization or treat tool arguments as these observations.
interface RegistrationOperation extends Destination, RegistrationWindow {
  kind: TransportEndpoint["kind"];
  connectionId: string;
  operationId: string;
}

export interface FontRegistrationStart extends RegistrationOperation {
  planDigest: string;
  apiEpoch: string;
}

// Gateway only knows the opaque receipt bound to the original dispatch.
export interface FontRelayStart extends RegistrationOperation {
  originalRpcId: string;
  reference: string;
  receiptExpiresAt: number;
}

type Start = FontRegistrationStart | FontRelayStart;
export interface FontRegistrationResult {
  start: Start;
  outcome:
    | "cancelled-before-commit"
    | "committed"
    | "grant-revoked"
    | "unreachable"
    | "unknown";
}

export interface FontCancellationEvidence {
  // False if any request may be missing, e.g. after loss of process state.
  complete: boolean;
  // One snapshot per outstanding operation. A confirmed start replaces
  // its forwarded entry. Exclude previous, already settled operations.
  attempts: readonly (
    | { phase: "forwarded"; destination: Destination }
    | { phase: "started"; destination: Start }
  )[];
  results: readonly FontRegistrationResult[];
}

type FontCancellation = {
  state: "unchanged" | "cancelling" | "cancelled" | "registered";
  pending: "unreachable" | "outcome-unknown" | null;
  adviseOwnerDeletion: boolean;
};

// Project only the font-specific part of an already committed disconnect.
// New calls are refused by the existing Gateway store independently of this.
export function fontCancellationAfterDisconnect(
  connection: ConnectionAuthorization,
  { complete, attempts, results }: FontCancellationEvidence,
): FontCancellation {
  if (connection.revokedAt === null)
    throw new Error("Gateway disconnect required");

  let started = false;
  let unresolvedStart = false;
  let unknown = !complete;
  let unreachable = false;
  let registered = false;
  for (const attempt of attempts) {
    const target = attempt.destination;
    // Switching routes retains the authorization. Results must still match
    // the original transport, grant and operation, even after a switch.
    if (
      target.id !== connection.id ||
      target.instanceId !== connection.instanceId ||
      target.profileId !== connection.profileId
    )
      continue;
    if (attempt.phase === "forwarded") {
      unknown = true;
      continue;
    }
    started = true;
    const outcomes = new Set(
      results
        .filter(({ start }) => isDeepStrictEqual(start, target))
        .map(({ outcome }) => outcome),
    );
    const committed = outcomes.has("committed");
    const cancelled = outcomes.has("cancelled-before-commit");
    registered ||= committed;
    // Neither a missing decision nor two contradictory ones can settle it.
    if (committed === cancelled) {
      unresolvedStart = true;
      if (!committed && outcomes.has("unreachable")) unreachable = true;
      else unknown = true;
    }
  }
  const pending = unreachable
    ? "unreachable"
    : unknown
      ? "outcome-unknown"
      : null;
  return {
    state: unresolvedStart
      ? "cancelling"
      : !started || pending
        ? "unchanged"
        : registered
          ? "registered"
          : "cancelled",
    pending,
    adviseOwnerDeletion: registered,
  };
}
