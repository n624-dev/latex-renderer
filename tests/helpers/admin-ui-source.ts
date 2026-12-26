import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { adminCatalog } from "../../apps/admin-web/src/admin-messages.js";
import { adminJobStatusMessages } from "../../apps/admin-web/src/assets/admin-render-messages.js";
import { adminJobLabel, jobDocument } from "../../apps/admin-web/src/browser/admin/jobs.js";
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
  const file = source(name + ".ts");
  const start = file.indexOf(") {\n", file.indexOf("export function create"));
  const end = file.lastIndexOf("\n  return { ");
  if (start < 0 || end < start) throw new Error("Missing admin view " + name);
  const helpers = { required, requireElement, formText };
  return [
    stripTypeScriptTypes(file.slice(start + 4, end)),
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
