import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, it, onTestFinished } from "vitest";
import yazl from "yazl";

const exec = promisify(execFile);

async function distribution(version: string) {
  const zip = new yazl.ZipFile();
  for (const [name, value] of [
    ["app/latex-render.cjs", version],
    ["app/latex-renderer-mcp.cjs", "mcp"],
    ["bin/latex-render", "#!/bin/sh\n"],
    ["bin/latex-renderer-mcp", "#!/bin/sh\n"],
    [
      "skill/scripts/install-skill.mjs",
      'import { appendFile } from "node:fs/promises"; import { join } from "node:path"; export async function installSkillTargets({ home, target }) { await appendFile(join(home, "skills.txt"), target + "\\n"); return []; } export async function removeSkillTargets() { return []; }',
    ],
  ] as const)
    zip.addBuffer(Buffer.from(value), `latex-renderer-client/${name}`, {
      mode: 0o644,
    });
  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) chunks.push(chunk as Buffer);
  const archive = Buffer.concat(chunks);
  return {
    archive,
    manifest: {
      version,
      archive: `latex-renderer-client-${version}.zip`,
      sha256: createHash("sha256").update(archive).digest("hex"),
      size: archive.byteLength,
    },
  };
}

it.skipIf(process.platform === "win32").each([
  ["apps/cli/src/index.ts", "0.2.0"],
  ["apps/cli/src/index.ts", "0.3.0"],
  ["client/install.ts", "0.2.0"],
  ["client/install.ts", "0.3.0"],
])(
  "keeps the chosen integrations when %s runs again with version %s",
  async (entry, next) => {
    const home = await mkdtemp(join(tmpdir(), "latex-setup-targets-"));
    onTestFinished(() => rm(home, { recursive: true, force: true }));
    let current = await distribution("0.2.0");
    const server = createServer((request, response) => {
      response.end(
        request.url?.startsWith("/manifest.json")
          ? JSON.stringify(current.manifest)
          : current.archive,
      );
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    onTestFinished(
      () => new Promise<void>((done) => server.close(() => done())),
    );
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const install = join(home, "install");
    const setup = async (...args: string[]) => {
      const { stdout } = await exec(
        process.execPath,
        [
          "--import",
          "tsx",
          entry,
          ...(entry === "client/install.ts" ? [] : ["setup"]),
          "--json",
          "--base-uri",
          base,
          "--install-directory",
          install,
          "--bin-directory",
          join(home, "bin"),
          ...args,
        ],
        {
          cwd: new URL("..", import.meta.url),
          timeout: 20_000,
          env: {
            HOME: home,
            XDG_CONFIG_HOME: join(home, "config"),
            PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
            LC_ALL: "en_US.UTF-8",
          },
        },
      );
      return JSON.parse(stdout) as {
        result: {
          action: string;
          status: { state: { skillTarget: string; mcpTarget: string } };
        };
      };
    };
    const first = await setup("--skill-target", "none", "--mcp-target", "none");
    expect(first.result).toMatchObject({
      action: "installed",
      status: { state: { skillTarget: "none", mcpTarget: "none" } },
    });
    current = await distribution(next);
    const second = await setup();
    const skills = await readFile(join(home, "skills.txt"), "utf8").catch(
      () => "",
    );
    expect({ ...second.result.status.state, skills }).toMatchObject({
      skillTarget: "none",
      mcpTarget: "none",
      skills: "",
    });
    const changed = await setup("--skill-target", "codex");
    expect(changed.result.status.state).toMatchObject({
      skillTarget: "codex",
      mcpTarget: "none",
    });
    expect(await readFile(join(home, "skills.txt"), "utf8")).toBe("codex\n");
  },
  60_000,
);
