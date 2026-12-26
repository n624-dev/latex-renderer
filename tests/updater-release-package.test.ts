import { managedCandidate } from "./fixtures/managed-version.js";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { type UpdaterEnvelope } from "../deploy/scripts/updater-slots.mjs";
import { RENDERER_RUNTIME_FILES } from "../deploy/scripts/runtime-image-identity.mjs";
import { parseReleaseVersion } from "../deploy/scripts/release-version.mjs";

const { version: packageVersion } = JSON.parse(
  await readFile("package.json", "utf8"),
) as { version: string };
const policy = JSON.parse(
  await readFile("deploy/release-policy.json", "utf8"),
) as {
  buildReceiptTransitionVersion: string;
  minimumSourceVersion: string;
};
const { candidate } = parseReleaseVersion(packageVersion);
const { major, minor, patch } = parseReleaseVersion(
  policy.buildReceiptTransitionVersion,
);
const suffix = `-rc.${candidate ?? 1}`;
const transition = `${policy.buildReceiptTransitionVersion}${suffix}`;
const following = `${major}.${minor}.${patch + 1}${suffix}`;

it.each([
  policy.buildReceiptTransitionVersion,
  transition,
  following,
  managedCandidate,
])(
  "builds a deterministic release fixture with the expected manifest and Updater payload (%s)",
  async (version) => {
    const root = await mkdtemp(join(tmpdir(), "updater-release-fixture-"));
    const source = join(root, "source"),
      tag = `v${version}`;
    const stable = version === policy.buildReceiptTransitionVersion;
    const validatedCandidateArgs = stable ? [`${tag}-rc.1`] : [];
    try {
      for (const dir of [
        "deploy/scripts",
        "deploy/systemd",
        "renderer",
        "client-dist",
      ])
        await mkdir(join(source, dir), { recursive: true });
      const currentFiles = JSON.parse(
        await readFile("deploy/updater-files.json", "utf8"),
      ) as string[];
      const files = new Set([
        ...currentFiles,
        "deploy/scripts/updater-slots.mjs",
        "deploy/scripts/build-server-release-assets.sh",
        "deploy/package-updater.mjs",
        "deploy/updater-files.json",
        "deploy/release-policy.json",
      ]);
      for (const path of files) await copyFile(path, join(source, path));
      await writeFile(
        join(source, "package.json"),
        JSON.stringify({
          version,
          packageManager: "pnpm@11.24.0",
          type: "module",
        }),
      );
      for (const path of RENDERER_RUNTIME_FILES)
        await writeFile(join(source, "renderer", path), `fixture: ${path}`);
      await writeFile(
        join(source, "deploy/systemd/latex-renderer-web.service"),
        "fixture service",
      );
      await symlink(
        "latex-renderer-web.service",
        join(source, "deploy/systemd/latex-renderer-admin-web.service"),
      );
      for (const name of [
        `latex-renderer-client-${version}.zip`,
        `latex-renderer-local-${version}.mcpb`,
      ])
        await writeFile(
          join(source, "client-dist", name),
          "fixture, not an executable client",
        );
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: source, stdio: "pipe" });
      git("init", "--quiet");
      git("add", ".");
      git(
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.com",
        "commit",
        "--quiet",
        "-m",
        "fixture",
      );
      git("tag", tag);
      for (const name of ["one", "two"])
        execFileSync(
          "sh",
          [
            join(source, "deploy/scripts/build-server-release-assets.sh"),
            tag,
            join(root, name),
            ...validatedCandidateArgs,
          ],
          { stdio: "pipe" },
        );
      const name = `latex-renderer-server-${version}${version === managedCandidate ? "-managed" : ""}.tar.gz`,
        first = join(root, "one", name);
      expect(await readFile(first)).toEqual(
        await readFile(join(root, "two", name)),
      );
      const content = (path: string) =>
        execFileSync("tar", [
          "-xOzf",
          first,
          `latex-renderer-server-${version}/${path}`,
        ]);
      const envelope = JSON.parse(
        content(".latex-renderer-updater.json").toString(),
      ) as UpdaterEnvelope;
      const manifest = JSON.parse(
        content(".latex-renderer-release.json").toString(),
      ) as Record<string, unknown>;
      const bundledPolicy = JSON.parse(
        content("deploy/release-policy.json").toString(),
      ) as typeof policy;
      expect(bundledPolicy).toEqual(policy);
      expect(bundledPolicy).not.toHaveProperty("minimumApplicationVersion");
      expect(bundledPolicy.buildReceiptTransitionVersion).toBe("1.7.3");
      expect(manifest.buildReceiptTransitionVersion).toBe(
        bundledPolicy.buildReceiptTransitionVersion,
      );
      if (stable || version === transition) {
        expect(manifest.minimumSourceVersion).toBe(policy.minimumSourceVersion);
        expect(manifest).not.toHaveProperty("minimumApplicationVersion");
      } else {
        expect(manifest.minimumApplicationVersion).toBe(
          policy.minimumSourceVersion,
        );
        expect(manifest).not.toHaveProperty("minimumSourceVersion");
      }
      expect(envelope).toMatchObject({
        schemaVersion: 1,
        version,
        commit: git("rev-parse", "HEAD").toString().trim(),
      });
      const python = [
        "deploy/scripts/privileged-runtime.py",
        "deploy/scripts/install-github-cli.py",
      ];
      expect(currentFiles).toEqual(expect.arrayContaining(python));
      expect(currentFiles).toContain("deploy/scripts/updater-slot-entry.mjs");
      expect(Object.keys(envelope.files)).toHaveLength(64);
      for (const path of python)
        expect(content(path)).toEqual(await readFile(path));
      expect(Object.keys(envelope.files)).toEqual([
        ...currentFiles.filter((path) => !python.includes(path)),
        "deploy/scripts/host-tools.mjs",
      ]);
      expect(
        JSON.parse(content("deploy/updater-files.json").toString()),
      ).toEqual(Object.keys(envelope.files));
      for (const [path, file] of Object.entries(envelope.files)) {
        const bytes = content(path);
        expect(bytes.length).toBe(file.bytes);
        expect(createHash("sha256").update(bytes).digest("hex")).toBe(
          file.sha256,
        );
      }
      // The application source bundle can hide missing Updater dependencies.
      // Load the helper and run the cleanup CLI with only the envelope files.
      const slot = join(root, "sealed-updater");
      for (const path of Object.keys(envelope.files)) {
        await mkdir(dirname(join(slot, path)), { recursive: true });
        await writeFile(join(slot, path), content(path));
      }
      expect(
        execFileSync(
          process.execPath,
          [
            "--input-type=module",
            "--eval",
            `
          process.getuid = () => 0;
          const helper = await import("./deploy/scripts/update-manager-helper.mjs");
          process.stdout.write(typeof helper.deploySealedAssembly);
        `,
          ],
          { cwd: slot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
        ),
      ).toBe("function");
      const databasePath = join(root, "retained-preview.sqlite3"),
        runtimeImage = `sha256:${"b".repeat(64)}`,
        database = new DatabaseSync(databasePath);
      try {
        database.exec(`
        CREATE TABLE job_preview_documents(job_id TEXT, runtime_image TEXT,
          pdf_artifact_id TEXT, pdf_sha256 TEXT);
        CREATE TABLE artifacts(id TEXT, job_id TEXT, relative_path TEXT,
          type TEXT, sha256 TEXT);
        CREATE TABLE job_preview_requests(job_id TEXT, status TEXT);
      `);
        database
          .prepare("INSERT INTO job_preview_documents VALUES (?, ?, ?, ?)")
          .run("fixture-job", runtimeImage, "fixture-pdf", "a".repeat(64));
        database
          .prepare("INSERT INTO artifacts VALUES (?, ?, ?, ?, ?)")
          .run(
            "fixture-pdf",
            "fixture-job",
            "result.pdf",
            "pdf",
            "a".repeat(64),
          );
      } finally {
        database.close();
      }
      expect(
        execFileSync(
          process.execPath,
          [
            join(slot, "deploy/scripts/image-cleanup-policy.mjs"),
            "--retained-preview-runtimes",
            databasePath,
          ],
          {
            cwd: slot,
            encoding: "utf8",
            timeout: 10_000,
            env: { ...process.env, NODE_OPTIONS: "--max-old-space-size=64" },
            stdio: ["ignore", "pipe", "pipe"],
          },
        ).trim(),
      ).toBe(runtimeImage);
      // A new branch commit is testable without moving/creating any release tag.
      await writeFile(join(source, "branch-only.txt"), "new branch content");
      git("add", "branch-only.txt");
      git(
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.com",
        "commit",
        "--quiet",
        "-m",
        "branch change",
      );
      expect(() =>
        execFileSync(
          "sh",
          [
            join(source, "deploy/scripts/build-server-release-assets.sh"),
            tag,
            join(root, "must-refuse"),
            ...validatedCandidateArgs,
          ],
          { stdio: "pipe" },
        ),
      ).toThrow();
      if (stable) return;
      execFileSync(
        "sh",
        [
          join(source, "deploy/scripts/build-server-release-assets.sh"),
          tag,
          join(root, "validation"),
          "",
          "--validation-only",
        ],
        { stdio: "pipe" },
      );
      const validationManifest: unknown = JSON.parse(
        execFileSync(
          "tar",
          [
            "-xOzf",
            join(root, "validation", name),
            `latex-renderer-server-${version}/.latex-renderer-release.json`,
          ],
          { encoding: "utf8" },
        ),
      );
      expect(
        (validationManifest as { validationOnly: boolean }).validationOnly,
      ).toBe(true);
      expect((validationManifest as { commit: string }).commit).toBe(
        git("rev-parse", "HEAD").toString().trim(),
      );
      expect(git("tag", "--points-at", "HEAD").toString().trim()).toBe("");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);
