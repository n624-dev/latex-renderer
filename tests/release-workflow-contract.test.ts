import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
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

it.skipIf(spawnSync("jq", ["--version"]).status !== 0)(
  "checks the server archive after uploading to a reused release draft",
  async () => {
    const workflow = await readFile(".github/workflows/server-release.yml", "utf8");
    const afterUpload = workflow.slice(workflow.indexOf("gh release upload"));
    const filter = afterUpload.match(/--json isDraft,assets \|\s+jq -e --arg archive "[^"]+" '([^']+)'/)?.[1];
    expect(filter).toBeTruthy();
    const name = "latex-renderer-server-1.7.9-managed.tar.gz";
    const check = (isDraft: boolean, ...assets: string[]) => spawnSync("jq", [
      "-e", "--arg", "archive", name, filter ?? "",
    ], { input: JSON.stringify({ isDraft, assets: assets.map((name) => ({ name })) }) }).status;
    expect(check(true, name, "SHA256SUMS")).toBe(0);
    expect(check(true, name, name.replace("-managed", ""))).toBe(1);
    expect(check(true, name, name)).toBe(1);
    expect(check(false, name)).toBe(1);
    expect(check(true, "SHA256SUMS")).toBe(1);
  },
);
