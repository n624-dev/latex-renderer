export interface ReleaseSigner {
  certificate: Buffer;
  key: Buffer;
  fingerprint: string;
}
export function configuredMcpbSigner(
  required: boolean,
  options?: { managed?: boolean },
): Promise<ReleaseSigner | null>;
export function signReleaseMcpb(
  rootStage: string,
  assembly: string,
  version: string,
  signer: ReleaseSigner,
): Promise<void>;
