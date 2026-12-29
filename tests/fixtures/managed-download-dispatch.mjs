import { managedStable as version } from "./managed-version.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { URL } from "node:url";

const scripts = new URL("../../deploy/scripts/", import.meta.url);
const script = (name) => new URL(name + ".mjs", scripts).href;
const stage = await mkdtemp(join(tmpdir(), "dispatch-"));
const commit = "a".repeat(40);
const calls = [];
globalThis.recordDownload = (path, target) => {
  calls.push([path, target]);
  if (path === "frozen" && target !== "1.7.8")
    throw new Error("Use the managed release downloader");
};

// Run the actual package dispatcher and frozen verb parser. Stop before
// host admission and observe downloads in either module, even on dynamic import.
registerHooks({
  resolve(specifier, context, next) {
    if (
      context.parentURL === script("bootstrap-published-host") &&
      specifier === "./direct-mutation-lock.mjs"
    )
      return {
        url: "data:text/javascript,export function acquireDirectMutationLocks(){return {release(){}}}",
        shortCircuit: true,
      };
    if (
      specifier ===
      "/opt/latex-renderer/updater/bootstrap-v1/updater-bootstrap.mjs"
    )
      return { url: script("updater-bootstrap"), shortCircuit: true };
    if (
      context.parentURL === script("updater-bootstrap") &&
      specifier === "./mutation-lock.mjs"
    )
      return {
        url: "data:text/javascript,export function acquireMutationLock(){throw Error(process.argv[2])}",
        shortCircuit: true,
      };
    return next(specifier, context);
  },
  load(url, context, next) {
    const result = next(url, context);
    if (
      url === script("published-release") ||
      url === script("managed-release")
    ) {
      const label = url === script("published-release") ? "frozen" : "managed";
      result.source = result.source
        .toString()
        .replace(
          /export async function downloadPublishedRelease\([^)]*\) \{/,
          (signature) =>
            signature +
            `\nglobalThis.recordDownload("${label}", arguments[0]);`,
        );
    }
    if (url === script("n624-latex-server"))
      result.source = result.source
        .toString()
        .replace("await main();", "")
        .concat("\nexport { downloadSetupRelease };");
    if (url === script("bootstrap-published-host"))
      result.source = result.source
        .toString()
        .replace("/opt/latex-renderer/current", join(stage, "current"))
        .replace(
          "/var/lib/latex-renderer/renderer.sqlite3",
          join(stage, "renderer.sqlite3"),
        )
        .replace("/opt/latex-renderer/update-staging", stage);
    return result;
  },
});

try {
  globalThis.fetch = async () => {
    throw new Error("fixture metadata");
  };
  const historical = await import(script("published-release"));
  await assert.rejects(
    historical.downloadPublishedRelease("1.7.8", stage),
    /fixture metadata/,
  );
  const setup = await import(script("n624-latex-server"));
  await assert.rejects(
    setup.downloadSetupRelease(version, stage, false),
    /fixture metadata/,
  );
  const ci = await import("../../deploy/ci/published-release.mjs");
  await assert.rejects(
    ci.downloadPublishedRelease(version, stage),
    /fixture metadata/,
  );
  process.getuid = () => 0;
  process.env.SUDO_USER = "deploy";
  process.argv[2] = version;
  await assert.rejects(
    import(script("bootstrap-published-host")),
    /fixture metadata/,
  );

  const { runBootstrap } = await import(script("upgrade-updater"));
  const options = {
    check: async () => {},
    systemctl() {},
    async watch() {},
    prepare: async () => {},
  };
  const slots = {
    root: stage,
    state: () => ({ current: "previous" }),
    verify: () => ({ envelope: { version: "1.7.4" } }),
    async collect() {},
    stage: () => "next",
    async nominate() {},
  };
  await assert.rejects(
    runBootstrap(slots, ["upgrade", version], options),
    /fixture metadata/,
  );
  // Continue past verification with a local envelope, keeping the real
  // activation dispatch and the historical download observer in place.
  await writeFile(
    join(stage, ".latex-renderer-updater.json"),
    JSON.stringify({
      version,
      commit,
      files: { "deploy/scripts/updater-slot-entry.mjs": {} },
    }),
  );
  await assert.rejects(
    runBootstrap(slots, ["upgrade", version], {
      ...options,
      download: async () => ({ version, commit, source: stage }),
    }),
    { message: "activate" },
  );
  assert.equal(
    process.argv[1],
    "/opt/latex-renderer/updater/bootstrap-v1/updater-bootstrap.mjs",
  );
  assert.deepEqual(calls, [
    ["frozen", "1.7.8"],
    ["managed", version],
    ["managed", version],
    ["managed", version],
    ["managed", version],
  ]);
} finally {
  await rm(stage, { recursive: true, force: true });
}
