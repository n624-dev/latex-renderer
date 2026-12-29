import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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

function status(home, program, args, input) {
  const result = spawnSync(
    program,
    ["--homedir", home, "--status-fd", "1", ...args],
    {
      input,
      cwd: home,
      env: { HOME: home, GNUPGHOME: home, LC_ALL: "C" },
      encoding: "utf8",
      timeout: 10_000,
      killSignal: "SIGKILL",
      maxBuffer: 64 * 1024,
    },
  );
  if (result.error || result.status !== 0)
    throw new Error("TeX Live signature verification failed");
  const records = result.stdout.split("\n").map((line) => line.split(" "));
  return function one(tag) {
    const matches = records.filter(
      ([marker, name]) => marker === "[GNUPG:]" && name === tag,
    );
    if (matches.length !== 1)
      throw new Error("Missing or ambiguous TeX Live signature status");
    return matches[0].slice(2);
  };
}

function verifySignature(publicKey, signature, checksum) {
  const primaryFingerprint = primaryPin();
  const home = mkdtempSync(resolve(tmpdir(), "tex-verify-"));
  try {
    const keyring = join(home, "texlive.gpg");
    // Import into an empty keyring so GnuPG validates subkey bindings before
    // gpgv treats the keyring as trusted. Reject bundles even if the pin is first.
    const imported = status(
      home,
      "/usr/bin/gpg",
      [
        "--no-options",
        "--batch",
        "--no-tty",
        "--no-autostart",
        "--disable-dirmngr",
        "--no-auto-key-retrieve",
        "--no-default-keyring",
        "--keyring",
        keyring,
        "--import",
      ],
      publicKey,
    );
    // IMPORT_RES fields 1 and 10 count processed keys and secret keys read.
    const summary = imported("IMPORT_RES");
    if (
      summary[0] !== "1" ||
      summary[9] !== "0" ||
      imported("IMPORT_OK")[1] !== primaryFingerprint
    )
      throw new Error("Unexpected TeX Live public key");

    writeFileSync(join(home, "checksum.sig"), signature, { mode: 0o600 });
    const verified = status(
      home,
      "/usr/bin/gpgv",
      ["--keyring", keyring, "checksum.sig", "-"],
      checksum,
    );
    // VALIDSIG gives the signing key first and its primary key last. GOODSIG
    // excludes expired/revoked statuses that can also accompany VALIDSIG.
    verified("NEWSIG");
    verified("GOODSIG");
    const valid = verified("VALIDSIG");
    if (
      valid.length !== 10 ||
      !/^[A-F0-9]{40}$/.test(valid[0]) ||
      valid[8] !== "00" ||
      valid[9] !== primaryFingerprint
    )
      throw new Error("Unexpected TeX Live signer");
    return {
      primaryFingerprint,
      signerFingerprint: valid[0],
      signedAt: new Date(Number(valid[2]) * 1000).toISOString(),
    };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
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

  const { signedAt, ...signer } = verifySignature(
    publicKey,
    signature,
    checksum,
  );
  const digest = checksum
    .toString("latin1")
    .match(/^([a-fA-F0-9]{128}) [ *]texlive\.tlpdb(?:\r?\n)?$/)?.[1];
  const databaseSha512 = createHash("sha512").update(database).digest("hex");
  if (digest?.toLowerCase() !== databaseSha512)
    throw new Error("Invalid TeX Live database checksum");
  return {
    signedAt,
    metadata: {
      ...signer,
      databaseSha512,
      ...revisions(database, expectedRelease),
    },
  };
}
