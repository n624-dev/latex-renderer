import type { z } from "zod";

type JsonSchema = z.core.JSONSchema.JSONSchema;

function mapSubschemas(
  schema: JsonSchema,
  map: (child: JsonSchema) => JsonSchema,
): JsonSchema {
  const result = { ...schema };
  const mapChild = (child: JsonSchema | boolean) =>
    typeof child === "boolean" ? child : map(child);

  for (const key of ["properties", "patternProperties", "dependentSchemas"] as const) {
    const properties = schema[key];
    if (properties)
      result[key] = Object.fromEntries(
        Object.entries(properties).map(([name, child]) => [name, mapChild(child)]),
      );
  }
  for (const key of ["allOf", "anyOf", "oneOf"] as const)
    if (schema[key]) result[key] = schema[key].map(map);
  for (const key of ["items", "propertyNames", "additionalProperties", "not"] as const) {
    const child = schema[key];
    if (child && typeof child === "object" && !Array.isArray(child))
      result[key] = map(child);
  }
  return result;
}

// Each advertised output schema is independently usable. Share identical
// fragments through local references while keeping the root fields in place.
function compactOutput(schema: JsonSchema): JsonSchema {
  const original = JSON.stringify(schema);
  // Keep existing reference scopes and pointers intact.
  if (/"\$(?:id|ref|defs|anchor|dynamicAnchor|dynamicRef)":/.test(original))
    return schema;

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
  result.$defs = defs;
  return JSON.stringify(result).length < original.length ? result : schema;
}

export function compactMcpOutputJsonSchema<T extends z.ZodType>(schema: T): T {
  const standard = schema["~standard"];
  schema["~standard"] = {
    ...standard,
    jsonSchema: {
      ...standard.jsonSchema,
      output: (options) => compactOutput(standard.jsonSchema.output(options)),
    },
  };
  return schema;
}
