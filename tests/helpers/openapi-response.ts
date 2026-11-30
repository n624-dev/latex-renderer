import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { expect } from "vitest";
import { readOpenApi } from "./http-route-contract.js";

type Media = { schema?: { type?: string; format?: string } };
type ResponseDefinition = {
  $ref?: string;
  content?: Record<string, Media>;
  headers?: Record<string, { required?: boolean; schema: { type?: string } }>;
};

export function responseContract(surface: "admin" | "gateway" | "renderer") {
  const doc = readOpenApi(`openapi/${surface}.openapi.yaml`) as {
    paths: Record<
      string,
      Record<string, { responses: Record<string, ResponseDefinition> }>
    >;
    components: { responses: Record<string, ResponseDefinition> };
  };
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats.default(ajv);

  function validate(schema: object, value: unknown, label: string) {
    const check = ajv.compile({ components: doc.components, allOf: [schema] });
    const valid = check(value);
    expect(valid, `${label}: ${ajv.errorsText(check.errors)}`).toBe(true);
  }

  return async (operation: string, response: Response, status: number) => {
    const [method = "", path = ""] = operation.split(" ");
    const label = `${surface} ${operation} ${status}`;
    expect(response.status, label).toBe(status);
    const entry = doc.paths[path]?.[method.toLowerCase()]?.responses[status];
    if (!entry) throw new Error(`Missing OpenAPI response for ${label}`);
    const definition = entry.$ref
      ? doc.components.responses[
          entry.$ref.replace(/^#\/components\/responses\//, "")
        ]
      : entry;
    if (!definition)
      throw new Error(
        `Unresolved response reference for ${label}: ${entry.$ref}`,
      );

    for (const [name, header] of Object.entries(definition.headers ?? {})) {
      const value = response.headers.get(name);
      if (value === null && !header.required) continue;
      validate(
        header.schema,
        header.schema.type === "integer" && value !== null
          ? Number(value)
          : value,
        `${label} header ${name}`,
      );
    }

    const copy = response.clone();
    if (!definition.content) {
      expect(await copy.text(), `${label} body with no declared content`).toBe(
        "",
      );
      return undefined;
    }
    const media = copy.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
    const schema = definition.content[media]?.schema;
    if (!schema)
      throw new Error(`Missing response schema for ${label} (${media})`);
    if (schema.type === "string" && schema.format === "binary") {
      const bytes = Buffer.from(await copy.arrayBuffer());
      expect(bytes.length, `${label} binary body`).toBeGreaterThan(0);
      return bytes;
    }
    const body: unknown = await copy.json();
    validate(schema, body, label);
    return body;
  };
}
