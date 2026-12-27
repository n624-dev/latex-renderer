export const ciHostname: string;
export const ciCertificate: string;
export const ciPrivateKey: string;
export const standaloneSmokeArgs: string[];
export function standaloneEnvironment(template: string): string;
export function standaloneProxy(template: string): string;
export function gatewayLocations(proxy: string): {
  key: string;
  route: string;
  matches: (urlPath: string) => boolean;
}[];
export function applyWithPredecessorProxy(
  proxy: string,
  apply: () => Promise<unknown>,
  proxyPath?: string,
): Promise<void>;
export function verifyPredecessorProxyRoutes(
  predecessorProxy: string,
  releaseProxy: string,
  versions: { predecessorVersion: string; releaseVersion: string },
  request?: typeof fetch,
): Promise<void>;
export function verifyPredecessorProxyContent(
  fixture: { token: string; archive: Buffer; filePath: string; file: Buffer },
  request?: typeof fetch,
): Promise<void>;
export function standaloneNginxIdentity(template: string): string;
