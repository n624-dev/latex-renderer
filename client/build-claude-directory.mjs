import { Buffer } from "node:buffer";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import process from "node:process";
import { checkClaudePackage } from "./plugin-package-checks.mjs";

const root = dirname(import.meta.dirname);
const source = join(root, "integrations/latex-renderer");
const output = join(root, "integrations/claude-directory");
const check = process.argv.includes("--check");
const skill = "skills/latex-renderer";
const refs = skill + "/references";
const manifest = ".claude-plugin/plugin.json";
const icon = ".claude-plugin/icon.png";
const files = new Map();

function copy(path, from = path) {
  const input = join(source, from);
  if (!lstatSync(input).isFile())
    throw new Error(`Expected a file at ${input}`);
  files.set(path, readFileSync(input));
}

for (const path of [
  manifest,
  ".mcp.json",
  "README.md",
  "LICENSE",
  skill + "/SKILL.md",
])
  copy(path);
copy(icon, "assets/icon.png");
for (const name of readdirSync(join(source, refs)))
  if (name.endsWith(".md") && name !== "workflow.md") copy(refs + "/" + name);

function replace(path, before, after) {
  const parts = files.get(path)?.toString().split(before);
  if (parts?.length !== 2)
    throw new Error(`${path}: expected exactly one occurrence of ${before}`);
  files.set(path, Buffer.from(parts.join(after)));
}

replace(manifest, '"./assets/icon.png"', `"./${icon}"`);
replace(
  skill + "/SKILL.md",
  "Choose the workflow for the connection and Source location. Use the [Remote MCP workflow](references/workflow-remote.md) for a hosted connection and the [Local MCP and CLI workflow](references/workflow.md) when working through a configured local client.",
  "Use the [Remote MCP workflow](references/workflow-remote.md) for the hosted connection.",
);

const templates = refs + "/templates.md";
replace(
  templates,
  [
    "| Example                              | Files and prerequisites                                                                                  |",
    "| ------------------------------------ | -------------------------------------------------------------------------------------------------------- |",
    "| A short Japanese mathematics handout | [japanese-math.tex](../assets/japanese-math.tex), LuaLaTeX with the Japanese collection and amsmath      |",
    "| A Japanese report with a table       | [japanese-report.tex](../assets/japanese-report.tex), LuaLaTeX with the Japanese collection and booktabs |",
    "| A TikZ figure                        | [tikz-figure.tex](../assets/tikz-figure.tex), LuaLaTeX with TikZ                                         |",
  ].join("\n") + "\n\n",
  [
    "| Example                              | Topic             | Prerequisites                                  |",
    "| ------------------------------------ | ----------------- | ---------------------------------------------- |",
    "| A short Japanese mathematics handout | `japanese-math`   | LuaLaTeX, the Japanese collection and amsmath  |",
    "| A Japanese report with a table       | `japanese-report` | LuaLaTeX, the Japanese collection and booktabs |",
    "| A TikZ figure                        | `tikz-figure`     | LuaLaTeX with TikZ                             |",
  ].join("\n") + "\n\n",
);
replace(
  templates,
  "Use the asset as a starting entrypoint such as `main.tex`. With MCP, call `get_authoring_guide` with the filename stem as `topic` (for example, `japanese-math`) and use the returned `body` as the TeX. The bundled Skill has the same files under `assets/`.",
  "Call `get_authoring_guide` with the chosen `topic` from the table and use the returned `body` as the TeX entrypoint.",
);
replace(
  refs + "/accessibility.md",
  "The [Japanese example](../assets/japanese-tagged.tex) is available as the `japanese-tagged` guide topic.",
  "For the Japanese example, call `get_authoring_guide` with `topic` set to `japanese-tagged`.",
);
replace(
  refs + "/accessibility.md",
  "Use the [semantic fixture](../assets/japanese-tagged-semantics.tex) via the `japanese-tagged-semantics` topic",
  "Call `get_authoring_guide` with `topic` set to `japanese-tagged-semantics`",
);

replace(
  refs + "/document-planning.md",
  "saved Source or local files",
  "saved Source or supplied files",
);
replace(
  refs + "/latex-rules.md",
  "upload it with the CLI or API",
  "upload it to the server",
);
// The directory refuses a bundled icon when other text names image files.
replace(
  refs + "/latex-rules.md",
  "`.txt`, `.png`, `.jpg`, `.jpeg`, and `.pdf`.",
  "`.txt`, and `.pdf`, plus PNG and JPEG images.",
);
replace(
  refs + "/latex-rules.md",
  "for example `\\setmainfont{Example.ttf}` or `\\newfontface\\second[FontIndex=1]{Pair.ttc}`.",
  "passing the uploaded font's file name with its extension to `\\setmainfont` or `\\newfontface`. For a font collection, select the face with `FontIndex`, for example `[FontIndex=1]`.",
);
replace(
  refs + "/error-handling.md",
  " With the CLI or downloaded results, read `errors.json` in the Job's output directory.",
  "",
);
replace(
  refs + "/error-handling.md",
  " Otherwise read the downloaded `compile.log`.",
  "",
);
// Claude passes attachments through the gateway's own upload tools.
replace(
  refs + "/workflow-remote.md",
  "To inspect an attached PDF, use `request_attached_pdf_inspection` when the connected server lists it. Reuse the request key after an interrupted reply.",
  "To inspect an attached PDF, use `inspect_attached_pdf` when the connected server lists it. Otherwise use `request_attached_pdf_inspection` if it is listed and you can supply the attachment reference it requires, and reuse its request key after an interrupted reply. If neither can take the file, say that the PDF cannot be inspected on this connection.",
);
replace(
  refs + "/workflow-remote.md",
  "- For a new document, use `create_source` for small multi-file input",
  "- For attached TeX files, use `import_attached_tex_zip` or `import_attached_source_files` when the connected server lists them.\n- For a new document, use `create_source` for small multi-file input",
);
const review = refs + "/quality-review.md";
replace(review, "Remote or Local workflow", "Remote MCP workflow");
replace(
  review,
  " or run `n624-latex jobs manifest <job-id> --limit 25 --offset 0`",
  "",
);
replace(
  review,
  " or running `n624-latex jobs compare <before-job-id> <before-pdf-sha256> <after-job-id> <after-pdf-sha256>`",
  "",
);

for (const [path, data] of files)
  if (
    path !== manifest &&
    path !== icon &&
    /\.(?:avif|bmp|gif|ico|jpe?g|otf|png|svg|tiff?|tt[cf]|webp|woff2?)\b/i.test(
      data.toString(),
    )
  )
    throw new Error(`${path}: do not name image or font files`);

checkClaudePackage(Array.from(files, ([path, data]) => ({ path, data })));
if (
  JSON.parse(files.get(manifest)).version !==
  JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version
)
  throw new Error(
    "Update the source Claude plugin manifest to the package version",
  );

// Refuse unexpected files and links before writing anything.
const existing = lstatSync(output, { throwIfNoEntry: false });
if (existing) {
  if (!existing.isDirectory())
    throw new Error(`Expected a directory at ${output}`);
  for (const entry of readdirSync(output, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (entry.isDirectory()) continue;
    const path = relative(output, join(entry.parentPath, entry.name))
      .split(sep)
      .join("/");
    if (!entry.isFile() || !files.has(path))
      throw new Error(`Unexpected Claude directory entry: ${path}`);
  }
}
for (const [path, data] of files) {
  const target = join(output, path);
  if (check) {
    if (!readFileSync(target).equals(data))
      throw new Error(`Stale ${path}. Run pnpm build:claude-directory`);
  } else {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
  }
}
