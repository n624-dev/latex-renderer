import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { displayLocales } from "./packages/shared/src/locale.js";
import {
  getPublicDocs,
  publicDocs,
  type PublicDoc,
} from "./apps/admin-web/src/markdown-docs.js";

const repositoryRoot = dirname(fileURLToPath(import.meta.url));
const usage = "usage: pnpm docs:stamp [--translated [LOCALE/]SLUG...]";

/** Record the date of a changed page. With `source`, also record that the
 * translation corresponds to this revision of the Japanese page. */
export function stampDocument(
  text: string,
  document: Pick<PublicDoc, "revision" | "recordedRevision">,
  today: string,
  source?: string,
): string {
  const fields: Record<string, string> = {
    ...(document.revision === document.recordedRevision
      ? {}
      : { updated: today, revision: document.revision }),
    ...(source === undefined ? {} : { translatedFrom: source }),
  };
  const end = text.indexOf("\n---", 3) + 1;
  let frontmatter = text.slice(0, end);
  for (const [name, value] of Object.entries(fields)) {
    const line = `${name}: "${value}"\n`;
    const current = new RegExp(`^${name}:.*\\n`, "m");
    frontmatter = current.test(frontmatter)
      ? frontmatter.replace(current, line)
      : frontmatter + line;
  }
  return frontmatter + text.slice(end);
}

function main(args: readonly string[]): void {
  const [option, ...selected] = args;
  const known = displayLocales.flatMap((locale) =>
    locale === "ja"
      ? []
      : publicDocs.flatMap(({ slug }) => [slug, `${locale}/${slug}`]),
  );
  if (
    option !== undefined &&
    (option !== "--translated" ||
      selected.length === 0 ||
      selected.some((name) => !known.includes(name)))
  )
    throw new Error(usage);
  const today = new Date().toISOString().slice(0, 10);
  const sources = new Map(publicDocs.map((doc) => [doc.slug, doc.revision]));
  for (const locale of displayLocales)
    for (const document of getPublicDocs(locale)) {
      const { slug, sourcePath } = document;
      const translated =
        locale !== "ja" &&
        (selected.includes(slug) || selected.includes(`${locale}/${slug}`));
      const path = join(repositoryRoot, sourcePath);
      const text = readFileSync(path, "utf8");
      const stamped = stampDocument(
        text,
        document,
        today,
        translated ? sources.get(slug) : undefined,
      );
      if (stamped === text) continue;
      writeFileSync(path, stamped);
      process.stdout.write(`${sourcePath}\n`);
    }
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url))
  main(process.argv.slice(2));
