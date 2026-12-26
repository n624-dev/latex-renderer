import type { ServerIngressReview } from "../../packages/server-setup-core/src/index.mjs";
import type { NetworkInterfaceInfo } from "node:os";
export function readSecureIngressFile(
  path: string,
  options: { uid: number; gid: number; mode: number; maximumBytes: number },
): Buffer;
export function verifyProductionIngressTls(
  review: ServerIngressReview | null,
  rendererGid: number,
):
  | Readonly<{
      fingerprint256: string;
      expiresAt: string;
      publicOrigin: string;
    }>
  | Readonly<{ managed: true; provider: string; publicOrigin: string }>
  | null;
export function verifyIngressInterface(
  review: ServerIngressReview | null,
  interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]>,
): void;
export function ingressTlsHost(url: URL): {
  host: string;
  servername: string | undefined;
};
export function verifyStagedIngressTrust(
  publicOrigin: string,
  cert: string | Buffer,
  key: string | Buffer,
): Promise<void>;
export function checkIngressHttpsHealth(
  publicOrigin: string,
): Promise<Readonly<{ status: "ok"; publicOrigin: string }>>;
