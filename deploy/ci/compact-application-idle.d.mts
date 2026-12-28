export function probeCompactEngine(
  image: string,
  environment: NodeJS.ProcessEnv,
  options?: {
    command?: (file: string, args: string[]) => string | Promise<string>;
    prepare?: () => Promise<{ release(): Promise<void> }>;
  },
): Promise<string>;
export function verifyCompactApplicationIdle(
  applyPreviewSettings: (keep: boolean) => Promise<void>,
): Promise<void>;
