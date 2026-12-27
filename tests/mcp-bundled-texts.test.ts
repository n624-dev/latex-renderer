import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import {
  renderOutputsSchema,
  projectBrowseInputSchema,
} from "../packages/contracts/src/index.js";
import { mcpInputError } from "../packages/contracts/src/mcp-input-error.js";
import { expect, it } from "vitest";
import { inputErrorTexts } from "../apps/mcp-server/src/input-error-texts.js";
import { displayLocales } from "../packages/shared/src/locale.js";

it("bundles the same input error texts as the server uses", () => {
  const locales = displayLocales.filter((locale) => locale !== "en");
  expect(Object.keys(inputErrorTexts).sort()).toEqual([...locales].sort());
  const keys = Object.keys(inputErrorTexts.ja).sort();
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
  for (const [, key] of source.matchAll(/\bt\("([^"]+)"\)/g))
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
