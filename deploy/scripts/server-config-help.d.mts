export interface ServerConfigCommandHelp {
  command: string;
  description: string;
  arguments?: string;
  required: string[];
  options: { option: string; description: string }[];
  example: string;
}
export function serverConfigHelp(name?: string): ServerConfigCommandHelp[];
export function returnError(code: string): string;
export function serverConfigText(
  result: Record<string, unknown>,
  policy?: boolean,
  oidc?: boolean,
  returning?: boolean,
): string;
