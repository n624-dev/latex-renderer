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
    expect(message).toContain("Unknown field extra");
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
          "extra",
        ),
      );
      expect(message).not.toMatch(/Unknown field|Missing |Expected |Invalid /);
      const original =
        await tools.get_authoring_guide.inputSchema["~standard"].validate(
          input,
        );
      expect(original.issues?.[0]?.message).toContain("Unknown field extra");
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
