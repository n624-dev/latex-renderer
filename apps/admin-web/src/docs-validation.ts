import { renderEngineSchema } from "@latex-renderer/contracts";
import { isTranslationBehind, type PublicDoc } from "./markdown-docs.js";

export interface OpenApiDocument {
  name: string;
  publicPath: string;
  source: string;
}

export interface DocsValidationInput {
  docs: readonly PublicDoc[];
  localizedDocs?: ReadonlyArray<{ root: string; docs: readonly PublicDoc[] }>;
  publicPaths: readonly string[];
  openApis: readonly OpenApiDocument[];
  resolveCliHelp: (commandPath: string) => string | undefined;
}

type CliBinary = "latex-render" | "n624-latex";
const methods = "get|post|put|patch|delete|head|options";
const documentedMethods = new RegExp(`\\b(${methods.toUpperCase()})\\b`, "g");
const globalCliOptions = new Set(["--json", "--profile"]);
const setupCliOptions = new Set([
  "--base-uri",
  "--install-directory",
  "--bin-directory",
  "--skill-target",
  "--mcp-target",
  "--api-key-stdin",
]);
const mcpSetupCommands = [
  "codex mcp add latex-renderer -- n624-latex mcp",
  "claude mcp add --scope user latex-renderer -- n624-latex mcp",
] as const;

export function assertPublicDocsValid(input: DocsValidationInput): void {
  const errors = validatePublicDocs(input);
  if (errors.length !== 0) {
    throw new Error(
      `Public documentation validation failed:\n- ${errors.join("\n- ")}`,
    );
  }
}

export function validatePublicDocs({
  docs,
  localizedDocs = [],
  publicPaths,
  openApis,
  resolveCliHelp,
}: DocsValidationInput): string[] {
  const errors: string[] = [];
  const docsByPath = new Map(
    [{ root: "/docs/", docs }, ...localizedDocs].flatMap(({ root, docs }) =>
      docs.map((doc) => [docUrl(doc.slug, root), doc] as const),
    ),
  );
  const knownPaths = new Set([...publicPaths, ...docsByPath.keys()]);

  for (const [path, doc] of docsByPath) {
    for (const target of markdownLinks(doc.markdown)) {
      validateLink(doc, path, target, knownPaths, docsByPath, errors);
    }
  }

  for (const localized of localizedDocs)
    validateSections(docs, localized.docs, errors);
  validateRevisions([...docsByPath.values()], errors);
  validateCliExamples([...docsByPath.values()], resolveCliHelp, errors);
  validateMcpExamples(docs, errors);
  validateOpenApiCoverage(docs, openApis, errors);
  return errors;
}

/** Every translation has the sections of the Japanese page in the same order. */
function validateSections(
  sources: readonly PublicDoc[],
  translations: readonly PublicDoc[],
  errors: string[],
): void {
  const sections = (doc: PublicDoc) =>
    doc.headings.map(({ depth, id }) => `${"#".repeat(depth)} ${id}`);
  for (const translation of translations) {
    const source = sources.find(({ slug }) => slug === translation.slug);
    if (source === undefined || source === translation) continue;
    const expected = sections(source);
    const actual = sections(translation);
    const missing = expected.filter((section) => !actual.includes(section));
    const extra = actual.filter((section) => !expected.includes(section));
    if (missing.length !== 0)
      errors.push(
        `${translation.sourcePath}: missing sections ${missing.join(", ")}`,
      );
    if (extra.length !== 0)
      errors.push(
        `${translation.sourcePath}: sections absent from ${source.sourcePath}: ${extra.join(", ")}`,
      );
    if (
      missing.length === 0 &&
      extra.length === 0 &&
      actual.join("\n") !== expected.join("\n")
    )
      errors.push(
        `${translation.sourcePath}: sections are in a different order from ${source.sourcePath}`,
      );
  }
}

function validateRevisions(docs: readonly PublicDoc[], errors: string[]): void {
  for (const doc of new Set(docs))
    if (doc.recordedRevision !== doc.revision)
      errors.push(
        `${doc.sourcePath}: changed since its updated date was recorded; run pnpm docs:stamp`,
      );
}

