export function prepareCiCertificate(
  run: (command: string, args: string[]) => unknown,
  hostname: string,
  privateKey: string,
  cert: string,
  aliases?: string[],
): void;
export function activateStandaloneHttps(
  run: (command: string, args: string[]) => unknown,
): Promise<void>;
export function startStandaloneNginx(
  run: (command: string, args: string[]) => unknown,
): void;
