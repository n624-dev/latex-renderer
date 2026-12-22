import { managedCandidate, managedStable } from "./fixtures/managed-version.js";
import { ok } from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { verifyReleaseDraft } from "../deploy/scripts/verify-release-draft.mjs";

const repository = "n624-dev/latex-renderer";
const commit = "a".repeat(40);
const annotatedTag = "b".repeat(40);
const manifest = "SHA256SUMS";

function fixture(tag = `v${managedCandidate}`) {
  const version = tag.slice(1);
  const assets = [
    `latex-renderer-server-${version}${["v1.7.4", "v1.7.8"].includes(tag) ? "" : "-managed"}.tar.gz`,
    `latex-renderer-client-${version}.zip`,
    `latex-renderer-local-${version}.mcpb`,
    `latex-renderer-authoring-plugin-${version}.zip`,
    `latex-renderer-chatgpt-plugin-${version}.zip`,
    `latex-renderer-claude-plugin-${version}.zip`,
    `n624-latex-${version}-windows-x64.zip`,
    `n624-latex-${version}-windows-arm64.zip`,
  ] as const;
  const contents = new Map<string, string>(
    assets.map((name) => [name, `test bytes for ${name}`]),
  );
  contents.set(
    manifest,
    assets
      .map(
        (name) =>
          `${createHash("sha256")
            .update(contents.get(name) ?? "")
            .digest("hex")}  ${name}\n`,
      )
      .join(""),
  );
  const prerequisite = `Apply v1.7.3 first and wait for its Updater to activate before applying ${tag}.`;
  const draft = {
    body: `${prerequisite}\n\nRelease changelog`,
    id: "release-id",
    tagName: tag,
    isDraft: true,
    assets: [...contents.keys()].map((name, index) => ({
      name,
      id: `asset-${index}`,
    })),
  };
  const settings = {
    immutable: true,
    denied: false,
    attestationFailure: "",
    replaceAfterDownload: false,
    editNotesAfterDownload: false,
  };
  const gh = vi.fn((args: string[], work: string): string => {
    const [command, action] = args;
    if (command === "release" && action === "view")
      return JSON.stringify({
        ...draft,
        assets: draft.assets.map((asset) => ({
          size: Buffer.byteLength(contents.get(asset.name) ?? ""),
          ...asset,
        })),
      });
    if (command === "release" && action === "download") {
      const dir = args.at(-1);
      if (dir !== join(work, "downloads"))
        throw new Error("Missing download directory");
      for (const [name, bytes] of contents)
        writeFileSync(join(dir, name), bytes);
      if (settings.editNotesAfterDownload) draft.body = "Final changelog";
      if (settings.replaceAfterDownload) {
        const first = draft.assets[0];
        ok(first);
        first.id = "replacement";
      }
      return "";
    }
    if (command === "api") {
      switch (args.at(-1)) {
        case `repos/${repository}/git/ref/tags/${tag}`:
          return JSON.stringify({ object: { type: "tag", sha: annotatedTag } });
        case `repos/${repository}/git/tags/${annotatedTag}`:
          return JSON.stringify({ object: { type: "commit", sha: commit } });
        case `repos/${repository}/immutable-releases`:
          if (settings.denied) throw new Error("HTTP 404");
          return JSON.stringify({ enabled: settings.immutable });
      }
    }
    if (command === "attestation" && action === "verify") {
      const artifact = args[2];
      ok(artifact);
      if (basename(artifact) === settings.attestationFailure)
        throw new Error("No matching provenance");
      return "";
    }
    throw new Error(`Unexpected gh call ${args.join(" ")}`);
  });
  const report = vi.fn<(line: string) => void>();
  return {
    assets,
    contents,
    draft,
    prerequisite,
    settings,
    gh,
    report,
    verify: () => verifyReleaseDraft(tag, {
      gh,
      report,
      readManifest: () => ({
        version, tag, commit,
        minimumApplicationVersion: "1.1.0",
        buildReceiptTransitionVersion: "1.7.3",
      }),
    }),
  };
}

