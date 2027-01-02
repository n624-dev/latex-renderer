import type { DatabaseSync } from "node:sqlite";
import { sha256Hex } from "@latex-renderer/shared";
import {
  verifyCleartextSignature,
  verifyDetachedSignature,
} from "../../../deploy/scripts/verify-detached.mjs";
import { debianRelease, type DebianTarget } from "./font-debian-index.js";

export interface DebianTrust extends DebianTarget {
  publicKey: Uint8Array;
  keySha256: string;
  primaryFingerprint: string;
  signerFingerprint: string;
  trustExpiresAt: number;
  minimumReleaseDate: number;
}

interface File {
  path: string;
  bytes: Uint8Array;
}

export type ReleaseFiles =
  { release: File; signature: File } | { inRelease: File };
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

export function debianVerifier(policy: DebianTrust, db?: DatabaseSync) {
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
  const target = { suite, codename, architecture };
  if (
    db &&
    !db.prepare("SELECT file FROM pragma_database_list WHERE name='main'").get()
      ?.file
  )
    throw invalid();
  const base = "dists/" + codename + "/";
  const indexPath = "main/binary-" + architecture + "/Packages";

  function verify(
    files: ReleaseFiles,
    current?: { date: number; releaseSha256: string; checkedAt: number },
  ) {
    if (Date.now() >= trustExpiresAt) throw invalid();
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

    checkRelease(date, releaseSha256, false);
    return { date, releaseSha256, expiresAt, now, evidence };
  }

  // InRelease covers all architectures of this codename, even across key rotations.
  function checkRelease(date: number, digest: string, accepted = true) {
    if (!db) return;
    const row = db
      .prepare(
        "SELECT release_date,release_sha256 FROM main.font_debian_releases WHERE codename=?",
      )
      .get(codename);
    if (!row && !accepted) return;
    if (
      row &&
      typeof row.release_date === "number" &&
      ((!accepted && row.release_date < date) ||
        (row.release_date === date && row.release_sha256 === digest))
    )
      return;
    throw invalid();
  }

  function acceptRelease(date: number, digest: string) {
    if (!db) return;
    // Keep the floor independent of registration rollbacks. Another resolver
    // may have advanced it while we were checking Packages.
    if (db.isTransaction) throw invalid();
    db.prepare(
      `INSERT INTO main.font_debian_releases(codename,release_date,release_sha256)
       VALUES (?,?,?) ON CONFLICT(codename) DO UPDATE SET
       release_date=excluded.release_date,release_sha256=excluded.release_sha256
       WHERE excluded.release_date>font_debian_releases.release_date`,
    ).run(codename, date, digest);
    checkRelease(date, digest);
  }
  return { target, base, indexPath, verify, acceptRelease, checkRelease };
}
