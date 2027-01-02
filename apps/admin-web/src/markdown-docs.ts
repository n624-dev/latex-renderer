import { publicAssetUrl } from "./asset-url.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import {
  displayTime,
  displayLocales,
  type DisplayLocale,
} from "@latex-renderer/shared/locale";
import { LruCache } from "@latex-renderer/shared/lru-cache";
import matter from "gray-matter";
import { Marked, Renderer, type Token, type Tokens } from "marked";
import { languageName, siteText } from "./site-messages.js";
import { escapeHtml, shell } from "./templates-shared.js";

export interface PublicDocMetadata {
  slug: string;
  category: string;
  title: string;
  description: string;
  navOrder: number;
  updated: string;
  since: string;
  /** Revision for which `updated` was recorded. */
  recordedRevision: string;
  /** Translations: revision of the Japanese page they correspond to. */
  translatedFrom?: string;
  sourcePath: string;
}

export interface PublicDoc extends PublicDocMetadata {
  markdown: string;
  /** Content hash of the page, independent of Git history. */
  revision: string;
  html: string;
  headings: readonly PublicDocHeading[];
  searchableMarkdown: string;
  /** Fragments of the localized headings which have a shared explicit ID. */
  anchorAliases: ReadonlySet<string>;
}

export interface PublicDocHeading {
  depth: number;
  id: string;
  text: string;
  historical?: true;
}

const contentDirectory = fileURLToPath(
  new URL("../../../docs/public/", import.meta.url),
);
const sourceFiles = [
  "index.md",
  "client.md",
  "self-hosting.md",
  "server-setup.md",
  "lan-https.md",
  "lan-https-authority.md",
  "updates.md",
  "backups.md",
  "web.md",
  "windows.md",
  "cli.md",
  "integrations.md",
  "mcp.md",
  "ai-connections.md",
  "projects.md",
  "outputs.md",
  "troubleshooting.md",
  "security.md",
  "api.md",
  "contributing.md",
  "reference.md",
] as const;

const navigationGroups = [
  {
    slugs: [
      "index",
      "web",
      "client",
      "windows",
      "cli",
      "integrations",
      "mcp",
      "ai-connections",
      "projects",
      "outputs",
      "troubleshooting",
    ],
  },
  {
    slugs: [
      "self-hosting",
      "server-setup",
      "lan-https",
      "lan-https-authority",
      "updates",
      "backups",
    ],
  },
  {
    slugs: ["api", "security", "contributing", "reference"],
  },
];

// Every guide in every language, with and without a language prefix. The pages
// depend only on the installed files and the configured origin, not on the
// request or the signed-in user.
const renderedPages = new LruCache<string, string>(
  sourceFiles.length * (displayLocales.length + 1),
);

export function renderPublicDoc(
  slug: string,
  language?: DisplayLocale,
  origin?: string,
): string {
  return renderedPages.getOrCreate(
    `${origin ?? ""}${docUrl(slug, language)}`,
    () => renderPage(slug, language, origin),
  );
}

