import { DEFAULT_RESOURCE_LIMITS } from "@latex-renderer/shared/resource-limits";
import { displayLocales } from "@latex-renderer/shared/locale";
import { localizedDiagnostic } from "@latex-renderer/shared/diagnostic-locale";
import { Ajv2020 } from "ajv/dist/2020.js";
import {
  fontToolDefinition,
  fontToolName,
  fontToolRequest,
  mayPrepareFonts,
  compactMcpSchema,
  listedMcpTool,
  rendererMcpToolDefinitions,
  withSourceDownloads,
} from "../packages/contracts/src/renderer-mcp-definitions.js";
import { describe, expect, it } from "vitest";
import {
  modelReadableContent,
  modelReadableFailure,
} from "../apps/remote-mcp/src/mcp-tool-output.js";
import {
  aiMessages,
  operationMessages,
} from "@latex-renderer/shared/ai-messages";
import { mcpText } from "../apps/remote-mcp/src/mcp-messages.js";
import { catalog as localCatalog } from "../apps/mcp-server/src/mcp-messages.js";
import {
  assertCatalogHeadroom,
  assertFactualDescriptions,
  assertCompleteWireCatalog,
} from "../apps/remote-mcp/testing/catalog.js";
const tool = {
  name: "read_status",
  title: "Read status",
  description: "Read server status without changing data.",
  inputSchema: { type: "object", properties: {} },
  outputSchema: { type: "object", properties: { ok: { type: "boolean" } } },
  annotations: {
    title: "Read status",
    readOnlyHint: true,
    destructiveHint: false,
  },
};
describe("complete wire tool catalog validation", () => {
  it.each([
    "Ask first.",
    "Render with inlineSource (short LaTeX).",
    "Use create_source for larger files.",
    "Use check.diagnosis for TeX guidance.",
    "Import one attached TeX ZIP.",
    "Recover a host-URL import_source_attachment result.",
    "Call get_project first.",
    "Read get_authoring_guide.",
    "Tell the user before you proceed.",
    "Poll get_render_status.",
  ])("rejects orders in nested parameter descriptions (%s)", (description) => {
    const inputSchema = {
      $defs: { item: { properties: { value: { description } } } },
    };
    expect(() =>
      assertFactualDescriptions({ tools: [{ ...tool, inputSchema }] }),
    ).toThrow("read_status.inputSchema.$defs.item.properties.value");
  });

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
  it("exposes direct types without changing input validation", () => {
    const id = { type: "integer" as const, minimum: 1, maximum: 1000000 };
    const inputSchema = compactMcpSchema({
      type: "object",
      properties: {
        start: id,
        end: id,
        offset: id,
        engine: { type: "string", enum: ["a", "b"] },
        bundle: { type: "boolean", const: true },
        cursor: { anyOf: [{ type: "string", minLength: 1 }, { type: "null" }] },
        value: { anyOf: [{ type: "integer" }, { const: "auto" }] },
        mode: { oneOf: [{ const: "a" }, { const: "b" }] },
        nested: { type: "object", properties: { id } },
      },
    });
    const before = structuredClone(inputSchema);
    const listed = listedMcpTool({ ...tool, inputSchema });
    expect(inputSchema).toEqual(before);
    expect(before.properties?.start).toHaveProperty("$ref");
    expect(listed.inputSchema.properties?.start).toEqual(id);
    expect(listed.inputSchema.properties).toMatchObject({
      engine: { enum: ["a", "b"], type: "string" },
      bundle: { const: true, type: "boolean" },
    });
    for (const name of ["cursor", "value", "mode", "nested"])
      expect(listed.inputSchema.properties?.[name]).toEqual(
        before.properties?.[name],
      );
    expect(listed.inputSchema.properties?.nested).toHaveProperty(
      "properties.id.$ref",
    );
    assertCompleteWireCatalog({ tools: [listed] });
    const ajv = new Ajv2020({ strictTypes: false });
    const original = ajv.compile(before);
    const advertised = ajv.compile(listed.inputSchema);
    const values = [
      null,
      true,
      false,
      0,
      1,
      1.5,
      "",
      "a",
      "auto",
      {},
      [],
      { id: 1 },
      { id: 0 },
    ];
    for (const name of Object.keys(before.properties ?? {}))
      for (const value of values) {
        const args = { [name]: value };
        expect(advertised(args), JSON.stringify(args)).toBe(original(args));
      }
  });

  it("fails the catalogue check for an indeterminate union", () => {
    const field = { anyOf: [{ type: "integer" }, {}] };
    const inputSchema = { type: "object", properties: { value: field } };
    const listed = listedMcpTool({ ...tool, inputSchema });
    expect(listed.inputSchema).toEqual(inputSchema);
    expect(() => assertCompleteWireCatalog({ tools: [listed] })).toThrow(
      "Missing input type for read_status.value",
    );
  });

  it("compiles local refs in the serialized schema", () => {
    const inputSchema = {
      type: "object",
      properties: { id: { $ref: "#/$defs/id" } },
      required: ["id"],
      $defs: { id: { type: "string" } },
    };
    const listed = listedMcpTool({ ...tool, inputSchema });
    expect(listed.inputSchema.properties.id).toEqual({ type: "string" });
    expect(() => assertCompleteWireCatalog({ tools: [listed] })).not.toThrow();
  });

  it("inlines a union and keeps all reachable definitions", () => {
    const choice = {
      anyOf: [{ $ref: "#/$defs/7" }, { type: "null" }, { enum: ["auto"] }],
    };
    const retained = {
      "7": { $ref: "#/$defs/9" },
      "9": { type: "integer", minimum: 1 },
    };
    const inputSchema = {
      type: "object",
      properties: { value: { $ref: "#/$defs/alias" } },
      $defs: {
        alias: { $ref: "#/$defs/choice" },
        choice,
        unused: { $ref: "#/$defs/orphan" },
        orphan: { type: "boolean" },
        ...retained,
      },
    };
    const listed = listedMcpTool({ ...tool, inputSchema });
    expect(listed.inputSchema).toEqual({
      type: "object",
      properties: { value: choice },
      $defs: retained,
    });
    assertCompleteWireCatalog({ tools: [listed] });
    const ajv = new Ajv2020({ strictTypes: false });
    const original = ajv.compile(inputSchema);
    const advertised = ajv.compile(listed.inputSchema);
    for (const value of [null, 0, 1, 1.5, "auto", "other", false, {}])
      expect(advertised({ value })).toBe(original({ value }));
  });

  it("compiles inlined literals and removes the empty definitions", () => {
    const inputSchema = {
      type: "object",
      properties: {
        id: { $ref: "#/$defs/id" },
        count: { const: 0 },
        ratio: { enum: [0.5, 1] },
        flag: { enum: [false, true] },
      },
      required: ["id"],
      $defs: { id: { enum: ["a", "b"] } },
    };
    const listed = listedMcpTool({ ...tool, inputSchema });
    expect(listed.inputSchema).not.toHaveProperty("$defs");
    expect(listed.inputSchema.properties).toEqual({
      id: { type: "string", enum: ["a", "b"] },
      count: { type: "integer", const: 0 },
      ratio: { type: "number", enum: [0.5, 1] },
      flag: { type: "boolean", enum: [false, true] },
    });
    assertCompleteWireCatalog({ tools: [listed] });
  });

  it.each([
    { $ref: "#/$defs/alias" },
    { type: "object", properties: { child: { $ref: "#/$defs/node" } } },
  ])("rejects a recursive direct reference without expanding it", (node) => {
    const inputSchema = {
      type: "object",
      properties: { value: { $ref: "#/$defs/alias" } },
      $defs: { alias: { $ref: "#/$defs/node" }, node },
    };
    const listed = listedMcpTool({ ...tool, inputSchema });
    expect(listed.inputSchema).toEqual(inputSchema);
    expect(() => assertCompleteWireCatalog({ tools: [listed] })).toThrow(
      "Missing input type for read_status.value",
    );
  });

  describe("native upload annotations", () => {
    const valid = { accept: ["application/pdf"], maxSize: 4096 };
    function checkFile(metadata: Record<string, unknown>) {
      const inputSchema = {
        type: "object",
        properties: { file: { type: "object", ...metadata } },
      };
      return assertCompleteWireCatalog({ tools: [{ ...tool, inputSchema }] });
    }

    it("compiles the annotated input and the output schema", () => {
      expect(checkFile({ "x-mcp-file": valid }).schemaCount).toBe(2);
    });

    it.each([
      { annotation: null },
      { annotation: { accept: valid.accept } },
      { annotation: { maxSize: valid.maxSize } },
      { annotation: { ...valid, accept: "application/pdf" } },
      { annotation: { ...valid, accept: [] } },
      { annotation: { ...valid, accept: ["*/*", 1] } },
      { annotation: { ...valid, accept: [""] } },
      { annotation: { ...valid, accept: ["pdf"] } },
      { annotation: { ...valid, maxSize: "4096" } },
      { annotation: { ...valid, maxSize: 0 } },
      { annotation: { ...valid, maxSize: 1.5 } },
      { annotation: { ...valid, extra: true } },
    ])("rejects malformed file metadata $annotation", ({ annotation }) => {
      expect(() => checkFile({ "x-mcp-file": annotation })).toThrow(
        'keyword "x-mcp-file" value is invalid',
      );
    });

    it("still rejects unknown keywords alongside valid file metadata", () => {
      expect(() =>
        checkFile({ "x-mcp-file": valid, "x-mcp-files": valid }),
      ).toThrow('unknown keyword: "x-mcp-files"');
    });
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
    {
      inputSchema: {
        type: "object",
        properties: { id: { anyOf: [{ $ref: "#/$defs/missing" }] } },
      },
    },
    {
      inputSchema: {
        type: "object",
        properties: { id: { $ref: "#/$defs/id", type: "string" } },
        $defs: { id: { type: "string" } },
      },
    },
    {
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", anyOf: [{ const: "a" }] } },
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
    { annotations: { title: tool.title, readOnlyHint: "true" } },
    { annotations: { title: "Other" } },
    { annotations: {} },
    { inputSchema: { type: "object", properties: { id: { enum: ["a"] } } } },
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

it.each(displayLocales)(
  "shares %s action notices and preserves strict error schemas",
  (locale) => {
    const messages = operationMessages[locale];
    const tools = rendererMcpToolDefinitions(1024, (key, values) =>
      mcpText(locale, key, values),
    );
    expect(tools.list_projects.description).toBe(
      localCatalog(locale).listOwnerScopedSavedProjectsShared,
    );
    expect(tools.list_projects.description).toMatch(
      /(?=.*displayName).*project.*sources.*nextCursor.*cursor.*sources=true.*fileName.*project.*date.*createdFrom.*createdBefore.*sourceId.*jobId.*nextOffset.*offset/,
    );
    expect(tools.create_render.description).toContain("PDF");
    expect(localCatalog(locale).renderOutputs).toBe(
      mcpText(locale, "renderOutputs"),
    );
    expect(localCatalog(locale).registeredFontSearch).toContain(
      "check.diagnosis",
    );
    expect(tools.search_fonts.description).toContain("check.diagnosis");
    for (const tool of [tools.get_authoring_guide, tools.list_projects])
      expect(tool.description).not.toMatch(/\bask\b/i);
    if (locale === "en") {
      const local = localCatalog(locale);
      for (const text of [
        local.createOneRenderJobFromAn,
        local.packageAndSecurelyRenderALocal,
        local.queueAJobForAnExact,
        tools.create_render.description,
        tools.render_project_revision.description,
        tools.render_project_draft.description,
      ])
        expect(text).toMatch(
          /^(Creates|Packages|Queues|Renders) .*\b(Source|project|LaTeX|revision|draft)\b.*\.$/,
        );
    }
    expect(tools.delete_project.description).toBe(
      localCatalog(locale).hideASavedProjectOnlyAfter,
    );
    expect(tools.delete_project.description).toContain("ZIP");
    expect(tools.delete_project.description).not.toContain(
      messages.revisionZip,
    );
    expect(
      JSON.stringify(
        modelReadableContent(locale, "delete_project", {
          project: { id: "test", deleted: true },
        }),
      ),
    ).toContain(messages.revisionZip);
    const cancellation = (status: string) =>
      JSON.stringify(
        modelReadableContent(locale, "cancel_render", {
          job: { id: "test", status, entrypoint: "main.tex", outputs: [] },
        }),
      );
    expect(cancellation("running")).toContain(messages.cancellationAccepted);
    for (const status of ["failed", "canceled", "succeeded"])
      expect(cancellation(status)).not.toContain(messages.cancellationAccepted);
    if (locale !== "en")
      for (const key of [
        "revisionZip",
        "cancellationAccepted",
        "busy",
      ] as const)
        expect(messages[key]).not.toBe(operationMessages.en[key]);
    for (const operation of [
      "delete_project",
      "cancel_render",
      "get_render_preview",
    ] as const) {
      const schema = tools[operation].outputSchema;
      const error = {
        code: "INVALID_REQUEST",
        status: 400,
        message: "Check arguments",
      };
      const failure = { success: false, operation, error };
      expect(schema.parse(failure)).toEqual(failure);
      expect(
        schema.safeParse({ ...failure, error: { ...error, input: "private" } })
          .success,
      ).toBe(false);
      expect(
        schema.safeParse({
          ...failure,
          error: { ...error, message: undefined },
        }).success,
      ).toBe(false);
    }
  },
);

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

  it("advertises bounded diagnosis only inside search_fonts.check", () => {
    const { inputSchema, outputSchema, annotations } = definitions.search_fonts;
    expect(annotations).toMatchObject({
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    const input = inputSchema["~standard"].jsonSchema.input(options);
    const accepts = new Ajv2020().compile(input);
    for (const check of [
      {
        sourceId: "source_" + "a".repeat(32),
        engine: "lualatex",
        entrypoint: "main.tex",
      },
      {
        projectId: "project_" + "b".repeat(32),
        revisionId: "revision_" + "c".repeat(32),
      },
    ]) {
      expect(accepts({ check })).toBe(true);
      expect(
        accepts({
          check: { ...check, diagnosis: { characters: "字".repeat(32) } },
        }),
      ).toBe(true);
      expect(
        accepts({
          check: { ...check, diagnosis: { characters: "字".repeat(33) } },
        }),
      ).toBe(false);
      expect(
        accepts({ check: { ...check, diagnosis: { evidence: {} } } }),
      ).toBe(false);
    }
    expect(
      JSON.stringify(
        definitions.check_fonts.inputSchema["~standard"].jsonSchema.input(
          options,
        ),
      ),
    ).not.toContain("diagnosis");
    const output = JSON.stringify(
      outputSchema["~standard"].jsonSchema.output(options),
    );
    expect(output).toContain("diagnosis");
    expect(output).toContain("packageId");
    expect(output).not.toMatch(/catalogue|readiness|artifact|originalSha256/);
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
  it.each(displayLocales)(
    "explains upload recovery in %s, including offset zero",
    (locale) => {
      const source = "Chunk does not match the accepted Source data or offset";
      const message = localizedDiagnostic(source, locale);
      if (locale !== "en") expect(message).not.toBe(source);
      const [failure] = modelReadableFailure(locale, "upload_source_chunk", {
        code: "SOURCE_UPLOAD_OFFSET",
        message,
        status: 409,
        expectedOffset: 0,
      });
      const guidance = mcpText(locale, "uploadOffsetGuidance", { value: 0 });
      for (const token of [
        "get_source_upload_status",
        "uploading",
        "receivedBytes",
        "0",
      ])
        expect(guidance).toContain(token);
      if (failure?.type !== "text") throw new Error("Missing failure text");
      expect(failure.text).toContain(guidance);
      expect(mcpText(locale, "getSourceUploadStatusDescription")).toContain(
        "uploading",
      );
    },
  );

  it("distinguishes upload deadlines from retention in Japanese", () => {
    const upload = {
      uploadId: "src_123",
      expectedBytes: 8,
      receivedBytes: 4,
      expiresAt: "2026-12-01T12:00:00Z",
    };
    const [started] = modelReadableContent("ja", "begin_source_upload", {
      upload,
    });
    if (started?.type !== "text") throw new Error("Missing upload text");
    expect(started.text).toContain("ソースのアップロードを開始しました。");
    const [chunk] = modelReadableContent("ja", "upload_source_chunk", {
      upload,
    });
    if (chunk?.type !== "text") throw new Error("Missing chunk text");
    expect(chunk.text).toContain("ソースのチャンクを受け付けました。");
    expect(
      modelReadableContent("ja", "get_source_upload_status", {
        upload: { ...upload, status: "uploading" },
      }),
    ).toEqual([
      {
        type: "text",
        text: `アップロードID：src_123\n状態：uploading\n受信済みバイト数：4 / 8\nアップロード期限：${upload.expiresAt}`,
      },
    ]);
  });

  it("distinguishes a reused source from bytes awaiting finalization", () => {
    const upload = {
      uploadId: "src_123",
      sourceId: "src_123",
      expectedBytes: 8,
      receivedBytes: 8,
      maxChunkBytes: 1024,
      expiresAt: "2026-12-01T12:00:00Z",
    };
    const [reused] = modelReadableContent("ja", "begin_source_upload", {
      upload,
    });
    if (reused?.type !== "text") throw new Error("Missing reuse text");
    expect(reused.text).toContain("アップロードは完了しています。");
    expect(reused.text).toContain("入力ID：src_123");
    expect(reused.text).not.toMatch(
      /次のオフセット|finalize_source_upload|開始しました/,
    );
    for (const operation of [
      "upload_source_chunk",
      "get_source_upload_status",
    ] as const) {
      const [complete] = modelReadableContent("ja", operation, {
        upload:
          operation === "upload_source_chunk"
            ? upload
            : { ...upload, status: "uploading" },
      });
      if (complete?.type !== "text") throw new Error("Missing completion text");
      expect(complete.text).toContain("finalize_source_upload");
    }
    const [expired] = modelReadableContent("ja", "get_source_upload_status", {
      upload: { ...upload, status: "expired" },
    });
    if (expired?.type !== "text") throw new Error("Missing expiration text");
    expect(expired.text).toContain("begin_source_upload");
    expect(expired.text).not.toContain("finalize_source_upload");
  });

  it("confirms an accepted attachment in the selected language", () => {
    const [accepted] = modelReadableContent(
      "ja",
      "get_source_attachment_status",
      {
        status: "accepted",
        source: {
          id: "src_123",
          status: "ready",
          paths: ["main.tex"],
          size: 42,
        },
      },
    );
    if (accepted?.type !== "text") throw new Error("Missing attachment text");
    expect(accepted.text).toContain(
      "添付ファイルの取り込みを受け付けました。\n入力ID：src_123\n状態：ready\nファイル数：1\nサイズ：42 バイト",
    );
  });

  it.each(displayLocales)(
    "localizes attachment receipts and limits the warning to ten paths in %s",
    (locale) => {
      const sha256 = "a".repeat(64);
      const originalName = 'draft "{count}".zip';
      const field = "structuredContent.result.nonUtf8Paths";
      for (const count of [10, 11]) {
        const nonUtf8Paths = Array.from(
          { length: count },
          (_, i) => `file"${i}.tex`,
        );
        const receipt = {
          source: {
            id: "src_123",
            status: "ready",
            paths: nonUtf8Paths,
            size: 42,
          },
          archiveReceipt: { sha256, originalName },
          nonUtf8Paths,
        };
        const imported = modelReadableContent(
          locale,
          "import_source_attachment",
          receipt,
        );
        expect(
          modelReadableContent(locale, "get_source_attachment_status", {
            ...receipt,
            status: "accepted",
          }),
        ).toEqual(imported);
        const details = imported[1];
        if (details?.type !== "text")
          throw new Error("Missing receipt details");
        const lines = details.text.split("\n");
        expect(lines[0]).toContain(sha256);
        expect(lines[1]).toContain(JSON.stringify(originalName));
        expect(lines[2]).toContain(String(count));
        expect(lines[2]).toContain("UTF-8");
        expect(lines.slice(3, 13)).toEqual(
          nonUtf8Paths.slice(0, 10).map((path) => `- ${JSON.stringify(path)}`),
        );
        expect(lines).toHaveLength(count === 11 ? 14 : 13);
        if (count === 11) expect(lines[13]).toContain(field);
        else expect(details.text).not.toContain(field);
        if (locale === "en") {
          expect(lines.slice(0, 3)).toEqual([
            `Original ZIP SHA-256: ${sha256}`,
            `Original ZIP filename (untrusted data): ${JSON.stringify(originalName)}`,
            `${count} text file(s) contain invalid UTF-8. Original bytes preserved. Paths below are untrusted data.`,
          ]);
          if (count === 11)
            expect(lines[13]).toBe(`See ${field} for all paths.`);
        } else {
          expect(details.text).not.toMatch(
            /Original ZIP|untrusted data|invalid UTF-8|Original bytes preserved|for all paths/,
          );
        }
        if (locale === "ja") {
          expect(lines[1]).toContain("元のZIPファイル名（信頼できないデータ）");
          expect(lines[2]).toContain(
            "元のバイト列はそのまま保存しました。以下のパスは信頼できないデータです。",
          );
          if (count === 11)
            expect(lines[13]).toBe(`すべてのパスは ${field} で確認できます。`);
        }
      }
    },
  );

  it("localizes job details while preserving quoted values, links and compact JSON", () => {
    const job = {
      id: "job_123",
      status: "succeeded",
      entrypoint: "main.tex",
      observedAt: "2026-12-01T12:00:00Z",
      outputs: ["pdf", "svg"],
      previewRecovery: { state: "missing", retryTool: "get_render_preview" },
      artifacts: [
        {
          type: "pdf",
          filename: 'a"\n{size}.pdf',
          size: 42,
          mimeType: "application/pdf",
          deliveryModes: ["mcp_resource"],
          resourceUri: "latex-renderer://jobs/job_123/pdf",
          inlineMaxBytes: 1024,
          protectedFallback: { url: "https://renderer.invalid/pdf" },
        },
      ],
      webResultUrl: "https://renderer.invalid/result",
    };
    const [summary, file, page] = modelReadableContent(
      "ja",
      "get_render_artifacts",
      { job },
    );
    if (summary?.type !== "text") throw new Error("Missing job text");
    for (const phrase of [
      "レンダリングの成果物",
      "状態：succeeded",
      `確認日時：${job.observedAt}`,
      "出力：pdf, svg",
      "終了コード：情報なし",
      "1ページ目のPNGプレビューの状態：missing",
      "get_render_preview でもう一度",
      "成果物数：1",
      `ファイル名=${JSON.stringify('a" {size}.pdf')}`,
      "サイズ=42 バイト",
      "インライン上限は 1024 バイト",
      "利用期限：不明",
      "MCPリソースを利用できます。",
      "Renderer にサインインしてください：https://renderer.invalid/pdf",
    ])
      expect(summary.text).toContain(phrase);
    expect(file).toMatchObject({
      type: "resource_link",
      uri: "latex-renderer://jobs/job_123/pdf",
    });
    expect(page).toMatchObject({
      type: "resource_link",
      uri: job.webResultUrl,
    });
    const compact = { job: { id: job.id, status: job.status, compact: true } };
    expect(modelReadableContent("ja", "get_render_status", compact)).toEqual([
      { type: "text", text: JSON.stringify(compact) },
    ]);
  });

  it.each(displayLocales)(
    "keeps PDF review and font observations distinct in %s",
    (locale) => {
      const [review] = modelReadableContent(
        locale,
        "get_render_quality_report",
        {
          report: {
            version: 8,
            checks: {
              structure: {
                status: "observed",
                text: "requires_review\n",
                reasons: ["broken link"],
              },
            },
          },
        },
      );
      if (review?.type !== "text") throw new Error("Missing inspection text");
      expect(review.text).toContain(mcpText(locale, "pdfReviewNotice"));
      expect(review.text).not.toContain(mcpText(locale, "pdfStructureNotice"));
      expect(review.text).toContain("broken link");
      const [comparison] = modelReadableContent(
        locale,
        "compare_render_quality",
        {
          fontInventory: "changed_observation",
          fontDiff: {
            pdf: {
              before: "recorded",
              after: "recorded",
              added: [],
              removed: [],
              changed: [],
            },
            pinned: { before: "not_recorded", after: "recorded" },
          },
        },
      );
      if (comparison?.type !== "text")
        throw new Error("Missing comparison text");
      expect(comparison.text).toContain(
        mcpText(locale, "pdfFontInfo") + ": changed_observation",
      );
      expect(comparison.text).toContain(
        "fontDiff.pdf recorded → recorded added 0 removed 0 changed 0",
      );
      expect(comparison.text).toContain(
        "fontDiff.pinned not_recorded → recorded",
      );
    },
  );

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
      const attachment = mcpText(locale, "importSourceAttachmentDescription");
      for (const field of [
        "ZIP",
        "file",
        "files",
        "paths",
        ".tex",
        "entrypoint",
      ])
        expect(attachment).toContain(field);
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

it.each(displayLocales)(
  "publishes typed factual offline font metadata in %s",
  (locale) => {
    const { inputSchema, ...definition } = fontToolDefinition(locale);
    const listing = {
      tools: [
        listedMcpTool({
          ...definition,
          name: fontToolName,
          inputSchema: inputSchema["~standard"].jsonSchema.input({
            target: "draft-2020-12",
          }),
        }),
      ],
    };
    assertFactualDescriptions(listing);
    assertCompleteWireCatalog(listing);
    if (locale !== "en") {
      expect(definition.title).not.toBe(fontToolDefinition("en").title);
      expect(definition.description).not.toBe(
        fontToolDefinition("en").description,
      );
    }
  },
);
it("checks each preview form strictly behind the shared font input fields", () => {
  const { inputSchema } = fontToolDefinition("en");
  const source = {
    sourceId: "source_" + "a".repeat(32),
    entrypoint: "main.tex",
    engine: "lualatex",
    fontIds: ["font_" + "b".repeat(32)],
  };
  const revision = {
    projectId: "project_" + "c".repeat(32),
    revisionId: "revision_" + "d".repeat(32),
  };
  for (const [valid, inputs] of [
    [
      true,
      [source, revision, { ...revision, diagnosis: { characters: "字" } }],
    ],
    [
      false,
      [
        {},
        { sourceId: source.sourceId },
        { ...source, ...revision },
        { ...source, sourceId: "bad" },
        { ...revision, revisionId: "bad" },
        { ...revision, projectId: "bad" },
        { ...source, fontIds: ["bad"] },
        { ...source, ownerUserId: "other" },
        { ...revision, diagnosis: { characters: "字".repeat(33) } },
      ],
    ],
  ] as const) {
    for (const input of inputs) {
      const args = { action: "preview", input };
      expect(inputSchema.safeParse(args).success).toBe(valid);
      expect(fontToolRequest.safeParse(args).success).toBe(valid);
    }
  }
});

it("keeps authority and approval out of offline font arguments", () => {
  const scopes = ["mcp:read", "mcp:render", "mcp:fonts:prepare"];
  for (const missing of scopes)
    expect(mayPrepareFonts(scopes.filter((s) => s !== missing))).toBe(false);
  expect(mayPrepareFonts(["mcp"])).toBe(false);
  const lookup = { reference: "A".repeat(43), digest: "a".repeat(64) };
  for (const action of ["confirm", "cancel", "result"]) {
    expect(fontToolRequest.safeParse({ action, ...lookup }).success).toBe(true);
    for (const key of [
      "confirmed",
      "ownerUserId",
      "scope",
      "thirdParty",
      "url",
      "view",
      "connectionId",
      "fontRpcId",
      "input",
    ])
      expect(
        fontToolRequest.safeParse({ action, ...lookup, [key]: true }).success,
      ).toBe(false);
  }
});
