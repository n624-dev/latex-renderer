import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import guideFiles from "../packages/contracts/src/authoring-guide-files.json" with { type: "json" };
import { getAuthoringGuide } from "../packages/contracts/src/authoring-guide.js";
import {
  authoringTopics,
  rendererMcpToolPolicies,
} from "../packages/contracts/src/renderer-mcp.js";
import { checkSource } from "./fixtures/ai-authoring/check-source.mjs";
import { authoringExamples } from "./helpers/authoring-examples.js";

const skill = "integrations/latex-renderer/skills/latex-renderer";
const remoteTools = Object.keys(rendererMcpToolPolicies);
const bundledTools = (
  JSON.parse(readFileSync("client/mcpb/manifest.json", "utf8")) as {
    tools: Array<{ name: string; description: string }>;
  }
).tools;
const localTools = bundledTools.map(({ name }) => name);

/** Operation names in a guide start with the verb of a real operation. Other
 * identifiers, such as field values, do not. */
function operations(markdown: string): string[] {
  const verbs = new Set(
    [...remoteTools, ...localTools].map((name) => name.split("_", 1)[0]),
  );
  return Array.from(
    markdown.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g),
    (match) => match[1] ?? "",
  ).filter((name) => verbs.has(name.split("_", 1)[0]));
}

describe("authoring guide", () => {
  it("describes the operation first in the bundled tool list", () => {
    const description = (name: string) =>
      bundledTools.find((tool) => tool.name === name)?.description;
    expect(description("list_projects")).toMatch(
      /^Lists projects with displayName when project and sources are absent\. nextCursor is the next cursor\. sources=true lists owned Sources by fileName, project and UTC date/,
    );
    for (const name of ["list_projects", "get_authoring_guide"])
      expect(description(name)).not.toMatch(/\bask\b/i);
    for (const name of [
      "create_render_job",
      "render_project",
      "render_project_revision",
      "render_project_draft",
    ])
      expect(description(name)).toMatch(
        /^(Creates|Renders|Queues) (?!.*\bask\b).*\b(Source|project|revision|draft)\b.*\.$/,
      );
  });

  it.each(["overview", "local", "remote"] as const)(
    "clarifies ambiguous requests in %s",
    async (topic) => {
      const { body } = await getAuthoringGuide(topic);
      expect(body).toContain(
        "If it is unclear which document to compile, publish or edit, ask before choosing a saved project (even the only one) or starting a Job.",
      );
      expect(body).toContain(
        "Do not ask if the request or conversation identifies the document or the user requests a new one.",
      );
      expect(body).toContain(
        "Renderer cannot publish to other sites. Offer a PDF download. Never call publication pending.",
      );
    },
  );

  it.each(Object.entries(guideFiles))(
    "keeps the %s topic within the delivery limit even on CRLF checkouts",
    (_topic, file) => {
      const body = readFileSync(join(skill, file), "utf8");
      expect(
        Buffer.byteLength(body.replace(/\r?\n/g, "\r\n")),
      ).toBeLessThanOrEqual(8192);
    },
  );

  it("delivers every reference and template of the Skill as one topic", () => {
    const files = ["references", "assets"].flatMap((folder) =>
      readdirSync(join(skill, folder)).map((name) => `${folder}/${name}`),
    );
    expect(Object.values(guideFiles).sort()).toEqual(
      ["SKILL.md", ...files].sort(),
    );
    expect(Object.keys(guideFiles).sort()).toEqual([...authoringTopics].sort());
  });

  it.each(
    Object.entries(guideFiles).filter(([, file]) => file.endsWith(".md")),
  )("names only published operations in the %s topic", async (topic) => {
    const { body } = await getAuthoringGuide(
      topic as (typeof authoringTopics)[number],
    );
    const known = new Set(
      topic === "remote"
        ? remoteTools
        : topic === "local"
          ? localTools
          : [...remoteTools, ...localTools],
    );
    expect(operations(body).filter((name) => !known.has(name))).toEqual([]);
  });

  it.each(["remote", "local"] as const)(
    "explains bounded status waits and compact replies in %s",
    async (topic) => {
      const { body } = await getAuthoringGuide(topic);
      for (const name of [
        "check_packages",
        "Omit `engine` for the server default",
        ".sty",
        ".cls",
        "not_checked",
        "waitSeconds",
        "nextCheckSeconds",
        "compact: true",
        "get_render_diagnostics",
      ])
        expect(body).toContain(name);
    },
  );
  it("gives the diagnostics and troubleshooting topics steps for both connections", async () => {
    const { body } = await getAuthoringGuide("diagnostics");
    for (const name of ["get_render_diagnostics", "read_render_log"]) {
      expect(body).toContain(`\`${name}\``);
      expect(remoteTools).toContain(name);
      expect(localTools).toContain(name);
    }
    expect(body).toContain("`errors.json`");
    for (const topic of ["overview", "remote"] as const)
      expect((await getAuthoringGuide(topic)).body).toMatch(/troubleshooting/);
    expect(authoringTopics).toContain("troubleshooting");
  });

  it.each(["latex-rules.md", "layout-troubleshooting.md"])(
    "keeps complete before and after documents in %s",
    (file) => {
      const examples = authoringExamples(file);
      expect(examples.length).toBeGreaterThan(4);
      for (const { name, before, after } of examples) {
        expect(before, name).not.toBe(after);
        for (const document of [before, after]) {
          const open: string[] = [];
          for (const [, kind, environment = ""] of document.matchAll(
            /\\(begin|end)\{([^}]+)\}/g,
          ))
            if (kind === "begin") open.push(environment);
            else expect(open.pop(), name).toBe(environment);
          expect(open, name).toEqual([]);
          expect(document, name).not.toContain("% Paste");
          expect(document.indexOf("\\usepackage"), name).toBeLessThan(
            document.indexOf("\\begin{document}"),
          );
        }
      }
    },
  );
});