function renderPage(
  slug: string,
  language?: DisplayLocale,
  origin?: string,
): string {
  const locale = language ?? "ja";
  const t = siteText(locale);
  const documents = getPublicDocs(locale);
  const bySlug = new Map(documents.map((doc) => [doc.slug, doc]));
  const url = (item: string) => docUrl(item, language);
  const document = bySlug.get(slug);
  if (document === undefined)
    throw new Error(`Unknown public document: ${slug}`);
  const titles = [t("docsUsing"), t("docsRunning"), t("docsIntegration")];
  const navigation = navigationGroups
    .map(({ slugs }, index) => {
      const links = slugs
        .map((itemSlug) => bySlug.get(itemSlug))
        .filter((item): item is PublicDoc => item !== undefined)
        .map(
          (item) =>
            `<a href="${url(item.slug)}"${item.slug === slug ? ' aria-current="page"' : ""}>${escapeHtml(item.title)}</a>`,
        )
        .join("");
      return links
        ? `<div class="docs-nav-group group" role="group" aria-labelledby="guide-group-${index}"><h2 id="guide-group-${index}">${escapeHtml(titles[index] ?? "")}</h2>${links}</div>`
        : "";
    })
    .join("");
  const contents = escapeHtml(t("docsContents"));
  const toc =
    document.headings.length < 5
      ? ""
      : `<details class="docs-toc"><summary>${contents}</summary><nav aria-label="${contents}">${document.headings.map((heading) => `<a class="toc-depth-${heading.depth}" href="#${escapeHtml(heading.id)}">${escapeHtml(heading.text)}</a>`).join("")}</nav></details>`;
  const index = documents.indexOf(document);
  const previous = documents[index - 1];
  const next = documents[index + 1];
  const pager = `<nav class="docs-pager pager" aria-label="${escapeHtml(t("docsRelated"))}">${previous === undefined ? "<span></span>" : `<a rel="prev" href="${url(previous.slug)}">${escapeHtml(t("docsPrevious"))}${locale === "ja" ? "：" : " – "}${escapeHtml(previous.title)}</a>`}${next === undefined ? "" : `<a rel="next" href="${url(next.slug)}">${escapeHtml(t("docsNext"))}${locale === "ja" ? "：" : " – "}${escapeHtml(next.title)}</a>`}</nav>`;
  const footer =
    document.slug === "contributing"
      ? ""
      : `<a href="${url("contributing")}">${escapeHtml(t("docsFeedback"))}</a>`;
  const indexUrl =
    language === undefined
      ? "/assets/docs-search.json"
      : `/${language}/assets/docs-search.json`;
  const html =
    language === "ja"
      ? document.html.replaceAll('href="/docs/', 'href="/ja/docs/')
      : document.html;
  return shell(
    document.title,
    `<div class="docs-layout">
      <aside class="docs-sidebar">
        <div class="docs-search field" role="search">
          <label for="docs-search">${escapeHtml(t("docsSearch"))}</label>
          <input class="input" id="docs-search" type="search" autocomplete="off" placeholder="${escapeHtml(t("docsExample"))}" aria-controls="docs-search-results" data-index-url="${publicAssetUrl(indexUrl, publicDocsSearchJson(language))}">
          <p id="docs-search-status" class="docs-search-status" role="status"></p>
          <div id="docs-search-results" class="docs-search-results"></div>
        </div>
        <details class="docs-menu"><summary>${escapeHtml(t("docsAll"))}</summary><nav class="docs-nav" aria-label="${escapeHtml(t("docsNavigation"))}">${navigation}</nav></details>
      </aside>
      <div class="docs-main">
        <div class="head"><div><h1>${escapeHtml(document.title)}</h1></div></div><p>${escapeHtml(document.description)}</p>
        ${toc}
        ${translationNotice(document, locale)}<article class="docs-content">${html}</article>
        ${pager}
        <footer class="docs-meta"><p>${escapeHtml(t("docsUpdated"))} <time datetime="${escapeHtml(document.updated)}">${escapeHtml(displayTime(document.updated, locale, "UTC", "day") ?? "—")}</time></p><div class="pager"><a href="https://github.com/n624-dev/latex-renderer/blob/main/${document.sourcePath}">${escapeHtml(t("docsSource"))}</a>${footer}</div></footer>
      </div>
    </div>`,
    locale,
    {
      docsRoot: url("index"),
      languageUrl: (choice) => docUrl(slug, choice),
      search: { description: document.description, origin },
    },
  );
}

/** A translation is behind when the Japanese page has changed since. */
export function isTranslationBehind(document: PublicDoc): boolean {
  const source = publicDocs.find(({ slug }) => slug === document.slug);
  return (
    document.translatedFrom !== undefined &&
    document.translatedFrom !== source?.revision
  );
}

export function translationNotice(
  document: PublicDoc,
  locale: DisplayLocale,
): string {
  if (!isTranslationBehind(document)) return "";
  const current = locale === "en" ? "ja" : "en";
  const link = `<a href="${docUrl(document.slug, current)}" lang="${current}" hreflang="${current}">${escapeHtml(languageName(current))}</a>`;
  return `<div class="notice note" data-icon="warning"><p>${siteText(locale, escapeHtml)("docsTranslationBehind", { language: link })}</p></div>`;
}

const searchIndexes = new LruCache<DisplayLocale | undefined, string>(
  displayLocales.length + 1,
);

export function publicDocsSearchJson(language?: DisplayLocale): string {
  return searchIndexes.getOrCreate(language, () => searchIndex(language));
}

