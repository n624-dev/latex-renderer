import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { basePlatforms, nativeBaseDigest, registryClient } from "../scripts/ghcr-base-publication.mjs";
import {
  advisoryIsFresh,
  effectiveAdvisories,
  maxAdvisoryBytes,
  parseAdvisoryCatalog,
  validateAdvisoryProgress,
  verifyAdvisoryEnvelope,
} from "../scripts/security-advisories.mjs";

const [phase, directory, bundlePath] = process.argv.slice(2);
const ref = "refs/heads/renderer-security-advisories";
const filename = "advisories.json";
const payloadPath = join(directory, "catalog.json");
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const verify = (args) => execFileSync("gh", args, { stdio: "inherit", timeout: 90_000 });

if (phase === "prepare") {
  const prior = git("ls-remote", "origin", ref).split(/\s+/)[0];
  let previous;
  if (prior) {
    git("fetch", "--no-tags", "origin", prior);
    previous = await verifyAdvisoryEnvelope(git("show", `${prior}:${filename}`), directory, verify);
  }
  const payload = JSON.stringify({
    version: 1,
    publishedAt: new Date().toISOString(),
    advisories: JSON.parse(process.env.ADVISORIES),
  });
  const catalog = parseAdvisoryCatalog(payload);
  validateAdvisoryProgress(previous?.catalog, catalog);

  const active = effectiveAdvisories(catalog).filter((entry) => advisoryIsFresh(entry));
  const registry = registryClient();
  for (const digest of new Set(active.map((entry) => entry.fixedDigest))) {
    const index = await registry.manifest(digest);
    basePlatforms(index?.manifest);
    await Promise.all(["amd64", "arm64"].map((arch) => nativeBaseDigest(arch, registry, digest)));
  }
  await writeFile(payloadPath, payload);
  await writeFile(join(directory, "parent"), prior);
} else if (phase === "publish") {
  const payload = await readFile(payloadPath, "utf8");
  const bundle = JSON.parse(await readFile(bundlePath, "utf8"));
  const contents = JSON.stringify({ payload, bundle });
  if (Buffer.byteLength(contents) > maxAdvisoryBytes)
    throw new Error("Signed advisory catalog exceeds the size limit");
  await verifyAdvisoryEnvelope(contents, directory, verify);

  const input = join(directory, filename);
  await writeFile(input, contents);
  const blob = git("hash-object", "-w", input);
  const tree = execFileSync("git", ["mktree"], {
    input: `100644 blob ${blob}\t${filename}\n`, encoding: "utf8",
  }).trim();
  const parent = await readFile(join(directory, "parent"), "utf8");
  const commit = git("-c", "user.name=github-actions[bot]",
    "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
    "commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", "Publish signed renderer advisories");
  git("push", "origin", `${commit}:${ref}`);
} else {
  throw new Error("Expected prepare or publish");
}
