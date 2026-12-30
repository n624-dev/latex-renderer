import {
  reviewedFontRecordSchema,
  type FontBlob,
  type FontSource,
  type ReviewedFontRecord,
} from "@latex-renderer/contracts/font-supply";
import { sha256Hex } from "@latex-renderer/shared";
import {
  verifyCleartextSignature,
  verifyDetachedSignature,
} from "../../../deploy/scripts/verify-detached.mjs";
import { localFontCatalogue } from "./font-catalogue.js";
import {
  checkDebianPackages,
  debianRelease,
  maxBufferedIndex,
  type DebianIndex,
  type DebianPackage,
  type DebianTarget,
} from "./font-debian-index.js";

// Trusted application configuration, never supplied by an archive or client.
// One immutable review set per target. All times are Unix milliseconds.
export interface DebianFontPolicy extends DebianTarget {
  enabled?: boolean;
  publicKey: Uint8Array;
  keySha256: string;
  primaryFingerprint: string;
  signerFingerprint: string;
  trustExpiresAt: number;
  minimumReleaseDate: number;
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

type ReleaseFiles = { release: File; signature: File } | { inRelease: File };
type IndexFile = DebianIndex & { path: string };

type Catalogue = ReturnType<typeof localFontCatalogue>;
type ActorView = ReturnType<Catalogue>;

const invalid = () => new Error("Debian font source unavailable");
const week = 7 * 24 * 60 * 60 * 1000;
const hashAlgorithms = new Map([
  ["8", "SHA256"],
  ["9", "SHA384"],
  ["10", "SHA512"],
]);

function snapshot(bytes: Uint8Array, limit: number) {
  if (
    !(bytes instanceof Uint8Array) ||
    !bytes.byteLength ||
    bytes.byteLength > limit
  )
    throw invalid();
  return Buffer.from(bytes);
}

function checkedFile(file: File, path: string, pin: FontBlob) {
  if (file.path !== path) throw invalid();
  const bytes = snapshot(file.bytes, pin.size);
  if (bytes.length !== pin.size || sha256Hex(bytes) !== pin.sha256)
    throw invalid();
  return bytes;
}

// A second armor block or ignored trailing material cannot supply evidence.
// Only GnuPG interprets the signature packet and authenticates the payload.
function singleSignature(bytes: Uint8Array) {
  const signature = snapshot(bytes, 64 * 1024);
  const lines = signature.toString("latin1").split("\n", 2049);
  if (
    lines.length > 2048 ||
    lines.shift() !== "-----BEGIN PGP SIGNATURE-----" ||
    lines.shift() !== "" ||
    lines.pop() !== "" ||
    lines.pop() !== "-----END PGP SIGNATURE-----"
  )
    throw invalid();
  if (/^=[a-zA-Z0-9+/]{4}$/.test(lines.at(-1) ?? "")) lines.pop();
  if (
    !lines.length ||
    lines.some((line) => !/^[a-zA-Z0-9+/=]{1,76}$/.test(line)) ||
    !/^[a-zA-Z0-9+/]+={0,2}$/.test(lines.join(""))
  )
    throw invalid();
  return signature;
}

function authenticate(
  files: ReleaseFiles,
  base: string,
  trust: {
    primaryFingerprint: string;
    publicKey: Buffer;
  },
) {
  const key = { label: "Debian", ...trust };
  if ("inRelease" in files) {
    if (
      "release" in files ||
      "signature" in files ||
      files.inRelease.path !== base + "InRelease"
    )
      throw invalid();
    const signature = snapshot(files.inRelease.bytes, 1024 ** 2 + 65536 + 64);
    const header =
      /^-----BEGIN PGP SIGNED MESSAGE-----\nHash: (SHA256|SHA384|SHA512)\n\n/.exec(
        signature.toString("latin1", 0, 64),
      );
    const end = signature.indexOf("\n-----BEGIN PGP SIGNATURE-----\n") + 1;
    if (!header || end <= header[0].length) throw invalid();
    singleSignature(signature.subarray(end));
    // Cleartext signing can ignore trailing whitespace and undo dash
    // escaping. Neither is needed for Release. Require one literal LF body.
    const body = signature.subarray(header[0].length, end);
    if (
      body.length > 1024 ** 2 ||
      /\r|[ \t]\n|^-|\n-/.test(body.toString("latin1"))
    )
      throw invalid();
    const proof = verifyCleartextSignature({ ...key, data: signature });
    if (
      !body.equals(proof.plaintext) ||
      header[1] !== hashAlgorithms.get(proof.hashAlgorithm)
    )
      throw invalid();
    return { proof, signature, data: proof.plaintext };
  }
  if (
    files.release.path !== base + "Release" ||
    files.signature.path !== base + "Release.gpg"
  )
    throw invalid();
  const data = snapshot(files.release.bytes, 1024 ** 2);
  const signature = singleSignature(files.signature.bytes);
  const proof = verifyDetachedSignature({
    ...key,
    signature,
    data,
    rejectWarnings: true,
  });
  return { proof, signature, data };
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
      !/^fonts-[a-z0-9][a-z0-9+.-]{0,120}$/.test(packageName) ||
      !/^(?:[1-9][0-9]*:)?[0-9][a-zA-Z0-9.+~-]*$/.test(version) ||
      (architecture !== "all" && architecture !== policy.architecture) ||
      !/^f\/fonts-[a-z0-9][a-z0-9+.-]*\/[^/]+$/.test(row.path) ||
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
  // Reuse B6's whole-snapshot checks, member collision rules and rights gate.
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
  const {
    suite,
    codename,
    architecture,
    primaryFingerprint,
    signerFingerprint,
    keySha256,
    trustExpiresAt,
    minimumReleaseDate,
  } = policy;
  if (
    policy.enabled !== true ||
    !/^[a-z][a-z0-9-]{0,31}$/.test(suite) ||
    !/^[a-z][a-z0-9-]{0,31}$/.test(codename) ||
    !["amd64", "arm64"].includes(architecture) ||
    !/^[A-F0-9]{40}$/.test(primaryFingerprint) ||
    !/^[A-F0-9]{40}$/.test(signerFingerprint) ||
    !Number.isSafeInteger(trustExpiresAt) ||
    trustExpiresAt <= Date.now() ||
    !Number.isSafeInteger(minimumReleaseDate) ||
    minimumReleaseDate <= 0 ||
    minimumReleaseDate > Date.now()
  )
    throw invalid();
  const publicKey = snapshot(policy.publicKey, 1024 ** 2);
  if (sha256Hex(publicKey) !== keySha256) throw invalid();
  const { approved, rows, catalogue, reviewsSha256 } = approvedRecords(policy);
  const target = { suite, codename, architecture };
  const base = "dists/" + codename + "/";
  const indexPath = "main/binary-" + architecture + "/Packages";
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
    const { proof, signature, data } = authenticate(files, base, {
      primaryFingerprint,
      publicKey,
    });
    const signedAt = Date.parse(proof.signedAt);
    if (
      proof.primaryFingerprint !== primaryFingerprint ||
      proof.signerFingerprint !== signerFingerprint ||
      !hashAlgorithms.has(proof.hashAlgorithm) ||
      !Number.isSafeInteger(signedAt) ||
      !Number.isSafeInteger(proof.expiresAt)
    )
      throw invalid();
    const { date, validUntil, index } = debianRelease(data, target, indexPath);
    const releaseSha256 = sha256Hex(data);
    const expiresAt = Math.min(
      trustExpiresAt,
      validUntil,
      date + week,
      proof.expiresAt || Infinity,
    );
    const now = Date.now();
    if (
      date < minimumReleaseDate ||
      date > signedAt ||
      signedAt > now ||
      now >= expiresAt ||
      (current &&
        (now < current.checkedAt ||
          date < current.date ||
          (date === current.date && releaseSha256 !== current.releaseSha256)))
    )
      throw invalid();
    const previous = current;
    checkDebianPackages(packages, index, architecture, approved);
    const checkedAt = Date.now();
    if (current !== previous || checkedAt < now || checkedAt >= expiresAt)
      throw invalid();
    const evidence = {
      validUntil,
      signedAt,
      primaryFingerprint,
      signerFingerprint,
      keySha256,
      signatureSha256: sha256Hex(signature),
      indexPath,
      index,
    };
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
