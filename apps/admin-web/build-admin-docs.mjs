import { readFile, writeFile } from "node:fs/promises";
import { URL } from "node:url";
import { parse } from "yaml";
import { english } from "./dist/admin-english.js";
import { adminBrowserPages } from "./dist/browser-pages.js";

const spec = parse(
  await readFile(
    new URL("../../openapi/admin.openapi.yaml", import.meta.url),
    "utf8",
  ),
);
const permissions =
  spec.components.schemas.CreateApiKey.properties.scopes.items.enum;
const operations = [];
for (const [path, item] of Object.entries(spec.paths)) {
  for (const [method, operation] of Object.entries(item)) {
    if (!/^(get|put|post|delete|options|head|patch|trace)$/.test(method))
      continue;
    const commands = operation["x-admin-cli"];
    if (commands?.reason) continue;
    const docs = operation["x-admin-docs"];
    if (
      !Array.isArray(commands) ||
      !commands.length ||
      !adminBrowserPages.includes(docs?.group) ||
      !english[docs.purpose] ||
      ![docs.permission].flat().every((value) => permissions.includes(value)) ||
      (docs.owner && !english[docs.owner])
    )
      throw new Error(`Missing Admin API documentation for ${method} ${path}`);
    const parameters = operation.parameters ?? [];
    operations.push({
      ...docs,
      commands,
      request: method.toUpperCase() + " " + spec.servers[0].url + path,
      retry: parameters.some(
        (p) => p.$ref === "#/components/parameters/JobIdempotencyKey",
      ),
      etag: parameters.some(
        (p) => p.$ref === "#/components/parameters/IfNoneMatch",
      ),
    });
  }
}
await writeFile(
  new URL("./dist/admin-operations.json", import.meta.url),
  JSON.stringify(operations),
);
