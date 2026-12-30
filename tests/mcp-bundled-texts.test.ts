import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import {
  documentProbeSchema,
  localFontPreparationMessage,
  localFontPreparationScopes,
  renderOutputsSchema,
  projectBrowseInputSchema,
} from "../packages/contracts/src/index.js";
import { mcpInputError } from "../packages/contracts/src/mcp-input-error.js";
import { expect, it } from "vitest";
import { inputErrorTexts } from "../apps/mcp-server/src/input-error-texts.js";
import { localizedDiagnostic } from "../packages/shared/src/diagnostic-locale.js";
import { displayLocales } from "../packages/shared/src/locale.js";
import { AppError } from "@latex-renderer/shared";
import { mcpFailure } from "../packages/mcp-core/src/index.js";

it.each(displayLocales)(
  "uses the bundled private font recovery instructions in %s",
  (locale) => {
    const diagnostic =
      locale === "en"
        ? undefined
        : (key: string) => inputErrorTexts[locale][key] ?? key;
    for (const missing of [
      ["render:create"],
      ["render:fonts:prepare", "render:create"],
    ]) {
      const error = new AppError("INSUFFICIENT_SCOPE", "private-host", 403, {
        purpose: "local_font_preparation",
        missingScopes: missing,
        alternative: { surface: "api_key" },
      });
      const template = localizedDiagnostic(localFontPreparationMessage, locale);
      if (locale !== "en")
        expect(template).not.toBe(localFontPreparationMessage);
      const result = mcpFailure("list_projects", error, diagnostic);
      expect(result.error).toEqual({
        code: error.code,
        status: 403,
        message: template
          .replace("{missing}", missing.join(", "))
          .replace("{required}", localFontPreparationScopes.join(", ")),
      });
      expect(result.error.message).toContain(missing.join(", "));
      expect(result.error.message).toContain(
        localFontPreparationScopes.join(", "),
      );
      expect(result.error.message).not.toMatch(/private-host|\{\w+\}/);
      for (const details of [
        { missingScopes: missing, alternative: { surface: "api_key" } },
        { ...error.details, purpose: "list_projects" },
        { ...error.details, purpose: 42 },
        { ...error.details, missingScopes: [...missing, "render:fonts:share"] },
      ]) {
        const invalid = new AppError(error.code, "private-host", 403, details);
        expect(mcpFailure("list_projects", invalid, diagnostic).error).toEqual({
          code: error.code,
          status: 403,
          message: localizedDiagnostic("The operation failed.", locale),
        });
      }
    }
  },
);

it("bundles the server's input errors, fallback and recovery guidance", () => {
  const locales = displayLocales.filter((locale) => locale !== "en");
  expect(Object.keys(inputErrorTexts).sort()).toEqual([...locales].sort());
  const keys = Object.keys(inputErrorTexts.ja).sort();
  expect(keys).toEqual(
    expect.arrayContaining([
      "The operation failed.",
      "Check the status before retrying.",
      "The client did not cancel this job.",
      "If acceptance is uncertain, repeat the same request with the same key within 24 hours.",
      "exactly {limit}",
      "at least {limit}",
      "more than {limit}",
      "at most {limit}",
      "less than {limit}",
    ]),
  );
  for (const locale of locales) {
    const server = JSON.parse(
      readFileSync(
        `packages/shared/locales/diagnostics/${locale}.json`,
        "utf8",
      ),
    ) as Record<string, string>;
    const bundled = inputErrorTexts[locale];
    expect(Object.keys(bundled).sort()).toEqual(keys);
    for (const [key, text] of Object.entries(bundled))
      expect(text).toBe(server[key]);
  }
  // Every sentence that the input errors translate is included.
  const source = readFileSync(
    "packages/contracts/src/mcp-input-error.ts",
    "utf8",
  );
  for (const [, key] of source.matchAll(/\b(?:t|translate)\(\s*"([^"]+)"/g))
    expect(keys).toContain(key);
});

it("covers every schema hint, including hints translated by their value", () => {
  const hints = new Set<string>();
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text;
      if (name === "mcpConstraint" || name === "constrainInput") {
        const arg = node.arguments.at(-1);
        // constrainInput forwards its own message to mcpConstraint.
        if (arg && ts.isStringLiteralLike(arg)) hints.add(arg.text);
        else expect(arg?.getText()).toBe("message");
      }
    }
    if (ts.isPropertyAssignment(node) && node.name.getText() === "mcpHint") {
      if (ts.isStringLiteralLike(node.initializer))
        hints.add(node.initializer.text);
      else expect(node.initializer.getText()).toBe("message");
    }
    ts.forEachChild(node, visit);
  }
  for (const dir of [
    "packages/contracts/src",
    "packages/mcp-core/src",
    "apps/mcp-server/src",
  ]) {
    for (const file of readdirSync(dir, {
      recursive: true,
      encoding: "utf8",
    })) {
      if (!file.endsWith(".ts")) continue;
      const src = readFileSync(dir + "/" + file, "utf8");
      if (/mcpConstraint|constrainInput|mcpHint/.test(src))
        visit(ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true));
    }
  }
  expect(hints).toContain("PDF output is required");
  expect(hints).toContain("Render outputs must be unique");
  for (const hint of hints) {
    const message = mcpInputError(
      [{ code: "custom", params: { mcpHint: hint }, message: hint, path: [] }],
      {},
      (key) => {
        const text = inputErrorTexts.ja[key];
        if (!text)
          throw new Error(
            "Missing bundled text for " + hint + " (" + key + ")",
          );
        return text;
      },
    );
    expect(message, hint).not.toContain(
      inputErrorTexts.ja["Check the arguments against the tool schema."],
    );
  }
});

