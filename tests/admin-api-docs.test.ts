import { expect, it } from "vitest";
import { displayLocales } from "@latex-renderer/shared/locale";
import { program } from "../apps/admin-cli/src/index.js";
import { adminDocsPage } from "../apps/admin-web/src/templates-admin.js";
import { escapeHtml } from "../apps/admin-web/src/templates-shared.js";
import {
  adminCatalog,
  validateAdminCatalogs,
  type AdminMessage,
} from "../apps/admin-web/src/admin-messages.js";
import {
  readOpenApi,
  openApiOperations,
} from "./helpers/http-route-contract.js";

const filename = "openapi/admin.openapi.yaml";
interface Operation {
  description?: string;
  "x-admin-cli": string[] | { reason: string };
  "x-admin-docs"?: {
    purpose: AdminMessage;
    owner?: AdminMessage;
    permission: string | string[];
  };
  parameters?: { $ref?: string }[];
}
const spec = readOpenApi(filename) as {
  paths: Record<string, Record<string, Operation>>;
  components: {
    schemas: {
      Retention: unknown;
      CreateApiKey: { properties: { scopes: { items: { enum: string[] } } } };
    };
  };
};
const routes = openApiOperations(filename).map(({ method, path }) => {
  const entry = spec.paths[path]?.[method.toLowerCase()];
  if (!entry) throw new Error(path);
  return { entry, request: method + " /admin/api/v1" + path };
});
const permissions =
  spec.components.schemas.CreateApiKey.properties.scopes.items.enum;

function command(name: string) {
  let current: (typeof program.commands)[number] = program;
  for (const part of name.split(" ")) {
    const next = current.commands.find((child) => child.name() === part);
    if (!next) throw new Error("Unknown command " + name);
    current = next;
  }
  return current;
}

it("resolves every reference within the downloaded Admin OpenAPI document", () => {
  function visit(value: unknown) {
    if (!value || typeof value !== "object") return;
    if ("$ref" in value) {
      const ref = value.$ref;
      if (typeof ref !== "string" || !ref.startsWith("#/"))
        throw new Error(`Expected a local Admin reference: ${String(ref)}`);
      const path = decodeURIComponent(ref.slice(2))
        .split("/")
        .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
      expect(spec, ref).toHaveProperty(path);
    }
    Object.values(value).forEach(visit);
  }
  visit(spec);
});

it("keeps the Admin Retention schema identical to Gateway's", () => {
  const gateway = readOpenApi("openapi/gateway.openapi.yaml") as {
    components: { schemas: { Retention: unknown } };
  };
  expect(spec.components.schemas.Retention).toBeDefined();
  expect(spec.components.schemas.Retention).toStrictEqual(
    gateway.components.schemas.Retention,
  );
});

it("requires explicit translations before catalogue fallback and real CLI commands", () => {
  expect(validateAdminCatalogs()).toEqual([]);
  expect(
    command("auth login").options.some(
      (option) => option.long === "--api-key-stdin" && option.mandatory,
    ),
  ).toBe(true);
  command("system status");
  for (const { entry, request } of routes) {
    const commands = entry["x-admin-cli"];
    if (!Array.isArray(commands)) {
      expect(commands.reason).toMatch(/browser|web/i);
      continue;
    }
    commands.forEach(command);
    const docs = entry["x-admin-docs"];
    if (!docs) throw new Error(request);
    expect(adminCatalog("en")[docs.purpose], request).toMatch(/\S/);
    for (const permission of [docs.permission].flat())
      expect(permissions).toContain(permission);
    expect([docs.permission].flat(), request).toContain(
      entry.description?.match(/admin:[a-z-]+:(?:read|write)/)?.[0],
    );
    if (
      /Requires an owner session|and an owner actor/.test(
        entry.description ?? "",
      )
    )
      expect(docs.owner, request).toBe("docsOwners");
  }
});

it.each(displayLocales)(
  "renders all operations and individual permissions in %s",
  (locale) => {
    const catalog = adminCatalog(locale);
    const html = adminDocsPage(locale, "https://example.test:8443");
    const rows = Array.from(
      html.matchAll(/<tr role="row"><td .*?<\/tr>/g),
      ([row]) => row,
    );
    expect(html).toContain(`href="/${locale}/docs/security/"`);
    expect(html).toContain(escapeHtml(catalog.docsIntro));
    expect(html).not.toContain(" · ");
    expect(html).not.toMatch(/<details open|lra_[a-f0-9]{32}_/);
    for (const { entry, request } of routes) {
      const commands = entry["x-admin-cli"];
      const matches = rows.filter((row) =>
        row.includes(`<code>${request}</code>`),
      );
      if (!Array.isArray(commands)) {
        expect(matches, request).toHaveLength(0);
        continue;
      }
      expect(matches, request).toHaveLength(1);
      const [row] = matches;
      const docs = entry["x-admin-docs"];
      if (!row || !docs) throw new Error(request);
      expect(row).toContain(`data-label="HTTP"><code>${request}</code></td>`);
      if (
        row.includes("<code>Idempotency-Key</code>") ||
        row.includes("<code>ETag</code>")
      )
        expect(row).toContain(
          `data-label="${escapeHtml(catalog.httpHeaders)}"><code>`,
        );
      expect(row).toContain(escapeHtml(catalog[docs.purpose]));
      if (docs.owner) expect(row).toContain(escapeHtml(catalog[docs.owner]));
      for (const permission of [docs.permission].flat())
        expect(row).toContain(`<code>${permission}</code>`);
      for (const name of commands)
        expect(row).toContain(`<code>n624-latex admin ${name}</code>`);
      for (const [parameter, header] of [
        ["JobIdempotencyKey", "Idempotency-Key"],
        ["IfNoneMatch", "ETag"],
      ] as const)
        expect(row.includes(`<code>${header}</code>`), request).toBe(
          entry.parameters?.some(
            (p) => p.$ref === "#/components/parameters/" + parameter,
          ) ?? false,
        );
    }
    const scopes = rows.filter((row) =>
      row.includes('data-label="' + escapeHtml(catalog.docsAllows) + '"'),
    );
    expect(scopes).toHaveLength(permissions.length);
    for (const permission of permissions) {
      const row = scopes.find((item) =>
        item.includes(`<code>${permission}</code>`),
      );
      expect(row).toContain(
        escapeHtml(
          permission.startsWith("admin:") ? catalog.owner : catalog.docsBoth,
        ),
      );
      if (permission === "admin:*")
        expect(row).toContain(escapeHtml(catalog.docsEmergency));
      if (permission === "render:fonts:prepare")
        expect(row).toContain(escapeHtml(catalog.preparePrivateFonts));
    }
  },
);
