export const ciHostname: string;
export const ciCertificate: string;
export const ciPrivateKey: string;
export function standaloneEnvironment(template: string): string;
export function standaloneProxy(template: string): string;
export function applyWithPredecessorProxy(
  proxy: string,
  apply: () => Promise<unknown>,
  proxyPath?: string,
): Promise<void>;
export function verifyPredecessorProxyRoutes(
  predecessorProxy: string,
  releaseProxy: string,
  request?: typeof fetch,
): Promise<void>;
export function standaloneNginxIdentity(template: string): string;
