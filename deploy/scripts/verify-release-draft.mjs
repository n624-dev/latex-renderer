#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isMainModule } from "./is-main-module.mjs";
import { releaseAttestationArgs } from "./release-attestation.mjs";
import {
  serverArchive,
  serverDirectory,
  releaseBuildPolicy,
} from "./release-build-policy.mjs";
import { isReleaseCandidate, validReleaseVersion } from "./release-version.mjs";

const repository = "n624-dev/latex-renderer";
const hostname = "github.com";
const manifest = "SHA256SUMS";
// Generous bounds for the current release assets; they only stop runaway downloads.
const maxAssetBytes = 512 * 1024 * 1024;
const maxTotalBytes = 2 * 1024 * 1024 * 1024;

function runGh(args, work) {
  const result = spawnSync("gh", args, {
    encoding: "utf8",
    timeout: 300_000,
    env: {
      ...process.env,
      GH_PROMPT_DISABLED: "1",
      GH_TELEMETRY: "disabled",
      GH_NO_UPDATE_NOTIFIER: "1",
      XDG_CACHE_HOME: work,
    },
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      result.stderr.trim() || `gh exited with status ${result.status}`,
    );
  return result.stdout;
}

function checkNames(actual, expected) {
  if (!Array.isArray(actual) || actual.some((name) => typeof name !== "string"))
    throw new Error("Missing or invalid asset names");
  const counts = new Map();
  for (const name of actual) counts.set(name, (counts.get(name) ?? 0) + 1);
  const issues = [
    ...expected
      .filter((name) => !counts.has(name))
      .map((name) => `missing ${name}`),
    ...[...counts].flatMap(([name, count]) => [
      ...(expected.includes(name)
        ? []
        : [`unexpected ${JSON.stringify(name)}`]),
      ...(count === 1 ? [] : [`duplicate ${JSON.stringify(name)}`]),
    ]),
  ];
  if (issues.length) throw new Error(issues.join(", "));
}

async function readChecksums(path, assets) {
  const lines = (await readFile(path, "utf8")).split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  const entries = lines.map((line, index) => {
    const match = /^([a-fA-F0-9]{64}) [ *](.+)$/.exec(line);
    if (!match)
      throw new Error(`Invalid ${manifest} entry on line ${index + 1}`);
    return [match[2], match[1].toLowerCase()];
  });
  checkNames(
    entries.map(([name]) => name),
    assets,
  );
  return new Map(entries);
}

export function tagCommit(api, tag) {
  const validSha = (object) => /^[a-f0-9]{40}$/.test(object?.sha ?? "");
  let { object } = api(`git/ref/tags/${tag}`);
  for (let depth = 0; object?.type === "tag" && depth < 4; depth++) {
    if (!validSha(object)) throw new Error(`Invalid tag object for ${tag}`);
    ({ object } = api(`git/tags/${object.sha}`));
  }
  if (object?.type !== "commit" || !validSha(object))
    throw new Error(`Tag ${tag} does not resolve to a commit`);
  return object.sha;
}

function readServerManifest(artifact, version) {
  const top = serverDirectory(version);
  const result = spawnSync(
    "tar",
    ["-xOzf", artifact, `${top}/.latex-renderer-release.json`],
    { encoding: "utf8", timeout: 120_000, maxBuffer: 128 * 1024 },
  );
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error("Unable to read the server release manifest");
  return JSON.parse(result.stdout);
}

export function draftAssetNames(version) {
  return [
    serverArchive(version),
    `latex-renderer-client-${version}.zip`,
    `latex-renderer-local-${version}.mcpb`,
    `latex-renderer-authoring-plugin-${version}.zip`,
    `latex-renderer-chatgpt-plugin-${version}.zip`,
    `latex-renderer-claude-plugin-${version}.zip`,
    `n624-latex-${version}-windows-x64.zip`,
    `n624-latex-${version}-windows-arm64.zip`,
    manifest,
  ];
}

export async function verifyReleaseDraft(
  tag,
  { gh = runGh, report = console.log, readManifest = readServerManifest } = {},
) {
  if (!tag?.startsWith("v"))
    throw new Error("Expected a vX.Y.Z or vX.Y.Z-rc.N tag");
  const version = validReleaseVersion(tag.slice(1));
  const expected = draftAssetNames(version);
  const assets = expected.slice(0, -1);
  const work = await mkdtemp(resolve(tmpdir(), "release-draft-"));
  const run = (args) => gh(args, work);
  const release = (command, args) =>
    run([
      "release",
      command,
      tag,
      "--repo",
      `${hostname}/${repository}`,
      ...args,
    ]);
  const api = (path) =>
    JSON.parse(
      run(["api", "--hostname", hostname, `repos/${repository}/${path}`]),
    );
  let draft;
  const draftIdentity = () => {
    draft = JSON.parse(
      release("view", ["--json", "id,tagName,isDraft,assets,body"]),
    );
    if (draft.tagName !== tag || draft.isDraft !== true)
      throw new Error(`Expected a draft tagged ${tag}`);
    checkNames(
      draft.assets?.map(({ name }) => name),
      expected,
    );
    // Reuploads get new IDs. Ignore download counters and display metadata.
    const ids = new Map(draft.assets.map(({ name, id }) => [name, id]));
    const identity = [draft.id, ...expected.map((name) => ids.get(name))];
    if (identity.some((id) => typeof id !== "string" || !id))
      throw new Error("Missing draft or asset ID");
    return JSON.stringify(identity);
  };
  let passed = true;
  async function check(label, verify) {
    try {
      await verify();
      report(`PASS ${label}`);
    } catch (error) {
      passed = false;
      report(`FAIL ${label}: ${error.message}`);
    }
  }

  try {
    let stage = "Draft and asset list";
    try {
      const identity = draftIdentity();
      report(`PASS Draft ${tag} contains exactly ${expected.length} assets`);

      stage = "Check draft asset sizes";
      // Refuse oversized drafts before downloading anything to this host.
      const sizes = new Map(draft.assets.map(({ name, size }) => [name, size]));
      let total = 0;
      for (const name of expected) {
        const size = sizes.get(name);
        if (!Number.isSafeInteger(size) || size < 0 || size > maxAssetBytes)
          throw new Error(`Unexpected size for ${name}`);
        total += size;
      }
      if (total > maxTotalBytes)
        throw new Error("The draft assets exceed the total download limit");

      stage = "Download draft assets";
      const downloads = join(work, "downloads");
      await mkdir(downloads);
      release("download", ["--dir", downloads]);
      const files = await readdir(downloads, { withFileTypes: true });
      if (files.some((entry) => !entry.isFile()))
        throw new Error("Expected regular files");
      checkNames(
        files.map(({ name }) => name),
        expected,
      );
      for (const name of expected)
        if ((await stat(join(downloads, name))).size !== sizes.get(name))
          throw new Error(`Downloaded size differs for ${name}`);
      report(`PASS Downloaded all ${expected.length} assets`);

      stage = manifest;
      const checksums = await readChecksums(join(downloads, manifest), assets);
      report(`PASS ${manifest} lists each distribution asset exactly once`);

      stage = "Resolve source commit";
      const commit = tagCommit(api, tag);
      report(`PASS Source commit ${commit}`);
      for (const name of assets) {
        const artifact = join(downloads, name);
        await check(`SHA-256 ${name}`, async () => {
          const hash = createHash("sha256");
          for await (const chunk of createReadStream(artifact))
            hash.update(chunk);
          if (hash.digest("hex") !== checksums.get(name))
            throw new Error("checksum mismatch");
        });
        await check(`Attestation ${name}`, () =>
          run([
            ...releaseAttestationArgs({ artifact, tag, commit }),
            "--hostname",
            hostname,
          ]),
        );
      }
      await check("Draft and assets during verification", () => {
        if (draftIdentity() !== identity)
          throw new Error(
            "The draft or its assets changed. Verify again before publishing.",
          );
      });
      if (passed && !isReleaseCandidate(version)) {
        await check("Stable rollout notes", async () => {
          const metadata = await readManifest(
            join(downloads, assets[0]),
            version,
          );
          if (
            metadata.version !== version ||
            metadata.tag !== tag ||
            metadata.commit !== commit
          )
            throw new Error(
              "Server manifest does not match the verified draft",
            );
          const { requiredTransition } = releaseBuildPolicy(metadata);
          if (requiredTransition) {
            const prerequisite = `Apply v${requiredTransition} first and wait for its Updater to activate before applying ${tag}.`;
            if (
              !draft.body
                ?.split(/\r?\n/)
                .some((line) => line.trim() === prerequisite)
            )
              throw new Error(
                `Missing prerequisite in draft notes: ${prerequisite}`,
              );
          }
        });
      }
    } catch (error) {
      passed = false;
      report(`FAIL ${stage}: ${error.message}`);
    }

    await check("Repository immutable releases enabled", () => {
      if (api("immutable-releases").enabled !== true)
        throw new Error("GitHub did not report enabled=true");
    });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  report(`${passed ? "PASS" : "FAIL"} Release draft verification for ${tag}`);
  return passed;
}

if (isMainModule(import.meta.url)) {
  try {
    if (process.argv.length !== 3)
      throw new Error("Usage: pnpm verify:release-draft <tag>");
    if (!(await verifyReleaseDraft(process.argv[2]))) process.exitCode = 1;
  } catch (error) {
    console.error(`FAIL Release draft verification: ${error.message}`);
    process.exitCode = 1;
  }
}
