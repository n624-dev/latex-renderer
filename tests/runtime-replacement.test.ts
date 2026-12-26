import { describe, expect, it } from "vitest";
import {
  decideReplacement,
  type Advisory,
  type BaseIdentity,
} from "../deploy/scripts/security-advisories.mjs";

const digest = (digit: string) => `sha256:${digit.repeat(64)}`;
const now = Date.parse("2026-12-04T00:00:00Z");
const publishedAt = "2026-12-03T00:00:00.000Z";
const expiresAt = "2026-12-05T00:00:00.000Z";
const affectedDate = {
  snapshotRange: { from: "2026-11-01", through: "2026-11-30" },
};
const a = "CVE-2026-10001",
  b = "CVE-2026-10002";
const source = {
  imageId: digest("1"),
  digest: digest("2"),
  nativeDigests: [digest("1"), digest("3")],
  snapshotDate: "2026-11-30",
} satisfies BaseIdentity;
const candidate = {
  imageId: digest("4"),
  digest: digest("5"),
  nativeDigests: [digest("6"), digest("4")],
  snapshotDate: "2026-12-02",
} satisfies BaseIdentity;
const legacy = { legacy: true, snapshotDate: source.snapshotDate };
const partial = { ...source, nativeDigests: [digest("1")] };
const fixA = {
  id: "LR-FIX-A",
  cves: [a],
  publishedAt,
  expiresAt,
  fixedDigest: digest("7"),
  affected: { snapshotRange: { from: "2026-10-01", through: "2026-10-31" } },
};
const fixB = {
  id: "LR-FIX-B",
  cves: [b],
  publishedAt,
  expiresAt,
  fixedDigest: candidate.digest,
  affected: affectedDate,
};
const successorA = {
  ...fixA,
  id: "LR-SUCCESSOR-A",
  fixedDigest: candidate.digest,
};
const notice = {
  id: "LR-NOTICE",
  cves: [b],
  affected: affectedDate,
  publishedAt,
  expiresAt,
};
const digestFix = { ...fixB, affected: { digests: [digest("8")] } };
const platformDigests = {
  [digest("7")]: [digest("9"), digest("3")],
  [digest("8")]: [digest("1")],
  [digest("b")]: [digest("c")],
};
type Mode = NonNullable<Parameters<typeof decideReplacement>[3]>;
type Case = {
  label: string;
  source: BaseIdentity;
  target?: BaseIdentity;
  entries: Advisory[];
  mode?: Mode;
  stale?: boolean;
  allowed: boolean;
  coverage: string[];
  unresolved?: string[];
  reason?: string;
};

