import { managedStable } from "./fixtures/managed-version.js";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { renderHomebrewFormula } from "../deploy/homebrew/formula.mjs";

const repository = "n624-dev/latex-renderer";
const version = managedStable;
const tag = `v${version}`;
const homebrewArchive = `latex-renderer-client-${version}.zip`;
const wingetArchive = (arch: string) =>
  `n624-latex-${version}-windows-${arch}.zip`;
const archiveUrl = (name: string) =>
  `https://github.com/${repository}/releases/download/${tag}/${name}`;
const hash = (name: string) => createHash("sha256").update(name).digest("hex");

it("validates published package artifacts before uploading them", async () => {
  const release = await readFile(
    ".github/workflows/server-release.yml",
    "utf8",
  );
  expect(release).toContain("\n  release:\n    types: [published]");
  expect(release).toContain(
    "\n  build:\n    if: github.event_name == 'workflow_dispatch'",
  );
  const [, windows, homebrew] = release.split(
    /\n {2}published-(?:winget|homebrew):/,
  );
  for (const job of [windows, homebrew])
    expect(job).toContain(
      "github.event_name == 'release' && !github.event.release.prerelease",
    );
  expect(windows).toMatch(
    /published-manifest\.mjs[^\n]+\n[^\n]+check-native\.ps1[^\n]+-ManifestDirectory[^\n]+\n[\s\S]+actions\/upload-artifact/,
  );
  expect(homebrew).toContain("uses: ./.github/workflows/homebrew.yml");
  const macos = await readFile(".github/workflows/homebrew.yml", "utf8");
  expect(macos).toMatch(
    /test-macos\.mjs[^\n]+PUBLISHED_FORMULA[^\n]+\n[\s\S]+actions\/upload-artifact/,
  );
});

it("runs PR and release Homebrew checks only on native Apple Silicon", async () => {
  type Step = {
    id?: string;
    env?: Record<string, string>;
    run?: string;
    uses?: string;
    "timeout-minutes"?: number;
  };
  type Workflow = {
    on: { pull_request?: { paths?: string[] } };
    jobs: Record<string, { name?: string; steps?: Step[]; needs?: string[] }>;
  };
  const [reusableSource, releaseSource] = await Promise.all([
    readFile(".github/workflows/homebrew.yml", "utf8"),
    readFile(".github/workflows/server-release.yml", "utf8"),
  ]);
  const reusable = parse(reusableSource) as Workflow;
  const release = parse(releaseSource) as Workflow;
  expect(reusable.on.pull_request?.paths).toContain("deploy/homebrew/**");
  expect(reusable.on).toHaveProperty(
    "workflow_call.inputs.published_stable.required",
    true,
  );
  expect(Object.keys(reusable.jobs)).toEqual(["native"]);
  const native = reusable.jobs.native;
  const candidate = release.jobs.homebrew;
  for (const job of [native, candidate]) {
    expect(job).toMatchObject({
      "runs-on": "macos-15",
      "timeout-minutes": job === native ? 24 : 70,
    });
    expect(job).not.toHaveProperty("strategy");
  }
  expect(native?.name).toBe("Homebrew / arm64");
  const archive = native?.steps?.find((step) => step.id === "archive");
  expect(archive?.env?.EXPECTED_ARCH).toBe("arm64");
  expect(archive?.run).toContain("process.arch !== process.env.EXPECTED_ARCH");
  const exercise = native?.steps?.find((step) =>
    step.run?.includes("test-macos.mjs"),
  );
  expect(exercise?.["timeout-minutes"]).toBe(20);
  const upload = native?.steps?.find((step) =>
    step.uses?.startsWith("actions/upload-artifact@"),
  );
  expect(upload).toMatchObject({
    if: "github.event_name == 'release'",
    with: {
      path: "${{ steps.archive.outputs.formula }}",
      "if-no-files-found": "error",
    },
  });
  const verifyCandidate = candidate?.steps?.find((step) =>
    step.run?.includes("test-macos.mjs"),
  );
  expect(verifyCandidate?.["timeout-minutes"]).toBe(60);
  expect(verifyCandidate?.env?.BREW_ARCH).toBe("arm64");
  expect(verifyCandidate?.run).toContain(
    '[[ "$(node -p process.arch)" == "$BREW_ARCH" ]]',
  );
  expect(release.jobs["upload-draft"]?.needs).toContain("homebrew");
  expect(release.jobs["published-homebrew"]).toMatchObject({
    uses: "./.github/workflows/homebrew.yml",
    with: { published_stable: "${{ github.event.release.tag_name }}" },
  });
  expect(release.jobs["published-homebrew"]).not.toHaveProperty("strategy");
});

