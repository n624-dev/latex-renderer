import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  lstat,
  utimes,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  preflightArtifactSet,
  publishArtifactSet,
} from "../packages/client-core/src/artifact-transaction.js";

const roots: string[] = [],
  children: ChildProcess[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
  }
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "artifact-transaction-test-"));
  roots.push(root);
  const output = join(root, ".render");
  await mkdir(output, { mode: 0o700 });
  await writeFile(join(output, "result.pdf"), "old-pdf");
  await writeFile(join(output, "job.json"), "old-job");
  await writeFile(join(output, "notes.txt"), "user-notes");
  return { root, output, state: `${output}.latex-renderer-state` };
}
async function contents(output: string) {
  return Promise.all(
    ["result.pdf", "job.json", "notes.txt"].map((name) =>
      readFile(join(output, name), "utf8"),
    ),
  );
}
async function paused(output: string, phase: string) {
  const child = fork(
    resolve("tests/fixtures/artifact-transaction-child.mjs"),
    [output, phase],
    { execArgv: ["--import", "tsx"], silent: true },
  );
  children.push(child);
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const message = await new Promise<{ phase: string; message?: string }>(
    (resolveMessage, reject) => {
      child.once("message", (value) =>
        resolveMessage(value as { phase: string }),
      );
      child.once("exit", (code) =>
        reject(new Error(`Child exited ${String(code)}: ${stderr}`)),
      );
      child.once("error", reject);
    },
  );
  expect(message).toEqual({ phase });
  // Require a round trip after the initial IPC write, while still paused.
  const acknowledged = once(child, "message");
  child.send("check");
  const reply = await Promise.race([acknowledged, once(child, "exit")]);
  expect(reply[0]).toEqual({ paused: phase });
  return child;
}
async function kill(child: ChildProcess) {
  assertAlive(child);
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
}
function assertAlive(child: ChildProcess) {
  expect(
    child.exitCode,
    "paused writer exited before parent stopped it",
  ).toBeNull();
  expect(child.signalCode).toBeNull();
  const pid = child.pid;
  if (pid === undefined) throw new Error("Paused writer has no PID");
  // Check the OS too: delivery of the parent's exit event can lag behind exit.
  expect(() => process.kill(pid, 0)).not.toThrow();
}

