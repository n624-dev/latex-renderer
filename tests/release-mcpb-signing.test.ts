import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { signReleaseMcpb } from "../deploy/scripts/release-mcpb-signing.mjs";

it("uses the signing settings from installed service configuration", async () => {
  const source = await readFile(
    "deploy/scripts/updater-host-settings.mjs",
    "utf8",
  );
  const readSettings = source
    .slice(source.indexOf("export async function readUpdaterSettings("))
    .replace("export ", "");
  const certificateSetting = "MCPB_SIGNING_CERT_FILE";
  const keySetting = "MCPB_SIGNING_KEY_FILE";
  const file = "/etc/latex-renderer/publisher.env";
  const properties: Record<string, unknown> = {
    Environment: [`${certificateSetting}=/host/old-cert.pem`],
    EnvironmentFiles: [[file, false]],
    UnsetEnvironment: [],
  };
  const resolve = runInNewContext(`${readSettings}; readUpdaterSettings`, {
    process: { env: {} },
    parseEnv,
    execFileSync: (command: string, args: string[]) => {
      expect(command).toBe("/usr/bin/busctl");
      const property = args.at(-1) ?? "";
      expect(properties).toHaveProperty(property);
      return JSON.stringify({ data: properties[property] });
    },
    readHostFile: (path: string) => {
      expect(path).toBe(file);
      return Buffer.from(
        `${certificateSetting}=/host/publisher.pem\n${keySetting}=/host/publisher.key\n`,
      );
    },
  }) as (names: string[], managed: boolean) => Promise<Record<string, unknown>>;
  await expect(
    resolve([certificateSetting, keySetting], true),
  ).resolves.toEqual({
    [certificateSetting]: "/host/publisher.pem",
    [keySetting]: "/host/publisher.key",
  });
});

it("publishes the configured MCPB signer and updates both distribution copies", async () => {
  const root = await mkdtemp(join(tmpdir(), "release-mcpb-"));
  try {
    const version = "9.1.0";
    const filename = `latex-renderer-local-${version}.mcpb`;
    const assembly = join(root, "assembly");
    const client = join(assembly, "client-dist");
    const mirror = join(assembly, "apps/public-web/dist/downloads/mcpb");
    for (const path of [client, mirror]) await mkdir(path, { recursive: true });
    const header = Buffer.from("MCPB_SIG_V1");
    const footer = Buffer.from("MCPB_SIG_END");
    const zip = Buffer.from("fixture client archive");
    const placeholderSignature = Buffer.from("fixture signature");
    const length = Buffer.alloc(4);
    length.writeUInt32LE(placeholderSignature.length);
    const original = Buffer.concat([
      zip,
      header,
      length,
      placeholderSignature,
      footer,
    ]);
    for (const path of [
      join(client, filename),
      join(mirror, filename),
      join(mirror, "latest.mcpb"),
    ])
      await writeFile(path, original);
    const certificatePath = join(root, "cert.pem");
    const keyPath = join(root, "key.pem");
    execFileSync(
      "/usr/bin/openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-subj",
        "/CN=Fixture Publisher",
        "-keyout",
        keyPath,
        "-out",
        certificatePath,
      ],
      { stdio: "ignore" },
    );
    const certificate = await readFile(certificatePath);
    const key = await readFile(keyPath);
    const fingerprint = new X509Certificate(certificate).fingerprint256;
    await expect(
      signReleaseMcpb(root, assembly, version, {
        certificate,
        key: Buffer.from("unavailable"),
        fingerprint,
      }),
    ).rejects.toThrow("Configured MCPB signer could not sign and verify");
    expect(await readFile(join(client, filename))).toEqual(original);
    await signReleaseMcpb(root, assembly, version, {
      certificate,
      key,
      fingerprint,
    });
    const signed = await readFile(join(client, filename));
    expect(signed.subarray(0, zip.length)).toEqual(zip);
    expect(signed).not.toEqual(original);
    expect(await readFile(join(mirror, filename))).toEqual(signed);
    expect(await readFile(join(mirror, "latest.mcpb"))).toEqual(signed);
    const digest = createHash("sha256").update(signed).digest("hex");
    const metadata = await readFile(join(client, "mcpb.json"), "utf8");
    expect(JSON.parse(metadata)).toMatchObject({
      version,
      archive: filename,
      sha256: digest,
    });
    expect(await readFile(join(mirror, "mcpb.json"), "utf8")).toBe(metadata);
    expect(await readdir(root)).not.toContain(
      expect.stringMatching(/^mcpb-signing-/),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
