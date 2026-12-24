export function transientPullFailure(stderr: string): boolean;
export function retryImagePull<T>(
  pull: (stderr: (text: string) => void) => Promise<T>,
  options?: {
    report?: (message: string) => unknown;
    wait?: (ms: number) => Promise<unknown>;
  },
): Promise<T>;
