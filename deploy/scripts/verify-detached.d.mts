interface VerificationInput {
  label: string;
  primaryFingerprint: string;
  publicKey: Uint8Array;
  data: Uint8Array;
}

interface SignatureProof {
  primaryFingerprint: string;
  signerFingerprint: string;
  hashAlgorithm: string;
  expiresAt: number;
  signedAt: string;
}

export function verifyDetachedSignature(
  input: VerificationInput & {
    signature: Uint8Array;
    rejectWarnings?: boolean;
  },
): SignatureProof;

export function verifyCleartextSignature(
  input: VerificationInput,
): SignatureProof & {
  plaintext: Buffer;
};
