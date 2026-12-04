import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const prlimit = "/usr/bin/prlimit";

it.runIf(
  process.platform === "linux" &&
    existsSync("/proc/self/fd") &&
    existsSync(prlimit),
)("copies from a deep storage directory with eight free descriptors", () => {
  const root = mkdtempSync(join(tmpdir(), "storage-file-fd-limit-"));
  try {
    const directory = "jobs/job_test/outputs/1/svg/objects";
    const filename = "math-000001.svg";
    mkdirSync(join(root, directory), { recursive: true });
    writeFileSync(join(root, directory, filename), "<svg/>");
    const storageFile = new URL(
      "../packages/database/src/storage-file.ts",
      import.meta.url,
    );
    const script = `
        import { closeSync, openSync } from "node:fs";
        import { stat, writeFile } from "node:fs/promises";
        import { join } from "node:path";
        const [, module, root, directory, filename] = process.argv;
        const { openStorageFile, withStorageDirectory } = await import(module);
        await stat(root);
        const padding = [];
        try {
          try {
            while (true) padding.push(openSync(root, "r"));
          } catch (error) {
            if (error.code !== "EMFILE" || padding.length < 8) throw error;
          }
          for (const fd of padding.splice(-8)) closeSync(fd);

          const control = await openStorageFile(root, directory + "/" + filename);
          try {
            await writeFile(join(root, "single.svg"), await control.readFile());
          } finally {
            await control.close();
          }
          await withStorageDirectory(root, directory.split("/"), async (openFile) => {
            const source = await openFile(filename);
            try {
              await writeFile(join(root, "batch.svg"), await source.readFile());
            } finally {
              await source.close();
            }
          });
        } finally {
          for (const fd of padding) closeSync(fd);
        }
      `;
    const result = spawnSync(
      prlimit,
      [
        "--nofile=64:64",
        "--",
        process.execPath,
        "--input-type=module",
        "-e",
        script,
        storageFile.href,
        root,
        directory,
        filename,
      ],
      { encoding: "utf8", timeout: 10_000 },
    );
    expect(result.status, result.error?.message ?? result.stderr).toBe(0);
    expect(readFileSync(join(root, "batch.svg"), "utf8")).toBe("<svg/>");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
