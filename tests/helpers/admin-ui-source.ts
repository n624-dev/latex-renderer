import { readFileSync } from "node:fs";
import { adminCatalog } from "../../apps/admin-web/src/admin-messages.js";

const root = new URL(
  "../../apps/admin-web/src/browser/admin/",
  import.meta.url,
);
const features = ["controls", "users", "keys", "jobs", "tex", "updates"];
function source(name: string): string {
  return readFileSync(new URL(name, root), "utf8");
}

export const adminSource = [
  JSON.stringify(adminCatalog("ja")),
  source("controller.ts"),
  source("dashboard.ts"),
  ...features.map((name) => source(name + ".ts")),
  source("system.ts"),
  source("operation-progress.ts"),
  source("../sign-out.ts"),
].join("\n");
