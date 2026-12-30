import type { FontPackAttestation } from "@latex-renderer/contracts/font-supply";
import { sha256Hex } from "@latex-renderer/shared";
import { releaseAttestationArgs } from "../../../deploy/scripts/release-attestation.mjs";

export type FontPackReleasePin = FontPackAttestation & { sourceCommit: string };

// Only a trusted offline adapter may produce these authenticated claims. It
// must verify the bundle with application roots and reject ambiguous proofs.
// There is deliberately no default implementation or trust input on the pack.
export type VerifyFontProvenance = (
  manifest: Uint8Array,
  provenance: Uint8Array,
) => Promise<{
  repository: string;
  signerWorkflow: string;
  sourceRef: string;
  sourceDigest: string;
  runnerEnvironment: string;
  predicateType: string;
  subject: { name: string; digest: { sha256: string } }[];
}>;

// The bootstrap verifier is frozen. Reuse its repository, predicate, source
// and runner policy, substituting only the proposed font workflow and tag.
function expectedClaims(pin: FontPackReleasePin) {
  const { id, version } = pin.subject;
  const args = releaseAttestationArgs({
    artifact: "/manifest.json",
    bundle: "/PROVENANCE.jsonl",
    tag: `v${version}`,
    commit: pin.sourceCommit,
  });
  function option(flag: string) {
    const index = args.indexOf(flag);
    const value = args[index + 1];
    if (index < 0 || !value) throw new Error("Missing attestation policy");
    return value;
  }
  if (!args.includes("--deny-self-hosted-runners"))
    throw new Error("Missing runner policy");
  const repository = option("--repo");
  return {
    repository,
    signerWorkflow: `${repository}/.github/workflows/font-pack-release.yml`,
    sourceRef: `refs/tags/font-pack/${id}/v${version}`,
    sourceDigest: option("--source-digest"),
    predicateType: option("--predicate-type"),
  };
}

// Archive validation checks framing and byte identity only.
export function checkDetachedProof(
  { subject, bundle }: FontPackReleasePin,
  manifest: Uint8Array,
  provenance: Uint8Array,
) {
  if (
    !(provenance instanceof Uint8Array) ||
    provenance.byteLength !== bundle.size ||
    bundle.size > 1024 ** 2 ||
    sha256Hex(manifest) !== subject.manifestSha256
  )
    throw new Error("Invalid font pack subject or proof size");

  const bytes = Buffer.from(provenance);
  if (sha256Hex(bytes) !== bundle.sha256)
    throw new Error("Font pack proof digest mismatch");
  // Check single-record framing here. Only the adapter interprets Sigstore.
  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  const line = text.endsWith("\n") ? text.slice(0, -1) : text;
  if (!line.startsWith("{") || !line.endsWith("}") || /[\r\n]/.test(line))
    throw new Error("Expected one detached font pack proof");
  const record: unknown = JSON.parse(line);
  if (!record || typeof record !== "object" || !Object.keys(record).length)
    throw new Error("Empty font pack proof");

  return bytes;
}

export async function verifyFontPackProvenance(
  pin: FontPackReleasePin,
  manifest: Uint8Array,
  provenance: Uint8Array,
  verify: VerifyFontProvenance,
): Promise<FontPackAttestation> {
  const { subject, bundle } = pin;
  const expected = expectedClaims(pin);
  const bytes = checkDetachedProof(pin, manifest, provenance);
  const claims = await verify(manifest, bytes);
  const signed = claims.subject[0];
  if (
    claims.repository !== expected.repository ||
    claims.signerWorkflow !== expected.signerWorkflow ||
    claims.sourceRef !== expected.sourceRef ||
    claims.sourceDigest !== expected.sourceDigest ||
    claims.runnerEnvironment !== "github-hosted" ||
    claims.predicateType !== expected.predicateType ||
    !Array.isArray(claims.subject) ||
    claims.subject.length !== 1 ||
    signed?.name !== "manifest.json" ||
    Object.keys(signed.digest).length !== 1 ||
    signed.digest.sha256 !== subject.manifestSha256 ||
    sha256Hex(manifest) !== subject.manifestSha256 ||
    sha256Hex(bytes) !== bundle.sha256
  )
    throw new Error("Font pack provenance does not match release pins");
  return { subject, bundle };
}