describe("draft release verification", () => {
  it.each(["v1.7.8", `v${managedCandidate}`, `v${managedStable}-rc.2`, `v${managedStable}`])(
    "verifies all workflow assets for %s and cleans up",
    async (tag) => {
      const f = fixture(tag);
      await expect(f.verify()).resolves.toBe(true);
      const work = f.gh.mock.calls[0]?.[1];
      ok(work);
      expect(f.gh.mock.calls.map(([args]) => args.slice(0, 2))).toEqual([
        ["release", "view"],
        ["release", "download"],
        ["api", "--hostname"],
        ["api", "--hostname"],
        ...f.assets.map(() => ["attestation", "verify"]),
        ["release", "view"],
        ["api", "--hostname"],
      ]);
      expect(f.gh).toHaveBeenCalledWith(
        [
          "release",
          "download",
          tag,
          "--repo",
          `github.com/${repository}`,
          "--dir",
          join(work, "downloads"),
        ],
        work,
      );
      expect(f.gh).toHaveBeenLastCalledWith(
        [
          "api",
          "--hostname",
          "github.com",
          `repos/${repository}/immutable-releases`,
        ],
        work,
      );
      for (const name of f.assets) {
        expect(f.report).toHaveBeenCalledWith(`PASS SHA-256 ${name}`);
        expect(f.gh).toHaveBeenCalledWith(
          [
            "attestation",
            "verify",
            join(work, "downloads", name),
            "--repo",
            repository,
            "--signer-workflow",
            `${repository}/.github/workflows/server-release.yml`,
            "--source-ref",
            `refs/tags/${tag}`,
            "--source-digest",
            commit,
            "--predicate-type",
            "https://slsa.dev/provenance/v1",
            "--deny-self-hosted-runners",
            "--hostname",
            "github.com",
          ],
          work,
        );
      }
      expect(f.report).toHaveBeenLastCalledWith(
        `PASS Release draft verification for ${tag}`,
      );
      expect(existsSync(work)).toBe(false);
    },
  );

  it("requires the managed archive as the sole server asset on the first guarded draft", async () => {
    const f = fixture(`v${managedStable}`);
    const name = `latex-renderer-server-${managedStable}.tar.gz`;
    f.draft.assets.push({ name, id: "historical" });
    await expect(f.verify()).resolves.toBe(false);
    expect(f.report).toHaveBeenCalledWith(`FAIL Draft and asset list: unexpected "${name}"`);
    f.draft.assets.shift();
    await expect(f.verify()).resolves.toBe(false);
    expect(f.report).toHaveBeenCalledWith(
      expect.stringContaining(`missing latex-renderer-server-${managedStable}-managed.tar.gz`),
    );
    expect(f.gh.mock.calls.some(([args]) => args[1] === "download")).toBe(false);
  });

  it("rejects stable notes when the final edit removes the verified prerequisite", async () => {
    const f = fixture("v1.7.4");
    f.settings.editNotesAfterDownload = true;
    await expect(f.verify()).resolves.toBe(false);
    expect(f.report).toHaveBeenCalledWith(
      `FAIL Stable rollout notes: Missing prerequisite in draft notes: ${f.prerequisite}`,
    );
    f.settings.editNotesAfterDownload = false;
    f.draft.body = `Final changelog\n\n${f.prerequisite}`;
    await expect(f.verify()).resolves.toBe(true);
  });

  it("reports missing, unexpected and duplicate assets before downloading", async () => {
    const f = fixture();
    f.draft.assets.shift();
    const duplicate = f.draft.assets[0];
    ok(duplicate);
    f.draft.assets.push(duplicate, { name: "extra.zip", id: "extra" });
    await expect(f.verify()).resolves.toBe(false);
    expect(f.report).toHaveBeenCalledWith(
      `FAIL Draft and asset list: missing ${f.assets[0]}, duplicate "${f.assets[1]}", unexpected "extra.zip"`,
    );
    expect(f.gh).toHaveBeenCalledTimes(2);
  });

  it("fails if an asset is replaced during verification", async () => {
    const f = fixture();
    f.settings.replaceAfterDownload = true;
    await expect(f.verify()).resolves.toBe(false);
    expect(f.report).toHaveBeenCalledWith(
      expect.stringContaining("The draft or its assets changed"),
    );
  });

  it("requires a draft and checks the downloaded file set independently", async () => {
    const published = fixture();
    published.draft.isDraft = false;
    await expect(published.verify()).resolves.toBe(false);
    expect(published.report).toHaveBeenCalledWith(
      expect.stringContaining("Expected a draft"),
    );

    const changed = fixture();
    changed.contents.delete(manifest);
    await expect(changed.verify()).resolves.toBe(false);
    expect(changed.report).toHaveBeenCalledWith(
      "FAIL Download draft assets: missing SHA256SUMS",
    );
  });

  it.each(["missing", "duplicate", "extra", "malformed"])(
    "rejects a %s manifest entry",
    async (problem) => {
      const f = fixture();
      const checksums = f.contents.get(manifest);
      ok(checksums);
      const lines = checksums.trimEnd().split("\n");
      const first = lines[0];
      ok(first);
      if (problem === "missing") lines.pop();
      if (problem === "duplicate") lines.push(first);
      if (problem === "extra") lines.push(`${"a".repeat(64)}  ../extra.zip`);
      if (problem === "malformed") lines.push("garbage");
      f.contents.set(manifest, lines.join("\n") + "\n");
      await expect(f.verify()).resolves.toBe(false);
      expect(f.report).toHaveBeenCalledWith(
        expect.stringMatching(/^FAIL SHA256SUMS:/),
      );
      const work = f.gh.mock.calls[0]?.[1];
      ok(work);
      expect(existsSync(work)).toBe(false);
    },
  );

  it("refuses an oversized draft asset before downloading", async () => {
    const f = fixture();
    const first = f.draft.assets[0];
    ok(first);
    Object.assign(first, { size: 600 * 1024 * 1024 });
    await expect(f.verify()).resolves.toBe(false);
    expect(f.report).toHaveBeenCalledWith(
      `FAIL Check draft asset sizes: Unexpected size for ${first.name}`,
    );
    expect(f.gh.mock.calls.some(([args]) => args[1] === "download")).toBe(false);
  });

  it("reports checksum and provenance failures without skipping the other assets", async () => {
    const f = fixture();
    f.contents.set(f.assets[0], "changed bytes");
    f.settings.attestationFailure = f.assets[1];
    await expect(f.verify()).resolves.toBe(false);
    expect(f.report).toHaveBeenCalledWith(
      `FAIL SHA-256 ${f.assets[0]}: checksum mismatch`,
    );
    expect(f.report).toHaveBeenCalledWith(
      `FAIL Attestation ${f.assets[1]}: No matching provenance`,
    );
    expect(f.report).toHaveBeenCalledWith(`PASS Attestation ${f.assets[7]}`);
  });

  it.each([false, true])(
    "fails closed when immutable releases cannot be confirmed (API error %s)",
    async (denied) => {
      const f = fixture();
      f.settings.immutable = false;
      f.settings.denied = denied;
      await expect(f.verify()).resolves.toBe(false);
      expect(f.report).toHaveBeenCalledWith(
        expect.stringMatching(/^FAIL Repository immutable releases enabled:/),
      );
      expect(f.report).toHaveBeenLastCalledWith(
        `FAIL Release draft verification for v${managedCandidate}`,
      );
    },
  );

  it("rejects an invalid tag before calling GitHub", async () => {
    const f = fixture(`v${managedStable}/extra`);
    await expect(f.verify()).rejects.toThrow("Release version");
    expect(f.gh).not.toHaveBeenCalled();
  });
});
