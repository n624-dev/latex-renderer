import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
export {
  McpServer,
  SUPPORTED_PROTOCOL_VERSIONS,
  createMcpHandler,
} from "@modelcontextprotocol/server";

const behaviourOrders = [
  /(?:^|[.!?]\s+)(?:render with inlineSource|use check\.diagnosis|import one attached|recover a host-URL)\b/i,
  /\bask (?:first|again|the user)\b/i,
  /\b(?:tell the user|the (?:user|owner) confirms|before you|you must)\b/i,
  /\b(?:after (?:explicit )?(?:user )?(?:approval|confirmation)|after the user makes)\b/i,
  /\b(?:offer a PDF download|explain the effect|record any unperformed checks)\b/i,
  /\b(?:treat .+ as untrusted|do not call|preview first)\b/i,
  /(?:^|[.!?]\s+)(?:use|call|poll|check|read|pass)\s+\w+_\w+\b/i,
  /\b(?:call \w+ first|pass [^.]+ to \w+_\w+|check [^.]+ with \w+_\w+)\b/i,
  /\bread overview\b/i,
  /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/u,
];

export function assertFactualDescriptions(result: unknown): void {
  if (!object(result) || !Array.isArray(result.tools) || !result.tools.length)
    throw new Error("Missing tools/list catalogue");

  function inspect(value: unknown, path: string): void {
    if (!object(value) && !Array.isArray(value)) return;
    for (const [key, child] of Object.entries(value)) {
      if (
        key === "description" &&
        typeof child === "string" &&
        behaviourOrders.some((pattern) => pattern.test(child))
      )
        throw new Error(`Unexpected instruction in ${path}: ${child}`);
      inspect(child, `${path}.${key}`);
    }
  }

  for (const tool of result.tools) {
    if (!object(tool) || typeof tool.description !== "string")
      throw new Error("Missing tool description");
    const { description, inputSchema } = tool;
    inspect({ description, inputSchema }, String(tool.name));
  }
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Count the entire JSON-RPC reply, including the envelope and any metadata.
export function assertCatalogHeadroom(
  reply: { result: { tools?: readonly { name: string }[] } },
  wire = JSON.stringify(reply),
): void {
  const bytes = Buffer.byteLength(wire);
  const limit = 256 * 1024;
  if (bytes < limit * 0.9) return;
  const largest = (reply.result.tools ?? [])
    .map((tool) => ({
      name: tool.name,
      bytes: Buffer.byteLength(JSON.stringify(tool)),
    }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 5)
    .map(({ name, bytes }) => `${name} (${bytes} bytes)`);
  throw new Error(
    `tools/list uses ${bytes} of ${limit} bytes (at least 90%). The largest tools are ${largest.join(", ")}.`,
  );
}

// Clients compile patterns with their own engine, some with Python's `re`. One
// unreadable pattern makes ChatGPT refuse every tool of the server.
function assertPortablePatterns(value: unknown): void {
  if (Array.isArray(value)) value.forEach(assertPortablePatterns);
  if (!object(value)) return;
  const patterns = [
    ...(typeof value.pattern === "string" ? [value.pattern] : []),
    ...(object(value.patternProperties)
      ? Object.keys(value.patternProperties)
      : []),
  ];
  for (const pattern of patterns)
    if (
      /\\[pPcukGhHRKXzQE]|\(\?<(?![=!])|\(\?[^:=!<]|\[[^\]]*(?:&&|--)/.test(
        pattern,
      )
    )
      throw new Error(`Tool schema pattern is not portable: ${pattern}`);
  Object.values(value).forEach(assertPortablePatterns);
}

function hasType(type: unknown): boolean {
  return (
    typeof type === "string" ||
    (Array.isArray(type) &&
      type.length > 0 &&
      type.every((member) => typeof member === "string"))
  );
}

function knownBranch(branch: unknown, defs: unknown): boolean {
  const seen = new Set<string>();
  while (object(branch) && typeof branch.$ref === "string") {
    const ref = branch.$ref;
    if (!ref.startsWith("#/$defs/") || seen.has(ref) || !object(defs))
      return false;
    seen.add(ref);
    branch = defs[ref.slice("#/$defs/".length)];
  }
  return (
    object(branch) &&
    (hasType(branch.type) ||
      (Array.isArray(branch.enum) && branch.enum.length > 0) ||
      Object.hasOwn(branch, "const"))
  );
}

function directInput(field: unknown, defs: unknown): boolean {
  if (!object(field) || "$ref" in field) return false;
  if (!("anyOf" in field || "oneOf" in field)) return hasType(field.type);
  const branches = field.anyOf ?? field.oneOf;
  return (
    !("type" in field) &&
    Array.isArray(branches) &&
    branches.length > 0 &&
    branches.every((branch) => knownBranch(branch, defs))
  );
}

export function assertToolListingMetadata(result: unknown): void {
  if (!object(result) || !Array.isArray(result.tools))
    throw new Error("Missing tools/list result");
  for (const tool of result.tools) {
    if (
      !object(tool) ||
      typeof tool.title !== "string" ||
      !object(tool.annotations) ||
      tool.annotations.title !== tool.title ||
      !object(tool.inputSchema)
    )
      throw new Error("Expected matching tool and annotation titles");
    const properties = tool.inputSchema.properties ?? {};
    for (const [name, field] of Object.entries(properties)) {
      if (!directInput(field, tool.inputSchema.$defs))
        throw new Error(`Missing input type for ${String(tool.name)}.${name}`);
    }
  }
}

// Test-only: compile the schemas actually serialized by the SDK, not the source
// Zod definitions. No runtime schema cache or new dependency is added.
export function assertCompleteWireCatalog(result: unknown): {
  toolCount: number;
  schemaCount: number;
  bytes: number;
} {
  if (
    !object(result) ||
    !Array.isArray(result.tools) ||
    result.tools.length === 0 ||
    result.nextCursor !== undefined
  )
    throw new Error("Expected one complete nonempty tools/list page");
  assertToolListingMetadata(result);
  const validator = new Ajv2020({ strictSchema: true, strictTypes: false }),
    names = new Set<string>();
  addFormats.default(validator);
  // Native uploads attach file metadata to both properties and array items.
  validator.addKeyword({
    keyword: "x-mcp-file",
    metaSchema: {
      type: "object",
      required: ["accept", "maxSize"],
      additionalProperties: false,
      properties: {
        accept: {
          type: "array",
          minItems: 1,
          items: { type: "string", pattern: "^[^\\s/]+/[^\\s/]+$" },
        },
        maxSize: { type: "integer", minimum: 1 },
      },
    },
  });
  let schemaCount = 0;
  for (const value of result.tools) {
    if (
      !object(value) ||
      typeof value.name !== "string" ||
      !/^[A-Za-z0-9_.-]{1,128}$/.test(value.name) ||
      names.has(value.name) ||
      typeof value.description !== "string" ||
      value.description.trim().length === 0 ||
      (value.title !== undefined &&
        (typeof value.title !== "string" || value.title.trim().length === 0))
    )
      throw new Error("Invalid or duplicate tool metadata");
    names.add(value.name);
    if (value.annotations !== undefined) {
      if (!object(value.annotations))
        throw new Error("Tool annotations must be an object");
      for (const key of [
        "readOnlyHint",
        "destructiveHint",
        "idempotentHint",
        "openWorldHint",
      ])
        if (
          value.annotations[key] !== undefined &&
          typeof value.annotations[key] !== "boolean"
        )
          throw new Error("Invalid tool annotation type");
    }
    for (const key of ["inputSchema", "outputSchema"]) {
      if (key === "outputSchema" && value[key] === undefined) continue;
      const schema = value[key];
      if (!object(schema) || schema.type !== "object")
        throw new Error("Tool schema must have an object root");
      if (
        schema.required !== undefined &&
        (!Array.isArray(schema.required) ||
          schema.required.some(
            (name: unknown) =>
              typeof name !== "string" ||
              !object(schema.properties) ||
              !Object.hasOwn(schema.properties, name),
          ))
      )
        throw new Error("Tool required properties are inconsistent");
      // Includes unresolved $ref and unsupported dialect failures. Validation
      // callbacks are compiled, but tool actions are never invoked.
      validator.compile(schema);
      assertPortablePatterns(schema);
      schemaCount++;
    }
  }
  return {
    toolCount: names.size,
    schemaCount,
    bytes: Buffer.byteLength(JSON.stringify(result)),
  };
}