function searchIndex(language?: DisplayLocale): string {
  const documents = getPublicDocs(language ?? "ja");
  return `${JSON.stringify(
    documents.map((document) => ({
      title: document.title,
      description: document.description,
      category: document.category,
      url: docUrl(document.slug, language),
      headings: document.headings.filter(({ historical }) => !historical),
      text: document.searchableMarkdown
        .replaceAll(/[`*_>#|(){}~-]/g, " ")
        .replaceAll("[", " ")
        .replaceAll("]", " ")
        .replaceAll(/\s+/g, " ")
        .trim(),
    })),
  )}\n`;
}

export const docsPage = () => renderPublicDoc("index");
export const windowsDocsPage = () => renderPublicDoc("windows");
export const cliDocsPage = () => renderPublicDoc("cli");
export const integrationsDocsPage = () => renderPublicDoc("integrations");
export const projectsDocsPage = () => renderPublicDoc("projects");
export const troubleshootingDocsPage = () => renderPublicDoc("troubleshooting");
export const apiDocsPage = () => renderPublicDoc("api");

function loadPublicDoc(
  filename: string,
  language: DisplayLocale = "ja",
): PublicDoc {
  const path = language === "ja" ? filename : `${language}/${filename}`;
  const sourcePath = `docs/public/${path}`;
  const parsed = matter(readFileSync(join(contentDirectory, path), "utf8"));
  const metadata = validateMetadata(parsed.data, sourcePath);
  const { translatedFrom } = parsed.data;
  if (filename !== `${metadata.slug}.md`) {
    throw new Error(`${sourcePath}: frontmatter slug must match its filename`);
  }
  return {
    ...metadata,
    ...(language === "ja"
      ? {}
      : {
          translatedFrom:
            typeof translatedFrom === "string" ? translatedFrom : "",
        }),
    sourcePath,
    markdown: parsed.content,
    revision: documentRevision(metadata, parsed.content),
    ...renderMarkdownDocument(parsed.content, language),
  };
}

/** Identify what a reader sees. Commit IDs would not survive squash merges and
 * are absent from shallow clones and release archives. */
export function documentRevision(
  {
    slug,
    title,
    description,
  }: Pick<PublicDoc, "slug" | "title" | "description">,
  markdown: string,
): string {
  const text = markdown.replaceAll("\r\n", "\n").trim();
  // Promoting a release may change only its version number in these guides.
  const content =
    slug === "self-hosting"
      ? text.replaceAll(/\d+\.\d+\.\d+(?:-rc\.\d+)?/g, "X.Y.Z")
      : text;
  return createHash("sha256")
    .update(JSON.stringify([title, description, content]))
    .digest("hex")
    .slice(0, 12);
}

function validateMetadata(
  value: Record<string, unknown>,
  sourcePath: string,
): Omit<PublicDocMetadata, "sourcePath" | "translatedFrom"> {
  const stringField = (name: string): string => {
    const field = value[name];
    if (typeof field !== "string" || field.trim().length === 0) {
      throw new Error(
        `${sourcePath}: frontmatter ${name} must be a non-empty string`,
      );
    }
    return field;
  };
  if (!Number.isInteger(value.navOrder) || Number(value.navOrder) < 0) {
    throw new Error(
      `${sourcePath}: frontmatter navOrder must be a non-negative integer`,
    );
  }
  const slug = stringField("slug");
  if (!/^(?:index|[a-z][a-z0-9-]*)$/.test(slug)) {
    throw new Error(`${sourcePath}: frontmatter slug is invalid`);
  }
  const updated = stringField("updated");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(updated)) {
    throw new Error(`${sourcePath}: frontmatter updated must use YYYY-MM-DD`);
  }
  return {
    slug,
    title: stringField("title"),
    category: stringField("category"),
    description: stringField("description"),
    navOrder: Number(value.navOrder),
    updated,
    since: stringField("since"),
    recordedRevision: typeof value.revision === "string" ? value.revision : "",
  };
}

export function renderMarkdown(
  markdown: string,
  locale: DisplayLocale = "ja",
): string {
  return renderMarkdownDocument(markdown, locale).html;
}

function renderMarkdownDocument(
  markdown: string,
  locale: DisplayLocale = "ja",
): Pick<
  PublicDoc,
  "html" | "headings" | "searchableMarkdown" | "anchorAliases"
> {
  const headings: PublicDocHeading[] = [];
  const marked = new Marked();
  const tokens = marked.lexer(markdown, { gfm: true });
  const ids = new Set<string>();
  void marked.walkTokens(tokens, (token) => {
    if (token.type === "heading") ids.add(headingId(token.text as string).id);
  });
  const anchorAliases = new Set<string>();
  const renderer = new DocsRenderer(headings, locale, ids, anchorAliases);
  const rendered = marked.parser(tokens, { gfm: true, renderer });
  return {
    html: rendered
      .replaceAll("<table>", '<div class="table-wrap"><table>')
      .replaceAll("</table>", "</table></div>"),
    headings,
    anchorAliases,
    searchableMarkdown: tokens
      .filter((token) => !historicalDetails(token))
      .map((token) => token.raw)
      .join(""),
  };
}

class DocsRenderer extends Renderer {
  readonly #headingCounts = new Map<string, number>();
  readonly #headings: PublicDocHeading[];
  #historical = false;

  constructor(
    headings: PublicDocHeading[],
    private readonly locale: DisplayLocale,
    private readonly ids: ReadonlySet<string>,
    private readonly aliases: Set<string>,
  ) {
    super();
    this.#headings = headings;
  }

  override code(token: Tokens.Code): string {
    const label = escapeHtml(siteText(this.locale)("codeExample"));
    return super
      .code(token)
      .replace(
        "<pre>",
        () => `<pre tabindex="0" role="region" aria-label="${label}">`,
      );
  }

  override heading({ tokens, depth, text }: Tokens.Heading): string {
    const { id: base, label, suffix } = headingId(text);
    const count = (this.#headingCounts.get(base) ?? 0) + 1;
    this.#headingCounts.set(base, count);
    const id = count === 1 ? base : `${base}-${count}`;
    if (depth === 2 || depth === 3)
      this.#headings.push({
        depth,
        id,
        text: label,
        ...(this.#historical ? { historical: true } : {}),
      });
    const rendered = this.parser.parseInline(tokens);
    const body = suffix ? rendered.slice(0, -suffix.length) : rendered;
    // Links made from the localized heading keep working with a shared ID.
    const alias = headingSlug(label);
    const alternateAnchor =
      suffix && !this.ids.has(alias) && !this.aliases.has(alias)
        ? `<span id="${escapeHtml(alias)}" aria-hidden="true"></span>`
        : "";
    if (alternateAnchor) this.aliases.add(alias);
    const labelLink = escapeHtml(siteText(this.locale)("headingLink"));
    return `<h${depth} id="${escapeHtml(id)}">${body}<a class="heading-permalink" href="#${escapeHtml(id)}" aria-label="${labelLink}">#</a>${alternateAnchor}</h${depth}>\n`;
  }

  override blockquote(quote: Tokens.Blockquote): string {
    // A deliberately small Markdown-only disclosure syntax. Raw HTML remains
    // escaped; titles and nested content use the existing safe renderers.
    const title = detailsTitle(quote);
    if (title !== undefined) {
      const wasHistorical = this.#historical;
      this.#historical = wasHistorical || historicalDetails(quote);
      const body = this.parser.parse(quote.tokens.slice(1));
      this.#historical = wasHistorical;
      const label = historicalDetails(quote)
        ? title.replace(/^履歴資料/u, siteText(this.locale)("historical"))
        : title;
      return `<details class="docs-details"><summary>${escapeHtml(label)}</summary>${body}</details>\n`;
    }
    const rendered = this.parser.parse(quote.tokens);
    const match = rendered.match(/^<p>\[!(NOTE|WARNING)\]\s*/);
    if (match === null) return `<blockquote>\n${rendered}</blockquote>\n`;
    const kind = match[1]?.toLowerCase() ?? "note";
    return `<div class="notice ${kind}">${rendered.replace(match[0], "<p>")}</div>\n`;
  }

  override html({ text }: Tokens.HTML | Tokens.Tag): string {
    return escapeHtml(text);
  }
}

