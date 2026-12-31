import { writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";

const path = "/run/transition-stage";
export const stage = (name) => writeFile(path, name);
export const stageSync = (name) => writeFileSync(path, name);
