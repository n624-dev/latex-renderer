// Build-time requirements for the plugin ZIPs. The ChatGPT listing rules follow
// the OpenAI plugin submission requirements; the Claude bundle must stay usable
// on its own. Every check works on the exact bytes that go into the archive.

import { Buffer } from "node:buffer";
import { buffer } from "node:stream/consumers";
import { URL } from "node:url";
import yauzl from "yauzl";

export const openAiCategories = Object.freeze([
  "Productivity",
  "Creativity",
  "Developer Tools",
  "Business & Operations",
  "Data & Analytics",
  "Communication",
  "Education & Research",
  "Security",
  "Finance",
  "Healthcare",
  "Travel",
  "Entertainment",
  "Other",
]);

// English is the default listing text; these are the other 17 display locales.
export const listingTranslationLocales = Object.freeze([
  "cs-CZ",
  "da-DK",
  "de-DE",
  "es-ES",
  "fi-FI",
  "fr-FR",
  "it-IT",
  "ja-JP",
  "ko-KR",
  "nb-NO",
  "nl-NL",
  "pl-PL",
  "pt-PT",
  "ru-RU",
  "sv-SE",
  "tr-TR",
  "zh-CN",
]);

const maxIconBytes = 5 * 1024 * 1024;
const blockedNames = [
  /(^|\/)\.env(\.|$)/i,
  /(^|\/)\.npmrc$/i,
  /(^|\/)id_(rsa|ecdsa|ed25519)$/i,
  /\.(pem|key|p12|pfx|jks)$/i,
  /(^|\/)clients\.json$/i,
  /(^|\/)openai-apps-challenge/i,
];
const secretPatterns = [
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["Anthropic API key", /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ["OpenAI API key", /\bsk-(proj-)?[A-Za-z0-9_-]{20,}/],
  [
    "GitHub token",
    /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/,
  ],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["bearer credential", /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/],
  ["URL with credentials", /\bhttps?:\/\/[^\s/"'@]+:[^\s/"'@]+@/i],
  // Renderer API keys and admin API keys (packages/setup-core
  // connection-profiles.ts keyPattern).
  ["Renderer API key", /\blrk_[a-f0-9]{32}_[A-Za-z0-9_-]{43}/],
  ["admin API key", /\blra_[a-f0-9]{32}_[A-Za-z0-9_-]{43}/],
  [
    "JSON Web Token",
    /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  ],
];
// Reviewer credentials and instructions are entered in the submission form only.
const blockedKeys = /"(test_credentials|reviewer_instructions)"\s*:/;

/**
 * @typedef {{ path: string, data: Buffer }} PackageEntry
 */

/** @param {PackageEntry[]} entries @param {string} label */
export function checkArchiveEntries(entries, label) {
  const seen = new Set();
  for (const { path, data } of entries) {
    if (
      !path ||
      path.startsWith("/") ||
      path.includes("\\") ||
      /^[A-Za-z]:/.test(path) ||
      path
        .split("/")
        .some((part) => part === "" || part === "." || part === "..")
    )
      fail(label, `unsafe archive path ${JSON.stringify(path)}`);
    if (seen.has(path)) fail(label, `duplicate archive path ${path}`);
    seen.add(path);
    if (blockedNames.some((pattern) => pattern.test(path)))
      fail(label, `${path} must not be packaged`);
    for (const body of decodedTexts(data)) {
      for (const [name, pattern] of secretPatterns)
        if (pattern.test(body)) fail(label, `${path} contains a ${name}`);
      if (blockedKeys.test(body))
        fail(label, `${path} must not contain reviewer credentials`);
    }
  }
}

/** @param {PackageEntry[]} entries */
export function checkChatGptPackage(entries) {
  const label = "ChatGPT plugin";
  checkArchiveEntries(entries, label);
  const files = new Map(entries.map(({ path, data }) => [path, data]));
  const manifest = json(files, "plugin.json", label);
  const mcp = json(files, "mcp.json", label);

  for (const key of ["name", "version", "description"])
    text(manifest[key], key, label, key === "description" ? 1024 : 64);
  const openai = object(
    manifest.extensions?.["com.openai"],
    "com.openai",
    label,
  );
  const ui = object(openai.interface, "interface", label);
  text(ui.displayName, "interface.displayName", label, 30, true);
  text(ui.shortDescription, "interface.shortDescription", label, 30, true);
  text(ui.longDescription, "interface.longDescription", label, 4000);
  text(ui.developerName, "interface.developerName", label, 80, true);
  if (!openAiCategories.includes(ui.category))
    fail(label, "interface.category must be an OpenAI directory category");
  list(ui.capabilities, "interface.capabilities", label, 1, 20).forEach(
    (value, index) =>
      text(value, `interface.capabilities[${index}]`, label, 120, true),
  );
  for (const key of [
    "websiteURL",
    "supportURL",
    "privacyPolicyURL",
    "termsOfServiceURL",
  ])
    checkHttps(ui[key], `interface.${key}`, label, 1024);
  const prompts = list(
    ui.defaultPrompt,
    "interface.defaultPrompt",
    label,
    1,
    3,
  );
  prompts.forEach((value, index) => {
    text(value, `interface.defaultPrompt[${index}]`, label, 128, true);
    if (/(^|[\s(])@[A-Za-z0-9_-]/.test(value))
      fail(
        label,
        `interface.defaultPrompt[${index}] must not mention a server`,
      );
  });
  if (new Set(prompts.map(normalize)).size !== prompts.length)
    fail(label, "interface.defaultPrompt entries must be unique");
  for (const key of ["logo", "composerIcon"])
    checkIcon(files, ui[key], key, label);

  const review = object(openai.review, "review", label);
  if (typeof review.commerce !== "boolean")
    fail(label, "review.commerce must be a boolean");
  if (review.commerce === false)
    text(
      review.commerce_description,
      "review.commerce_description",
      label,
      4000,
    );
  if (review.demo_recording_url !== undefined)
    checkHttps(
      review.demo_recording_url,
      "review.demo_recording_url",
      label,
      2048,
    );
  const cases = object(review.test_cases, "review.test_cases", label);
  list(cases.positive, "review.test_cases.positive", label, 5, 5).forEach(
    (value, index) => {
      const item = object(value, `review.test_cases.positive[${index}]`, label);
      for (const key of [
        "description",
        "prompt",
        "tools_triggered",
        "expected_behavior",
      ])
        text(
          item[key],
          `review.test_cases.positive[${index}].${key}`,
          label,
          4000,
        );
    },
  );
  list(cases.negative, "review.test_cases.negative", label, 3, 3).forEach(
    (value, index) => {
      const item = object(value, `review.test_cases.negative[${index}]`, label);
      for (const key of ["description", "prompt"])
        text(
          item[key],
          `review.test_cases.negative[${index}].${key}`,
          label,
          4000,
        );
    },
  );

  const publication = object(openai.publication, "publication", label);
  text(publication.release_notes, "publication.release_notes", label, 4000);
  // Availability is managed in the OpenAI dashboard; a packaged list would
  // replace that setting on every upload.
  if (Object.hasOwn(publication, "countries"))
    fail(
      label,
      "publication.countries must be set in the dashboard, not the ZIP",
    );
  const translations = object(
    publication.translations,
    "publication.translations",
    label,
  );
  const locales = Object.keys(translations).sort();
  if (locales.join() !== [...listingTranslationLocales].sort().join())
    fail(
      label,
      `publication.translations must cover ${listingTranslationLocales.join(", ")}`,
    );
  for (const locale of locales) {
    const entry = object(translations[locale], `translations.${locale}`, label);
    text(entry.subtitle, `translations.${locale}.subtitle`, label, 30, true);
    text(entry.description, `translations.${locale}.description`, label, 4000);
  }

  const servers = Object.entries(
    object(mcp.mcpServers, "mcp.json mcpServers", label),
  );
  if (servers.length !== 1)
    fail(label, "mcp.json must declare exactly one MCP server");
  const [, server] = servers[0];
  checkHttps(server.url, "mcp.json server URL", label, 2048);
  const auth = object(
    server.extensions?.["com.openai"]?.auth,
    "mcp.json auth",
    label,
  );
  if (auth.type !== "oauth") fail(label, "mcp.json auth.type must be oauth");
  if (
    auth.resource !== server.url ||
    server.url !== "https://latex-mcp.n624.jp/mcp"
  )
    fail(
      label,
      "mcp.json auth.resource and server URL must both equal https://latex-mcp.n624.jp/mcp",
    );
  // OpenAI rejects an OAuth block without authorizationUrl and tokenUrl
  // (mcp_auth_incomplete, https://developers.openai.com/plugins/deploy/submission-errors).
  const serverOrigin = new URL(server.url).origin;
  const endpoints = ["authorizationUrl", "tokenUrl"];
  if (auth.client?.mode === "dcr") endpoints.push("registrationUrl");
  else if (auth.client?.mode !== "cimd")
    fail(label, "mcp.json auth.client.mode must be cimd or dcr");
  for (const key of endpoints) {
    checkHttps(auth[key], `mcp.json auth.${key}`, label, 2048);
    if (new URL(auth[key]).origin !== serverOrigin)
      fail(label, `mcp.json auth.${key} must use the MCP server origin`);
  }
  for (const [path, value] of [
    ["plugin.json", manifest],
    ["mcp.json", mcp],
  ])
    for (const url of urls(value)) checkHttps(url, `${path} URL`, label, 2048);
}

/** @param {PackageEntry[]} entries */
export function checkAuthoringPackage(entries) {
  const label = "Authoring plugin";
  checkArchiveEntries(entries, label);
  const files = new Map(entries.map(({ path, data }) => [path, data]));
  for (const path of ["plugin.json", "mcp.json"])
    for (const url of urls(json(files, path, label)))
      checkHttps(url, `${path} URL`, label, 2048);
}

/**
 * Submission builds only: the maintainer notes must be resolved and the demo
 * recording URL set.
 * @param {Record<string, any>} listing
 */
export function checkSubmissionReady(listing) {
  const label = "ChatGPT submission";
  if (Object.hasOwn(listing, "pendingConfirmation")) {
    if (!Array.isArray(listing.pendingConfirmation))
      fail(label, "pendingConfirmation must be an array");
    if (listing.pendingConfirmation.length > 0)
      fail(label, "resolve every pendingConfirmation note first");
  }
  checkHttps(
    listing.review?.demo_recording_url,
    "review.demo_recording_url",
    label,
    2048,
  );
}

/**
 * Reads a written ZIP back and requires exactly the checked entries.
 * @param {Buffer} bytes @param {PackageEntry[]} entries
 */
export async function verifyArchive(bytes, entries) {
  const expected = new Map(entries.map(({ path, data }) => [path, data]));
  const zip = await yauzl.fromBufferPromise(bytes, {
    lazyEntries: true,
    strictFileNames: true,
  });
  try {
    for await (const entry of zip.eachEntry()) {
      const data = await buffer(await zip.openReadStreamPromise(entry));
      if (!expected.get(entry.fileName)?.equals(data))
        throw new PackageCheckError(`Unexpected ZIP entry ${entry.fileName}`);
      expected.delete(entry.fileName);
    }
  } finally {
    zip.close();
  }
  if (expected.size)
    throw new PackageCheckError("The ZIP is missing checked entries");
}

/** @param {PackageEntry[]} entries */
export function checkClaudePackage(entries) {
  const label = "Claude plugin";
  checkArchiveEntries(entries, label);
  const files = new Map(entries.map(({ path, data }) => [path, data]));
  const manifest = json(files, ".claude-plugin/plugin.json", label);
  const mcp = json(files, ".mcp.json", label);
  for (const key of ["name", "version", "description"])
    text(manifest[key], key, label, 1024);
  for (const key of [
    "privacyPolicyUrl",
    "supportUrl",
    "termsOfServiceUrl",
    "documentationUrl",
  ])
    checkHttps(manifest[key], key, label, 2048);
  for (const url of [...urls(manifest), ...urls(mcp)])
    checkHttps(url, "URL", label, 2048);
  checkIcon(files, manifest.icon, "icon", label);
  for (const path of ["README.md", "LICENSE"])
    if (!files.has(path)) fail(label, `${path} is missing`);
  if (!files.has(`skills/${manifest.name}/SKILL.md`))
    fail(label, "the Skill is missing");
  for (const path of files.keys())
    if (path.startsWith("listing/"))
      fail(label, "ChatGPT listing sources must not be packaged");
  const servers = Object.values(object(mcp.mcpServers, ".mcp.json", label));
  if (servers.length !== 1)
    fail(label, ".mcp.json must declare exactly one MCP server");
  checkHttps(servers[0]?.url, ".mcp.json server URL", label, 2048);
}

/** Returns the width and height of a PNG, or undefined. @param {Buffer} data */
export function pngSize(data) {
  const signature = "89504e470d0a1a0a";
  if (
    data.length < 24 ||
    data.subarray(0, 8).toString("hex") !== signature ||
    data.subarray(12, 16).toString("latin1") !== "IHDR"
  )
    return undefined;
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

function checkIcon(files, path, key, label) {
  if (typeof path !== "string" || !path.startsWith("./"))
    fail(label, `${key} must be a relative path that starts with ./`);
  const data = files.get(path.slice(2));
  if (!data) fail(label, `${key} ${path} is not in the package`);
  if (!path.toLowerCase().endsWith(".png"))
    fail(label, `${key} must be a PNG file`);
  const size = pngSize(data);
  if (!size) fail(label, `${key} is not a PNG image`);
  if (data.length > maxIconBytes) fail(label, `${key} is larger than 5 MiB`);
  if (size.width !== size.height || size.width < 48 || size.width > 4096)
    fail(label, `${key} must be square and 48 to 4096 pixels wide`);
}

function checkHttps(value, name, label, max) {
  if (typeof value !== "string" || value.length > max)
    fail(label, `${name} must be a URL of at most ${max} characters`);
  let url;
  try {
    url = new URL(value);
  } catch {
    fail(label, `${name} is not a valid URL`);
  }
  if (
    url.protocol !== "https:" ||
    !url.hostname ||
    url.username ||
    url.password
  )
    fail(label, `${name} must be an HTTPS URL without credentials`);
}

function* urls(value) {
  if (typeof value === "string") {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) yield value;
  } else if (Array.isArray(value)) {
    for (const item of value) yield* urls(item);
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value))
      if (key !== "$schema") yield* urls(item);
  }
}

function json(files, path, label) {
  const data = files.get(path);
  if (!data) fail(label, `${path} is missing`);
  try {
    return object(JSON.parse(data.toString("utf8")), path, label);
  } catch (error) {
    if (error instanceof PackageCheckError) throw error;
    fail(label, `${path} is not valid JSON`);
  }
}

function object(value, name, label) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail(label, `${name} must be an object`);
  return value;
}

function list(value, name, label, min = 0, max = Infinity) {
  if (!Array.isArray(value) || value.length < min || value.length > max)
    fail(
      label,
      min === max
        ? `${name} must have exactly ${min} entries`
        : `${name} must have ${min} to ${max} entries`,
    );
  return value;
}

function text(value, name, label, max, singleLine = false) {
  if (typeof value !== "string" || !value.trim())
    fail(label, `${name} is required`);
  if ([...value].length > max)
    fail(label, `${name} must be at most ${max} characters`);
  // Tabs and control characters are rejected; descriptions may use line feeds.
  if (
    [...value].some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code !== 0x0a && (code < 0x20 || code === 0x7f);
    })
  )
    fail(label, `${name} contains control characters`);
  if (singleLine && value.includes("\n"))
    fail(label, `${name} must be a single line`);
}

function normalize(value) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

// Every secret pattern includes ASCII, which contains NUL bytes in UTF-16.
// Check the whole file because a non-ASCII prefix may have none.
function decodedTexts(data) {
  const texts = [data.toString("utf8")];
  if (data.includes(0)) {
    const head = data.subarray(0, 2).toString("hex");
    const even = data.length - (data.length % 2);
    const little = Buffer.from(data.subarray(0, even));
    if (head.startsWith("feff")) little.swap16();
    texts.push(little.toString("utf16le"));
    if (!head.startsWith("fffe") && !head.startsWith("feff")) {
      const big = Buffer.from(data.subarray(0, even)).swap16();
      texts.push(big.toString("utf16le"));
    }
  }
  return texts;
}

export class PackageCheckError extends Error {}

function fail(label, message) {
  throw new PackageCheckError(`${label}: ${message}`);
}
