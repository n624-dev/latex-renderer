import { readFileSync } from "node:fs";
import { matchDisplayLocale } from "@latex-renderer/shared/locale";
import { appCatalog } from "../apps/admin-web/src/app-messages.js";
import { adminCatalog } from "../apps/admin-web/src/admin-messages.js";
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
import { previewResolutionLimits } from "../packages/contracts/src/preview-resolution-limits.js";
import { repositoryDocsValidationInput } from "../docs-check.js";

const cliHelp = new Map([
  ["auth login", "Usage: n624-latex auth login\n--api-key-stdin"],
  ["auth status", "Usage: n624-latex auth status"],
  ["auth logout", "Usage: n624-latex auth logout\n--remove-legacy"],
  ["render", "Usage: n624-latex render\n--open"],
  ["compile", "Usage: n624-latex compile\n--output"],
  ["jobs get", "Usage: n624-latex jobs get"],
  ["jobs cancel", "Usage: n624-latex jobs cancel"],
  ["jobs download", "Usage: n624-latex jobs download\n--output"],
  ["jobs delete", "Usage: n624-latex jobs delete\n--yes"],
]);

describe("public documentation CI validation", () => {
  it("validates the repository against the real CLI and OpenAPI contracts", () => {
    expect(() =>
      assertPublicDocsValid(repositoryDocsValidationInput()),
    ).not.toThrow();
    // Starts the CLI once for each documented command.
  }, 240_000);

  it("keeps recovery and retention instructions available in each language", () => {
    const { localizedDocs = [] } = repositoryDocsValidationInput();
    for (const { docs, root } of localizedDocs) {
      const page = (slug: string) =>
        docs.find((doc) => doc.slug === slug)?.markdown ?? "";
      const backups = page("backups");
      for (const category of [
        "insufficient_space",
        "timeout",
        "mismatch",
        "key",
        "conflict",
        "data_growth",
        "other",
      ])
        expect(backups).toContain("| `" + category + "` |");
      const webhook = page("server-setup").split("**Webhook (JSON)**")[1] ?? "";
      for (const field of [
        "id",
        "kind",
        "state",
        "severity",
        "time",
        "text",
        "link",
        "backupFailure",
        "nextBackupAt",
      ])
        expect(webhook).toContain("| `" + field + "` |");
      expect(webhook).toContain("`backup_failed`");
      expect(webhook).toContain("`opened`");
      expect(backups).toMatch(/projectFinalArtifacts.*storagePath/);
      expect(backups).toMatch(
        /\d+\. .*`manifest\.fonts`.*`storagePath`.*`storage\/fonts\/`/,
      );
      expect(backups).toContain("projectFinalArtifactCount");
      const guided = backups
        .split("server setup --cui")[1]
        ?.split("server restore preview")[0];
      expect(guided).toContain("`age`");
      expect(backups).toContain("server restore preview");
      if (root === "/en/docs/") {
        expect(guided).toContain("trusted location");
        expect(guided).toContain("do not prove who created it");
        expect(backups).toContain("same owner and permissions");
        expect(backups).toContain("leave `storage/fonts/` untouched");
      }
      expect(guided).toContain("`storage/fonts/`");
      expect(guided).toContain("`restoreFonts: false`");
      const locale = matchDisplayLocale(root.split("/")[1] ?? "") ?? "ja";
      const admin = adminCatalog(locale);
      expect(backups).toContain(
        "| `data_growth` | " + admin.backupFailureDataGrowth + " |",
      );
      expect(webhook).toMatch(/\| `backupFailure` \|.*`data_growth`/);
      if (locale === "ja")
        expect(admin.backupFailureDataGrowth).toBe("実行中にデータが増えた");
      for (const label of [
        admin.fontsourceRisk,
        admin.retentionLatestLocalBackup,
        admin.backupLastCheck,
        admin.backupNextCleanup,
        admin.storedBackups,
        admin.backupKeepVerified,
        admin.backupToDelete,
        admin.backupToKeep,
      ])
        expect(backups).toContain(label);
      const labels = appCatalog(locale);
      for (const label of [
        labels.cleanupSkipPage,
        labels.cleanupReviewRemaining,
      ])
        expect(page("projects")).toContain(`**${label}**`);
      expect(page("web")).toContain(`**${labels.more}**`);
      expect(page("web")).toContain(`**${labels.chooseFixed}**`);
      expect(page("web")).toContain(`**${labels.reviewChanges}**`);
      expect(page("web")).toContain(labels.retentionHours);
      expect(page("web")).toContain(labels.inheritRetention);
      expect(page("self-hosting")).toContain("`operator.managerBuilder=true`");
      expect(page("self-hosting")).toMatch(/\| `weekly` \|/);
      expect(page("outputs")).toContain("`previewLimits`");
      expect(page("outputs")).toContain(
        "`capabilities.connection.previewLimits`",
      );
      const { maxVariantsPerPage, maxVariantsPerJob } = previewResolutionLimits;
      expect(page("outputs")).toMatch(
        new RegExp(
          `${maxVariantsPerPage}.*${maxVariantsPerJob}.*PREVIEW_VARIANT_LIMIT`,
        ),
      );
      const cli = page("cli");
      expect(cli).toContain("projects retention <project-id> [nextCursor]");
      expect(cli).toContain(
        "set-retention <project-id> hours <revision-id> <job-id>",
      );
      expect(cli).toContain("set-retention <project-id> inherit");
      expect(cli).toContain(
        "set-retention <project-id> individual\nn624-latex projects set-retention <project-id> individual --plan-hash",
      );
      expect(cli.indexOf("set-retention <project-id> pin")).toBeGreaterThan(
        cli.indexOf("set-retention <project-id> individual --plan-hash"),
      );
      expect(page("self-hosting")).toContain(
        "IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true",
      );
      const setup = page("server-setup");
      expect(setup).toContain("operator.keepPreviewRuntimes=false");
      for (const label of [
        admin.pinningSetting,
        admin.cleanupData,
        admin.cleanupOutputs,
        admin.inputFiles,
        admin.cleanupScope,
        admin.cleanupOneUser,
        admin.cleanupAllUsers,
      ])
        expect(setup).toContain(label);
      expect(setup).toContain("`n624-latex projects storage <project-id>`");
      expect(setup).toMatch(/\(\/admin\/settings\/\).*→.*→/);
      expect(setup).toContain("`--scope initial`");
      expect(setup).toContain("server config preview --scope existing");
      for (const item of [
        "sudo n624-latex server auth return",
        "POLICY",
        "RETAINED",
        "/login/recovery/",
      ])
        expect(setup).toContain("`" + item + "`");
      const examples = setup.match(/server config apply .*--reason .+/g) ?? [];
      expect(examples.length).toBeGreaterThan(0);
      for (const example of examples)
        expect(example).toMatch(/--scope (existing|ingress)\b/);
      const api = page("api");
      expect(api).toContain("UPLOAD_TIMEOUT");
      for (const field of [
        "Prefer: render-production-v1",
        "Prefer: render-production-v2",
        "production",
        "executionComparison",
      ])
        expect(api, root).toContain(`\`${field}\``);
    }
  });

  it("validates the commands of the authoring guide against the real CLI", () => {
    const markdown = ["workflow.md", "error-handling.md", "quality-review.md"]
      .map((name) =>
        readFileSync(
          new URL(
            `../integrations/latex-renderer/skills/latex-renderer/references/${name}`,
            import.meta.url,
          ),
          "utf8",
        ),
      )
      .join("\n");
    const commands = Array.from(
      markdown.matchAll(/`(n624-latex [^`]+)`/g),
      (match) => match[1] ?? "",
    );
    expect(commands.length).toBeGreaterThan(5);
    const input = repositoryDocsValidationInput();
    const doc = input.docs.find(({ slug }) => slug === "cli");
    if (doc === undefined) throw new Error("CLI guide missing");
    const check = (lines: readonly string[]) =>
      validatePublicDocs({
        ...input,
        localizedDocs: [],
        docs: [{ ...doc, markdown: ["```sh", ...lines, "```"].join("\n") }],
      }).filter((error) => error.includes("unknown CLI"));
    expect(check(commands)).toEqual([]);
    expect(
      check(["n624-latex jobs download <job-id> --no-such-option"]),
    ).toEqual([expect.stringContaining("--no-such-option")]);
  }, 120_000);

  it("keeps preview downloads in the Job's output directory across the Skill and public MCP guides", () => {
    const local = readFileSync(
      new URL(
        "../integrations/latex-renderer/skills/latex-renderer/references/workflow.md",
        import.meta.url,
      ),
      "utf8",
    );
    const { localizedDocs = [] } = repositoryDocsValidationInput();
    const guides = localizedDocs.map(
      ({ docs }) => docs.find(({ slug }) => slug === "mcp")?.markdown ?? "",
    );
    for (const markdown of guides)
      expect(markdown).toContain(
        '`outputDirectory: "<job-output-directory>", previewPages: [2, 5]`',
      );

    for (const markdown of [local, ...guides]) {
      expect(markdown).toContain("`structuredContent.result.outputDirectory`");
      const preview = markdown
        .split("\n")
        .find((line) => line.includes("--preview-page 2 3"));
      expect(preview).toContain("`download_render_artifacts`");
      expect(preview).toContain("`outputDirectory`");
      expect(preview).toContain(
        "--output <job-output-directory> --preview-page 2 3",
      );
    }
  });

  it("documents the observed conditions version and explicit null for both saved-edit tools", () => {
    for (const file of [
      "../integrations/latex-renderer/skills/latex-renderer/references/workflow-remote.md",
      "../docs/public/mcp.md",
      "../docs/public/en/mcp.md",
    ]) {
      const markdown = readFileSync(new URL(file, import.meta.url), "utf8");
      const guidance = markdown
        .split("\n")
        .find((line) => line.includes("`conditions.version`"));
      expect(guidance).toContain("`get_project_document_state`");
      expect(guidance).toContain("`update_project_file`");
      expect(guidance).toContain("`save_project_draft`");
      expect(guidance).toContain("`conditionsVersion`");
      expect(guidance).toContain("`conditions: null`");
      expect(guidance).toContain("`conditionsVersion: null`");
    }
  });

  it.each([
    ["mcp", "ai-connections"],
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
              "codex mcp add latex-renderer -- n624-latex mcp",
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
