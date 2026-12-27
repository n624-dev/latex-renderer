import { DEFAULT_RESOURCE_LIMITS } from "@latex-renderer/shared/resource-limits";
import { displayLocales } from "@latex-renderer/shared/locale";
import { Ajv2020 } from "ajv/dist/2020.js";
import {
  rendererMcpToolDefinitions,
  withSourceDownloads,
} from "../packages/contracts/src/renderer-mcp-definitions.js";
import { describe, expect, it } from "vitest";
import { mcpText } from "../apps/remote-mcp/src/mcp-messages.js";
import { assertCompleteWireCatalog } from "../apps/remote-mcp/testing/catalog.js";
const tool = {
  name: "read_status",
  title: "Read status",
  description: "Read server status without changing data.",
  inputSchema: { type: "object", properties: {} },
  outputSchema: { type: "object", properties: { ok: { type: "boolean" } } },
  annotations: { readOnlyHint: true, destructiveHint: false },
};
describe("complete wire tool catalog validation", () => {
  it("compiles a single plain read-only tool and catalog subsets", () => {
    const tools = [
      tool,
      { ...tool, name: "read_version" },
      { ...tool, name: "read_limits" },
    ];
    for (const subset of [[tools[0]], tools.slice(0, 2), tools]) {
      const result = assertCompleteWireCatalog({ tools: subset });
      expect(result.toolCount).toBe(subset.length);
      expect(result.schemaCount).toBe(subset.length * 2);
    }
  });
  it("compiles local refs in the serialized schema", () => {
    expect(() =>
      assertCompleteWireCatalog({
        tools: [
          {
            ...tool,
            inputSchema: {
              type: "object",
              properties: { id: { $ref: "#/$defs/id" } },
              required: ["id"],
              $defs: { id: { type: "string" } },
            },
          },
        ],
      }),
    ).not.toThrow();
  });
  it.each([
    { inputSchema: { anyOf: [] } },
    {
      inputSchema: {
        type: "object",
        properties: { name: { type: "string", pattern: "^\\p{L}+$" } },
      },
    },
    { outputSchema: { type: "string" } },
    {
      inputSchema: {
        type: "object",
        properties: { id: { $ref: "#/$defs/missing" } },
      },
    },
    { inputSchema: { type: "object", properties: {}, required: ["missing"] } },
    {
      outputSchema: {
        type: "object",
        properties: {
          resourceUri: {
            type: "string",
            format: "starts_with",
            pattern: "^latex-renderer://jobs/",
          },
        },
      },
    },
    { annotations: { readOnlyHint: "true" } },
    { description: "" },
  ])("rejects invalid wire metadata or schemas", (change) => {
    expect(() =>
      assertCompleteWireCatalog({ tools: [{ ...tool, ...change }] }),
    ).toThrow();
  });
  it("rejects duplicate names and a silently incomplete first page", () => {
    expect(() => assertCompleteWireCatalog({ tools: [tool, tool] })).toThrow();
    expect(() =>
      assertCompleteWireCatalog({ tools: [tool], nextCursor: "next" }),
    ).toThrow();
  });
});

