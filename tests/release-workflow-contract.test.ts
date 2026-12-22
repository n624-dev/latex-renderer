import { managedCandidate, managedStable } from "./fixtures/managed-version.js";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { draftAssetNames } from "../deploy/scripts/verify-release-draft.mjs";
import { expect, it } from "vitest";

it("verifies the predecessor tag locally after ARM64 checkout", async () => {
  const workflow = await readFile(".github/workflows/ci.yml", "utf8");
  const arm = workflow.split("  native-arm64:\n")[1]?.split("\n  validate:")[0];
  expect(arm).toContain("fetch-tags: true");
  expect(arm).toContain('git cat-file -e "refs/tags/v1.7.2^{commit}"');
  expect(arm).not.toMatch(/git fetch/);
});

it("fetches release tags before the daily image workflow runs the source checks", async () => {
  const workflow = await readFile(
    ".github/workflows/renderer-image-daily.yml",
    "utf8",
  );
  const validate = workflow
    .split("  validate-source:\n")[1]
    ?.split("\n  check-publish-access:")[0];
  expect(validate).toContain("pnpm check");
  expect(validate).toContain("fetch-tags: true");
});

it("keeps the manifest prerequisite in existing drafts and verifies the final stable notes", async () => {
  const workflow = await readFile(
    ".github/workflows/server-release.yml",
    "utf8",
  );
  expect(workflow).toContain('grep -Fqx -- "$rollout_note" "$notes"');
  expect(workflow).toContain(
    'gh release edit "$RELEASE_TAG" --repo n624-dev/latex-renderer --notes-file "$notes"',
  );
  expect(workflow).toContain(
    "pnpm verify:release-draft after the final notes edit",
  );
  const runbook = await readFile("DEPLOYMENT.md", "utf8");
  expect(runbook).toMatch(
    /manifest-derived rollout note[\s\S]*After the final notes edit,\s+run `pnpm verify:release-draft vX\.Y\.Z`/,
  );
});

it("requires one correctly named candidate or transition archive", async () => {
  const workflow = await readFile(
    ".github/workflows/server-release.yml",
    "utf8",
  );
  const source = workflow.match(
    /server_asset\(\) \{([\s\S]*?)\n\s+\}/,
  )?.[1];
  if (!source) throw new Error("Missing workflow archive check");
  for (const version of ["1.7.8", managedCandidate]) {
    const expected = draftAssetNames(version)[0];
    if (!expected) throw new Error("Missing archive");
    const check = (...names: string[]) =>
      spawnSync("bash", ["-ec", source, "server_asset", version], {
        input: JSON.stringify({
          assets: names.map((name) => ({
            name,
            digest: "sha256:" + "a".repeat(64),
          })),
        }),
      }).status;
    expect(check(expected, "SHA256SUMS")).toBe(0);
    expect(check(expected, expected)).toBe(65);
    expect(
      check(
        expected,
        expected.replace(
          /(-managed)?\.tar\.gz$/,
          version === "1.7.8" ? "-managed.tar.gz" : ".tar.gz",
        ),
      ),
    ).toBe(65);
  }
});

it.skipIf(spawnSync("jq", ["--version"]).status !== 0)(
  "requires the complete asset list on the uploaded draft",
  async () => {
    const workflow = await readFile(
      ".github/workflows/server-release.yml",
      "utf8",
    );
    const afterUpload = workflow.slice(workflow.indexOf("gh release upload"));
    const filter = afterUpload.match(
      /--json isDraft,assets \|\s+jq -e --argjson expected "[^"]+" '([^']+)'/,
    )?.[1];
    expect(filter).toBeTruthy();
    const names = draftAssetNames(managedStable);
    expect(names).toHaveLength(9);
    const [archive] = names;
    if (!archive) throw new Error("Missing archive");
    const check = (isDraft: boolean, assets: string[]) =>
      spawnSync(
        "jq",
        ["-e", "--argjson", "expected", JSON.stringify(names), filter ?? ""],
        {
          input: JSON.stringify({
            isDraft,
            assets: assets.map((name) => ({ name })),
          }),
        },
      ).status;
    expect(check(true, [...names].reverse())).toBe(0);
    expect(check(false, names)).toBe(1);
    expect(check(true, [archive, "SHA256SUMS"])).toBe(1);
    for (const extra of [
      archive,
      archive.replace("-managed", ""),
      "obsolete-client.zip",
    ])
      expect(check(true, [...names, extra])).toBe(1);
  },
);
