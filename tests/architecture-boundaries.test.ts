import { globSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
describe("architecture boundaries", () => {
  it("keeps composition roots small", () => {
    expect(read("apps/admin-api/src/app.ts").split("\n").length).toBeLessThan(
      80,
    );
    expect(
      read("apps/renderer-api/src/app.ts").split("\n").length,
    ).toBeLessThan(80);
    expect(
      read("apps/renderer-worker/src/index.ts").split("\n").length,
    ).toBeLessThan(80);
  });
  it("keeps large transfer routes out of both shared gateways", () => {
    const worker = read("apps/gateway-worker/src/index.ts"),
      core = read("packages/gateway-core/src/index.ts"),
      standalone = read("apps/standalone-gateway/src/server.ts");
    for (const gateway of [worker, core, standalone]) {
      expect(gateway).not.toContain("/:jobId/source");
      expect(gateway).not.toContain("artifacts/:name");
    }
    expect(core).toContain("/api/v1/job-tickets/");
    for (const adapter of [worker, standalone]) {
      expect(adapter).toContain("gatewayRoute");
      expect(adapter).toContain("proxyGatewayJson");
    }
  });
  it("keeps client distribution out of Renderer API", () => {
    expect(read("apps/renderer-api/src/app.ts")).not.toContain("/client");
  });
});

it("documents every workspace in the package responsibility table", () => {
  const manifests = globSync(
    ["package.json", "apps/*/package.json", "packages/*/package.json"],
    { cwd: new URL("../", import.meta.url) },
  );
  const workspaces = manifests.map(
    (path) => (JSON.parse(read(path)) as { name: string }).name,
  );
  const document = read("docs/architecture/package-dependencies.md");
  const documented = [...document.matchAll(/^\| `([^`]+)` \|/gm)].map(
    ([, name]) => name,
  );
  expect(documented.sort()).toEqual(workspaces.sort());
});
