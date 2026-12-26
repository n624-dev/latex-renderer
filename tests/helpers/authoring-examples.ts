import { readFileSync } from "node:fs";

const references =
  "integrations/latex-renderer/skills/latex-renderer/references";
const preamble = /^\\(?:usepackage|setmain\w*font|setlength)\b/;

export interface AuthoringExample {
  name: string;
  before: string;
  after: string;
}

/** Builds complete documents from the before/after pairs in a guide the way
 * the guide tells the reader to do it. */
export function authoringExamples(file: string): AuthoringExample[] {
  const markdown = readFileSync(
    new URL(`../../${references}/${file}`, import.meta.url),
    "utf8",
  );
  const [wrapper] = fences(markdown);
  if (!wrapper?.includes("\\documentclass"))
    throw new Error(`${file} has no wrapper document`);
  return markdown
    .split(/^#{2,3} /m)
    .filter((section) => section.includes("**Before.**"))
    .map((section) => {
      const name = section.split("\n", 1)[0] ?? "";
      const [intro = "", rest = ""] = section.split("**Before.**");
      const [before = "", after = ""] = rest.split("**After.**");
      const shared = fences(intro);
      const packages = (text: string) =>
        [...text.matchAll(/Load `(\\usepackage\{[a-z-]+\})`/g)].map(
          (match) => match[1] ?? "",
        );
      const complete = (text: string) => {
        const [fragment, ...others] = fences(text);
        if (fragment === undefined || others.length !== 0)
          throw new Error(`${file}: ${name} needs one block for each version`);
        const lines = [
          ...packages(intro),
          ...packages(text),
          ...fragment.split("\n"),
          ...shared.flatMap((block) => block.split("\n")),
        ];
        return wrapper
          .replace("\\begin{document}", () =>
            [
              ...lines.filter((line) => preamble.test(line)),
              "\\begin{document}",
            ].join("\n"),
          )
          .replace(/^% Paste one body fragment here\.$/m, () =>
            lines.filter((line) => !preamble.test(line)).join("\n"),
          );
      };
      return { name, before: complete(before), after: complete(after) };
    });
}

function fences(markdown: string): string[] {
  return Array.from(
    markdown.matchAll(/^```latex\n([\s\S]*?)\n```$/gm),
    (match) => match[1] ?? "",
  );
}
