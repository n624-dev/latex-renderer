import type { DisplayLocale } from "@latex-renderer/shared/locale";

export const fontStatusCommand: string;
export function setupTexts(
  locale: DisplayLocale,
): Readonly<Record<string, string>>;
export function browserSetupLocale(header?: string): DisplayLocale;
export function terminalSetupLocale(): DisplayLocale;
export function terminalSetupText(
  key: string,
  values?: Readonly<Record<string, string | number>>,
): string;
