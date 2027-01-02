export function hostnameCandidate(
  environment: string,
  publicOrigin: string,
): import("../../packages/server-setup-core/src/index.mjs").ServerSetupReview;

export function encodePublicAddressReturn(
  machineId: string,
  generation: string,
  before: string,
  after: string,
): string;

export function decodePublicAddressReturn(
  contents: string,
  machineId: string,
  environment: string,
): Readonly<{
  format: 1;
  generation: string;
  previousOrigin: string;
  bindingSha256: string;
}>;

export function planPublicAddressReturn(
  contents: string,
  machineId: string,
  environment: string,
  expectedReviewSha256?: string,
): Readonly<{
  readyForApply: false;
  currentOrigin: string;
  patch: Readonly<{ publicOrigin: string }>;
  recordSha256: string;
  reviewSha256: string;
}>;
