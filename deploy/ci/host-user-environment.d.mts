export const userEnvironmentKeys: readonly string[];
export function withoutUserEnvironmentDefaults(text: string): string;
export const hostToolDirectories: readonly string[];
export function sealHostToolDirectories(
  directories?: readonly string[],
  owner?: { uid: number; gid: number },
): Promise<void>;