function detailsTitle(quote: Tokens.Blockquote): string | undefined {
  const first = quote.tokens[0];
  const text: unknown = first?.type === "paragraph" ? first.text : undefined;
  return typeof text === "string"
    ? /^\[!DETAILS\] ([^\n]+)$/.exec(text)?.[1]
    : undefined;
}

function historicalDetails(token: Token): boolean {
  return (
    token.type === "blockquote" &&
    (detailsTitle(token as Tokens.Blockquote)?.startsWith("履歴資料") ?? false)
  );
}

function headingId(text: string): {
  id: string;
  label: string;
  suffix: string;
} {
  const explicit = text.match(
    / \{#([\p{Letter}\p{Number}][\p{Letter}\p{Number}-]*)\}$/u,
  );
  const suffix = explicit?.[0] ?? "";
  const label = suffix ? text.slice(0, -suffix.length) : text;
  return { id: explicit?.[1] ?? headingSlug(label), label, suffix };
}

function headingSlug(value: string): string {
  const slug = value
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[^\p{Letter}\p{Number}]+/gu, "-")
    .replaceAll(/^-|-$/g, "");
  return slug || "section";
}

export function docUrl(slug: string, language?: DisplayLocale): string {
  const root = language === undefined ? "/docs/" : `/${language}/docs/`;
  return slug === "index" ? root : `${root}${slug}/`;
}

function loadDocs(locale: DisplayLocale): readonly PublicDoc[] {
  return sourceFiles
    .map((filename) => loadPublicDoc(filename, locale))
    .sort((left, right) => left.navOrder - right.navOrder);
}

export const publicDocs = loadDocs("ja");

const localizedDocs = new LruCache<DisplayLocale, readonly PublicDoc[]>(
  displayLocales.length,
);

export function getPublicDocs(locale: DisplayLocale): readonly PublicDoc[] {
  if (locale === "ja") return publicDocs;
  return localizedDocs.getOrCreate(locale, () => loadDocs(locale));
}

export const publicDocSlugs = sourceFiles.map((filename) =>
  filename.slice(0, -3),
);
