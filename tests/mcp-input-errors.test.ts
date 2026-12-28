import { localizedDiagnostic } from "../packages/shared/src/diagnostic-locale.js";
import { displayLocales } from "../packages/shared/src/locale.js";
import { describe, expect, it } from "vitest";
import {
  compactMcpInputJsonSchema,
  mcpInputError,
  rendererApiAuthoringTools,
  rendererMcpToolDefinitions,
} from "../packages/contracts/src/renderer-mcp-definitions.js";
import { defaultRenderEngine } from "../packages/contracts/src/index.js";

describe("MCP input guidance", () => {
  const tools = rendererMcpToolDefinitions(1024);
  const local = rendererApiAuthoringTools("mcp");
  const secret = "private-document-content";

  it.each(displayLocales.filter((locale) => locale !== "en"))(
    "localizes type and format descriptions in %s but leaves choices literal",
    (locale) => {
      const translate = (key: string) => localizedDiagnostic(key, locale);
      const base = { path: ["value"], message: secret };
      for (const [expected, key] of [
        ["nonoptional", "a required value"],
        ["string", "a string"],
        ["number", "a number"],
        ["int", "an integer"],
        ["boolean", "a boolean (true or false)"],
        ["array", "an array"],
        ["object", "an object"],
      ] as const) {
        const message = mcpInputError(
          [{ ...base, code: "invalid_type", expected }],
          {},
          translate,
        );
        expect(translate(key)).not.toBe(key);
        expect(message).toBe(
          translate("Missing {field}. Expected {expected}.")
            .replace("{field}", "value")
            .replace("{expected}", translate(key)),
        );
      }
      for (const [format, key] of [
        ["regex", "a string matching the pattern in tools/list"],
        ["date", "a date"],
        ["datetime", "a date and time"],
        ["url", "a URL"],
        [secret, "the format shown in tools/list"],
      ] as const) {
        const message = mcpInputError(
          [{ ...base, code: "invalid_format", format, pattern: secret }],
          { value: secret },
          translate,
        );
        expect(translate(key)).not.toBe(key);
        expect(message).toContain(translate(key));
        expect(message).not.toContain(secret);
      }
      expect(
        mcpInputError(
          [
            {
              ...base,
              code: "invalid_value",
              values: ["string", "required", "pdf"],
            },
          ],
          {},
          translate,
        ),
      ).toContain("string, required, pdf");
    },
  );

  it.each([
    ["number", "too_small", false, false, "more than 1", "1より大きい値"],
    ["number", "too_big", false, false, "less than 1", "1未満"],
    [
      "array",
      "too_small",
      true,
      false,
      "at least 1 item",
      "要素数が1以上の配列",
    ],
    ["array", "too_big", true, false, "at most 1 item", "要素数が1以下の配列"],
    [
      "string",
      "too_small",
      true,
      true,
      "exactly 1 character",
      "文字数がちょうど1の文字列",
    ],
    [
      "string",
      "too_big",
      true,
      false,
      "at most 1 character",
      "文字数が1以下の文字列",
    ],
  ] as const)(
    "describes %s %s bounds (%s inclusive, %s exact)",
    (origin, code, inclusive, exact, english, japanese) => {
      const base = {
        origin,
        inclusive,
        exact,
        path: ["items", 0],
        message: secret,
      };
      const issue =
        code === "too_small"
          ? { ...base, code, minimum: 1 }
          : { ...base, code, maximum: 1 };
      const input = { items: [secret] };
      expect(mcpInputError([issue], input)).toBe(
        `Invalid items[0]. Expected ${english}.`,
      );
      expect(
        mcpInputError([issue], input, (key) => localizedDiagnostic(key, "ja")),
      ).toBe(`items[0] が正しくありません。${japanese} を指定してください。`);
    },
  );

  it("shares one bounded description across gateway and SDK validators", async () => {
    const input = {
      engine: secret,
      requirements: [
        { kind: secret, name: secret },
        { kind: "class", name: secret.repeat(20) },
      ],
      extra: secret,
    };
    const schema = tools.check_document_requirements.inputSchema;
    const parsed = schema.safeParse(input);
    if (parsed.success) throw new Error("Invalid input accepted");
    const message = mcpInputError(parsed.error.issues, input);
    expect(message).toMatch(/engine.*lualatex.*xelatex/);
    expect(message).toContain("requirements[0].kind");
    expect(message).toMatch(/requirements\[1\]\.name.*at most 160 characters/);
    expect(message).toContain("Unknown field [field]. Remove it.");
    expect(message).not.toContain(secret);
    for (const validator of [
      schema,
      compactMcpInputJsonSchema(local.check_document_requirements.inputSchema),
    ]) {
      const result = await validator["~standard"].validate(input);
      expect(result).toEqual({ issues: [{ message }] });
    }
  });

  it.each(displayLocales.filter((locale) => locale !== "en"))(
    "keeps %s validation isolated and omits complete issues",
    async (locale) => {
      const translate = (key: string) => localizedDiagnostic(key, locale);
      const localized = rendererMcpToolDefinitions(1024, undefined, translate);
      const schema = localized.get_authoring_guide.inputSchema;
      const input = { extra: secret };
      const result = await schema["~standard"].validate(input);
      const message = result.issues?.[0]?.message ?? "";
      expect(message).toContain(
        translate("Remove the unknown field {field}.").replace(
          "{field}",
          "[field]",
        ),
      );
      expect(message).not.toMatch(/Unknown field|Missing |Expected |Invalid /);
      const original =
        await tools.get_authoring_guide.inputSchema["~standard"].validate(
          input,
        );
      expect(original.issues?.[0]?.message).toContain(
        "Unknown field [field]. Remove it.",
      );
      const problems = Array.from({ length: 5 }, () => ({
        code: "invalid_type" as const,
        expected: "string" as const,
        path: Array.from({ length: 10 }, () => "nestedField"),
        message: secret,
      }));
      const one = mcpInputError(problems.slice(0, 1), {}, translate);
      const summary = mcpInputError(problems, {}, translate);
      expect(summary.length).toBeLessThanOrEqual(500);
      expect(summary.split(one).join("").trim()).toBe(
        translate("More details omitted."),
      );
      expect(summary).not.toContain(secret);
    },
  );

  it("preserves defaults only on the MCP check and rejects missing probe engines", async () => {
    const args = { requirements: [{ kind: "class", name: "article" }] };
    const check = tools.check_document_requirements.inputSchema;
    expect(await check["~standard"].validate(args)).toEqual({
      value: { ...args, engine: defaultRenderEngine },
    });
    expect(check.safeParse({ ...args, engine: null }).success).toBe(false);
    expect(
      rendererApiAuthoringTools().check_document_requirements.inputSchema.safeParse(
        args,
      ).success,
    ).toBe(false);
    const probe = await tools.probe_document_requirements.inputSchema[
      "~standard"
    ].validate({});
    expect(probe.issues?.[0]?.message).toMatch(/Missing engine.*lualatex/);
  });

  it("limits text even when individual paths are long and ignores untrusted messages", () => {
    const message = mcpInputError(
      Array.from({ length: 5 }, () => ({
        code: "custom" as const,
        path: Array.from({ length: 10 }, () => "nestedField"),
        message: secret,
      })),
      {},
    );
    expect(message.length).toBeLessThan(550);
    expect(message).toContain("omitted");
    expect(message).not.toContain(secret);
  });

  it("describes static constraints without exposing source text", async () => {
    const result = await tools.create_source.inputSchema["~standard"].validate({
      files: [{ path: secret, text: secret, base64: secret }],
    });
    expect(result.issues?.[0]?.message).toMatch(/files\[0\].*text or base64/);
    expect(JSON.stringify(result)).not.toContain(secret);
  });
});
