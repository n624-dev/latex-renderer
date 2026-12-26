import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Bootstrap v1 accepts up to 64 entries and only .mjs or .sh scripts.
// Keep the original Python files in the release and carry both in one
// independently hashed module when the Updater is installed on its own.
export async function packageUpdaterTools(stage) {
  const list = join(stage, "deploy/updater-files.json");
  const files = JSON.parse(await readFile(list, "utf8"));
  const tools = {};
  for (const name of ["privileged-runtime.py", "install-github-cli.py"]) {
    const path = `deploy/scripts/${name}`;
    if (files.filter((file) => file === path).length !== 1)
      throw new Error(`Expected one Updater source for ${name}`);
    tools[name] = await readFile(join(stage, path), "utf8");
    files.splice(files.indexOf(path), 1);
  }
  const bundle = "deploy/scripts/host-tools.mjs";
  await writeFile(
    join(stage, bundle),
    `export default ${JSON.stringify(tools)};\n`,
    {
      flag: "wx",
      mode: 0o644,
    },
  );
  files.push(bundle);
  await writeFile(list, JSON.stringify(files, null, 2) + "\n");
}
