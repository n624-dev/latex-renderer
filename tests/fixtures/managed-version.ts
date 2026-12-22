import { readFileSync } from "node:fs";

// Keep a post-transition release independent of the current release train.
const { version } = JSON.parse(readFileSync("package.json", "utf8")) as {
  version: string;
};
export const managedStable = `${version.startsWith("7.") ? 8 : 7}.2.3`;
export const managedCandidate = `${managedStable}-rc.1`;
