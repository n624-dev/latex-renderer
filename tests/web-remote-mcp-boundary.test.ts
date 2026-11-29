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

function isRemoteMcpImport(specifier: string, from: string): boolean {
  const workspacePath = resolve(
    specifier.startsWith(".") ? dirname(from) : root,
    specifier,
  );
  return (
    remoteMcpPackages.some(
      (name) => specifier === name || specifier.startsWith(`${name}/`),
    ) ||
    remoteMcpWorkspaces.some((workspace) => {
      const target = resolve(root, workspace);
      return (
        workspacePath === target || workspacePath.startsWith(`${target}${sep}`)
      );
    })
  );
}

describe("Web dependency boundary", () => {
  it.each(webWorkspaces)(
    "keeps Remote MCP out of %s dependencies",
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
              isRemoteMcpImport(name, path) || isRemoteMcpImport(target, path)
            );
          })
          .map(([name, version]) => `${field}.${name}: ${version}`),
      );
      expect(violations).toEqual([]);
    },
  );

  it.each(webWorkspaces)(
    "keeps Remote MCP imports out of %s source",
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
            isRemoteMcpImport(fileName, path),
          )
          .map(({ fileName }) => `${file}: ${fileName}`);
      });
      expect(violations).toEqual([]);
    },
  );
});
