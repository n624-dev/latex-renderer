import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
export {
  McpServer,
  SUPPORTED_PROTOCOL_VERSIONS,
  createMcpHandler,
} from "@modelcontextprotocol/server";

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
  const validator = new Ajv2020({ strictSchema: true, strictTypes: false }),
    names = new Set<string>();
  addFormats.default(validator);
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
