export type PsiResource = "memory" | "io";
export type PsiLimit = number | "off";
export const PSI_LIMIT_KEYS: Readonly<Record<PsiResource, string>>;
export const PSI_LIMIT_DEFAULTS: Readonly<Record<PsiResource, number>>;
export function parsePsiLimit(value: unknown): PsiLimit | undefined;
export function psiLimitEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
  resource: PsiResource,
): PsiLimit;
