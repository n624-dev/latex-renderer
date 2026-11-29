import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

export function normalizedRoute(path: string): string {
  return path
    .replace(/\/artifacts\/\{path\}$/, "/artifacts/*")
    .replace(/\{[^}]+\}|:\w+/g, "{}")
    .replace(/\/$/, "");
}

export function openApiPathItems(filename: string) {
  const { paths } = readOpenApi(filename) as {
    paths: Record<string, Record<string, unknown>>;
  };
  return Object.entries(paths);
}

export function openApiOperations(
  filename: string,
  allowPathReferences = false,
) {
  return openApiPathItems(filename).flatMap(([path, item]) => {
    if (allowPathReferences && typeof item.$ref === "string") return [];
    const methods = Object.keys(item).filter((key) =>
      /^(get|put|post|delete|options|head|patch|trace)$/.test(key),
    );
    if (methods.length === 0)
      throw new Error(`No OpenAPI operation at ${path}`);
    return methods.map((method) => ({ method: method.toUpperCase(), path }));
  });
}

export function registeredOperations(app: {
  routes: readonly { method: string; path: string }[];
}) {
  return [
    ...new Set(
      app.routes
        // Shared middleware is registered as ALL. Retain any new registrations
        // so a catch-all endpoint cannot disappear from the inventory.
        .filter(
          ({ method, path }) =>
            method !== "ALL" || !["/*", "*", "/admin/v1/*"].includes(path),
        )
        .map(({ method, path }) => `${method} ${path}`),
    ),
  ].sort();
}

export function routeMapRows() {
  const doc = readFileSync("docs/http-api-routes.md", "utf8");
  return doc
    .split("\n")
    .filter((row) => row.startsWith("|"))
    .map((row) =>
      row
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
}

export function routeMapOperations(surface: string) {
  const rows = routeMapRows().filter(([service]) => service === surface);
  if (rows.length === 0) throw new Error(`Missing route map for ${surface}`);
  return rows
    .flatMap(([, operations, reason]) => {
      if (!operations || !reason)
        throw new Error(`Incomplete route map row for ${surface}`);
      return Array.from(operations.matchAll(/`([^`]+)`/g), ([, operation]) =>
        String(operation),
      );
    })
    .sort();
}

const require = createRequire(
  new URL("../../apps/admin-web/package.json", import.meta.url),
);
const matter = require("gray-matter") as (text: string) => { data: unknown };

export function readOpenApi(filename: string): unknown {
  return matter(`---\n${readFileSync(filename, "utf8")}---\n`).data;
}
