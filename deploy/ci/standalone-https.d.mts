export function activateStandaloneHttps(
  run: (command: string, args: string[]) => unknown,
): Promise<void>;
export function startStandaloneNginx(
  run: (command: string, args: string[]) => unknown,
): void;
