export function configureDockerRepository(
  run: (program: string, args: string[]) => unknown,
  architecture?: string,
): Promise<void>;

export function installCiPackages(
  run: (
    program: string,
    args: string[],
    options?: { timeout: number },
  ) => unknown,
  packages: string[],
): void;