// Compare reachable fields even when the writer moves a subtree into $defs.
function fieldInventory(root: Record<string, unknown>) {
  const fields: string[] = [];
  function visit(node: unknown, path: string) {
    if (!node || typeof node !== "object") return;
    const schema = node as Record<string, unknown>;
    if (typeof schema.$ref === "string") {
      const defs = root.$defs as Record<string, unknown>;
      const target = defs[schema.$ref.replace(/^#\/\$defs\//, "")];
      if (!target) throw new Error(`Invalid reference at ${path}`);
      visit(target, path);
      return;
    }
    for (const annotation of [
      "description",
      "default",
      "readOnly",
      "writeOnly",
      "deprecated",
      "title",
    ]) {
      if (annotation in schema)
        fields.push(
          `${path} ${annotation} ${JSON.stringify(schema[annotation])}`,
        );
    }
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      fields.push(`${path}.${key}`);
      visit(child, `${path}.${key}`);
    }
    visit(schema.items, `${path}[]`);
    visit(schema.additionalProperties, `${path}.*`);
    for (const union of [schema.anyOf, schema.oneOf, schema.allOf])
      if (Array.isArray(union)) for (const member of union) visit(member, path);
  }
  visit(root, "");
  return fields.sort();
}

describe("compact tool schemas", () => {
  const options = { target: "draft-2020-12" } as const;
  const definitions = rendererMcpToolDefinitions(
    DEFAULT_RESOURCE_LIMITS.maxUploadBytes,
  );
  it("keeps every field path and field annotation in the published schemas", () => {
    for (const [name, tool] of Object.entries({
      ...definitions,
      get_render_artifacts: withSourceDownloads(
        definitions.get_render_artifacts,
      ),
    })) {
      for (const io of ["input", "output"] as const) {
        const schema = io === "input" ? tool.inputSchema : tool.outputSchema;
        const full = schema.toJSONSchema({ io, unrepresentable: "any" });
        const listed = schema["~standard"].jsonSchema[io](options);
        expect(fieldInventory(listed), `${name} ${io}`).toEqual(
          fieldInventory(full),
        );
      }
    }
  });

  it("checks structured successes and errors independently and keeps strict server validation", () => {
    const { inputSchema, outputSchema } = definitions.delete_render;
    const ajv = new Ajv2020();
    const input = ajv.compile(
      inputSchema["~standard"].jsonSchema.input(options),
    );
    const output = ajv.compile(
      outputSchema["~standard"].jsonSchema.output(options),
    );
    const jobId = `job_${"a".repeat(32)}`;
    const valid = {
      success: true,
      operation: "delete_render",
      result: { jobId, accepted: true },
    };
    const failure = {
      success: false,
      operation: "delete_render",
      error: { status: 404, code: "NOT_FOUND", message: "Missing" },
    };
    expect(input({ jobId })).toBe(true);
    expect(input({ jobId: "unknown" })).toBe(false);
    expect(input({ jobId, extra: 1 })).toBe(false);
    expect(output(valid)).toBe(true);
    expect(output(failure)).toBe(true);
    expect(output({ ...valid, operation: "cancel_render" })).toBe(false);
    expect(output({ ...valid, extra: 1 })).toBe(false);
    expect(output({ ...valid, result: { jobId: 1, accepted: true } })).toBe(
      false,
    );
    expect(
      output({ ...failure, error: { ...failure.error, status: "404" } }),
    ).toBe(false);
    expect(outputSchema.safeParse(valid).success).toBe(true);
    for (const result of [
      { accepted: true },
      { jobId: "unknown", accepted: true },
      { ...valid.result, extra: 1 },
    ]) {
      expect(outputSchema.safeParse({ ...valid, result }).success).toBe(false);
    }
    expect(
      outputSchema.safeParse({
        ...failure,
        error: { ...failure.error, retryAfterSeconds: -1 },
      }).success,
    ).toBe(false);
  });
});

describe("production details", () => {
  it.each(displayLocales)(
    "keeps attachment recovery instructions actionable in %s",
    (locale) => {
      for (const key of [
        "importSourceAttachmentDescription",
        "sourceAttachmentExpired",
      ] as const) {
        const text = mcpText(locale, key);
        expect(text).toContain("get_source_attachment_status");
        expect(text).toContain("idempotencyKey");
      }
      for (const key of [
        "sourceAttachmentExpired",
        "sourceAttachmentStatusUnknown",
      ] as const) {
        const text = mcpText(locale, key);
        expect(text).toContain("paths");
        expect(text).toContain("entrypoint");
      }
      const lookup = mcpText(locale, "getSourceAttachmentStatusDescription");
      expect(lookup).toContain("import_source_attachment");
      expect(lookup).toContain("idempotencyKey");
      expect(lookup).toContain("24");
    },
  );

  it.each(displayLocales)("explains paging and comparison in %s", (locale) => {
    expect(mcpText(locale, "manifestDetails")).toContain("page.nextOffset");
    expect(mcpText(locale, "pdfComparisonDetails")).toContain("SHA-256");
    if (locale !== "en")
      for (const key of [
        "jobManifest",
        "compareJobs",
        "manifestDetails",
        "pdfComparisonDetails",
        "reproductionNotice",
      ] as const)
        expect(mcpText(locale, key)).not.toBe(mcpText("en", key));
  });
});

describe("document requirements probe translations", () => {
  it.each(displayLocales.filter((locale) => locale !== "en"))(
    "describes the math check and formats its result in %s",
    (locale) => {
      const description = mcpText(locale, "probeDocumentRequirements");
      expect(description).toMatch(/OpenType[ -]MATH/);
      expect(description).toContain("true");
      expect(description).not.toBe(mcpText("en", "probeDocumentRequirements"));

      const values = { outcome: "missing" };
      const outcome = mcpText(locale, "probeFontMathOutcome", values);
      expect(outcome).toMatch(/^ .*OpenType[ -]MATH/);
      expect(outcome).toContain(values.outcome);
      expect(outcome).not.toBe(mcpText("en", "probeFontMathOutcome", values));
    },
  );
});
