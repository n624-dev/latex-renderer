// Compares the Source of a finished trial with the fixed expectations.
// Usage: node tests/fixtures/ai-authoring/check-source.mjs <case> <directory>
import { readFile, readdir } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import process from "node:process";
import { URL, fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

/** Returns the differences from the expectations. The meaning of the text,
 * the mathematics and the pages still needs a comparison by a person. */
export async function checkSource(id, directory) {
  const { cases } = JSON.parse(
    await readFile(join(root, "cases.json"), "utf8"),
  );
  const expected = cases.find((item) => item.id === id);
  if (expected?.source === undefined)
    throw new Error(`No Source expectations for case ${id}`);
  const actual = await textFiles(directory);
  const problems = [];
  if (expected.changedFiles !== undefined) {
    const saved = await textFiles(join(root, "saved"));
    for (const path of new Set([...saved.keys(), ...actual.keys()])) {
      const changed = saved.get(path) !== actual.get(path);
      if (changed && !expected.changedFiles.includes(path))
        problems.push(`Unrequested change: ${path}`);
    }
  }
  const text = [...actual.values()].join("\n");
  // Spaces do not matter in key=value options such as "paper = a5".
  const compact = text.replace(/\s+/g, "");
  for (const value of expected.source.required) {
    const alternatives = [value].flat();
    if (
      !alternatives.some(
        (item) => text.includes(item) || compact.includes(item),
      )
    )
      problems.push(`Missing: ${alternatives.join(" or ")}`);
  }
  for (const value of expected.source.forbidden)
    if (text.includes(value)) problems.push(`Not allowed: ${value}`);
  return problems;
}

async function textFiles(directory) {
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  const files = new Map();
  for (const entry of entries) {
    if (!entry.isFile() || !/\.(?:tex|sty|cls|bib)$/i.test(entry.name))
      continue;
    const path = join(entry.parentPath, entry.name);
    files.set(
      relative(directory, path).replaceAll("\\", "/"),
      await readFile(path, "utf8"),
    );
  }
  return files;
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const [id, directory] = process.argv.slice(2);
  if (id === undefined || directory === undefined)
    throw new Error("Usage: check-source.mjs <case> <directory>");
  const problems = await checkSource(id, resolve(directory));
  process.stdout.write(
    problems.length === 0
      ? "Source matches the fixed expectations. Compare the content and the pages next.\n"
      : `${problems.join("\n")}\n`,
  );
  if (problems.length !== 0) process.exitCode = 1;
}
