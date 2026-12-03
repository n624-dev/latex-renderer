import { execFileSync } from "node:child_process";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import process from "node:process";
import { URL } from "node:url";

// Load the previous attachment implementation and strict MCP output from
// their original revision. The checkout and built packages stay untouched.
const previousRevision = "af78c77976c83c274aacff8cbdfc08530dbaae5d";
const root = new URL("../../../", import.meta.url);
const previousModules = new Map(
  [
    "apps/remote-mcp/src/mcp-tool-output.ts",
    "packages/contracts/src/renderer-mcp-definitions.ts",
    "packages/remote-mcp-core/src/attachments.ts",
  ].map((path) => [
    new URL(path.replace("/src/", "/dist/").replace(/\.ts$/, ".js"), root).href,
    path,
  ]),
);
const loaded = new Set();
registerHooks({
  load(url, context, nextLoad) {
    const path = previousModules.get(url);
    if (!path) return nextLoad(url, context);
    const source = execFileSync("git", ["show", `${previousRevision}:${path}`], {
      cwd: root,
      encoding: "utf8",
    });
    loaded.add(path);
    return {
      format: "module",
      source: stripTypeScriptTypes(source, { mode: "transform" }),
      shortCircuit: true,
    };
  },
});

const [storage, input] = process.argv.slice(2);
const request = JSON.parse(input);
const { RendererDatabase } = await import("@latex-renderer/database");
const { RemoteRenderService } = await import("@latex-renderer/remote-mcp-core");
const { createRemoteMcpHandler } = await import("../dist/mcp.js");
const { dispatchRelayOperation } = await import("../dist/relay-operations.js");
if (loaded.size !== previousModules.size)
  throw new Error("Previous MCP modules did not all load");
const database = new RendererDatabase(join(storage, "renderer.sqlite3"));
try {
  const renders = new RemoteRenderService(
    database,
    storage,
    "renderer:test",
    request.publicOrigin,
    100,
    1024 * 1024 * 1024,
    join(storage, "environment"),
  );
  const response = await dispatchRelayOperation({
    ...request,
    handler: createRemoteMcpHandler(renders, "test-previous"),
    clientId: "staged-attachment-test",
  });
  if (!response.ok) throw new Error(`Previous MCP returned HTTP ${response.status}`);
  process.stdout.write(await response.text());
} finally {
  database.close();
}
