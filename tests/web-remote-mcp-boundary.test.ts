import { globSync, readFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../", import.meta.url));
const webWorkspaces = [
  "apps/admin-api",
  "apps/admin-web",
  "apps/public-web",
  "packages/setup-web",
];
const dependencyFields = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;
const remoteMcpPackages = [
  "@latex-renderer/remote-mcp-core",
  "@latex-renderer/remote-mcp",
];
const remoteMcpWorkspaces = ["packages/remote-mcp-core", "apps/remote-mcp"];
const boundaries = [
  {
    side: "Web",
    workspaces: webWorkspaces,
    forbiddenPackages: remoteMcpPackages,
    forbiddenWorkspaces: remoteMcpWorkspaces,
  },
  {
    side: "Remote MCP",
    workspaces: remoteMcpWorkspaces,
    forbiddenPackages: ["@latex-renderer/admin-api", "@latex-renderer/web"],
    forbiddenWorkspaces: ["apps/admin-api", "apps/admin-web"],
  },
];

function crossesBoundary(
  specifier: string,
  from: string,
  { forbiddenPackages, forbiddenWorkspaces }: (typeof boundaries)[number],
): boolean {
  const workspacePath = resolve(
    specifier.startsWith(".") ? dirname(from) : root,
    specifier,
  );
  return (
    forbiddenPackages.some(
      (name) => specifier === name || specifier.startsWith(`${name}/`),
    ) ||
    forbiddenWorkspaces.some((workspace) => {
      const target = resolve(root, workspace);
      return (
        workspacePath === target || workspacePath.startsWith(`${target}${sep}`)
      );
    })
  );
}

describe.each(boundaries)("$side dependency boundary", (boundary) => {
  it.each(boundary.workspaces)(
    "keeps forbidden workspaces out of %s dependencies",
    (workspace) => {
      const path = resolve(root, workspace, "package.json");
      const manifest = JSON.parse(readFileSync(path, "utf8")) as Partial<
        Record<(typeof dependencyFields)[number], Record<string, string>>
      >;
      const violations = dependencyFields.flatMap((field) =>
        Object.entries(manifest[field] ?? {})
          .filter(([name, version]) => {
            const target = version
              .replace(/^(?:workspace|npm|file|link):/, "")
              .replace(/@[^@/]*$/, "");
            return (
              crossesBoundary(name, path, boundary) ||
              crossesBoundary(target, path, boundary)
            );
          })
          .map(([name, version]) => `${field}.${name}: ${version}`),
      );
      expect(violations).toEqual([]);
    },
  );

  it.each(boundary.workspaces)(
    "keeps forbidden imports out of %s source",
    (workspace) => {
      const files = globSync(
        `${workspace}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}`,
        {
          cwd: root,
          exclude: ["**/node_modules", "**/dist", "**/.wrangler"],
        },
      );
      const violations = files.sort().flatMap((file) => {
        const path = resolve(root, file);
        return ts
          .preProcessFile(readFileSync(path, "utf8"), true, true)
          .importedFiles.filter(({ fileName }) =>
            crossesBoundary(fileName, path, boundary),
          )
          .map(({ fileName }) => `${file}: ${fileName}`);
      });
      expect(violations).toEqual([]);
    },
  );
});
