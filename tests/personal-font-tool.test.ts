import { displayLocales } from "@latex-renderer/shared/locale";
import { it, expect } from "vitest";
import {
  fontToolName,
  personalFontToolDefinition,
  personalFontToolRequest,
  personalFontToolReply,
  personalFontToolResult,
} from "../packages/contracts/src/personal-font-tool.js";
import { listedMcpTool } from "../packages/contracts/src/renderer-mcp-definitions.js";
import {
  assertCompleteWireCatalog,
  assertFactualDescriptions,
} from "../apps/remote-mcp/testing/catalog.js";

it.each(displayLocales)(
  "lists portable personal font inputs and localized results in %s",
  (locale) => {
    const { inputSchema, ...definition } = personalFontToolDefinition(locale);
    const listing = {
      tools: [
        listedMcpTool({
          ...definition,
          name: fontToolName,
          inputSchema: inputSchema["~standard"].jsonSchema.input({
            target: "draft-2020-12",
          }),
        }),
      ],
    };
    assertFactualDescriptions(listing);
    assertCompleteWireCatalog(listing);
    const done = { status: "committed", fontIds: ["font_" + "a".repeat(32)] };
    const reply = personalFontToolReply(locale, done);
    expect(reply.structuredContent).toEqual({
      success: true,
      operation: "prepare_personal_fonts",
      result: done,
    });
    if (locale !== "en") {
      expect(definition.description).not.toBe(
        personalFontToolDefinition("en").description,
      );
      expect(reply.content).not.toEqual(
        personalFontToolReply("en", done).content,
      );
    }
  },
);

it("keeps both preview forms and restricts all new fields to their own actions", () => {
  const { inputSchema } = personalFontToolDefinition("ja", true);
  const lookup = { reference: "A".repeat(43), digest: "a".repeat(64) };
  const select = { action: "select", ...lookup, index: 0 };
  const search = {
    action: "search",
    source: "google-fonts",
    query: "Noto Sans",
  };
  for (const valid of [
    ...["confirm", "cancel", "result"].map((action) => ({ action, ...lookup })),
    {
      action: "preview",
      input: {
        sourceId: "source_" + "1".repeat(32),
        engine: "lualatex",
        entrypoint: "main.tex",
      },
    },
    {
      action: "preview",
      input: {
        projectId: "project_" + "1".repeat(32),
        revisionId: "revision_" + "2".repeat(32),
      },
    },
    search,
    { ...search, source: "fontsource", offset: 64 },
    { ...search, source: "github-releases", query: "O/R" },
    select,
    { ...select, subset: "latin" },
  ]) {
    expect(inputSchema.safeParse(valid).success).toBe(true);
    expect(personalFontToolRequest.safeParse(valid).success).toBe(true);
    for (const key of [
      "scope",
      "userId",
      "connectionId",
      "url",
      "view",
      "approved",
      "pin",
      "assetId",
      "scopes",
      "thirdParty",
      "fontIds",
    ])
      expect(
        personalFontToolRequest.safeParse({ ...valid, [key]: true }).success,
      ).toBe(false);
  }
  for (const invalid of [
    { ...search, source: "debian-main" },
    { ...search, source: "local" },
    { ...search, source: "github-releases" },
    { ...search, query: "https://example.org" },
    { ...search, query: "//host" },
    { ...search, query: "../file" },
    { ...search, offset: 10001 },
    { ...search, index: 0 },
    { ...select, index: 64 },
    { ...select, action: "confirm" },
    { ...select, subset: "../" },
    { ...select, query: "B" },
  ]) {
    expect(inputSchema.safeParse(invalid).success).toBe(false);
    expect(personalFontToolRequest.safeParse(invalid).success).toBe(false);
  }
  expect(
    personalFontToolResult.safeParse({ status: "committed", fontIds: [] })
      .success,
  ).toBe(false);
  expect(
    personalFontToolResult.safeParse({
      status: "committed",
      fontIds: ["other"],
    }).success,
  ).toBe(false);
});
