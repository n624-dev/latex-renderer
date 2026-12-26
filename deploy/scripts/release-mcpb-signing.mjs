import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readHostFile, readUpdaterSettings } from "./updater-host-settings.mjs";

const certificateSetting = "MCPB_SIGNING_CERT_FILE";
const keySetting = "MCPB_SIGNING_KEY_FILE";
const header = Buffer.from("MCPB_SIG_V1");
const footer = Buffer.from("MCPB_SIG_END");
const maximumBundle = 16 * 1024 * 1024;

export async function configuredMcpbSigner(required, { managed = false } = {}) {
  try {
    const settings = await readUpdaterSettings(
      [certificateSetting, keySetting],
      managed,
    );
    const certificatePath = settings[certificateSetting];
    const keyPath = settings[keySetting];
    if (!required && certificatePath === undefined && keyPath === undefined)
      return null;
    const [certificate, key] = await Promise.all([
      readHostFile(certificatePath),
      readHostFile(keyPath, true),
    ]);
    const fingerprint = new X509Certificate(certificate).fingerprint256;
    return { certificate, key, fingerprint };
  } catch (cause) {
    throw new Error(
      "Configured MCPB signer is unavailable. Set MCPB_SIGNING_CERT_FILE and MCPB_SIGNING_KEY_FILE in /etc/latex-renderer/update-manager.env to sealed root-owned files and use mode 0600 for the key.",
      { cause },
    );
  }
}

export async function signReleaseMcpb(rootStage, assembly, version, signer) {
  const archive = `latex-renderer-local-${version}.mcpb`;
  const client = join(assembly, "client-dist");
  const publicDist = join(assembly, "apps/public-web/dist/downloads/mcpb");
  const bundle = join(client, archive);
  const temporary = await mkdtemp(join(rootStage, "mcpb-signing-"));
  try {
    const original = await readFile(bundle);
    const end = original.length - footer.length;
    const start = original.lastIndexOf(header, end - header.length - 4);
    const contentEnd = start + header.length + 4;
    if (
      original.length > maximumBundle ||
      start < 1 ||
      contentEnd >= end ||
      !original.subarray(end).equals(footer) ||
      original.readUInt32LE(contentEnd - 4) !== end - contentEnd
    )
      throw new Error("Invalid built MCPB signature block");
    const certificate = join(temporary, "certificate.pem");
    const key = join(temporary, "key.pem");
    const zip = join(temporary, "bundle.zip");
    const der = join(temporary, "signature.der");
    const verifiedCertificate = join(temporary, "verified-signer.pem");
    for (const [path, bytes] of [
      [certificate, signer.certificate],
      [key, signer.key],
      [zip, original.subarray(0, start)],
    ])
      await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
    const openssl = (args) =>
      execFileSync("/usr/bin/openssl", args, {
        cwd: temporary,
        env: { PATH: "/usr/bin:/bin" },
        stdio: ["ignore", "ignore", "pipe"],
        timeout: 30_000,
      });
    openssl([
      "cms",
      "-sign",
      "-binary",
      "-md",
      "sha256",
      "-nosmimecap",
      "-in",
      zip,
      "-signer",
      certificate,
      "-inkey",
      key,
      "-passin",
      "pass:",
      "-outform",
      "DER",
      "-out",
      der,
    ]);
    openssl([
      "cms",
      "-verify",
      "-binary",
      "-inform",
      "DER",
      "-in",
      der,
      "-content",
      zip,
      "-noverify",
      "-nointern",
      "-certfile",
      certificate,
      "-signer",
      verifiedCertificate,
    ]);
    if (
      new X509Certificate(await readFile(verifiedCertificate))
        .fingerprint256 !== signer.fingerprint
    )
      throw new Error(
        "The built MCPB signer differs from the configured certificate",
      );
    const signature = await readFile(der);
    const length = Buffer.alloc(4);
    length.writeUInt32LE(signature.length);
    const signed = Buffer.concat([
      original.subarray(0, start),
      header,
      length,
      signature,
      footer,
    ]);
    if (signed.length > maximumBundle || signature.length > 1024 * 1024)
      throw new Error("Signed MCPB exceeds its size limit");
    const metadata = Buffer.from(
      `${JSON.stringify(
        {
          version,
          archive,
          sha256: createHash("sha256").update(signed).digest("hex"),
          size: signed.length,
          signature: "pkcs7",
        },
        null,
        2,
      )}\n`,
    );
    const mirrors = [
      join(publicDist, archive),
      join(publicDist, "latest.mcpb"),
    ];
    for (const mirror of mirrors)
      if (!(await readFile(mirror)).equals(original))
        throw new Error("Built MCPB mirror differs from the client bundle");
    for (const path of [bundle, ...mirrors]) await writeFile(path, signed);
    for (const path of [
      join(client, "mcpb.json"),
      join(publicDist, "mcpb.json"),
    ])
      await writeFile(path, metadata);
  } catch (cause) {
    throw new Error(
      "Configured MCPB signer could not sign and verify the release bundle",
      { cause },
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