it.each(displayLocales.filter((locale) => locale !== "en"))(
  "bundles localized counts, patterns and font rules for %s",
  (locale) => {
    const input = {
      engine: "lualatex",
      documentClass: "private/class",
      packages: Array.from({ length: 13 }, () => "tikz"),
      font: " private/font",
      mathFont: "x".repeat(101),
      fontFaces: [],
    };
    const parsed = documentProbeSchema.safeParse(input);
    if (parsed.success) throw new Error("Invalid probe accepted");
    const issues = parsed.error.issues;
    const bundled = (key: string) => {
      const text = inputErrorTexts[locale][key];
      if (!text || text === key) throw new Error("Missing translation: " + key);
      return text;
    };
    for (const [field, detail] of [
      ["documentClass", "tools/list"],
      ["packages", "12"],
      ["font", ". _ + -"],
      ["mathFont", "100"],
      ["fontFaces", "1"],
    ] as const) {
      const errors = issues.filter((issue) => issue.path[0] === field);
      const message = mcpInputError(errors, input, bundled);
      expect(message).toBe(
        mcpInputError(errors, input, (key) => localizedDiagnostic(key, locale)),
      );
      expect(message).toContain(field);
      expect(message).toContain(detail);
      expect(message).not.toMatch(/private|\.length|pattern|\{\w+\}/);
    }
  },
);

it.each([
  { outputs: ["svg"], message: "outputs に pdf を含めてください。" },
  {
    outputs: ["pdf", "pdf"],
    message: "outputs に同じ値を2回指定しないでください。",
  },
])("names the problem with $outputs", ({ outputs, message }) => {
  const parsed = renderOutputsSchema.safeParse(outputs);
  if (parsed.success) throw new Error("Invalid outputs accepted");
  expect(
    mcpInputError(
      parsed.error.issues,
      outputs,
      (key) => inputErrorTexts.ja[key] ?? key,
    ),
  ).toBe(message);
});

it("requires a Source list and one time filter for project searches by date", () => {
  const day = { date: "2026-01-01" };
  const bounds = {
    createdFrom: "2026-01-01T00:00:00Z",
    createdBefore: "2026-01-02T00:00:00Z",
  };
  for (const filters of [day, bounds]) {
    expect(
      projectBrowseInputSchema.safeParse({ sources: true, ...filters }).success,
    ).toBe(true);
    expect(projectBrowseInputSchema.safeParse(filters).success).toBe(false);
  }
  for (const filters of [
    { ...day, ...bounds },
    { createdFrom: bounds.createdFrom },
    { ...bounds, createdBefore: bounds.createdFrom },
  ]) {
    expect(
      projectBrowseInputSchema.safeParse({ sources: true, ...filters }).success,
    ).toBe(false);
  }
});
