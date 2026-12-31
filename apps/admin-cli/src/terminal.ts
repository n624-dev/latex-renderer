import { readFileSync } from "node:fs";
import {
  terminalDisplayLocale,
  type DisplayLocale,
} from "@latex-renderer/shared/locale";
import { terminalMessages } from "../../../packages/server-setup-core/src/terminal-messages.mjs";
import { adminKeys } from "./web-keys.js";

declare const __adminCliLabels: Record<string, string>;
type Labels = Readonly<Record<(typeof adminKeys)[number], string>>;

// Packaged clients embed only the labels used by this CLI. Workspace runs
// read the selected Admin Web catalog directly. Fall back as a unit if a
// partial installation lacks translations.
function labels(language: DisplayLocale): Labels | undefined {
  if (language === "en") return;
  try {
    const data =
      typeof __adminCliLabels === "undefined"
        ? readFileSync(
            new URL(
              `../../admin-web/locales/admin/${language}.json`,
              import.meta.url,
            ),
            "utf8",
          )
        : __adminCliLabels[language];
    if (!data) return;
    const values = JSON.parse(data) as Labels;
    if (adminKeys.every((key) => typeof values[key] === "string"))
      return values;
  } catch {
    return;
  }
}

const preferred = terminalDisplayLocale(process.env);
const selected = labels(preferred);
export const locale = selected ? preferred : "en";
export const words = terminalMessages(locale);
export const adminLabels = selected ?? ({} as Labels);
export const keyWords = selected ?? {
  name: "Name",
  scopes: "Scopes",
  save: "Save",
  renderingKey: "Rendering key",
  adminKeyOwnersOnly: "Admin key (owners only)",
  advancedActions: "Advanced actions",
  theOldKeyWillBeRevoked:
    "The old key will be revoked and a new key issued. The old value will stop working immediately.",
};
