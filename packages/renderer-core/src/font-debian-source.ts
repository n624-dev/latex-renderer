import type { DatabaseSync } from "node:sqlite";
import {
  reviewedFontRecordSchema,
  type FontBlob,
  type FontSource,
  type ReviewedFontRecord,
} from "@latex-renderer/contracts/font-supply";
import { sha256Hex } from "@latex-renderer/shared";
import {
  debianVerifier,
  type DebianTrust,
  type ReleaseFiles,
} from "./font-debian-verifier.js";
import { localFontCatalogue } from "./font-catalogue.js";
import {
  checkDebianPackages,
  maxBufferedIndex,
  type DebianIndex,
  type DebianPackage,
} from "./font-debian-index.js";

// Trusted application configuration, never supplied by an archive or client.
// One immutable review set per target. All times are Unix milliseconds.
export interface DebianFontPolicy extends DebianTrust {
  database?: DatabaseSync;
  enabled?: boolean;
  reviews: readonly {
    packageName: string;
    architecture: DebianPackage["architecture"];
    record: ReviewedFontRecord;
  }[];
}

interface File {
  path: string;
  bytes: Uint8Array;
}

type IndexFile = DebianIndex & { path: string };

type Catalogue = ReturnType<typeof localFontCatalogue>;
type ActorView = ReturnType<Catalogue>;

const invalid = () => new Error("Debian font source unavailable");
function checkedFile(file: File, path: string, pin: FontBlob) {
  if (file.path !== path) throw invalid();
  if (!(file.bytes instanceof Uint8Array) || file.bytes.byteLength !== pin.size)
    throw invalid();
  const bytes = Buffer.from(file.bytes);
  if (bytes.length !== pin.size || sha256Hex(bytes) !== pin.sha256)
    throw invalid();
  return bytes;
}

function approvedRecords(policy: DebianFontPolicy) {
  if (!policy.reviews.length || policy.reviews.length > 64) throw invalid();
  const approved = new Map<string, DebianPackage>();
  const rows = new Map<string, ReviewedFontRecord>();
  const reviews = [];
  for (const { packageName, architecture, record } of policy.reviews) {
    const row = reviewedFontRecordSchema.parse(record);
    const { source, itemId, version, artifact } = row.entry.source;
    const fileVersion = version.replace(/^[0-9]+:/, "");
    const filename =
      packageName + "_" + fileVersion + "_" + architecture + ".deb";
    if (
      source !== "debian-main" ||
      rows.has(itemId) ||
      !/^[a-z0-9][a-z0-9+.-]{1,126}$/.test(packageName) ||
      !/^(?:[1-9][0-9]*:)?[0-9][a-zA-Z0-9.+~-]*$/.test(version) ||
      (architecture !== "all" && architecture !== policy.architecture) ||
      !/^(?:[a-z0-9]|lib[a-z0-9+.-])\/[a-z0-9][a-z0-9+.-]+\/[^/]+$/.test(
        row.path,
      ) ||
      !row.path.endsWith("/" + filename) ||
      !row.member?.startsWith("usr/share/fonts/") ||
      row.member.includes("\uFFFD")
    )
      throw invalid();
    const prior = approved.get(packageName);
    const path = "pool/main/" + row.path;
    if (
      prior &&
      (prior.filename !== path ||
        prior.version !== version ||
        prior.artifact.sha256 !== artifact.sha256 ||
        prior.artifact.size !== artifact.size)
    )
      throw invalid();
    approved.set(packageName, {
      architecture,
      version,
      filename: path,
      artifact,
    });
    rows.set(itemId, row);
    reviews.push({ packageName, architecture, record: row });
  }
  const catalogue = localFontCatalogue({
    records: Array.from(rows.values()),
    complete: true,
    enabledSources: ["debian-main"],
  });
  // Reuse B6's whole-snapshot checks and member collision rules.
  const check = catalogue(() => "acquire");
  for (const row of rows.values()) {
    if (!check.reviewed(row.entry.source)) throw invalid();
  }
  return {
    approved,
    rows,
    catalogue,
    reviewsSha256: sha256Hex(JSON.stringify(reviews)),
  };
}

