import { writeFile } from "node:fs/promises";

export const stage = (name) => writeFile("/run/transition-stage", name);
