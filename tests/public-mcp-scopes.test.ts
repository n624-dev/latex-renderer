import { describe, expect, it } from "vitest";
import { apiKeyScopeSchema } from "../packages/contracts/src/index.js";
import {
  effectivePublicMcpScopes,
  hasRemoteMcpScope,
  prepareFontsScope,
  mayUseRendererTool,
  rendererMcpScopes,
  rendererMcpToolPolicies,
  mcpConsentOptions,
  parsePublicMcpRequestedScopes,
} from "../packages/contracts/src/renderer-mcp.js";

describe("public MCP scopes", () => {
  it("starts default consent with read and render only", () => {
    expect(parsePublicMcpRequestedScopes(null)).toEqual([
      "mcp:read",
      "mcp:render",
    ]);
  });

  it("retains explicit scopes without adding defaults", () => {
    expect(parsePublicMcpRequestedScopes("mcp:cancel")).toEqual(["mcp:cancel"]);
    expect(parsePublicMcpRequestedScopes("mcp:delete mcp:delete")).toEqual([
      "mcp:delete",
    ]);
  });

  it.each(["", " ", "mcp", "mcp:read mcp", "mcp:admin", "mcp:read\t"])(
    "rejects an invalid explicit scope request %j",
    (requested) => {
      expect(parsePublicMcpRequestedScopes(requested)).toBeNull();
    },
  );

  it("only offers the two original choices to peers without personal font support", () => {
    expect(mcpConsentOptions(["mcp:render"])).toEqual([
      "mcp:render",
      "mcp:cancel",
      "mcp:delete",
    ]);
    expect(mcpConsentOptions(["mcp:cancel"])).toEqual(["mcp:cancel"]);
  });

  it("checks every tool for every subset, including grants without read access", () => {
    for (let mask = 0; mask < 2 ** rendererMcpScopes.length; mask++) {
      const scopes = rendererMcpScopes.filter(
        (_, index) => mask & (1 << index),
      );
      for (const [name, { scope }] of Object.entries(rendererMcpToolPolicies)) {
        expect(mayUseRendererTool(name, scopes)).toBe(
          scope === null || scopes.includes(scope),
        );
        expect(mayUseRendererTool(name, ["mcp"])).toBe(true);
      }
    }
  });

  it("limits effective scopes to the token, authorization, local grant and user", () => {
    expect(
      effectivePublicMcpScopes(
        ["mcp:read", "mcp:render", "mcp:cancel", "mcp:delete"],
        ["mcp:read", "mcp:cancel", "mcp:delete"],
        ["mcp:read", "mcp:delete"],
        ["mcp:read"],
      ),
    ).toEqual(["mcp:read"]);
  });

  it("requires explicit font access in each public layer, even with legacy or unrelated grants", () => {
    expect(parsePublicMcpRequestedScopes(prepareFontsScope)).toEqual([
      prepareFontsScope,
    ]);
    expect(mcpConsentOptions(["mcp:read"], true, true)).toEqual([
      "mcp:read",
      "mcp:cancel",
      "mcp:delete",
      prepareFontsScope,
    ]);
    expect(apiKeyScopeSchema.safeParse(prepareFontsScope).success).toBe(false);
    expect(hasRemoteMcpScope(["mcp"], prepareFontsScope)).toBe(false);
    expect(
      hasRemoteMcpScope(["mcp", prepareFontsScope], prepareFontsScope),
    ).toBe(true);
    const prior = [
      "mcp",
      "mcp:read",
      "mcp:render",
      "mcp:cancel",
      "mcp:delete",
      "render:fonts:write",
    ];
    for (let mask = 0; mask < 16; mask++) {
      const layer = (bit: number) =>
        mask & bit ? [...prior, prepareFontsScope] : prior;
      expect(
        effectivePublicMcpScopes(
          layer(1),
          layer(2),
          layer(4),
          layer(8),
        ).includes(prepareFontsScope),
      ).toBe(mask === 15);
    }
    for (const [name, { scope }] of Object.entries(rendererMcpToolPolicies))
      expect(mayUseRendererTool(name, [prepareFontsScope])).toBe(
        scope === null,
      );
  });

  it("keeps earlier tokens narrow after consent changes", () => {
    const approved = ["mcp:read", "mcp:delete"];
    expect(
      effectivePublicMcpScopes(["mcp:read"], approved, approved, approved),
    ).toEqual(["mcp:read"]);
    expect(
      effectivePublicMcpScopes(["mcp"], approved, approved, approved),
    ).toEqual([]);
  });
});
