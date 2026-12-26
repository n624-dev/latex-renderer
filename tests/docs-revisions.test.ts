import { describe, expect, it } from "vitest";
import {
  outdatedTranslations,
  validatePublicDocs,
} from "../apps/admin-web/src/docs-validation.js";
import {
  documentRevision,
  getPublicDocs,
  publicDocs,
  translationNotice,
  type PublicDoc,
} from "../apps/admin-web/src/markdown-docs.js";
import { stampDocument } from "../docs-stamp.js";

function guide(slug: string, docs = publicDocs): PublicDoc {
  const found = docs.find((doc) => doc.slug === slug);
  if (found === undefined) throw new Error(`Missing guide ${slug}`);
  return found;
}

function revisionErrors(docs: readonly PublicDoc[]): string[] {
  return validatePublicDocs({
    docs,
    publicPaths: [],
    openApis: [],
    resolveCliHelp: () => undefined,
  }).filter((error) => error.includes("pnpm docs:stamp"));
}

describe("documentation translations", () => {
  const sectionErrors = (doc: PublicDoc) =>
    validatePublicDocs({
      docs: publicDocs,
      localizedDocs: [{ root: "/de/docs/", docs: [doc] }],
      publicPaths: [],
      openApis: [],
      resolveCliHelp: () => undefined,
    }).filter((error) => error.includes("section"));

  it("requires the sections of the Japanese page in the same order", () => {
    const page = guide("updates", getPublicDocs("de"));
    const [first, second, ...rest] = page.headings;
    if (first === undefined || second === undefined)
      throw new Error("The guide needs two sections");
    expect(sectionErrors(page)).toEqual([]);
    expect(sectionErrors({ ...page, headings: [first, ...rest] })).toEqual([
      `docs/public/de/updates.md: missing sections ${"#".repeat(second.depth)} ${second.id}`,
    ]);
    const added = { depth: 2, id: "only-here", text: "Only here" };
    expect(
      sectionErrors({ ...page, headings: [...page.headings, added] }),
    ).toEqual([
      "docs/public/de/updates.md: sections absent from docs/public/updates.md: ## only-here",
    ]);
    expect(
      sectionErrors({ ...page, headings: [second, first, ...rest] }),
    ).toEqual([
      "docs/public/de/updates.md: sections are in a different order from docs/public/updates.md",
    ]);
  });

  it("keeps links made from translated headings working", () => {
    const page = guide("updates", getPublicDocs("de"));
    expect(page.anchorAliases.size).toBeGreaterThan(0);
    for (const alias of page.anchorAliases) {
      expect(page.html).toContain(`<span id="${alias}" aria-hidden="true">`);
      expect(page.headings.some(({ id }) => id === alias)).toBe(false);
    }
    const ids = [...page.html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("documentation revisions", () => {
  it("rejects a changed page whose updated date was not recorded", () => {
    const page = guide("updates");
    expect(revisionErrors([page])).toEqual([]);
    const markdown = `${page.markdown}\nAnother paragraph.\n`;
    const changed = {
      ...page,
      markdown,
      revision: documentRevision(page, markdown),
    };
    expect(revisionErrors([changed])).toEqual([
      expect.stringContaining("docs/public/updates.md: changed since"),
    ]);
  });

  it("identifies visible content independently of line endings", () => {
    const page = guide("web");
    expect(documentRevision(page, page.markdown.replaceAll("\n", "\r\n"))).toBe(
      page.revision,
    );
    expect(
      documentRevision({ ...page, title: "Another title" }, page.markdown),
    ).not.toBe(page.revision);
  });

  it("ignores only the pinned release in the self-hosting guide", () => {
    const text = "Download v7.8.8 from latex-renderer-server-7.8.8.tar.gz";
    const promoted = text.replaceAll("7.8.8", "7.8.9");
    const revision = (slug: string, markdown: string) =>
      documentRevision({ ...guide("web"), slug }, markdown);
    expect(revision("self-hosting", promoted)).toBe(
      revision("self-hosting", text),
    );
    expect(revision("self-hosting", `${promoted} now`)).not.toBe(
      revision("self-hosting", text),
    );
    expect(revision("updates", promoted)).not.toBe(revision("updates", text));
  });

  it("records a date only for changed content and a source only on request", () => {
    const text =
      '---\nslug: web\nupdated: "2026-01-01"\nrevision: "aaa"\n---\n\nupdated: body\n';
    const unchanged = { revision: "aaa", recordedRevision: "aaa" };
    const changed = { revision: "bbb", recordedRevision: "aaa" };
    expect(stampDocument(text, unchanged, "2026-02-02")).toBe(text);
    expect(stampDocument(text, changed, "2026-02-02")).toBe(
      '---\nslug: web\nupdated: "2026-02-02"\nrevision: "bbb"\n---\n\nupdated: body\n',
    );
    expect(stampDocument(text, unchanged, "2026-02-02", "ccc")).toBe(
      '---\nslug: web\nupdated: "2026-01-01"\nrevision: "aaa"\ntranslatedFrom: "ccc"\n---\n\nupdated: body\n',
    );
  });

  it("points readers to the current version while a translation is behind", () => {
    const source = guide("updates");
    for (const [locale, link] of [
      ["de", "/en/docs/updates/"],
      ["en", "/ja/docs/updates/"],
    ] as const) {
      const page = guide("updates", getPublicDocs(locale));
      const current = { ...page, translatedFrom: source.revision };
      const behind = { ...page, translatedFrom: "000000000000" };
      expect(translationNotice(current, locale)).toBe("");
      const notice = translationNotice(behind, locale);
      expect(notice).toContain('class="notice note"');
      expect(notice).toContain(`href="${link}"`);
      expect(notice).not.toContain("{language}");
      expect(
        outdatedTranslations({
          localizedDocs: [
            { root: `/${locale}/docs/`, docs: [current, behind] },
          ],
        }),
      ).toEqual([page.sourcePath]);
    }
    expect(translationNotice(source, "ja")).toBe("");
  });
});
