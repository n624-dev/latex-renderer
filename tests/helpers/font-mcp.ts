import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { personalFontToolText } from "../../packages/contracts/src/renderer-mcp-messages.js";
import { expect } from "vitest";
import type { FontPreparationView } from "../../packages/contracts/src/font-preparation.js";
import {
  assertCatalogHeadroom,
  assertCompleteWireCatalog,
  assertFactualDescriptions,
} from "../../apps/remote-mcp/testing/catalog.js";

export const toolName = "prepare_personal_fonts";
export function reviewFixture() {
  const shown = new Map<string, FontPreparationView>();
  const approved = new Map<string, FontPreparationView>();
  return {
    display(view: FontPreparationView) {
      shown.set(view.reference, structuredClone(view));
      return Promise.resolve();
    },
    approve(view: FontPreparationView) {
      const original = shown.get(view.reference);
      expect(original).toEqual(view);
      if (original) approved.set(view.reference, original);
    },
    take(reference: string) {
      const choice = approved.get(reference);
      approved.delete(reference);
      return choice;
    },
  };
}
export function checkFontCatalogue(
  result: unknown,
  expected?: { locale: DisplayLocale; existing: readonly string[] },
) {
  assertFactualDescriptions(result);
  assertCompleteWireCatalog(result);
  const list = result as { tools: { name: string }[] };
  expect(list.tools.filter((t) => t.name === toolName)).toHaveLength(1);
  if (expected) {
    const [title, description] = personalFontToolText[expected.locale];
    const fontTool = list.tools.find((tool) => tool.name === toolName);
    // Sealed IDs can share a nested schema reference on the gateway.
    for (const id of ["sourceId", "projectId", "revisionId"])
      expect(fontTool).toHaveProperty(
        `inputSchema.properties.input.properties.${id}`,
      );
    expect(fontTool).toMatchObject({
      title,
      description,
      annotations: { title },
      inputSchema: {
        properties: {
          action: { type: "string" },
          reference: { type: "string" },
          digest: { type: "string" },
          input: {
            type: "object",
            properties: {
              entrypoint: { type: "string" },
              fontIds: { type: "array" },
              diagnosis: { type: "object" },
            },
          },
        },
      },
    });
    expect(list.tools.map((tool) => tool.name).sort()).toEqual(
      [...expected.existing, toolName].sort(),
    );
  }
  const reply = { jsonrpc: "2.0", id: 1, result: list };
  assertCatalogHeadroom(reply);
}
export async function fontRpc(
  handle: (request: Request) => Promise<Response | undefined>,
  origin: string,
  token: string,
  args?: object,
  name = toolName,
  locale?: DisplayLocale,
) {
  const response = await handle(
    new Request(origin + "/mcp", {
      method: "POST",
      headers: {
        ...(locale && { "Accept-Language": locale }),
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: args ? "tools/call" : "tools/list",
        params: args ? { name, arguments: args } : {},
      }),
    }),
  );
  expect(response?.status).toBe(200);
  const body = await response?.text();
  const event = body?.split(/\r?\n/).find((line) => line.startsWith("data: "));
  return (
    JSON.parse(event?.slice(6) ?? body ?? "null") as {
      result: { structuredContent?: { result?: unknown } };
    }
  ).result;
}