describe("decideReplacement", () => {
  it.each<Case>([
    {
      label: "a verified unaffected ordinary successor",
      source,
      entries: [],
      allowed: true,
      coverage: [],
    },
    {
      label:
        "an incomplete native pair can hide a fix outside the affected range",
      source: partial,
      entries: [fixA],
      allowed: false,
      coverage: [a],
      unresolved: [fixA.id],
    },
    {
      label: "a recompressed signed manifest shares the verified active config",
      source,
      entries: [fixA],
      allowed: false,
      coverage: [a],
      reason: "lacks signed evidence",
    },
    {
      label: "a candidate covers both historical and newly applicable CVEs",
      source,
      entries: [fixA, successorA, fixB],
      allowed: true,
      coverage: [a, b],
    },
    {
      label:
        "an exact fixed index digest still needs its verified native config",
      source,
      target: {
        ...candidate,
        nativeDigests: [candidate.nativeDigests[0] ?? ""],
      },
      entries: [fixB],
      allowed: false,
      coverage: [b],
      unresolved: [fixB.id],
      reason: "its native manifest and config could not be verified",
    },
    {
      label: "a prepared first-install Base cannot lose a stored CVE",
      source: { ...source, securityUpdate: { cves: [a] } },
      entries: [fixB],
      mode: { requireCheckpoint: true },
      allowed: false,
      coverage: [a, b],
    },
    {
      label: "a pinned Base cannot lose a stored CVE during substitution",
      source: { ...source, securityUpdate: { cves: [a] } },
      entries: [fixB],
      mode: { preview: true },
      allowed: false,
      coverage: [a, b],
    },
    {
      label:
        "a legacy reconciliation cannot use a separate fix for an affected-only scope",
      source: legacy,
      entries: [notice, digestFix],
      mode: { reconcileLegacy: true },
      allowed: false,
      coverage: [b],
      unresolved: [digestFix.id],
      reason: "no verified fixed Base",
    },
    {
      label:
        "a legacy reconciliation with full signed remediation can leave the unresolved source",
      source: legacy,
      entries: [digestFix],
      mode: { reconcileLegacy: true },
      allowed: true,
      coverage: [b],
      unresolved: [digestFix.id],
    },
    {
      label: "either of two independently signed fixes qualifies",
      source: legacy,
      target: { ...candidate, digest: digest("a") },
      entries: [
        digestFix,
        { ...digestFix, id: "LR-SECOND-FIX", fixedDigest: digest("a") },
      ],
      mode: { reconcileLegacy: true },
      allowed: true,
      coverage: [b],
      unresolved: [digestFix.id, "LR-SECOND-FIX"],
    },
    {
      label:
        "an unrelated digest advisory can be ruled out with the retained pinned identity",
      source,
      entries: [
        fixB,
        { ...notice, id: "LR-UNRELATED", affected: { digests: [digest("b")] } },
      ],
      mode: { preview: true },
      allowed: true,
      coverage: [b],
    },
    {
      label: "a revoked checkpoint cannot authorize a successor",
      source,
      entries: [fixB],
      stale: true,
      mode: { requireCheckpoint: true },
      allowed: false,
      coverage: [b],
      reason: "No current verified signed advisory checkpoint",
    },
    {
      label: "expiry preserves the warning and ends authorization",
      source,
      entries: [{ ...fixB, expiresAt: publishedAt }],
      allowed: false,
      coverage: [b],
    },
    {
      label: "an official supersession can remediate an affected-only scope",
      source,
      entries: [notice, { ...fixB, supersedes: [notice.id] }],
      allowed: true,
      coverage: [b],
    },
    {
      label:
        "an unchanged immutable Base retains its stored CVE after an offer expires",
      source: { ...source, securityUpdate: { cves: [a] } },
      target: source,
      entries: [],
      mode: { rebuildActiveBase: true },
      allowed: true,
      coverage: [a],
    },
    {
      label:
        "first publication requires a fresh fix even when the preparation and target share a Base",
      source: candidate,
      target: candidate,
      entries: [{ ...fixB, expiresAt: publishedAt }],
      mode: { requireCheckpoint: true },
      allowed: false,
      coverage: [b],
      reason: "signed advisory has expired",
    },
    {
      label:
        "first publication of a signed fix requires its Runtime build proof",
      source,
      entries: [fixB],
      mode: { requireCheckpoint: true, candidateCanProveFix: false },
      allowed: false,
      coverage: [b],
      reason: "no verified build provenance",
    },
    {
      label:
        "a same-Base owner override still returns unresolved applicability",
      source: partial,
      target: partial,
      entries: [fixA],
      mode: { override: true },
      allowed: true,
      coverage: [a],
      unresolved: [fixA.id],
      reason: "Cannot evaluate signed advisories",
    },
    {
      label:
        "a legacy rollback needs trusted build provenance for signed coverage",
      source,
      entries: [fixB],
      mode: { candidateCanProveFix: false },
      allowed: false,
      coverage: [b],
      reason: "no verified build provenance",
    },
  ])(
    "$label",
    ({
      source,
      target = candidate,
      entries,
      mode,
      stale,
      allowed,
      coverage,
      unresolved = [],
      reason,
    }) => {
      const decision = decideReplacement(
        source,
        target,
        {
          catalog: {
            version: 2,
            sourceCommit: "a".repeat(40),
            publishedAt,
            advisories: entries,
            platformDigests,
          },
          admittedAdvisoryIds: entries.map((entry) => entry.id),
          confirmedUntil: stale ? now : Date.parse(expiresAt),
        },
        mode,
        now,
      );
      expect(decision.allowed).toBe(allowed);
      expect(decision.requiredCoverage).toEqual(coverage);
      expect(decision.unresolved.map((entry) => entry.id)).toEqual(unresolved);
      if (reason) expect(decision.reason).toContain(reason);
    },
  );
});
