import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import ts from "typescript";
import { adminCatalog } from "../../apps/admin-web/src/admin-messages.js";
import { adminJobStatusMessages } from "../../apps/admin-web/src/assets/admin-render-messages.js";
import {
  adminJobLabel,
  jobDocument,
} from "../../apps/admin-web/src/browser/admin/jobs.js";
import { cadenceLabels } from "../../apps/admin-web/src/browser/admin/tex.js";
import {
  formText,
  requireElement,
  required,
} from "../../apps/admin-web/src/browser/admin/view.js";

const root = new URL(
  "../../apps/admin-web/src/browser/admin/",
  import.meta.url,
);
const features = ["controls", "users", "keys", "jobs", "tex", "updates"];
function source(name: string): string {
  return readFileSync(new URL(name, root), "utf8");
}

// Isolated view fixtures inject a small DOM, API, and catalog. The end-to-end
// suites separately load the bundled entrypoint through the real page.
function feature(name: string): string {
  const file = ts.createSourceFile(
    name + ".ts",
    source(name + ".ts"),
    ts.ScriptTarget.Latest,
  );
  const factory = file.statements.find(
    (node): node is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(node) &&
      node.name?.text ===
        "create" + name.charAt(0).toUpperCase() + name.slice(1),
  );
  const body = factory?.body;
  const result = body?.statements.at(-1);
  if (!body || !result || !ts.isReturnStatement(result))
    throw new Error("Missing admin view " + name);
  const helpers = { required, requireElement, formText };
  return [
    stripTypeScriptTypes(
      file.text.slice(body.statements.pos, result.getStart(file)),
    ),
    ...Object.entries(helpers).map(
      ([key, helper]) => `const ${key} = ${helper.toString()};`,
    ),
  ].join("\n");
}
export const jobViewSource =
  `${feature("jobs")}\nconst adminJobStatusMessages = ${JSON.stringify(adminJobStatusMessages)};\n` +
  // The transformed function refers to its import through a module namespace;
  // point it at the copy defined above.
  `const adminJobLabel = ${adminJobLabel.toString().replace(/__vite_ssr_import_\d+__\.adminJobStatusMessages/g, "adminJobStatusMessages")};\nconst jobDocument = ${jobDocument.toString()};`;
export const keyViewSource = feature("keys");
export const texViewSource =
  `${feature("tex")}\nconst cadenceLabels = ${JSON.stringify(cadenceLabels)};` +
  // These fixtures show no operation; the browser suites cover its progress.
  `\nfunction createOperationProgress() { return { remember() {}, render() {}, restore() {} }; }`;
export const adminSource = [
  JSON.stringify(adminCatalog("ja")),
  source("controller.ts"),
  source("dashboard.ts"),
  ...features.map((name) => source(name + ".ts")),
  source("system.ts"),
  source("operation-progress.ts"),
].join("\n");