/** Translations whose Japanese page has changed since they were translated.
 * Readers see a notice until they are brought up to date. */
export function outdatedTranslations({
  localizedDocs = [],
}: Pick<DocsValidationInput, "localizedDocs">): string[] {
  return localizedDocs
    .flatMap(({ docs }) => docs)
    .filter(isTranslationBehind)
    .map(({ sourcePath }) => sourcePath);
}

function validateLink(
  source: PublicDoc,
  sourceUrl: string,
  target: string,
  knownPaths: ReadonlySet<string>,
  docsByPath: ReadonlyMap<string, PublicDoc>,
  errors: string[],
): void {
  if (/^(?:https?:|mailto:)/i.test(target)) return;
  let url: URL;
  try {
    url = new URL(target, `https://docs.invalid${sourceUrl}`);
  } catch {
    errors.push(`${source.sourcePath}: invalid link ${target}`);
    return;
  }
  if (url.origin !== "https://docs.invalid") return;
  const path = decodeURIComponent(url.pathname);
  if (!knownPaths.has(path)) {
    errors.push(`${source.sourcePath}: broken internal link ${target}`);
    return;
  }
  if (url.hash === "") return;
  const linkedDoc = docsByPath.get(path);
  const fragment = decodeURIComponent(url.hash.slice(1));
  if (
    linkedDoc === undefined ||
    !(
      linkedDoc.headings.some(({ id }) => id === fragment) ||
      linkedDoc.anchorAliases.has(fragment)
    )
  ) {
    errors.push(`${source.sourcePath}: missing heading anchor ${target}`);
  }
}