describe("whole artifact set publication", () => {
  it("rechecks the destination after a successful preflight", async () => {
    const { output, state } = await fixture();
    await writeFile(join(output, "job.json"), "{}");
    await preflightArtifactSet(output);
    await writeFile(state, "occupied");
    for (const check of [
      () => preflightArtifactSet(output),
      () => publishArtifactSet(output, () => Promise.resolve()),
    ]) {
      await expect(check()).rejects.toMatchObject({
        code: "UNSAFE_OUTPUT_DIRECTORY",
      });
    }
    expect(await readFile(state, "utf8")).toBe("occupied");
  });
  it.skipIf(process.platform === "win32")(
    "replaces inodes and retains file times",
    async () => {
      const { output } = await fixture();
      const notes = join(output, "notes.txt");
      const pdf = join(output, "result.pdf");
      await utimes(pdf, 1, 1);
      await utimes(notes, new Date(-120000), new Date(-60000));
      const before = await lstat(notes);
      const directory = await lstat(output);
      await publishArtifactSet(output, (stage) =>
        writeFile(join(stage, "result.pdf"), "new-pdf"),
      );
      expect((await lstat(pdf)).mtimeMs).toBeGreaterThan(1000);
      const after = await lstat(notes);
      expect(after.ino).not.toBe(before.ino);
      expect(after.atimeMs).toBe(before.atimeMs);
      expect(after.mtimeMs).toBe(-60000);
      expect((await lstat(output)).ino).not.toBe(directory.ino);
      expect(await readFile(notes, "utf8")).toBe("user-notes");
    },
  );
  it("keeps the old set visible during download and switches all files together", async () => {
    const { output, state } = await fixture();
    await publishArtifactSet(output, async (stage) => {
      await writeFile(join(stage, "result.pdf"), "new-pdf");
      expect(await contents(output)).toEqual([
        "old-pdf",
        "old-job",
        "user-notes",
      ]);
      await writeFile(join(stage, "job.json"), "new-job");
    });
    expect(await contents(output)).toEqual([
      "new-pdf",
      "new-job",
      "user-notes",
    ]);
    expect(await readdir(state)).toEqual([]);
  });
  it("leaves all prior files unchanged on a later download failure", async () => {
    const { output, state } = await fixture();
    await expect(
      publishArtifactSet(output, async (stage) => {
        await writeFile(join(stage, "result.pdf"), "partial-new-pdf");
        throw new Error("download failed");
      }),
    ).rejects.toThrow("download failed");
    expect(await contents(output)).toEqual([
      "old-pdf",
      "old-job",
      "user-notes",
    ]);
    expect(await readdir(state)).toEqual([]);
  });
  it("rejects concurrent writers including another call in the same process", async () => {
    const { output } = await fixture();
    await publishArtifactSet(output, async () => {
      await expect(
        publishArtifactSet(output, () =>
          Promise.reject(new Error("must not start")),
        ),
      ).rejects.toMatchObject({ code: "OUTPUT_BUSY" });
    });
  });
  it("does not evict a live independent writer", async () => {
    const { output } = await fixture(),
      child = await paused(output, "staging");
    assertAlive(child);
    await expect(
      publishArtifactSet(output, () =>
        Promise.reject(new Error("must not start")),
      ),
    ).rejects.toMatchObject({ code: "OUTPUT_BUSY" });
    expect(await contents(output)).toEqual([
      "old-pdf",
      "old-job",
      "user-notes",
    ]);
    await kill(child);
  });
  it.each(["staging", "backup", "published", "committed", "cleanup"])(
    "keeps the fixture paused at %s until its parent disconnects",
    async (phase) => {
      const { output } = await fixture(),
        child = await paused(output, phase);
      assertAlive(child);
      const exited = once(child, "exit");
      child.disconnect();
      // Losing the parent must not leave a paused orphan behind.
      expect(await exited).toEqual([0, null]);
    },
  );
  it.each(["staging", "backup", "published", "committed", "cleanup"])(
    "recovers after real process termination at %s",
    async (phase) => {
      const { output, state } = await fixture(),
        child = await paused(output, phase);
      await kill(child);
      await expect(
        publishArtifactSet(output, () =>
          Promise.reject(new Error("stop after recovery")),
        ),
      ).rejects.toThrow("stop after recovery");
      expect(await contents(output)).toEqual(
        ["committed", "cleanup"].includes(phase)
          ? ["new-pdf", "new-job", "user-notes"]
          : ["old-pdf", "old-job", "user-notes"],
      );
      expect(await readdir(state)).toEqual([]);
    },
  );
  it("preflights the saved generation without recovering or removing stale claims", async () => {
    const { output, state } = await fixture();
    await writeFile(join(output, "job.json"), "{}");
    const child = await paused(output, "published");
    await kill(child);
    const records = await readdir(state);
    expect(records.some((name) => name.startsWith("claim-"))).toBe(true);
    await preflightArtifactSet(output);
    expect(await readdir(state)).toEqual(records);
    expect(await readFile(join(output, "job.json"), "utf8")).toBe("new-job");
    await writeFile(join(state, "transaction/backup/job.json"), "{");
    await expect(preflightArtifactSet(output)).rejects.toMatchObject({
      code: "INVALID_ARTIFACT_MANIFEST",
    });
  });
  it("preserves user edits made while downloading", async () => {
    const { output } = await fixture();
    await utimes(join(output, "notes.txt"), 1, 1);
    await expect(
      publishArtifactSet(output, async (stage) => {
        await writeFile(join(stage, "result.pdf"), "new-pdf");
        await writeFile(join(output, "notes.txt"), "user-edits");
      }),
    ).rejects.toMatchObject({ code: "UNSAFE_ARTIFACT_TRANSACTION" });
    expect(await contents(output)).toEqual([
      "old-pdf",
      "old-job",
      "user-edits",
    ]);
  });
  it("stops recovery if the journal is corrupt", async () => {
    const { output, state } = await fixture(),
      child = await paused(output, "staging");
    await kill(child);
    await writeFile(join(state, "transaction/journal.json"), "broken");
    await expect(
      publishArtifactSet(output, () => Promise.resolve()),
    ).rejects.toMatchObject({ code: "UNSAFE_ARTIFACT_TRANSACTION" });
    expect(await contents(output)).toEqual([
      "old-pdf",
      "old-job",
      "user-notes",
    ]);
  });
  it.each(["symlink", "hardlink"])(
    "does not follow a %s in output",
    async (kind) => {
      const { root, output } = await fixture(),
        outside = join(root, "outside.txt");
      await writeFile(outside, "outside");
      if (kind === "symlink")
        await symlink(outside, join(output, "linked.txt"));
      else await link(outside, join(output, "linked.txt"));
      await expect(
        publishArtifactSet(output, () => Promise.resolve()),
      ).rejects.toMatchObject({ code: "UNSAFE_OUTPUT_PATH" });
      expect(await readFile(outside, "utf8")).toBe("outside");
    },
  );
  it("does not recursively delete unrecognized control data or linked garbage", async () => {
    const { root, output, state } = await fixture();
    await mkdir(state, { mode: 0o700 });
    await writeFile(join(state, "user.txt"), "keep");
    await expect(
      publishArtifactSet(output, () => Promise.resolve()),
    ).rejects.toMatchObject({ code: "UNSAFE_ARTIFACT_TRANSACTION" });
    await rm(join(state, "user.txt"));
    await symlink(root, join(state, `gc-${randomUUID()}`), "junction");
    await expect(
      publishArtifactSet(output, () => Promise.resolve()),
    ).rejects.toMatchObject({ code: "UNSAFE_OUTPUT_PATH" });
    expect(await contents(output)).toEqual([
      "old-pdf",
      "old-job",
      "user-notes",
    ]);
  });
});
