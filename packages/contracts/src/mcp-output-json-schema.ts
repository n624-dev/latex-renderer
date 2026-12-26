import type { z } from "zod";

type JsonSchema = z.core.JSONSchema.JSONSchema;

function mapSubschemas(
  schema: JsonSchema,
  map: (child: JsonSchema) => JsonSchema,
): JsonSchema {
  const result = { ...schema };
  const mapChild = (child: JsonSchema | boolean) =>
    typeof child === "boolean" ? child : map(child);

  for (const key of [
    "properties",
    "patternProperties",
    "dependentSchemas",
  ] as const) {
    const properties = schema[key];
    if (properties)
      result[key] = Object.fromEntries(
        Object.entries(properties).map(([name, child]) => [
          name,
          mapChild(child),
        ]),
      );
  }
  for (const key of ["allOf", "anyOf", "oneOf"] as const)
    if (schema[key]) result[key] = schema[key].map(map);
  for (const key of [
    "items",
    "propertyNames",
    "additionalProperties",
    "not",
  ] as const) {
    const child = schema[key];
    if (child && typeof child === "object" && !Array.isArray(child))
      result[key] = map(child);
  }
  return result;
}

function omitRedundantStringType(schema: JsonSchema): JsonSchema {
  const result = mapSubschemas(schema, omitRedundantStringType);
  // String literals and string-only enums already constrain the value's type.
  if (
    result.type === "string" &&
    (typeof result.const === "string" ||
      result.enum?.every((value) => typeof value === "string"))
  )
    delete result.type;
  return result;
}

function omitSafeIntegerBounds(schema: JsonSchema): JsonSchema {
  const result = mapSubschemas(schema, omitSafeIntegerBounds);
  // Zod adds these bounds to every integer. The server checks results with Zod.
  if (result.type === "integer") {
    if (result.minimum === Number.MIN_SAFE_INTEGER) delete result.minimum;
    if (result.maximum === Number.MAX_SAFE_INTEGER) delete result.maximum;
  }
  return result;
}

// Each advertised schema is independently usable. Share identical
// fragments through local references while keeping the root fields in place.
function compactSchema(source: JsonSchema): JsonSchema {
  // MCP uses JSON Schema 2020-12 when the dialect is omitted.
  const input = { ...source };
  if (input.$schema === "https://json-schema.org/draft/2020-12/schema")
    delete input.$schema;
  // Keep existing reference scopes and pointers intact.
  if (
    /"\$(?:id|ref|defs|anchor|dynamicAnchor|dynamicRef)":/.test(
      JSON.stringify(source),
    )
  )
    return input;

  const schema = mapSubschemas(input, omitRedundantStringType);
  const original = JSON.stringify(schema);

  const encodings = new WeakMap<JsonSchema, string>();
  const counts = new Map<string, number>();
  const count = (child: JsonSchema): JsonSchema => {
    const encoding = JSON.stringify(child);
    encodings.set(child, encoding);
    counts.set(encoding, (counts.get(encoding) ?? 0) + 1);
    mapSubschemas(child, count);
    return child;
  };
  mapSubschemas(schema, count);

  const defs: Record<string, JsonSchema> = {};
  const refs = new Map<string, JsonSchema>();
  const replace = (child: JsonSchema): JsonSchema => {
    const encoding = encodings.get(child);
    if (encoding === undefined) return child;
    const ref = refs.get(encoding);
    if (ref) return ref;
    const body = mapSubschemas(child, replace);
    const key = String(refs.size);
    const reference = { $ref: `#/$defs/${key}` };
    const count = counts.get(encoding) ?? 0;
    const bodyLength = JSON.stringify(body).length;
    const refLength = JSON.stringify(reference).length;
    if ((count - 1) * bodyLength <= count * refLength + key.length + 4)
      return body;

    defs[key] = body;
    refs.set(encoding, reference);
    return reference;
  };
  const result = mapSubschemas(schema, replace);
  if (refs.size === 0) return schema;

  // Replacing a repeated parent can leave its children with fewer references
  // than the original count. Inline definitions whose references now cost more.
  const uses = new Map<string, number>();
  const collectUses = (child: JsonSchema): JsonSchema => {
    const ref = child.$ref;
    if (ref) uses.set(ref, (uses.get(ref) ?? 0) + 1);
    mapSubschemas(child, collectUses);
    return child;
  };
  collectUses(result);
  Object.values(defs).forEach(collectUses);
  const inline = new Map<string, JsonSchema>();
  for (const [key, body] of Object.entries(defs)) {
    const ref = `#/$defs/${key}`;
    const count = uses.get(ref) ?? 0;
    const bodyLength = JSON.stringify(body).length;
    const refLength = JSON.stringify({ $ref: ref }).length;
    if ((count - 1) * bodyLength <= count * refLength + key.length + 4)
      inline.set(ref, body);
  }
  const expand = (child: JsonSchema): JsonSchema => {
    const body = child.$ref && inline.get(child.$ref);
    return mapSubschemas(body || child, expand);
  };
  const expanded = expand(result);
  const retained = Object.entries(defs).filter(
    ([key]) => !inline.has(`#/$defs/${key}`),
  );
  if (retained.length)
    expanded.$defs = Object.fromEntries(
      retained.map(([key, body]) => [key, expand(body)]),
    );
  result.$defs = defs;
  const compacted =
    JSON.stringify(expanded).length < JSON.stringify(result).length
      ? expanded
      : result;
  return JSON.stringify(compacted).length < original.length
    ? compacted
    : schema;
}

function compactMcpJsonSchema<T extends z.ZodType>(
  schema: T,
  io: "input" | "output",
): T {
  const standard = schema["~standard"];
  schema["~standard"] = {
    ...standard,
    jsonSchema: {
      ...standard.jsonSchema,
      [io]: (options: Parameters<typeof standard.jsonSchema.input>[0]) =>
        compactSchema(
          io === "output"
            ? omitSafeIntegerBounds(standard.jsonSchema.output(options))
            : standard.jsonSchema.input(options),
        ),
    },
  };
  return schema;
}

export function compactMcpOutputJsonSchema<T extends z.ZodType>(schema: T): T {
  return compactMcpJsonSchema(schema, "output");
}

const compactedInputs = new WeakSet<z.ZodType>();
export function compactMcpInputJsonSchema(schema: z.ZodType): void {
  if (compactedInputs.has(schema)) return;
  compactMcpJsonSchema(schema, "input");
  compactedInputs.add(schema);
}