function markdownLinks(markdown: string): string[] {
  return [
    ...markdown.matchAll(
      /(?<!!)\[[^\]]*\]\((?:<([^>]+)>|([^\s)]+))(?:\s+["'][^)]*["'])?\)/g,
    ),
  ].flatMap((match) => {
    const target = match[1] ?? match[2];
    return target === undefined ? [] : [target];
  });
}

function validateCliExamples(
  docs: readonly PublicDoc[],
  resolveCliHelp: (commandPath: string) => string | undefined,
  errors: string[],
): void {
  const cache = new Map<string, string | undefined>();
  for (const doc of docs) {
    for (const { binary, invocation } of cliInvocations(doc.markdown)) {
      const engine = renderEngineSchema.safeParse(
        invocation.split(/\s+/, 1)[0],
      );
      const commandPath =
        binary === "n624-latex" &&
        /^[^\s-][^\s]*\.tex(?:\s|$)/i.test(invocation)
          ? "compile"
          : engine.success
            ? engine.data
            : documentedCommandPath(invocation);
      const compile = commandPath === "compile" || engine.success;
      const usage = `Usage: n624-latex ${commandPath}`.trimEnd();
      let help = cache.get(commandPath);
      if (!cache.has(commandPath)) {
        help = resolveCliHelp(commandPath);
        cache.set(commandPath, help);
      }
      if (
        help === undefined ||
        !help.includes(usage) ||
        (compile && binary !== "n624-latex")
      ) {
        errors.push(
          `${doc.sourcePath}: unknown CLI command in \`${invocation}\``,
        );
        continue;
      }
      for (const option of invocation.match(/--[a-z][a-z0-9-]*/g) ?? []) {
        if (globalCliOptions.has(option)) continue;
        if (commandPath.startsWith("setup ") && setupCliOptions.has(option))
          continue;
        if (!help.includes(option)) {
          errors.push(
            `${doc.sourcePath}: unknown CLI option ${option} in \`${invocation}\``,
          );
        }
      }
    }
  }
}

function cliInvocations(
  markdown: string,
): Array<{ binary: CliBinary; invocation: string }> {
  return codeBlockLines(markdown).flatMap((line) => {
    if (
      line.trimStart().startsWith("#") ||
      /^(?:codex|claude) mcp add\b/.test(line.trimStart())
    )
      return [];
    const match = line.match(/\b(latex-render|n624-latex)\s+(.+?)\s*$/);
    const binary = match?.[1];
    const invocation = match?.[2];
    if (
      (binary !== "n624-latex" && binary !== "latex-render") ||
      invocation === undefined ||
      (binary === "n624-latex" && /^(?:admin|server)\b/.test(invocation))
    )
      return [];
    return [{ binary, invocation }];
  });
}

function documentedCommandPath(invocation: string): string {
  const tokens = invocation.split(/\s+/);
  if (tokens[0] === "connection" && tokens[1] && !tokens[1].startsWith("-"))
    return tokens.slice(0, 2).join(" ");
  const commands: string[] = [];
  for (const token of tokens) {
    if (
      token.startsWith("-") ||
      token.startsWith("[") ||
      token.startsWith("<") ||
      token === "." ||
      /[\\/:]/.test(token)
    )
      break;
    commands.push(token);
  }
  return commands.join(" ");
}

function validateMcpExamples(
  docs: readonly PublicDoc[],
  errors: string[],
): void {
  const counts = new Map<string, number>(
    mcpSetupCommands.map((command) => [command, 0]),
  );
  for (const doc of docs) {
    for (const line of codeBlockLines(doc.markdown)) {
      const command = line.trim();
      if (!/^(?:codex|claude) mcp add\b/.test(command)) continue;
      if (!counts.has(command)) {
        errors.push(
          `${doc.sourcePath}: invalid MCP setup command \`${command}\``,
        );
        continue;
      }
      counts.set(command, (counts.get(command) ?? 0) + 1);
    }
  }
  for (const [command, count] of counts) {
    if (count === 0) errors.push(`missing MCP setup example \`${command}\``);
  }
}

function codeBlockLines(markdown: string): string[] {
  const source = markdown.replace(/^> ?/gm, "");
  return [
    ...source.matchAll(/^ {0,3}```[^\n]*\n([\s\S]*?)^ {0,3}```/gm),
  ].flatMap((match) => match[1]?.split("\n") ?? []);
}

function validateOpenApiCoverage(
  docs: readonly PublicDoc[],
  openApis: readonly OpenApiDocument[],
  errors: string[],
): void {
  const markdown = docs.map(({ markdown: source }) => source).join("\n");
  const documented = new Set(
    [
      ...markdown.matchAll(
        /^(?:>[ \t]*)?\|([^|\n]+)\|[ \t]*`(\/api\/v1\/[^`]+)`/gm,
      ),
    ].flatMap((match) => {
      const methodCell = match[1] ?? "";
      return [...methodCell.matchAll(documentedMethods)].map(
        ([method]) => `${method} ${match[2]}`,
      );
    }),
  );
  const specified = new Set<string>();
  for (const openApi of openApis) {
    for (const { method, path } of openApiOperations(openApi.source))
      specified.add(`${method} ${path}`);
    if (!markdownLinks(markdown).includes(openApi.publicPath)) {
      errors.push(`missing link to ${openApi.name} at ${openApi.publicPath}`);
    }
  }
  for (const operation of specified) {
    if (!documented.has(operation))
      errors.push(`OpenAPI operation is undocumented: ${operation}`);
  }
  for (const operation of documented) {
    if (!specified.has(operation))
      errors.push(
        `documented API operation is absent from OpenAPI: ${operation}`,
      );
  }
}

export function openApiOperations(
  source: string,
): Array<{ method: string; path: string }> {
  const operations: Array<{ method: string; path: string }> = [];
  let inPaths = false;
  let path: string | undefined;
  for (const line of source.split("\n")) {
    if (line === "paths:") {
      inPaths = true;
      continue;
    }
    if (!inPaths) continue;
    if (/^[^\s]/.test(line)) break;
    const pathMatch = line.match(/^ {2}(\/[^:]+):\s*$/);
    if (pathMatch?.[1] !== undefined) {
      path = pathMatch[1];
      continue;
    }
    const methodMatch = line.match(new RegExp(`^ {4}(${methods}):\\s*$`, "i"));
    if (path !== undefined && methodMatch?.[1] !== undefined)
      operations.push({ method: methodMatch[1].toUpperCase(), path });
  }
  return operations;
}

function docUrl(slug: string, root: string): string {
  return slug === "index" ? root : `${root}${slug}/`;
}
