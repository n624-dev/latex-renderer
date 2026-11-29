import { Buffer } from "node:buffer";
import { log } from "node:console";
import process from "node:process";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, rename, rm } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import yazl from "yazl";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const plugin = join(repository, "integrations/latex-renderer");
const output = join(repository, "client-dist");
const { version } = JSON.parse(
  await readFile(join(repository, "package.json"), "utf8"),
);
const claudeManifest = JSON.parse(
  await readFile(join(plugin, ".claude-plugin/plugin.json"), "utf8"),
);
const claudeMcp = JSON.parse(await readFile(join(plugin, ".mcp.json"), "utf8"));
if (claudeManifest.version !== version)
  throw new Error("Update the Claude plugin manifest to the package version");

const { name, displayName, description, author, license } = claudeManifest;
const directOrigin = "https://latex-render.n624.jp";
function openAiFiles(url, defaultScopes) {
  return [
    [
      "plugin.json",
      {
        $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        name,
        version,
        description,
        author,
        homepage: directOrigin,
        repository: "https://github.com/n624-dev/latex-renderer",
        license,
        extensions: {
          "com.openai": {
            interface: {
              displayName,
              developerName: author.name,
              longDescription: description,
            },
          },
        },
      },
    ],
    [
      "mcp.json",
      {
        $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
        mcpServers: {
          [name]: {
            type: "streamable-http",
            url,
            extensions: {
              "com.openai": {
                auth: { type: "oauth", client: { mode: "dcr" }, defaultScopes },
              },
            },
          },
        },
      },
    ],
  ];
}

await mkdir(output, { recursive: true });
const skillFiles = await files(join(plugin, "skills", name));
const bundleFiles = [
  ".claude-plugin/plugin.json",
  ".mcp.json",
  "README.md",
  "LICENSE",
  "assets/icon.png",
]
  .map((path) => join(plugin, path))
  .concat(skillFiles);

await archive("latex-renderer-claude-plugin", bundleFiles);
await archive(
  "latex-renderer-chatgpt-plugin",
  [join(plugin, "LICENSE"), ...skillFiles],
  openAiFiles(claudeMcp.mcpServers[name].url, ["mcp:read", "mcp:render"]),
);
await archive(
  "latex-renderer-authoring-plugin",
  skillFiles,
  openAiFiles(`${directOrigin}/mcp`, ["mcp", "mcp:read", "mcp:render"]),
);

async function archive(name, paths, generated = []) {
  const destination = join(output, `${name}-${version}.zip`);
  const temp = `${destination}.${process.pid}.tmp`;
  const zip = new yazl.ZipFile();
  const options = { mode: 0o644, mtime: new Date("1980-01-01T00:00:00Z") };
  for (const [path, value] of generated)
    zip.addBuffer(
      Buffer.from(`${JSON.stringify(value, null, 2)}\n`),
      path,
      options,
    );
  for (const path of paths)
    zip.addFile(path, relative(plugin, path).replaceAll("\\", "/"), options);
  const result = pipeline(
    zip.outputStream,
    createWriteStream(temp, { flags: "wx", mode: 0o644 }),
  );
  zip.end();
  try {
    await result;
    await rename(temp, destination);
  } finally {
    await rm(temp, { force: true });
  }
  log(relative(repository, destination));
}

async function files(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const paths = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) paths.push(...(await files(path)));
    else if (entry.isFile()) paths.push(path);
    else throw new Error("Unexpected file type in the authoring Skill");
  }
  return paths.sort();
}
