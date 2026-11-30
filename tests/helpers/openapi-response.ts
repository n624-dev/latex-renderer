import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { expect } from "vitest";
import { readOpenApi } from "./http-route-contract.js";

type Surface = "admin" | "app" | "gateway" | "renderer";
type ResponseDefinition = {
  $ref?: string;
  content?: Record<string, { schema?: { type?: string; format?: string } }>;
  headers?: Record<string, { required?: boolean; schema: { type?: string } }>;
};
type OpenApiDocument = {
  paths: Record<
    string,
    Record<string, { responses: Record<string, ResponseDefinition> }>
  >;
  components: { responses: Record<string, ResponseDefinition> };
};

export function responseContract(surface: Surface) {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats.default(ajv);
  const id = (name: Surface) => `https://openapi.example/${name}.openapi.yaml`;
  const read = (name: Surface) =>
    readOpenApi(`openapi/${name}.openapi.yaml`) as OpenApiDocument;
  const doc = read(surface);
  ajv.addSchema(doc, id(surface));
  if (surface === "app") ajv.addSchema(read("gateway"), id("gateway"));
  const pointerSegment = (segment: string) =>
    segment.replaceAll("~", "~0").replaceAll("/", "~1");

  return async (operation: string, response: Response, status: number) => {
    const [method = "", path = ""] = operation.split(" ");
    const label = `${surface} ${operation} ${status}`;
    expect(response.status, label).toBe(status);
    const responses = doc.paths[path]?.[method.toLowerCase()]?.responses;
    const code = responses?.[status] ? String(status) : "default";
    const entry = status >= 400 ? responses?.[code] : responses?.[status];
    if (!entry) throw new Error(`Missing OpenAPI response for ${label}`);
    const pointer =
      entry.$ref ??
      `#/paths/${pointerSegment(path)}/${method.toLowerCase()}/responses/${code}`;
    const definition = entry.$ref
      ? doc.components.responses[
          entry.$ref.replace(/^#\/components\/responses\//, "")
        ]
      : entry;
    if (!definition)
      throw new Error(`Unresolved response reference for ${label}: ${pointer}`);

    function validate(location: string, value: unknown, detail: string) {
      const uri = id(surface) + pointer + location;
      const check = ajv.getSchema(uri) ?? ajv.compile({ $ref: uri });
      expect(check(value), `${detail}: ${ajv.errorsText(check.errors)}`).toBe(
        true,
      );
    }

    for (const [name, header] of Object.entries(definition.headers ?? {})) {
      const value = response.headers.get(name);
      if (value === null && !header.required) continue;
      validate(
        `/headers/${pointerSegment(name)}/schema`,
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
    const location = `/content/${pointerSegment(media)}/schema`;
    const body: unknown =
      media === "application/json" ? await copy.json() : await copy.text();
    validate(location, body, label);
    return body;
  };
}
