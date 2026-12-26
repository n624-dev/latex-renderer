# Public documentation content

Public documentation lives in `docs/public/*.md`. The Web and Cloudflare
Static Assets builds read these files directly; normal body edits should not
require TypeScript changes. When adding a page, register its filename and
navigation group in `apps/admin-web/src/markdown-docs.ts` and link to it from
the related guide. The Web and Static Assets builds then serve the same page and
include it in site search.

Each published file starts with this frontmatter contract:

```yaml
---
slug: cli
category: CLI
title: CLI
description: Short page summary
navOrder: 30
updated: "2026-08-10"
since: "v1.0.0"
revision: "76ae4ece5608"
---
```

- `slug` is `index` or a lowercase URL segment and must match the filename.
- `navOrder` is a unique non-negative integer.
- `updated` uses `YYYY-MM-DD` and must be quoted so YAML keeps it as text. It is
  the date shown to readers.
- `revision` is a hash of the title, description and body for which `updated`
  was recorded. Do not edit it by hand.
- Translations also have `translatedFrom`, the revision of the Japanese page
  they correspond to.
- `since` identifies the first compatible service/client release.
- H2/H3 headings receive deterministic Japanese-compatible fragment IDs.
- GitHub-flavored tables and fenced code blocks are supported.
- `> [!NOTE]` and `> [!WARNING]` blockquotes become styled notices.
- Raw HTML is escaped. Use Markdown rather than embedding executable markup.

## Dates and translations

The Japanese pages in `docs/public/` are the source of the other 17 languages.
After editing any page, record its date and revision:

```bash
pnpm docs:stamp
```

After bringing translations up to date with the Japanese page, also mark them as
current. Name a page for all languages or a single translation:

```bash
pnpm docs:stamp --translated updates de/mcp
```

Every translation has the same second- and third-level headings, in the same order
and with the same explicit IDs, as the Japanese page. `pnpm check:docs` fails when
they differ or when a page changed without a new date. It warns when the
Japanese page changed after a translation, and readers see a short notice with a
link to the English version until the translation is marked as current. The
revisions depend only on the content, so they also work in shallow clones and
release archives and survive squash merges. The version number in the
self-hosting guides does not count, because promoting a Stable release may
change nothing else there.

## Checks

Run the same documentation contract checks used by pull-request CI with:

```bash
pnpm check:docs
```

This builds on the repository Markdown source and rejects broken public links or
heading fragments, unsupported `n624-latex` commands/options, inconsistent MCP
setup commands, and method/path drift from the Gateway and Renderer OpenAPI
files. Every rendered page also links back to its corresponding Markdown file
on GitHub.

## Architecture

- [Package dependencies and shared document operations](architecture/package-dependencies.md)

## Evaluation

- [AIによるTeX制作のE2E採点シート](ai-tex-evaluation.md)

## UI translations

- [Display languages and screen-by-state translation coverage](ui-translation-coverage.md)