describe("published client package artifacts", () => {
  const clients = ["homebrew/published-formula", "winget/published-manifest"];
  const assets = [
    homebrewArchive,
    wingetArchive("x64"),
    wingetArchive("arm64"),
  ];
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "published-client-packages-"));
    // Intercept GitHub CLI calls in the child without requiring a shell shim.
    await writeFile(
      join(directory, "github-fixture.mjs"),
      `import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, join } from "node:path";
const release = JSON.parse(process.env.TEST_PACKAGE_RELEASE);
const { execFileSync } = childProcess;
childProcess.execFileSync = (file, args, options) => {
  if (file !== "gh") return execFileSync(file, args, options);
  if (args[0] === "api") {
    if (args[1] === "repos/${repository}/releases/tags/${tag}")
      return JSON.stringify(release);
    assert.equal(args[1], "repos/${repository}/commits/${tag}");
    return "a".repeat(40);
  }
  if (args[0] === "release") {
    assert.deepEqual(args.slice(1, 5), ["download", "${tag}", "--repo", "${repository}"]);
    const name = args[args.indexOf("--pattern") + 1];
    assert(release.assets.some((asset) => asset.name === name));
    writeFileSync(join(args[args.indexOf("--dir") + 1], name), name);
    return "";
  }
  assert.deepEqual(args.slice(0, 2), ["attestation", "verify"]);
  assert.deepEqual(args.slice(3), ["--repo", "${repository}",
    "--signer-workflow", "${repository}/.github/workflows/server-release.yml",
    "--source-ref", "refs/tags/${tag}", "--source-digest", "a".repeat(40),
    "--predicate-type", "https://slsa.dev/provenance/v1", "--deny-self-hosted-runners"]);
  appendFileSync(process.env.TEST_PACKAGE_ATTESTATIONS, basename(args[2]) + "\\n");
  return "";
};
syncBuiltinESMExports();
`,
    );
  });

  afterEach(async () => {
    await rm(directory, { force: true, recursive: true });
  });

  function run(
    script: string,
    destinations: string[],
    releaseOverrides: Record<string, unknown> = {},
    badDigest?: string,
  ) {
    const release = {
      tag_name: tag,
      draft: false,
      prerelease: false,
      immutable: true,
      assets: assets.map((name) => ({
        name,
        size: Buffer.byteLength(name),
        digest: `sha256:${hash(name === badDigest ? "mismatch" : name)}`,
        browser_download_url: archiveUrl(name),
      })),
      ...releaseOverrides,
    };
    return execFileSync(
      process.execPath,
      [
        "--import",
        pathToFileURL(join(directory, "github-fixture.mjs")).href,
        `deploy/${script}.mjs`,
        tag,
        ...destinations,
      ],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          TEST_PACKAGE_RELEASE: JSON.stringify(release),
          TEST_PACKAGE_ATTESTATIONS: join(directory, "attestations"),
        },
      },
    );
  }

  it("generates the public formula and hands off the same verified archive", async () => {
    const formula = join(directory, "n624-latex.rb");
    const archive = join(directory, homebrewArchive);
    const expected = renderHomebrewFormula(version, hash(homebrewArchive));
    expect(run("homebrew/published-formula", [formula]).trim()).toBe(archive);
    expect(await readFile(archive, "utf8")).toBe(homebrewArchive);
    const published = await readFile(formula, "utf8");
    expect(published).toBe(expected);
    expect(published).toContain(
      "  depends_on arch: :arm64\n  depends_on :macos\n",
    );
    expect(await readFile(join(directory, "attestations"), "utf8")).toBe(
      `${homebrewArchive}\n`,
    );
    expect(run("homebrew/published-formula", [])).toBe(expected);
  });

  it("generates all three manifests with both verified Windows installers", async () => {
    const manifest = join(directory, "manifest");
    run("winget/published-manifest", [manifest]);
    const id = "n624-dev.n624-latex";
    const installer = `${id}.installer.yaml`;
    expect((await readdir(manifest)).sort()).toEqual([
      installer,
      `${id}.locale.en-US.yaml`,
      `${id}.yaml`,
    ]);
    const contents = await readFile(join(manifest, installer), "utf8");
    expect(contents).toContain(`PackageVersion: ${version}\n`);
    for (const arch of ["x64", "arm64"]) {
      const name = wingetArchive(arch);
      expect(contents).toContain(
        `Architecture: ${arch}\n  InstallerUrl: ${archiveUrl(name)}\n  InstallerSha256: ${hash(name).toUpperCase()}\n`,
      );
    }
    expect(await readFile(join(directory, "attestations"), "utf8")).toBe(
      `${wingetArchive("x64")}\n${wingetArchive("arm64")}\n`,
    );
  });

  it.each(clients)(
    "rejects drafts and mismatched assets in %s",
    async (script) => {
      const destination = join(directory, "output");
      expect(() => run(script, [destination], { draft: true })).toThrow(
        "published immutable Stable releases",
      );
      const archive = script.startsWith("homebrew")
        ? homebrewArchive
        : wingetArchive("arm64");
      expect(() => run(script, [destination], {}, archive)).toThrow(
        "checksum mismatch",
      );
      await expect(readFile(destination)).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );
});