describe("AI authoring trial fixtures", () => {
  const fixture = "tests/fixtures/ai-authoring";
  const copy = async (folder = "saved") => {
    const directory = await mkdtemp(join(tmpdir(), "ai-authoring-"));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    await cp(join(fixture, folder), directory, { recursive: true });
    return directory;
  };
  const edit = async (
    directory: string,
    path: string,
    from: string,
    to: string,
  ) => {
    const text = await readFile(join(directory, path), "utf8");
    expect(text).toContain(from);
    await writeFile(
      join(directory, path),
      text.replace(from, () => to),
    );
  };

  it("refers to existing tests by name in the evaluation sheet", () => {
    const sheet = readFileSync("docs/ai-tex-evaluation.md", "utf8");
    expect(sheet).not.toMatch(/#L\d+\)/);
    const references = Array.from(
      sheet.matchAll(/\]\(\.\.\/([^)]+\.test\.ts)\)（`([^`]+)`）/g),
    );
    expect(references.length).toBeGreaterThan(10);
    for (const [, path = "", title = ""] of references)
      expect(readFileSync(path, "utf8"), path).toContain(`it("${title}"`);
  });

  it("accepts a requested font change and reports a missing or wider edit", async () => {
    const directory = await copy();
    expect(await checkSource("body-font", directory)).toEqual([
      "Missing: \\setmainjfont{HaranoAjiGothic-Regular}",
      "Not allowed: \\setmainjfont{HaranoAjiMincho-Regular}",
    ]);
    await edit(
      directory,
      "handout.sty",
      "HaranoAjiMincho-Regular",
      "HaranoAjiGothic-Regular",
    );
    expect(await checkSource("body-font", directory)).toEqual([]);
    await edit(directory, "main.tex", "a5paper", "a4paper");
    expect(await checkSource("body-font", directory)).toEqual([
      "Unrequested change: main.tex",
      "Missing: a5paper,10pt",
    ]);
  });

  it.each([
    ["\\documentclass[a5paper]{ltjsarticle}", "\\frac{b}{2a}"],
    ["\\usepackage[paper = a5]{geometry}", "\\dfrac{b}{2a}"],
    ["\\documentclass[paper=a5]{jlreq}", "\\tfrac b{2a}"],
  ])("accepts a new document with %s and %s", async (paper, fraction) => {
    // Start from one chapter and replace it, so no saved file is left over.
    const directory = await copy("saved/chapters");
    const save = (text: string) =>
      writeFile(join(directory, "formulas.tex"), text);
    await save(`${paper}\n$${fraction}\\pm\\sqrt{x}$`);
    expect(await checkSource("new", directory)).toEqual([]);
    await save("\\documentclass{article}\n$\\pm\\sqrt{x}$");
    expect(await checkSource("new", directory)).toEqual([
      "Missing: a5paper or paper=a5 or 148mm",
      "Missing: \\frac or \\dfrac or \\tfrac",
    ]);
  });

  it("accepts a continued edit and reports restored exclusions", async () => {
    const directory = await copy();
    const chapter = "chapters/formulas.tex";
    await edit(directory, chapter, "次の弐が", "次の式が");
    await writeFile(
      join(directory, chapter),
      `${await readFile(join(directory, chapter), "utf8")}$x=\\frac{-b\\pm\\sqrt{\\disc}}{2a}$\n`,
    );
    expect(await checkSource("continue", directory)).toEqual([]);
    await writeFile(
      join(directory, "table.tex"),
      "\\begin{tabular}{l}例\\end{tabular}\n",
    );
    expect(await checkSource("continue", directory)).toEqual([
      "Unrequested change: table.tex",
      "Not allowed: \\begin{tabular",
    ]);
    await expect(checkSource("explain", directory)).rejects.toThrow(
      "No Source expectations",
    );
  });
});
