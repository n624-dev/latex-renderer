import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { it, expect } from "vitest";

// The client parses this input format before rendering the connection.
const kept = [
  [
    "packages/setup-web/src/setup-browser.ts",
    String.raw`/^Renderer connection: (.+) · (https?:\/\/\S+)$/`,
  ],
] as const;

it("keeps middle dots out of web labels, templates and joined values", () => {
  const files = [
    "apps/admin-web/src",
    "apps/admin-web/locales",
    "apps/mcp-server/src",
    "apps/remote-mcp/locales",
    "apps/remote-mcp/src",
    "apps/public-mcp-gateway/src",
    "packages/shared/src",
    "packages/shared/locales",
    "packages/setup-web/src",
    "deploy/scripts/setup-locales",
  ].flatMap((directory) =>
    readdirSync(directory, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(?:[cm]?[jt]sx?|json|html|css)$/.test(file))
      .map((file) => join(directory, file).replaceAll("\\", "/")),
  );
  files.push(
    "deploy/scripts/setup-messages.mjs",
    "packages/server-setup-core/src/output-status-view.mjs",
    "packages/server-setup-core/src/setting-display.mjs",
    ...readdirSync("deploy/scripts")
      .filter(
        (name) =>
          name.startsWith("server-setup-") &&
          name !== "server-setup-preflight.mjs",
      )
      .map((name) => "deploy/scripts/" + name),
  );
  const unexpected: string[] = [];
  for (const file of files) {
    let source = readFileSync(file, "utf8");
    if (file.startsWith("packages/shared/locales/diagnostics/")) {
      // Legacy diagnostic keys can be messages from older servers. Only the translations are displayed.
      source = Object.values(JSON.parse(source) as Record<string, string>).join(
        "\n",
      );
    }
    for (const [path, literal] of kept) {
      if (file === path) source = source.replace(literal, "");
    }
    source.split("\n").forEach((line, index) => {
      if (
        /[·・]|&(?:middot|#0*12539(?!\d)|#x0*30fb(?![\da-f])|#0*183(?!\d)|#x0*b7(?![\da-f]));?|\\u(?:(?:00b7|30fb)|\{0*(?:b7|30fb)\})|\\xb7|\\0{0,4}b7(?![\da-f])/i.test(
          line,
        )
      )
        unexpected.push(`${file}:${index + 1}`);
    });
  }
  expect(unexpected).toEqual([]);
});

it("keeps middle dots out of CLI and MCP text joins", () => {
  for (const dir of [
    "apps/cli/src",
    "apps/admin-cli/src",
    "apps/mcp-server/src",
    "apps/remote-mcp/src",
  ]) {
    for (const file of readdirSync(dir, {
      recursive: true,
      encoding: "utf8",
    })) {
      if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
      const path = join(dir, file);
      expect(readFileSync(path, "utf8"), path).not.toContain(" · ");
    }
  }
});
