import type { ServerSetupSettingValue } from "./index.mjs";
type Translate = (key: string) => string;
export function settingOptionLabel(
  name: string,
  value: string,
  t: Translate,
): string;
export function showProxyContext(
  diff: readonly { name: string }[],
  fields: ReadonlyMap<string, { category: string }>,
  initialOrIngress: boolean,
): boolean;
export function settingValue(
  item:
    | {
        name: string;
        values?: readonly string[] | undefined;
        unit?: string | undefined;
        scale: number;
        type: string;
      }
    | undefined,
  value: ServerSetupSettingValue | undefined,
  t: Translate,
  language: string,
  formatBytes: (value: number) => string,
): string;
