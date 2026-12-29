import { Buffer } from "node:buffer";
import { log } from "node:console";
import process from "node:process";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, rename, rm } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { URL, fileURLToPath } from "node:url";
import yazl from "yazl";
import {
  checkAuthoringPackage,
  checkChatGptPackage,
  checkClaudePackage,
  checkSubmissionReady,
  verifyArchive,
} from "./plugin-package-checks.mjs";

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
// The ChatGPT directory listing lives outside the Claude plugin folder. Its
// pendingConfirmation notes are for maintainers and are not packaged.
// Submission builds (--strict or LATEX_RENDERER_PLUGIN_STRICT=1) require the
// notes to be resolved and the demo recording URL to be set.
const openAiListing = JSON.parse(
  await readFile(join(repository, "integrations/listing/openai.json"), "utf8"),
);
if (
  process.argv.includes("--strict") ||
  process.env.LATEX_RENDERER_PLUGIN_STRICT === "1"
)
  checkSubmissionReady(openAiListing);
delete openAiListing.pendingConfirmation;
const directOrigin = "https://latex-render.n624.jp";
// OpenAI requires authorizationUrl and tokenUrl in the OAuth block of a remote
// MCP submission (error mcp_auth_incomplete,
// https://developers.openai.com/plugins/deploy/submission-errors). The public
// gateway serves both on the MCP origin, and ChatGPT registers through signed
// CIMD there; DCR stays limited to the gateway's allowlist.
function openAiAuth(url, defaultScopes, listing) {
  if (!listing)
    return { type: "oauth", client: { mode: "dcr" }, defaultScopes };
  const { origin } = new URL(url);
  return {
    type: "oauth",
    authorizationUrl: `${origin}/oauth/authorize`,
    tokenUrl: `${origin}/oauth/token`,
    client: { mode: "cimd" },
    defaultScopes,
    resource: url,
  };
}

function openAiFiles(url, defaultScopes, listing) {
  return [
    [
      "plugin.json",
      {
        $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        name,
        version,
        description: listing ? listing.description : description,
        author,
        homepage: directOrigin,
        repository: "https://github.com/n624-dev/latex-renderer",
        license,
        extensions: {
          "com.openai": listing
            ? {
                interface: {
                  displayName,
                  developerName: author.name,
                  ...listing.interface,
                },
                review: listing.review,
                publication: listing.publication,
              }
            : {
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
                auth: openAiAuth(url, defaultScopes, listing),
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

await archive(
  "latex-renderer-claude-plugin",
  bundleFiles,
  [],
  checkClaudePackage,
);
await archive(
  "latex-renderer-chatgpt-plugin",
  [join(plugin, "LICENSE"), join(plugin, "assets/icon.png"), ...skillFiles],
  openAiFiles(
    claudeMcp.mcpServers[name].url,
    ["mcp:read", "mcp:render"],
    openAiListing,
  ),
  checkChatGptPackage,
);
await archive(
  "latex-renderer-authoring-plugin",
  skillFiles,
  openAiFiles(`${directOrigin}/mcp`, ["mcp", "mcp:read", "mcp:render"]),
  checkAuthoringPackage,
);

async function archive(name, paths, generated, check) {
  const destination = join(output, `${name}-${version}.zip`);
  const temp = `${destination}.${process.pid}.tmp`;
  const entries = generated.map(([path, value]) => ({
    path,
    data: Buffer.from(`${JSON.stringify(value, null, 2)}\n`),
  }));
  for (const path of paths)
    entries.push({
      path: relative(plugin, path).replaceAll("\\", "/"),
      data: await readFile(path),
    });
  check(entries);
  const zip = new yazl.ZipFile();
  const options = { mode: 0o644, mtime: new Date("1980-01-01T00:00:00Z") };
  for (const { path, data } of entries) zip.addBuffer(data, path, options);
  const result = pipeline(
    zip.outputStream,
    createWriteStream(temp, { flags: "wx", mode: 0o644 }),
  );
  zip.end();
  try {
    await result;
    await verifyArchive(await readFile(temp), entries);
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
