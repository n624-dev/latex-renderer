import { serverArchive } from "../deploy/scripts/release-build-policy.mjs";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { selectSetupVersion } from "../deploy/scripts/n624-setup-version.mjs";
import {
  assertValidatedCandidateTag,
  compareReleaseVersions,
  isReleaseCandidate,
  parseReleaseVersion,
  validReleaseVersion,
  validStableVersion,
} from "../deploy/scripts/release-version.mjs";
import { verifyPromotionContent } from "../deploy/scripts/verify-release-candidate-promotion.mjs";
import { displayLocales } from "../packages/shared/src/locale.js";
import { readZipTextFiles } from "./fixtures/zip-text-files.mjs";

const claudeManifestPath =
  "integrations/latex-renderer/.claude-plugin/plugin.json";
const directoryManifestPath =
  "integrations/claude-directory/.claude-plugin/plugin.json";

describe("initial Debian server setup version", () => {
  it("uses the installed Stable package by default", () => {
    expect(selectSetupVersion("3.4.5")).toBe("3.4.5");
    expect(() => selectSetupVersion("3.4.5", "v3.4.5-rc.1")).toThrow(
      "requires the matching RC package",
    );
  });

  it("requires an exact candidate tag to use an RC package", () => {
    expect(selectSetupVersion("3.4.5~rc.2", "v3.4.5-rc.2")).toBe("3.4.5-rc.2");
    expect(() => selectSetupVersion("3.4.5~rc.2")).toThrow(
      "Use --candidate v3.4.5-rc.2",
    );
    for (const tag of ["v3.4.5", "v3.4.5-rc.1", "3.4.5-rc.2", "latest"]) {
      expect(() => selectSetupVersion("3.4.5~rc.2", tag)).toThrow(
        "requires --candidate v3.4.5-rc.2",
      );
    }
  });

  it("rejects release versions outside the package builder's version format", () => {
    for (const version of [
      "3.4.5-rc.2",
      "3.4.5~rc.0",
      "3.4.5+other",
      "1:3.4.5",
    ]) {
      expect(() => selectSetupVersion(version, "v3.4.5-rc.2")).toThrow();
    }
  });
});

