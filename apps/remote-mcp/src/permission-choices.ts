import {
  optionalMcpScope,
  prepareFontsScope,
  type RendererMcpScope,
} from "@latex-renderer/contracts";
import { permissionChoice } from "@latex-renderer/shared/ai-messages";
import type { DisplayLocale } from "@latex-renderer/shared/locale";

const choices = [
  ["allow_cancel", "mcp:cancel"],
  ["allow_delete", "mcp:delete"],
  ["allow_fonts_prepare", prepareFontsScope],
] as const;

export function permissionChoices(
  offered: readonly RendererMcpScope[],
  locale: DisplayLocale,
  escape: (value: string) => string,
) {
  return choices
    .filter(([, scope]) => offered.includes(scope))
    .map(([field, scope]) => permissionChoice(field, scope, locale, escape))
    .join("");
}

export function chosenScopes(
  offered: readonly RendererMcpScope[],
  fields: URLSearchParams,
) {
  const scopes = offered.filter((scope) => !optionalMcpScope(scope));
  for (const [field, scope] of choices) {
    const values = fields.getAll(field);
    if (!values.length) continue;
    if (!offered.includes(scope) || values.length !== 1 || values[0] !== "1")
      return undefined;
    scopes.push(scope);
  }
  return scopes;
}
