import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { Writable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import yazl from "yazl";
import { installDistribution } from "@latex-renderer/setup-core";

vi.mock("node:fs/promises", { spy: true });

const quiet = new Writable({
  write(_chunk, _encoding, callback) {
    callback();
  },
});
const { rename } =
  await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

let root: string, home: string, client: string, skill: string;

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "setup-interrupted-"));
  home = join(root, "home");
  client = join(home, ".local/share/latex-renderer");
  skill = join(home, ".agents/skills/latex-renderer");
  onTestFinished(async () => {
    vi.mocked(fs.rename).mockReset();
    await fs.rm(root, { recursive: true, force: true });
  });
});

async function install(version: string) {
  const zip = new yazl.ZipFile();
  const add = (path: string, data: string | Buffer) => {
    zip.addBuffer(Buffer.from(data), `latex-renderer-client/${path}`, {
      mtime: new Date("1980-01-01T00:00:00Z"),
    });
  };
  for (const path of [
    "app/latex-render.cjs",
    "app/latex-renderer-mcp.cjs",
    "bin/latex-render",
    "bin/latex-renderer-mcp",
  ])
    add(path, "fixture");
  add("skill/SKILL.md", version);
  add(
    "skill/scripts/install-skill.mjs",
    await fs.readFile(
      "integrations/latex-renderer/skills/latex-renderer/scripts/install-skill.mjs",
    ),
  );
  zip.end();
  const archive = await buffer(zip.outputStream);
  return installDistribution({
    archive,
    manifest: {
      version,
      archive: `latex-renderer-client-${version}.zip`,
      sha256: createHash("sha256").update(archive).digest("hex"),
      size: archive.length,
    },
    platform: "linux",
    home,
    env: {},
    skillTarget: "codex",
    mcpTarget: "none",
    output: quiet,
    warning: quiet,
  });
}

/** Leaves the files as they are when setup stops right after the new payload
 * is in place. */
async function interruptedInstall(version: string) {
  const stopped = join(root, "stopped");
  const copy = { recursive: true, verbatimSymlinks: true };
  vi.mocked(fs.rename).mockImplementation(async (from, to) => {
    await rename(from, to);
    if (to === client) await fs.cp(home, stopped, copy);
  });
  await install(version);
  vi.mocked(fs.rename).mockReset();
  await fs.rm(home, { recursive: true });
  await rename(stopped, home);
}

const skillVersion = () => fs.readFile(join(skill, "SKILL.md"), "utf8");

describe.skipIf(process.platform === "win32")(
  "interrupted client setup",
  () => {
    it("finishes a first installation when setup runs again", async () => {
      await interruptedInstall("1.0.0");
      const result = await install("1.0.0");
      expect(result.action).toBe("current");
      expect(result.status.status).toBe("healthy");
      expect(await skillVersion()).toBe("1.0.0");
    });

    it.each(["1.1.0", "1.2.0"])(
      "refreshes the managed Skill when setup runs again with %s",
      async (version) => {
        await install("1.0.0");
        await interruptedInstall("1.1.0");
        expect(await skillVersion()).toBe("1.0.0");
        const result = await install(version);
        expect(result.status.status).toBe("healthy");
        expect(result.status.state).not.toHaveProperty("previousSkillSource");
        expect(await skillVersion()).toBe(version);
      },
    );

    it("keeps an edited Skill when setup runs again", async () => {
      await install("1.0.0");
      await fs.writeFile(join(skill, "SKILL.md"), "edited");
      await interruptedInstall("1.1.0");
      await install("1.1.0");
      expect(await skillVersion()).toBe("edited");
    });
  },
);
