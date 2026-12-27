/** A single line of text without terminal control or text direction characters. */
export function terminalText(value: unknown): string;
/** Renders a JSON result as tables and indented `key: value` lines. */
export function textView(value: unknown): string;
export function terminalWidth(text: string): number;
export function wrapTerminal(text: string, columns?: number): string;
