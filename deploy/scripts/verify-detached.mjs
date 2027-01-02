import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

function status(
  label,
  home,
  program,
  args,
  input,
  { rejectWarnings, cleartext } = {},
) {
  // Keep authenticated bytes off the status channel. Bound gpgv output even
  // on failure, before any plaintext can be used or written to disk.
  const statusFd = cleartext ? 3 : 1;
  const result = spawnSync(
    program,
    ["--homedir", home, "--status-fd", String(statusFd), ...args],
    {
      input,
      cwd: home,
      env: { HOME: home, GNUPGHOME: home, LC_ALL: "C" },
      stdio: cleartext ? ["pipe", "pipe", "pipe", "pipe"] : "pipe",
      encoding: cleartext ? "buffer" : "utf8",
      timeout: 10_000,
      killSignal: "SIGKILL",
      maxBuffer: (cleartext ? 1024 ** 2 : 0) + 64 * 1024,
    },
  );
  if (
    result.error ||
    result.status !== 0 ||
    (cleartext &&
      (result.stdout.length > 1024 ** 2 ||
        result.output[statusFd].length > 65536 ||
        result.stderr.length > 65536))
  )
    throw new Error(`${label} signature verification failed`);
  const report = cleartext
    ? result.output[statusFd].toString("utf8")
    : result.stdout;
  const records = report.split("\n").map((line) => line.split(" "));
  if (
    (cleartext || rejectWarnings) &&
    records.some(
      ([marker, tag]) =>
        marker === "[GNUPG:]" &&
        [
          "BADSIG",
          "ERRSIG",
          "EXPSIG",
          "EXPKEYSIG",
          "REVKEYSIG",
          "SIGEXPIRED",
          "KEYEXPIRED",
          "KEYREVOKED",
          "NO_PUBKEY",
          "BADARMOR",
          "NODATA",
          "UNEXPECTED",
          "ERROR",
          "FAILURE",
        ].includes(tag),
    )
  )
    throw new Error(`${label} signature verification failed`);
  function one(tag) {
    const matches = records.filter(
      ([marker, name]) => marker === "[GNUPG:]" && name === tag,
    );
    if (matches.length !== 1)
      throw new Error(`Missing or ambiguous ${label} signature status`);
    return matches[0].slice(2);
  }
  return { one, plaintext: cleartext ? result.stdout : undefined };
}

// Callers bound and snapshot the inputs and supply an independent pin.
export function verifyDetachedSignature(input) {
  return verify(input, false);
}

export function verifyCleartextSignature(input) {
  return verify(input, true);
}

function verify(input, cleartext) {
  const {
    label,
    primaryFingerprint,
    publicKey,
    signature,
    data,
    rejectWarnings,
  } = input;
  const home = mkdtempSync(resolve(tmpdir(), "signature-verify-"));
  try {
    const keyring = join(home, "trusted.gpg");
    // Import into an empty keyring so GnuPG validates subkey bindings before
    // gpgv treats the keyring as trusted. Reject bundles even if the pin is first.
    const { one: imported } = status(
      label,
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
      throw new Error(`Unexpected ${label} public key`);

    if (!cleartext)
      writeFileSync(join(home, "data.sig"), signature, { mode: 0o600 });
    const { one: verified, plaintext } = status(
      label,
      home,
      "/usr/bin/gpgv",
      [
        "--keyring",
        keyring,
        ...(cleartext ? ["--output", "-"] : ["data.sig"]),
        "-",
      ],
      data,
      { cleartext, rejectWarnings },
    );
    // VALIDSIG gives the signing key first and its primary key last. GOODSIG
    // excludes expired/revoked statuses that can also accompany VALIDSIG.
    verified("NEWSIG");
    verified("GOODSIG");
    const valid = verified("VALIDSIG");
    if (
      valid.length !== 10 ||
      !/^[A-F0-9]{40}$/.test(valid[0]) ||
      valid[8] !== (cleartext ? "01" : "00") ||
      valid[9] !== primaryFingerprint
    )
      throw new Error(`Unexpected ${label} signer`);
    return {
      ...(cleartext && { plaintext }),
      primaryFingerprint,
      signerFingerprint: valid[0],
      hashAlgorithm: valid[7],
      expiresAt: Number(valid[3]) * 1000,
      signedAt: new Date(Number(valid[2]) * 1000).toISOString(),
    };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
