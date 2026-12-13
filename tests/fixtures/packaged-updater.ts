import { chmod, copyFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { packageUpdaterTools } from "../../deploy/package-updater.mjs";

export async function stageUpdaterSource(source: string) {
  await mkdir(join(source, "deploy/scripts"), { recursive: true });
  const list = "deploy/updater-files.json";
  const files = JSON.parse(await readFile(list, "utf8")) as string[];
  for (const dir of ["", "deploy", "deploy/scripts"])
    await chmod(join(source, dir), 0o755);
  for (const file of [...files, list]) {
    await copyFile(file, join(source, file));
    await chmod(join(source, file), 0o644);
  }
  await packageUpdaterTools(source);
}
