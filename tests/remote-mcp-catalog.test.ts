import { DEFAULT_RESOURCE_LIMITS } from "@latex-renderer/shared/resource-limits";
import { displayLocales } from "@latex-renderer/shared/locale";
import { Ajv2020 } from "ajv/dist/2020.js";
import {
  rendererMcpToolDefinitions,
  withSourceDownloads,
} from "../packages/contracts/src/renderer-mcp-definitions.js";
import { describe, expect, it } from "vitest";
import { modelReadableContent } from "../apps/remote-mcp/src/mcp-tool-output.js";
import { aiMessages } from "@latex-renderer/shared/ai-messages";
import { mcpText } from "../apps/remote-mcp/src/mcp-messages.js";
import {
  assertCatalogHeadroom,
  assertCompleteWireCatalog,
} from "../apps/remote-mcp/testing/catalog.js";
const tool = {
  name: "read_status",
  title: "Read status",
  description: "Read server status without changing data.",
  inputSchema: { type: "object", properties: {} },
  outputSchema: { type: "object", properties: { ok: { type: "boolean" } } },
  annotations: { readOnlyHint: true, destructiveHint: false },
};
describe("complete wire tool catalog validation", () => {
  it("reports the largest tools at 90% of the UTF-8 reply budget", () => {
    const largest = {
      ...tool,
      name: "large",
      description: "文".repeat(70_000),
    };
    const reply = {
      jsonrpc: "2.0",
      id: 1,
      result: {
        tools: [
          tool,
          largest,
          { ...tool, name: "second", description: "x".repeat(1000) },
        ],
      },
    };
    const threshold = Math.ceil(256 * 1024 * 0.9);
    largest.description += "x".repeat(
      threshold - 1 - Buffer.byteLength(JSON.stringify(reply)),
    );
    expect(() => assertCatalogHeadroom(reply)).not.toThrow();
    largest.description += "x";
    expect(() => assertCatalogHeadroom(reply)).toThrow(
      /235930 of 262144 bytes .*90%.*large \(\d+ bytes\), second \(\d+ bytes\), read_status/,
    );
  });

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

  it("advertises the engine default only for checks", () => {
    const check =
      definitions.check_document_requirements.inputSchema[
        "~standard"
      ].jsonSchema.input(options);
    const probe =
      definitions.probe_document_requirements.inputSchema[
        "~standard"
      ].jsonSchema.input(options);
    expect(check).toHaveProperty("properties.engine.default", "lualatex");
    expect(probe).toHaveProperty(
      "required",
      expect.arrayContaining(["engine"]),
    );
  });

  it("advertises optional compact results and a bounded status wait", () => {
    const jobId = `job_${"a".repeat(32)}`;
    for (const definition of [
      definitions.get_render_status,
      definitions.get_render_diagnostics,
    ]) {
      const accepts = new Ajv2020().compile(
        definition.inputSchema["~standard"].jsonSchema.input(options),
      );
      expect(accepts({ jobId })).toBe(true);
      expect(accepts({ jobId, compact: true })).toBe(true);
      expect(accepts({ jobId, compact: "yes" })).toBe(false);
      expect(accepts({ jobId, waitSeconds: 10 })).toBe(
        definition === definitions.get_render_status,
      );
      for (const waitSeconds of [-1, 0.1, 11])
        expect(accepts({ jobId, waitSeconds })).toBe(false);
    }
  });

  it("declares file arguments once and keeps the alternatives exclusive", () => {
    const { inputSchema } = definitions.create_source;
    const listed = inputSchema["~standard"].jsonSchema.input(options);
    expect(listed).toHaveProperty("properties.files.items.allOf.0.oneOf", [
      { required: ["text"] },
      { required: ["base64"] },
    ]);
    const input = new Ajv2020().compile(listed);
    for (const [contents, valid] of [
      [{ text: "hello" }, true],
      [{ base64: "YQ==" }, true],
      [{}, false],
      [{ text: "hello", base64: "YQ==" }, false],
      [{ text: 123 }, false],
    ] as const) {
      const args = { files: [{ path: "main.tex", ...contents }] };
      expect(input(args)).toBe(valid);
      expect(inputSchema.safeParse(args).success).toBe(valid);
    }
  });

  it("validates omitted nested scalar and array item types on the server", () => {
    const { outputSchema } = definitions.create_source;
    const output = new Ajv2020({ strictTypes: false }).compile(
      outputSchema["~standard"].jsonSchema.output(options),
    );
    const source = {
      id: `source_${"a".repeat(32)}`,
      status: "ready",
      size: 5,
      sha256: "a".repeat(64),
      paths: ["main.tex"],
      createdAt: "2026-01-01",
      expiresAt: "2026-01-02",
      revisionOf: null,
    };
    const reply = {
      success: true,
      operation: "create_source",
      result: { source },
    };
    expect(output(reply)).toBe(true);
    expect(outputSchema.safeParse(reply).success).toBe(true);
    for (const change of [{ size: "5" }, { paths: [1] }]) {
      const invalid = {
        ...reply,
        result: { source: { ...source, ...change } },
      };
      expect(output(invalid)).toBe(true);
      expect(outputSchema.safeParse(invalid).success).toBe(false);
    }
    expect(
      output({ ...reply, result: { source: { ...source, paths: 1 } } }),
    ).toBe(false);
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
  it.each(displayLocales)("explains unavailable downloads in %s", (locale) => {
    const t = aiMessages[locale];
    const content = modelReadableContent(
      locale,
      "get_project_revision_downloads",
      {
        revisionId: "first",
        sourceZip: {
          downloadUrl: "https://renderer.invalid/source",
          sha256: "digest",
        },
        pdf: { jobId: "second", availability: "pending", status: "queued" },
        manifest: { availability: "expired" },
        report: { availability: "unavailable" },
      },
    );
    const shown = JSON.stringify(content);
    for (const phrase of [
      t.downloadOwner,
      t.downloadPending,
      t.downloadExpired,
      t.downloadUnavailable,
      t.downloadManifest,
      t.downloadReport,
    ])
      expect(shown).toContain(phrase);
    if (locale !== "en")
      expect(shown).not.toMatch(
        /owner sign-in required|Quality report unavailable|PDF pending/i,
      );
  });
  it("uses consistent instructions for attachment errors", () => {
    for (const key of [
      "sourceAttachmentExpired",
      "sourceAttachmentStatusUnknown",
      "sourceAttachmentStatusUnavailable",
    ] as const) {
      expect(mcpText("de", key)).not.toMatch(/\b(Rufe|hänge|verwende)\b/i);
      expect(mcpText("es", key)).not.toMatch(/\b(Llame|vuelva|use)\b/i);
    }
  });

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
    for (const field of ["pageSize", "nextCursor", "cursor"])
      expect(mcpText(locale, "draftFilePages")).toContain(field);
    expect(mcpText(locale, "manifestDetails")).toContain("page.nextOffset");
    expect(mcpText(locale, "pdfComparisonDetails")).toContain("SHA-256");
    expect(mcpText(locale, "pdfSheetDetails")).toContain("sheet.longEdgePx");
    if (locale !== "en")
      for (const key of [
        "jobManifest",
        "compareJobs",
        "manifestDetails",
        "pdfComparisonDetails",
        "pdfSheetDetails",
        "pdfStructureNotice",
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
