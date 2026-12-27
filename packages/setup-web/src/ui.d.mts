export function openDialog(
  dialog: HTMLDialogElement,
  options?: { trigger?: HTMLElement },
): void;
export function installDialogTriggers(): void;
export function installSecretField(
  input: HTMLInputElement | HTMLTextAreaElement,
  names: () => readonly [string, string],
  decorate: (button: HTMLElement, icon: string) => void,
): { hide(): void; paint(): void; show(): void };
export function statusIcon(status: string): string;
export function installMenus(): void;
export const displayLocales: readonly string[];
export function requestError(error: unknown): never;
