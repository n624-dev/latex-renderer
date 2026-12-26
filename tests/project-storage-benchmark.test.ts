import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { measureZipIntakeScratch } from "../deploy/ci/project-storage-benchmark.mjs";

const execFileAsync = promisify(execFile);

// The script checks every intermediate state itself. Running it here keeps the
// measurement usable when the services it drives change.
it("measures repeated edits, Draft previews and revision cleanup", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "project-storage-"));
  try {
    const { stdout } = await execFileAsync(
      process.execPath,
      ["deploy/ci/project-storage-benchmark.mjs"],
      { env: { ...process.env, TMPDIR: scratch } },
    );
    const { scenarios } = JSON.parse(stdout) as {
      scenarios: {
        kind: string;
        workflow: string;
        stages: Record<
          string,
          { revisions: number; sourceZips: { files: number } }
        >;
      }[];
    };
    expect(
      scenarios.map(({ kind, workflow, stages }) => [
        kind,
        workflow,
        stages.beforeRevisionCleanup?.revisions,
        stages.afterPreviewExpiry?.sourceZips.files,
      ]),
    ).toEqual([
      ["text", "save-each-edit", 7, 2],
      ["text", "draft-preview-and-save", 2, 3],
      ["image", "save-each-edit", 7, 2],
      ["image", "draft-preview-and-save", 2, 3],
    ]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 120_000);

it("counts only files in ZIP intake workspaces as Project scratch storage", async () => {
  const storage = await mkdtemp(join(tmpdir(), "project-scratch-"));
  try {
    await expect(measureZipIntakeScratch(storage)).resolves.toEqual({
      files: 0,
      bytes: 0,
      allocatedBytes: 0,
    });
    const first = join(storage, ".zip-intake", "0", "work", "source.zip");
    const second = join(
      storage,
      ".zip-intake",
      "2",
      "work",
      "input",
      "main.tex",
    );
    for (const path of [
      first,
      second,
      join(storage, ".zip-intake", "0", "reservation.json"),
      join(storage, ".zip-intake", "exclusive.json"),
      join(storage, ".remote-old", "source.zip"),
      join(storage, "sources", "published", "source.zip"),
    ]) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, "fixture");
    }
    const [archive, member] = await Promise.all([stat(first), stat(second)]);
    await expect(measureZipIntakeScratch(storage)).resolves.toEqual({
      files: 2,
      bytes: archive.size + member.size,
      allocatedBytes: 512 * (archive.blocks + member.blocks),
    });
  } finally {
    await rm(storage, { recursive: true, force: true });
  }
});
