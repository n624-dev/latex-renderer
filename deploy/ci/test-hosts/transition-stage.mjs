import { writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";

const path = "/run/transition-stage";
export const stage = (name) => {
  if (process.env.CI_UPDATE_BASELINE === "stable-host")
    console.log("stable-host stage", name);
  return writeFile(path, name);
};
export const stageSync = (name) => writeFileSync(path, name);
