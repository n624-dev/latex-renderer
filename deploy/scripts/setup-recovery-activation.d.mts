export function queueSetupRecoveryActivation(
  kind: "authentication" | "ingress",
  run?: (command: string, args: string[], options: object) => unknown,
  source?: string,
): void;
