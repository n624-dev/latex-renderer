import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { verifyDetachedSignature } from "../scripts/verify-detached.mjs";
import { TextDecoder } from "node:util";
import {
  isTexPackageName,
  isTexRevision,
  texPlatform,
} from "./base-tex-inventory.mjs";

export const texLiveLimits = Object.freeze({
  publicKey: 1024 ** 2,
  signature: 64 * 1024,
  checksum: 1024,
  database: 64 * 1024 ** 2,
});

export function texLiveKeyUrl() {
  return "https://keys.openpgp.org/vks/v1/by-fingerprint/" + primaryPin();
}

function bounded(bytes, limit) {
  if (
    !(bytes instanceof Uint8Array) ||
    !bytes.byteLength ||
    bytes.byteLength > limit
  )
    throw new Error("Invalid TeX Live input size");
  // Hash, verify and parse the same private copy, even for shared buffers.
  return Buffer.from(bytes);
}

function primaryPin() {
  const dockerfile = readFileSync(
    resolve(import.meta.dirname, "../../renderer/Dockerfile.base"),
    "utf8",
  );
  const pins = dockerfile
    .split("\n")
    .filter((line) => line.startsWith("ARG TEXLIVE_SIGNING_FINGERPRINT="));
  const pin = pins[0]?.match(
    /^ARG TEXLIVE_SIGNING_FINGERPRINT=([A-F0-9]{40})$/,
  )?.[1];
  if (pins.length !== 1 || !pin)
    throw new Error("Invalid TeX Live signing pin");
  return pin;
}

function revisions(database, expectedRelease) {
  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(database);
  const names = new Set();
  const packages = [];
  let release;
  // Bound allocations for both many tiny packages and a missing separator.
  const stanzas = text.split(/\n\n+/, 50001);
  if (stanzas.length > 50000 || /(?![\t\n])\p{Cc}/u.test(text))
    throw new Error("Malformed TeX Live database");
  for (const stanza of stanzas) {
    if (!stanza) continue;
    const lines = stanza.split("\n", 100001);
    const name = lines[0].match(/^name (\S+)$/)?.[1];
    if (lines.length > 100000 || !isTexPackageName(name) || names.has(name))
      throw new Error("Invalid or duplicate TeX Live package");
    names.add(name);
    const metadata = name.startsWith("00texlive.");
    let revision;
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (!line || line.startsWith(" ")) continue;
      if (
        (!/^[a-z][a-z0-9_-]* /i.test(line) && line !== "longdesc") ||
        line.startsWith("name ")
      )
        throw new Error("Malformed TeX Live field");
      if (line.startsWith("revision ")) {
        const value = line.slice(9);
        if (
          revision !== undefined ||
          !(isTexRevision(value) || (metadata && value === "0"))
        )
          throw new Error("Invalid TeX Live revision");
        revision = value;
      }
      if (/^depend\s+release\//.test(line)) {
        if (
          name !== "00texlive.config" ||
          release !== undefined ||
          line !== "depend release/" + expectedRelease
        )
          throw new Error("Unexpected TeX Live release");
        release = expectedRelease;
      }
    }
    if (!metadata) {
      if (!revision) throw new Error("Missing TeX Live revision");
      packages.push({ name, revision });
    }
  }
  if (!release || !packages.length)
    throw new Error("Incomplete TeX Live database");
  return { release, packages };
}

export function verifyTexUpstream({ architecture, ...input }) {
  if (!texPlatform(architecture))
    throw new Error("Invalid TeX Live verification target");
  return { architecture, ...verifyTexDatabase(input).metadata };
}

export function verifyTexDatabase({
  expectedRelease,
  publicKey,
  signature,
  checksum,
  database,
}) {
  if (
    !Number.isInteger(expectedRelease) ||
    expectedRelease < 2000 ||
    expectedRelease > 2099
  )
    throw new Error("Invalid TeX Live verification target");
  publicKey = bounded(publicKey, texLiveLimits.publicKey);
  signature = bounded(signature, texLiveLimits.signature);
  checksum = bounded(checksum, texLiveLimits.checksum);
  database = bounded(database, texLiveLimits.database);

  const { signedAt, primaryFingerprint, signerFingerprint } =
    verifyDetachedSignature({
      label: "TeX Live",
      primaryFingerprint: primaryPin(),
      publicKey,
      signature,
      data: checksum,
    });
  const digest = checksum
    .toString("latin1")
    .match(/^([a-fA-F0-9]{128}) [ *]texlive\.tlpdb(?:\r?\n)?$/)?.[1];
  const databaseSha512 = createHash("sha512").update(database).digest("hex");
  if (digest?.toLowerCase() !== databaseSha512)
    throw new Error("Invalid TeX Live database checksum");
  return {
    signedAt,
    metadata: {
      primaryFingerprint,
      signerFingerprint,
      databaseSha512,
      ...revisions(database, expectedRelease),
    },
  };
}
