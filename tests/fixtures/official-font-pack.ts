import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { sha256Hex } from "@latex-renderer/shared";
import {
  officialFontPackManifestSchema,
  type OfficialFontPackManifest,
} from "../../packages/contracts/src/font-supply.js";
import type {
  FontPackReleasePin,
  VerifyFontProvenance,
} from "../../packages/renderer-core/src/font-pack-provenance.js";
import { assembleOfficialFontPack } from "../../packages/renderer-core/src/official-font-pack.js";

export const created = "2026-12-01T00:00:00Z";
const sourceCommit = "b".repeat(40);
export const runtime = "sha256:" + "a".repeat(64);
export const pack = { id: "latin", version: "1.0.0" };
const repository = "n624-dev/latex-renderer";
export const describeBlob = (bytes: Uint8Array) => ({
  sha256: sha256Hex(bytes),
  size: bytes.byteLength,
});
export const original = Buffer.from("opaque original");
const text = Buffer.from("© Example licence");
const notice = Buffer.from("notice");
const evidence = Buffer.from("review record");
export const file: OfficialFontPackManifest["files"][number] = {
  filename: "A.ttf",
  version: "2",
  original: describeBlob(original),
  faces: [
    {
      index: 0,
      family: "A",
      style: "Regular",
      postScriptName: "A",
      weight: 400,
    },
  ],
  source: {
    source: "debian-main",
    itemId: "a",
    version: "2-1",
    artifact: describeBlob(Buffer.from("upstream package, excluded")),
  },
  license: {
    licenseName: "Example",
    licenseText: describeBlob(text),
    copyright: "© Example",
    reservedNames: ["A"],
    documents: [{ role: "notice", name: "NOTICE", blob: describeBlob(notice) }],
    basis: "review",
    evidence: describeBlob(evidence),
    rights: {
      server: "allow",
      thirdPartyRender: "unknown",
      privateUse: "allow",
      sharedUse: "deny",
      distributeOriginal: "deny",
      redistributeInPack: "allow",
      unpack: "deny",
      convert: "deny",
      modify: "deny",
      embedPdf: "allow",
      subsetPdf: "allow",
      deliverSvg: "deny",
      backup: "allow",
      restore: "allow",
    },
  },
};
export const reviewed = {
  pack,
  runtimeDigests: [runtime],
  dependencies: [],
  sourceCommit,
  tools: [{ name: "builder", version: "2" }],
  files: [file],
};
export const inputs = new Map<string, Uint8Array>(
  [original, text, evidence, notice].map((bytes) => [sha256Hex(bytes), bytes]),
);
export const assembled = assembleOfficialFontPack(reviewed, created, inputs);
export const decoded = officialFontPackManifestSchema.parse(
  JSON.parse(Buffer.from(assembled.manifest).toString()),
);
export const contents = new Map(inputs).set(
  sha256Hex(assembled.inventory),
  assembled.inventory,
);

// Deterministic Ed25519 fixtures only. This tiny envelope exercises the
// injected verification boundary without issuing a GitHub attestation.
export function fixtureKey(fill: number) {
  return createPrivateKey({
    format: "der",
    type: "pkcs8",
    key: Buffer.concat([
      Buffer.from("302e020100300506032b657004220420", "hex"),
      Buffer.alloc(32, fill),
    ]),
  });
}
const trusted = createPublicKey(fixtureKey(1));
type Claims = Awaited<ReturnType<VerifyFontProvenance>>;
export function signed(claims: Claims, key = fixtureKey(1)) {
  const signature = sign(
    null,
    Buffer.from(JSON.stringify(claims)),
    key,
  ).toString("base64");
  return Buffer.from(JSON.stringify({ claims, signature }) + "\n");
}
export const verifyFixture: VerifyFontProvenance = (_manifest, bytes) =>
  verifyFixtureProof(bytes, trusted);
export function verifyFixtureProof(
  bytes: Uint8Array,
  key: ReturnType<typeof createPublicKey>,
) {
  const line = Buffer.from(bytes).toString();
  const proof = JSON.parse(line) as { claims: Claims; signature: string };
  const { claims, signature } = proof;
  if (
    JSON.stringify({ claims, signature }) + "\n" !== line ||
    !verify(
      null,
      Buffer.from(JSON.stringify(claims)),
      key,
      Buffer.from(signature, "base64"),
    )
  )
    throw new Error("Invalid fixture signature");
  return Promise.resolve(claims);
}
export function release(
  manifest: Uint8Array = assembled.manifest,
  changes: Partial<Claims> = {},
  identity = pack,
) {
  const subject = { ...identity, manifestSha256: sha256Hex(manifest) };
  const claims: Claims = {
    repository,
    signerWorkflow: repository + "/.github/workflows/font-pack-release.yml",
    sourceRef: `refs/tags/font-pack/${identity.id}/v${identity.version}`,
    sourceDigest: sourceCommit,
    runnerEnvironment: "github-hosted",
    predicateType: "https://slsa.dev/provenance/v1",
    subject: [
      { name: "manifest.json", digest: { sha256: subject.manifestSha256 } },
    ],
    ...changes,
  };
  const provenance = signed(claims);
  const pin: FontPackReleasePin = {
    subject,
    sourceCommit,
    bundle: describeBlob(provenance),
  };
  return { pin, claims, detached: { manifest, provenance } };
}
export const good = release();
