export function queueSetupRecoveryActivation(
  kind: "authentication" | "ingress",
  run:
    ((command: string, args: string[], options: object) => unknown) | undefined,
  source: string,
): void;
