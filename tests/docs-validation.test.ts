import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  assertPublicDocsValid,
  validatePublicDocs,
  type DocsValidationInput,
} from "../apps/admin-web/src/docs-validation.js";
import {
  renderPublicDoc,
  publicDocs,
  type PublicDoc,
} from "../apps/admin-web/src/markdown-docs.js";
import { repositoryDocsValidationInput } from "../docs-check.js";

const cliHelp = new Map([
  ["auth login", "Usage: latex-render auth login\n--api-key-stdin"],
  ["auth status", "Usage: latex-render auth status"],
  ["auth logout", "Usage: latex-render auth logout\n--remove-legacy"],
  ["render", "Usage: latex-render render\n--open"],
  ["compile", "Usage: n624-latex compile\n--output"],
  ["jobs get", "Usage: latex-render jobs get"],
  ["jobs cancel", "Usage: latex-render jobs cancel"],
  ["jobs download", "Usage: latex-render jobs download\n--output"],
  ["jobs delete", "Usage: latex-render jobs delete\n--yes"],
]);

describe("public documentation CI validation", () => {
  it("validates the repository against the real CLI and OpenAPI contracts", () => {
    expect(() =>
      assertPublicDocsValid(repositoryDocsValidationInput()),
    ).not.toThrow();
    // Starts the CLI once for each documented command.
  }, 240_000);

  it("keeps preview downloads in the Job's output directory across the Skill and public MCP guides", () => {
    const local = readFileSync(new URL(
      "../integrations/latex-renderer/skills/latex-renderer/references/workflow.md",
      import.meta.url,
    ), "utf8");
    const { localizedDocs = [] } = repositoryDocsValidationInput();
    const guides = localizedDocs.map(
      ({ docs }) => docs.find(({ slug }) => slug === "mcp")?.markdown ?? "",
    );
    for (const markdown of guides)
      expect(markdown).toContain(
        '`outputDirectory: "<job-output-directory>", previewPages: [2, 5]`',
      );

    const followsOriginal = guides.filter((markdown) => markdown.includes("--preview-page 2 3"));
    expect(followsOriginal).toHaveLength(2);
    for (const markdown of [local, ...followsOriginal]) {
      expect(markdown).toContain("`structuredContent.result.outputDirectory`");
      const preview = markdown.split("\n").find(
        (line) => line.includes("--preview-page 2 3"),
      );
      expect(preview).toContain("`download_render_artifacts`");
      expect(preview).toContain("`outputDirectory`");
      expect(preview).toContain("--output <job-output-directory> --preview-page 2 3");
    }
  });

  it("documents the observed conditions version and explicit null for both saved-edit tools", () => {
    for (const file of [
      "../integrations/latex-renderer/skills/latex-renderer/references/workflow-remote.md",
      "../docs/public/mcp.md",
      "../docs/public/en/mcp.md",
    ]) {
      const markdown = readFileSync(new URL(file, import.meta.url), "utf8");
      const guidance = markdown.split("\n").find(
        (line) => line.includes("`conditions.version`"),
      );
      expect(guidance).toContain("`get_project_document_state`");
      expect(guidance).toContain("`update_project_file`");
      expect(guidance).toContain("`save_project_draft`");
      expect(guidance).toContain("`conditionsVersion`");
      expect(guidance).toContain("`conditions: null`");
      expect(guidance).toContain("`conditionsVersion: null`");
    }
  });

  it.each([
    ["web", "outputs"],
    ["cli", "outputs"],
    ["self-hosting", "server-setup"],
    ["self-hosting", "lan-https"],
    ["self-hosting", "updates"],
    ["self-hosting", "backups"],
    ["lan-https", "lan-https-authority"],
  ])("links from %s to the %s procedure on the site", (guide, procedure) => {
    const document = publicDocs.find(({ slug }) => slug === guide);
    expect(document?.html).toMatch(
      new RegExp(`href="/docs/${procedure}/(?:#[^"]+)?"`),
    );
    expect(renderPublicDoc(procedure)).toContain("GitHub で原稿を見る");
  });

  it("detects broken internal routes and heading anchors", () => {
    const docs = replaceMarkdown(
      "index",
      "\n[missing route](/docs/missing/)\n[missing anchor](/docs/cli/#missing)\n",
    );

    expect(validate(docs)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("broken internal link /docs/missing/"),
        expect.stringContaining("missing heading anchor /docs/cli/#missing"),
      ]),
    );
  });

  it("detects CLI command and option drift", () => {
    const docs = replaceMarkdown(
      "cli",
      "\n```text\nlatex-render jobs retry <jobId>\nn624-latex render . --preview\n```\n",
    );

    expect(validate(docs)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("unknown CLI command"),
        expect.stringContaining("unknown CLI option --preview"),
      ]),
    );
  });

  it("detects MCP setup drift", () => {
    const docs = publicDocs.map((doc) =>
      doc.slug === "mcp"
        ? {
            ...doc,
            markdown: doc.markdown.replace(
              "codex mcp add latex-renderer -- latex-renderer-mcp",
              "codex mcp add latex-renderer -- wrong-mcp",
            ),
          }
        : doc,
    );

    expect(validate(docs)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("invalid MCP setup command"),
      ]),
    );
  });

  it("detects OpenAPI operations missing from the docs", () => {
    const input = testInput(publicDocs);
    const gateway = input.openApis[0];
    if (gateway === undefined)
      throw new Error("Gateway OpenAPI fixture missing");
    input.openApis = [
      {
        ...gateway,
        source: gateway.source.replace(
          "components:",
          "  /api/v1/undocumented:\n    get:\n      responses: {}\ncomponents:",
        ),
      },
      ...input.openApis.slice(1),
    ];

    expect(validatePublicDocs(input)).toContain(
      "OpenAPI operation is undocumented: GET /api/v1/undocumented",
    );
  });
});

function replaceMarkdown(slug: string, suffix: string): readonly PublicDoc[] {
  return publicDocs.map((doc) =>
    doc.slug === slug ? { ...doc, markdown: `${doc.markdown}${suffix}` } : doc,
  );
}

function validate(docs: readonly PublicDoc[]): string[] {
  return validatePublicDocs(testInput(docs));
}

function testInput(docs: readonly PublicDoc[]): DocsValidationInput {
  const repository = repositoryDocsValidationInput();
  return {
    ...repository,
    docs,
    resolveCliHelp: (commandPath) => cliHelp.get(commandPath),
  };
}
