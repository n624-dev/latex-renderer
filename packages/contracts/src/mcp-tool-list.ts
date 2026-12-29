import type { z } from "zod";

type Schema = z.core.JSONSchema.JSONSchema;
type ListedTool = {
  name: string;
  title?: string | undefined;
  annotations?: object | undefined;
  inputSchema: object;
};

type Definitions = NonNullable<Schema["$defs"]>;
const prefix = "#/$defs/";

// Follow references from the live schema, including those inside retained
// definitions. Unreachable definitions cannot keep one another alive.
function referencedKeys(schema: Schema, defs: Definitions): Set<string> {
  const keys = new Set<string>();
  function visit(value: unknown) {
    if (!value || typeof value !== "object") return;
    if ("$ref" in value && typeof value.$ref === "string") {
      if (value.$ref.startsWith(prefix)) {
        const key = value.$ref.slice(prefix.length);
        if (!keys.has(key) && Object.hasOwn(defs, key)) {
          keys.add(key);
          visit(defs[key]);
        }
      }
    }
    for (const child of Object.values(value)) visit(child);
  }
  visit(schema);
  return keys;
}

function directProperty(field: Schema, defs: Definitions): Schema {
  let source = field;
  while (source.$ref) {
    // The compactor emits bare local references. Never discard a sibling
    // constraint or partially expand a recursive definition.
    if (!source.$ref.startsWith(prefix) || Object.keys(source).length !== 1)
      return field;
    const key = source.$ref.slice(prefix.length);
    const target = defs[key];
    if (
      !Object.hasOwn(defs, key) ||
      typeof target !== "object" ||
      referencedKeys(target, defs).has(key)
    )
      return field;
    source = target;
  }
  if (source.type || source.anyOf || source.oneOf) return source;
  const values = source.enum ?? [source.const];
  const types = new Set<"string" | "number" | "integer" | "boolean">();
  for (const value of values) {
    const kind = typeof value;
    if (kind !== "string" && kind !== "number" && kind !== "boolean")
      return source;
    types.add(Number.isInteger(value) ? "integer" : kind);
  }
  if (types.has("number")) types.delete("integer");
  const [first] = types;
  if (!first) return source;
  return { ...source, type: types.size === 1 ? first : [...types] };
}

// Format the final listing after localization, reference sealing and compaction.
export function listedMcpTool<T extends ListedTool>(tool: T): T {
  const inputSchema: Schema = { ...tool.inputSchema };
  const defs = inputSchema.$defs ?? {};
  delete inputSchema.$defs;
  if (inputSchema.properties) {
    inputSchema.properties = Object.fromEntries(
      Object.entries(inputSchema.properties).map(([name, field]) => [
        name,
        typeof field === "boolean" ? field : directProperty(field, defs),
      ]),
    );
  }
  if (Object.keys(defs).length) {
    const used = referencedKeys(inputSchema, defs);
    if (used.size)
      inputSchema.$defs = Object.fromEntries(
        Object.entries(defs).filter(([key]) => used.has(key)),
      );
  }
  return {
    ...tool,
    annotations: { ...tool.annotations, title: tool.title },
    inputSchema,
  };
}

// Keep schema generation and execution in the SDK. Filter only the listing
// so a cached tool still receives the permission challenge.
export function installMcpToolList(
  protocol: { setRequestHandler: (...args: never[]) => void },
  visible: (name: string) => boolean = () => true,
) {
  const register = protocol.setRequestHandler.bind(protocol);
  protocol.setRequestHandler = new Proxy(register, {
    apply(target, receiver, args: unknown[]) {
      if (args[0] === "tools/list") {
        const list = args[1] as (
          ...params: unknown[]
        ) => Promise<{ tools: ListedTool[] }>;
        args[1] = async (...params: unknown[]) => {
          const result = await list(...params);
          return {
            ...result,
            tools: result.tools
              .filter(({ name }) => visible(name))
              .map(listedMcpTool),
          };
        };
        protocol.setRequestHandler = register;
      }
      Reflect.apply(target, receiver, args);
    },
  });
}