describe("application release versions", () => {
  it("keeps the active RC string out of stable executable test fixtures", () => {
    const metadata: unknown = JSON.parse(readFileSync("package.json", "utf8"));
    const version =
      typeof metadata === "object" &&
      metadata !== null &&
      "version" in metadata &&
      typeof metadata.version === "string"
        ? metadata.version
        : undefined;
    if (!version?.includes("-rc.")) return;
    expectAllowedReleaseReferences(activeReleaseReferences(".", version));
  });

  it("builds the Claude plugin with the RC version accepted by the source inventory", async () => {
    const root = mkdtempSync(join(tmpdir(), "release-authoring-plugin-"));
    const version = "7.8.9-rc.4";
    const build = "client/build-authoring-plugin.mjs";
    const generate = "client/build-claude-directory.mjs";
    const references = [claudeManifestPath, "package.json"];
    try {
      runGit(root, "init", "--quiet");
      writeFileSync(join(root, ".gitignore"), "client-dist/\nnode_modules/\n");
      writeFileSync(join(root, "package.json"), JSON.stringify({ version }));
      mkdirSync(join(root, "client"));
      cpSync(build, join(root, build));
      cpSync(generate, join(root, generate));
      cpSync(
        "client/plugin-package-checks.mjs",
        join(root, "client/plugin-package-checks.mjs"),
      );
      cpSync(
        "integrations/latex-renderer",
        join(root, "integrations/latex-renderer"),
        {
          recursive: true,
        },
      );
      cpSync("integrations/listing", join(root, "integrations/listing"), {
        recursive: true,
      });
      const manifestPath = join(root, claudeManifestPath);
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
        version: string;
      };
      writeFileSync(manifestPath, JSON.stringify({ ...manifest, version }));
      expect(activeReleaseReferences(root, version)).toEqual(references);
      runGit(root, "add", ".");
      symlinkSync(
        resolve("node_modules"),
        join(root, "node_modules"),
        "junction",
      );

      for (const script of [generate, build]) {
        const result = spawnSync(process.execPath, [script], {
          cwd: root,
          encoding: "utf8",
          timeout: 10_000,
        });
        expect(result.status, result.error?.message ?? result.stderr).toBe(0);
      }
      const paths = activeReleaseReferences(root, version);
      expect(paths).toEqual([directoryManifestPath, ...references]);
      expectAllowedReleaseReferences(paths);

      const archive = await readZipTextFiles(
        join(
          root,
          "client-dist",
          `latex-renderer-claude-plugin-${version}.zip`,
        ),
      );
      expect(archive.get(".claude-plugin/plugin.json")).toBe(
        readFileSync(manifestPath, "utf8"),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("checks new source files before git add as well as after, without scanning generated outputs", () => {
    const root = mkdtempSync(join(tmpdir(), "release inventory "));
    const version = "7.8.9-rc.4";
    try {
      runGit(root, "init", "--quiet");
      writeFileSync(join(root, ".gitignore"), "**/dist/\n");
      writeFileSync(join(root, "package.json"), JSON.stringify({ version }));
      mkdirSync(join(root, "tests", "dist"), { recursive: true });
      mkdirSync(join(root, "test-results"));
      writeFileSync(join(root, "tests", "new-fixture.test.ts"), version);
      writeFileSync(join(root, "new-root.mjs"), version);
      writeFileSync(join(root, "tests", "dist", "generated.js"), version);
      writeFileSync(join(root, "test-results", "result.json"), version);
      // Tracked files stay in scope even outside the source directories.
      writeFileSync(join(root, "tracked.md"), version);
      runGit(root, "add", ".gitignore", "package.json", "tracked.md");
      const expected = [
        "new-root.mjs",
        "package.json",
        "tests/new-fixture.test.ts",
        "tracked.md",
      ];
      expect(activeReleaseReferences(root, version)).toEqual(expected);
      runGit(root, "add", "tests/new-fixture.test.ts", "new-root.mjs");
      expect(activeReleaseReferences(root, version)).toEqual(expected);
      expect(activeReleaseReferences(root, "7.8.9-rc.99")).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("accepts stable and numbered rc versions with strict numeric components", () => {
    expect(validStableVersion("7.8.9")).toBe("7.8.9");
    expect(validReleaseVersion("7.8.9-rc.1")).toBe("7.8.9-rc.1");
    expect(isReleaseCandidate("7.8.9-rc.1")).toBe(true);
    for (const invalid of [
      "v7.8.9",
      "01.3.3",
      "1.03.3",
      "1.3.03",
      "7.8.9-rc.0",
      "7.8.9-beta.1",
      "7.8.9-rc.01",
    ]) {
      expect(() => validReleaseVersion(invalid)).toThrow();
    }
  });

  it("orders candidates before their stable release and by rc number", () => {
    expect(compareReleaseVersions("7.8.9-rc.1", "7.8.9-rc.2")).toBeLessThan(0);
    expect(compareReleaseVersions("7.8.9-rc.2", "7.8.9")).toBeLessThan(0);
    expect(compareReleaseVersions("7.8.9", "7.8.9-rc.2")).toBeGreaterThan(0);
    expect(compareReleaseVersions("7.9.0-rc.1", "7.8.9")).toBeGreaterThan(0);
  });

  it("requires stable metadata to identify a same-core validated RC", () => {
    expect(() =>
      assertValidatedCandidateTag("v7.8.9-rc.2", "7.8.9"),
    ).not.toThrow();
    expect(() => assertValidatedCandidateTag(null, "7.8.9-rc.2")).not.toThrow();
    expect(() => assertValidatedCandidateTag(null, "1.3.2")).not.toThrow();
    expect(() => assertValidatedCandidateTag(null, "7.8.9")).toThrow(
      "missing its validated candidate tag",
    );
    expect(() => assertValidatedCandidateTag("v7.8.10-rc.1", "7.8.9")).toThrow(
      "invalid validated candidate tag",
    );
    expect(() =>
      assertValidatedCandidateTag("v7.8.9-rc.1", "7.8.9-rc.2"),
    ).toThrow("must not claim another candidate");
  });

  it("allows only exact version replacement outside documentation", () => {
    expect(() =>
      verifyPromotionContent({
        path: "package.json",
        candidateContent: '{"version":"7.8.9-rc.1"}\n',
        stableContent: '{"version":"7.8.9"}\n',
        candidateVersion: "7.8.9-rc.1",
        stableVersion: "7.8.9",
      }),
    ).not.toThrow();
    expect(() =>
      verifyPromotionContent({
        path: "deploy/scripts/update-manager.mjs",
        candidateContent: "const safe = true;\n",
        stableContent: "const safe = false;\n",
        candidateVersion: "7.8.9-rc.1",
        stableVersion: "7.8.9",
      }),
    ).toThrow("more than the exact version string");
    expect(() =>
      verifyPromotionContent({
        path: "docs/public/self-hosting.md",
        candidateContent: "candidate docs\n",
        stableContent: "stable docs\n",
        candidateVersion: "7.8.9-rc.1",
        stableVersion: "7.8.9",
      }),
    ).toThrow("more than the exact version string");
    expect(() =>
      verifyPromotionContent({
        path: "docs/public/self-hosting.md",
        candidateContent: "Release 7.8.9-rc.1\n",
        stableContent: "Release 7.8.9\n",
        candidateVersion: "7.8.9-rc.1",
        stableVersion: "7.8.9",
      }),
    ).not.toThrow();
  });

  it.each(["docs/public/self-hosting.md", "docs/self-hosting-release.json"])(
    "allows only the declared Stable pointer replacement in %s",
    (path) => {
      const fields = {
        path,
        candidateVersion: "7.8.9-rc.1",
        stableVersion: "7.8.9",
        documentedStableVersion: "7.8.8",
      };
      expect(() =>
        verifyPromotionContent({
          ...fields,
          candidateContent: "target 7.8.8",
          stableContent: "target 7.8.9",
        }),
      ).not.toThrow();
      expect(() =>
        verifyPromotionContent({
          ...fields,
          candidateContent: "target 7.8.8",
          stableContent: "unrelated changed policy 7.8.9",
        }),
      ).toThrow();
    },
  );

  it("promotes Stable pins, preserves archive guidance in all 18 guides and rejects functional drift", () => {
    const verifier = fileURLToPath(
      new URL(
        "../deploy/scripts/verify-release-candidate-promotion.mjs",
        import.meta.url,
      ),
    );
    const guides = displayLocales.map((locale) =>
      locale === "ja"
        ? "docs/public/self-hosting.md"
        : `docs/public/${locale}/self-hosting.md`,
    );
    expect(guides).toHaveLength(18);
    const metadataPath = "docs/self-hosting-release.json";
    const pins = [metadataPath, ...guides];
    const { version: previous } = JSON.parse(
      readFileSync(metadataPath, "utf8"),
    ) as { version: string };
    const { major, minor, patch } = parseReleaseVersion(previous);
    const stable = `${major}.${minor}.${patch + 1}`;
    const candidate = `${stable}-rc.1`;
    for (const functionalDrift of [false, true]) {
      const root = mkdtempSync(join(tmpdir(), "latex-promotion-test-"));
      try {
        runGit(root, "init", "--quiet");
        runGit(root, "config", "user.name", "Release Test");
        runGit(root, "config", "user.email", "release-test@example.invalid");
        writeFileSync(
          join(root, "package.json"),
          `{"version":"${candidate}"}\n`,
        );
        writeFileSync(join(root, "server.mjs"), "export const safe = true;\n");
        writeFileSync(join(root, "README.md"), "candidate documentation\n");
        for (const path of pins) {
          mkdirSync(dirname(join(root, path)), { recursive: true });
          cpSync(path, join(root, path));
        }
        runGit(root, "add", ".");
        runGit(root, "commit", "--quiet", "-m", "candidate");
        runGit(root, "tag", `v${candidate}`);

        writeFileSync(join(root, "package.json"), `{"version":"${stable}"}\n`);
        writeFileSync(join(root, "README.md"), "stable documentation\n");
        for (const path of pins) {
          const file = join(root, path);
          const guide = readFileSync(file, "utf8");
          expect(guide).toContain(previous);
          const promoted = guide
            .replaceAll(serverArchive(previous), serverArchive(stable))
            .replaceAll(
              serverArchive(previous).replace(previous, "$version"),
              serverArchive(stable).replace(stable, "$version"),
            )
            .replaceAll(previous, stable);
          if (guides.includes(path)) {
            const guidance = guide
              .split("\n")
              .find((line) => line.includes("`asset=`"));
            expect(guidance, path).toMatch(
              /v1\.8.*`latex-renderer-server-\$version-managed\.tar\.gz`.*`-managed`/,
            );
            expect(promoted.split("\n"), path).toContain(guidance);
            expect(promoted).toContain(`version=${stable}`);
            expect(promoted).toContain(
              `asset="${serverArchive(stable).replace(stable, "$version")}"`,
            );
          }
          writeFileSync(file, promoted);
        }
        if (functionalDrift)
          writeFileSync(
            join(root, "server.mjs"),
            "export const safe = false;\n",
          );
        runGit(root, "add", ".");
        runGit(root, "commit", "--quiet", "-m", "stable");
        runGit(root, "tag", `v${stable}`);

        const result = spawnSync(
          process.execPath,
          [verifier, `v${candidate}`, `v${stable}`],
          { cwd: root, encoding: "utf8" },
        );
        if (functionalDrift) {
          expect(result.status).toBe(1);
          expect(result.stderr).toContain(
            "changes more than the exact version string: server.mjs",
          );
        } else {
          expect(result.status, result.stderr).toBe(0);
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });
});

function expectAllowedReleaseReferences(paths: string[]): void {
  expect(paths).toContain("package.json");
  expect(paths).toContain(claudeManifestPath);
  expect(paths).toContain(directoryManifestPath);
  for (const path of paths) {
    const allowed =
      path === "CHANGELOG.md" ||
      path === "client/mcpb/manifest.json" ||
      path === "docs/public/self-hosting.md" ||
      path === claudeManifestPath ||
      path === directoryManifestPath ||
      path === "openapi/admin.openapi.yaml" ||
      path === "package.json" ||
      path === "packages/shared/src/version.ts" ||
      path === "tests/markdown-docs.test.ts" ||
      /^(?:apps|packages)\/[^/]+\/package\.json$/.test(path);
    expect(allowed, `unexpected active RC string in ${path}`).toBe(true);
  }
}

function activeReleaseReferences(root: string, version: string): string[] {
  const paths = new Set<string>();
  // Retain the whole tracked-tree check. Also inspect untracked source and
  // root files before staging; unrelated local result directories are not
  // source, and Git's standard ignores exclude generated dist/dependencies.
  for (const untracked of [false, true]) {
    const pathspecs = untracked
      ? [
          "apps",
          "packages",
          "tests",
          "deploy",
          "client",
          "integrations",
          ".github",
          ":(top,glob)*",
        ]
      : ["."];
    const result = spawnSync(
      "git",
      [
        "grep",
        "-l",
        "-z",
        "--fixed-strings",
        ...(untracked ? ["--untracked", "--exclude-standard"] : []),
        "-e",
        version,
        "--",
        ...pathspecs,
      ],
      { cwd: root, encoding: "utf8" },
    );
    if (result.status !== 0 && result.status !== 1)
      throw new Error(result.stderr || "Release source inventory failed");
    for (const path of result.stdout.split("\0").filter(Boolean))
      paths.add(path);
  }
  return [...paths].sort();
}

function runGit(root: string, ...args: string[]): void {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0)
    throw new Error(result.stderr || `git ${args.join(" ")} failed`);
}
