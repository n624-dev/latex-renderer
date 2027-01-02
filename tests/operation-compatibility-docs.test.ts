import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { localOperationScopes } from "../apps/internal-api/src/local-operation-availability.js";
import { asRendererTool } from "../apps/public-mcp-gateway/src/renderer-dispatch.js";
import {
  rendererApiAuthoringRoutes,
  savedRevisionFileTools,
} from "../packages/contracts/src/renderer-mcp-definitions.js";
import { rendererMcpToolPolicies } from "../packages/contracts/src/renderer-mcp.js";
import {
  runtimeSettingDefinitions,
  runtimeSettingKeys,
} from "../packages/database/src/runtime-settings.js";
import { SERVER_RUNTIME_LIMITS } from "../packages/server-setup-core/src/index.mjs";

function read(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

function registeredTools(path: string): string[] {
  return Array.from(
    read(path).matchAll(/\.registerTool(?:<[^>]+>)?\(\s*"([a-z_]+)"/g),
    ([, name]) => name,
  ).filter((name): name is string => name !== undefined);
}

const localProjectScopes = new Map([
  ["get_project_revision_downloads", "render:project:read"],
  ["get_project_revision_diff", "render:project:read"],
  ["get_project_document_state", "render:project:state:read"],
  ["update_project_document_conditions", "render:project:state:write"],
  ["adopt_project_revision", "render:project:state:write"],
  ["list_project_pdf_reviews", "render:project:state:read"],
  ["record_project_pdf_review", "render:project:state:write"],
  ["get_project_storage_usage", "render:project:read"],
  ["protect_project_revision", "render:create"],
  ["plan_project_revision_cleanup", "render:project:read"],
  ["apply_project_revision_cleanup", "render:project:delete"],
  ["get_project_revision_cleanup_status", "render:project:read"],
  ["get_project_output_retention", "render:project:state:read"],
  ["get_project_final_version", "render:project:state:read"],
  ["update_project_output_retention", "render:project:state:write"],
  ["update_project_final_version", "render:project:state:write"],
]);

it("documents each MCP tool and its connection support", () => {
  const local = new Set([
    ...registeredTools("apps/mcp-server/src/server.ts"),
    ...Object.keys(rendererApiAuthoringRoutes),
    ...Object.keys(savedRevisionFileTools),
  ]);
  const remote = registeredTools("apps/remote-mcp/src/mcp.ts");
  const bundle = JSON.parse(read("client/mcpb/manifest.json")) as {
    tools: Array<{ name: string }>;
  };
  expect(bundle.tools.map(({ name }) => name).sort()).toEqual(
    [...local].sort(),
  );
  expect(remote.toSorted()).toEqual(
    Object.keys(rendererMcpToolPolicies).sort(),
  );
  const rows = Array.from(
    read("docs/mcp-operation-compatibility.md").matchAll(
      /^\| +`([a-z_]+)` +\| [^|]+ \| +([○×]) +\| +([○×]) +\| +([○×]) +\| ([^|]*) \|$/gm,
    ),
  );
  expect(rows.map(([, name]) => name).sort()).toEqual(
    [...new Set([...local, ...remote])].sort(),
  );
  const localScopes = new Map<string, string>(
    (
      [
        [
          "render:create",
          "get_renderer_capabilities",
          "list_authoring_profiles",
          "check_packages",
          "search_packages",
          "check_fonts",
          "search_fonts",
          "check_document_requirements",
          "probe_document_requirements",
          "retry_render",
          "retry_svg_render",
        ],
        [
          "render:read:own",
          "get_render_diagnostics",
          "read_render_log",
          "get_render_manifest",
        ],
        [
          "render:pdf:inspect",
          "get_render_preview_crop",
          "get_render_preview_sheet",
          "locate_render_source",
          "compare_render_quality",
        ],
      ] as const
    ).flatMap(([scope, ...tools]) =>
      tools.map((tool) => [tool, scope] as const),
    ),
  );
  const guides = [
    "docs/public/mcp.md",
    ...readdirSync(new URL("../docs/public/", import.meta.url), {
      withFileTypes: true,
    })
      .filter((entry) => entry.isDirectory())
      .map(({ name }) => `docs/public/${name}/mcp.md`),
  ];
  for (const path of ["docs/mcp-operation-compatibility.md", ...guides]) {
    const guide = read(path);
    expect(guide, path).toContain("`destructiveHint`");
    expect(guide, path).toContain("`search_fonts.registered`");
    expect(guide, path).toContain("`search_fonts.check`");
    expect(guide, path).toContain("`report.diagnosis.items`");
    expect(guide, path).toContain("`tex_environment`");
  }
  for (const guide of guides) {
    const table = read(guide)
      .split("\n\n")
      .find((block) => block.includes("| `upload_source`"));
    const inventory = new Map<string, string>();
    for (const row of table?.split("\n") ?? []) {
      const column = row.split("|")[1] ?? "";
      for (const [, name] of column.matchAll(/`([a-z_]+)`/g))
        if (name) inventory.set(name, row);
    }
    expect([...inventory.keys()].sort(), guide).toEqual([...local].sort());
    for (const [name, scope] of [...localScopes, ...localProjectScopes])
      expect(inventory.get(name), `${guide} ${name}`).toContain(`\`${scope}\``);
    for (const name of [
      "cancel_render",
      "delete_render",
      "render_project_draft",
      "get_render_preview_pages",
      "download_render_artifacts",
    ] as const) {
      const scope = localOperationScopes[name];
      expect(
        inventory.get(name)?.match(/render:[a-z:]+/g),
        `${guide} ${name}`,
      ).toEqual(typeof scope === "string" ? [scope] : scope);
    }
    const downloads = inventory.get("get_project_revision_downloads");
    expect(downloads, guide).toMatch(
      /`render:project:read`.*`download_render_artifacts`.*`render:read:own`/,
    );
  }
  const policies = new Map<string, { scope: string | null }>(
    Object.entries(rendererMcpToolPolicies),
  );
  for (const [, name, localMark, remoteMark, publicMark, note] of rows) {
    if (name === undefined) throw new Error("Missing MCP tool name");
    const policy = policies.get(name);
    expect(localMark === "○", name).toBe(local.has(name));
    expect(remoteMark === "○", name).toBe(remote.includes(name));
    expect(publicMark === "○", name).toBe(asRendererTool(name) !== undefined);
    if (policy?.scope) expect(note, name).toContain(`\`${policy.scope}\``);
    const localScope = localProjectScopes.get(name) ?? localScopes.get(name);
    if (localScope) expect(note, name).toContain(`Local \`${localScope}\``);
  }
  for (const [name, scope] of localProjectScopes) {
    expect(local.has(name)).toBe(true);
    for (const path of ["docs/public/mcp.md", "docs/public/en/mcp.md"]) {
      // Find the tool name and scope in the same row within the Local tools table.
      const toolTable = read(path)
        .split(/## Local MCP(?:のツール| tools)/)[1]
        ?.split("\n## ")[0];
      const row = toolTable
        ?.split("\n")
        .find((line) => line.startsWith("|") && line.includes(`\`${name}\``));
      expect(row, name).toContain(`\`${scope}\``);
    }
  }
});

it("documents every setting with its host configuration key", () => {
  const docs = read("docs/admin-operation-compatibility.md");
  const rows = Array.from(
    docs.matchAll(
      /^\| +`([a-zA-Z_]+)`([^|]*)\| +[○×] +\| +[○×] +\| +[○×] +\| (×|○ `([A-Z_]+)`) +\|$/gm,
    ),
  );
  const documented = (limits: boolean) =>
    Object.fromEntries(
      rows
        .filter(([, , label = ""]) => (label.trim() !== "") === limits)
        .map(
          ([, key = "", , , environment = null]) => [key, environment] as const,
        ),
    );
  const definitions = runtimeSettingDefinitions(
    { maxQueueLength: 100, maxUserStorageBytes: 1024 ** 3 },
    {},
  );
  expect(documented(false)).toEqual(
    Object.fromEntries(
      runtimeSettingKeys.map((key) => [key, definitions[key].environment]),
    ),
  );
  expect(documented(true)).toEqual(
    Object.fromEntries(
      Object.entries(SERVER_RUNTIME_LIMITS).map(([key, [environment]]) => [
        key,
        environment,
      ]),
    ),
  );
});
