export const ciHostname: string;
export const ciCertificate: string;
export const ciPrivateKey: string;
export function standaloneEnvironment(template: string): string;
export function standaloneProxy(template: string): string;
export function applyWithPredecessorProxy<Result>(
  proxy: string,
  apply: () => Promise<Result>,
  proxyPath?: string,
): Promise<Result>;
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
