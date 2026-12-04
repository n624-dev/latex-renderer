export function verifyReleaseDraft(
  tag: string,
  options?: {
    gh?: (args: string[], work: string) => string;
    report?: (line: string) => void;
  },
): Promise<boolean>;
