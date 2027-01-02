import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

describe("local MCP boundary", () => {
  it("uses shared core directly instead of spawning the CLI", () => {
    const entry = read("apps/mcp-server/src/index.ts");
    const server = read("apps/mcp-server/src/server.ts");
    const combined = `${entry}\n${server}`;

    expect(combined).toContain('from "@latex-renderer/mcp-core"');
    expect(combined).not.toContain("node:child_process");
    expect(combined).not.toContain("LATEX_RENDER_CLI_PATH");
    expect(combined).not.toContain("spawn(");
    expect(combined).not.toContain('"--json"');
  });

  it("bundles mcp-core from workspace source for clean client builds", () => {
    const build = read("client/build-client.mjs");
    expect(build).toContain('"@latex-renderer/mcp-core"');
    expect(build).toContain('"packages/mcp-core/src/index.ts"');
    for (const script of [build, read("client/build-mcpb.mjs")]) {
      expect(script).toContain(
        '"@latex-renderer/contracts/personal-font-tool"',
      );
      expect(script).toContain(
        '"packages/contracts/src/personal-font-tool.ts"',
      );
      expect(script).toContain('"@latex-renderer/shared/ai-messages"');
      expect(script).toContain('"packages/shared/src/ai-messages.ts"');
    }
  });
});