function verifiedSource(policy: DebianFontPolicy) {
  if (policy.enabled !== true) throw invalid();
  const { trustExpiresAt, minimumReleaseDate } = policy;
  const { target, base, indexPath, verify, acceptRelease, checkRelease } =
    debianVerifier(policy, policy.database);
  const { approved, rows, catalogue, reviewsSha256 } = approvedRecords(policy);
  let current:
    | {
        date: number;
        releaseSha256: string;
        checkedAt: number;
        expiresAt: number;
        snapshotSha256: string;
      }
    | undefined;

  function refresh(files: ReleaseFiles & { packages: IndexFile }) {
    const packages = files.packages;
    if (
      Date.now() >= trustExpiresAt ||
      packages.path !== base + indexPath ||
      ("bytes" in packages &&
        ("chunks" in packages ||
          !packages.bytes.byteLength ||
          packages.bytes.byteLength > maxBufferedIndex))
    )
      throw invalid();
    const { date, releaseSha256, expiresAt, now, evidence } = verify(
      files,
      current,
    );
    const previous = current;
    checkDebianPackages(
      packages,
      evidence.index,
      target.architecture,
      approved,
    );
    const checkedAt = Date.now();
    if (current !== previous || checkedAt < now || checkedAt >= expiresAt)
      throw invalid();
    // Verification times differ across services. Bind the signed evidence,
    // trust policy and complete ordered catalogue identically on both sides.
    const snapshotSha256 = sha256Hex(
      JSON.stringify({
        target,
        date,
        releaseSha256,
        expiresAt,
        evidence,
        trustExpiresAt,
        minimumReleaseDate,
        reviewsSha256,
      }),
    );
    acceptRelease(date, releaseSha256);
    current = { date, releaseSha256, checkedAt, expiresAt, snapshotSha256 };
    return {
      ...target,
      date,
      releaseSha256,
      checkedAt,
      expiresAt,
      ...evidence,
    };
  }

  function forActor(authorize: Parameters<Catalogue>[0]) {
    const proof = current;
    function requireFresh() {
      const now = Date.now();
      if (
        !proof ||
        proof !== current ||
        now < proof.checkedAt ||
        now >= proof.expiresAt
      )
        throw invalid();
      checkRelease(proof.date, proof.releaseSha256);
    }
    const view = catalogue(authorize);
    function matches(name: string): ReturnType<ActorView["matches"]> {
      requireFresh();
      const page = view.matches(name);
      requireFresh();
      return page;
    }
    function reviewed(pin: FontSource): ReturnType<ActorView["reviewed"]> {
      requireFresh();
      const review = view.reviewed(pin);
      requireFresh();
      return review;
    }
    function binding(pin: FontSource) {
      requireFresh();
      const binding = view.repairBinding(pin);
      const member = rows.get(pin.itemId)?.member;
      requireFresh();
      if (!proof || !binding || !member) return;
      const { date, releaseSha256, expiresAt, snapshotSha256 } = proof;
      return {
        date,
        releaseSha256,
        expiresAt,
        snapshotSha256,
        reviewSha256: binding.review,
        memberSha256: binding.member,
        member,
      };
    }
    // Only the verified B5 input leaves this boundary. Do not expose B6's
    // network method or let the supplied file select a package or member.
    function acquire(pin: FontSource, file: File, signal: AbortSignal) {
      signal.throwIfAborted();
      const review = reviewed(pin);
      if (!review) throw invalid();
      const { entry, output } = review;
      const row = rows.get(entry.source.itemId);
      if (!row?.member) throw invalid();
      const bytes = checkedFile(
        file,
        "pool/main/" + row.path,
        entry.source.artifact,
      );
      if (!reviewed(entry.source)) throw invalid();
      signal.throwIfAborted();
      return { bytes, entry, member: row.member, output };
    }
    return { matches, reviewed, acquire, binding };
  }
  return { refresh, forActor };
}

// Keep the literal member out of the ordinary catalogue view. A serialized
// receipt or a lookalike source cannot stand in for local B8 verification.
const preparations = new WeakMap<
  object,
  ReturnType<typeof verifiedSource>["forActor"]
>();

export function debianFontSource(policy: DebianFontPolicy) {
  const verified = verifiedSource(policy);
  const source = {
    refresh: verified.refresh,
    forActor(authorize: Parameters<Catalogue>[0]) {
      const { matches, reviewed, acquire } = verified.forActor(authorize);
      return { matches, reviewed, acquire };
    },
  };
  preparations.set(source, verified.forActor);
  return source;
}

export function debianPreparationView(
  source: ReturnType<typeof debianFontSource>,
  authorize: Parameters<Catalogue>[0],
) {
  return preparations.get(source)?.(authorize);
}
