import type { z } from "zod";
import { withMcpInputErrors } from "./mcp-input-error.js";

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

// The SDK advertises JSON Schema separately from its Standard Schema validator.
// Keep the envelope strict and the required scalar types immediately inside
// result and error. Deeper fields still advertise names, annotations, literals
// and array structure. Zod validates the complete result on the server.
function outputShape(schema: JsonSchema, nested = false): JsonSchema {
  if (schema.not || schema.if || (schema.oneOf && schema.anyOf)) return schema;
  const result = mapSubschemas(schema, (child) => outputShape(child, true));
  if (result.properties) {
    // Below result and error the properties describe the object.
    if (nested) delete result.type;
    const required = new Set(result.required);
    for (const [name, field] of Object.entries(result.properties)) {
      if (typeof field === "boolean") continue;
      if ((nested || !required.has(name)) && plainScalar(field))
        result.properties[name] = {};
    }
    delete result.required;
    if (result.additionalProperties === false)
      delete result.additionalProperties;
  }
  if (
    typeof result.items === "object" &&
    !Array.isArray(result.items) &&
    plainScalar(result.items)
  )
    delete result.items;
  // Relaxed variants may overlap even when their full schemas are disjoint.
  if (result.oneOf) {
    result.anyOf = result.oneOf;
    delete result.oneOf;
  }
  if (result.type === "string") delete result.enum;
  delete result.minimum;
  delete result.exclusiveMinimum;
  delete result.maximum;
  delete result.exclusiveMaximum;
  delete result.minItems;
  delete result.maxItems;
  delete result.minLength;
  delete result.maxLength;
  delete result.pattern;
  delete result.format;
  return simplify(foldNullable(result));
}

function plainScalar(field: JsonSchema): boolean {
  return (
    !!field.type &&
    Object.keys(field).length === 1 &&
    !field.type.includes("object") &&
    !field.type.includes("array")
  );
}

// Only fold the simple unions emitted by Zod. A constraint such as a sibling
// enum or a nested composition could otherwise reject the null branch.
function foldNullable(schema: JsonSchema): JsonSchema {
  const [value, nil] = schema.anyOf ?? [];
  if (
    schema.anyOf?.length !== 2 ||
    !value ||
    nil?.type !== "null" ||
    Object.keys(nil).length !== 1 ||
    !Object.keys(schema).every(
      (key) => key === "anyOf" || key === "description",
    )
  )
    return schema;

  if (value.const !== undefined && Object.keys(value).length === 1) {
    delete schema.anyOf;
    return { ...schema, enum: [value.const, null] };
  }
  // A nested properties-only schema already accepts null.
  if (value.properties && Object.keys(value).length === 1) {
    delete schema.anyOf;
    return { ...schema, ...value };
  }
  if (
    typeof value.type === "string" &&
    value.type !== "null" &&
    Object.keys(value).every((key) =>
      ["type", "items", "properties", "additionalProperties"].includes(key),
    )
  ) {
    delete schema.anyOf;
    return { ...schema, ...value, type: [value.type, "null"] };
  }
  return schema;
}

function simplify(result: JsonSchema): JsonSchema {
  if (
    (result.const != null && typeof result.const === result.type) ||
    (result.type === "string" &&
      result.enum?.every((value) => typeof value === "string"))
  )
    delete result.type;
  // Object keys are always strings.
  if (
    typeof result.propertyNames === "object" &&
    result.propertyNames.type === "string" &&
    Object.keys(result.propertyNames).length === 1
  )
    delete result.propertyNames;
  return result;
}

function simplifySchema(schema: JsonSchema): JsonSchema {
  return simplify(mapSubschemas(schema, simplifySchema));
}

// Each advertised schema is independently usable. Share identical
// fragments through local references while keeping the root fields in place.
export function compactMcpSchema(source: JsonSchema): JsonSchema {
  return compactSchema(source, simplifySchema);
}

function compactSchema(
  source: JsonSchema,
  transform: (schema: JsonSchema) => JsonSchema,
): JsonSchema {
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

  const schema = mapSubschemas(input, transform);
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
          standard.jsonSchema[io](options),
          io === "output" ? outputShape : simplifySchema,
        ),
    },
  };
  return schema;
}

export function compactMcpOutputJsonSchema<T extends z.ZodType>(schema: T): T {
  return compactMcpJsonSchema(schema, "output");
}

const compactedInputs = new WeakSet<z.ZodType>();
export function compactMcpInputJsonSchema<T extends z.ZodType>(schema: T): T {
  if (!compactedInputs.has(schema)) {
    compactMcpJsonSchema(schema, "input");
    withMcpInputErrors(schema);
    compactedInputs.add(schema);
  }
  return schema;
}
