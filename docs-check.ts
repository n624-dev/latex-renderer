import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { displayLocales } from "./packages/shared/src/locale.js";
import {
  assertPublicDocsValid,
  outdatedTranslations,
  type DocsValidationInput,
} from "./apps/admin-web/src/docs-validation.js";
import {
  getPublicDocs,
  publicDocs,
} from "./apps/admin-web/src/markdown-docs.js";
import { validateSiteCatalogs } from "./apps/admin-web/src/site-messages.js";
import { validateAppCatalogs } from "./apps/admin-web/src/app-messages.js";
import { validateAdminCatalogs } from "./apps/admin-web/src/admin-messages.js";
import { validateUploadCatalogs } from "./apps/admin-web/src/upload-catalog.js";
import {
  parseReleaseVersion,
  validStableVersion,
  compareReleaseVersions,
} from "./deploy/scripts/release-version.mjs";
import { serverArchive } from "./deploy/scripts/release-build-policy.mjs";
import { selfHostingGuides } from "./deploy/scripts/verify-release-candidate-promotion.mjs";

const repositoryRoot = dirname(fileURLToPath(import.meta.url));
const japaneseSelfHostingGuide = "docs/public/self-hosting.md";
const releaseTagUrl =
  "https://github.com/n624-dev/latex-renderer/releases/tag/v";
const releaseApiUrlPrefix =
  "https://api.github.com/repos/$repository/releases/tags/";
export const selfHostingVersionPaths = [
  "README.md",
  "SETUP.md",
  ...selfHostingGuides,
];

export function repositoryDocsValidationInput(): DocsValidationInput {
  return {
    docs: publicDocs,
    localizedDocs: displayLocales.map((locale) => ({
      root: `/${locale}/docs/`,
      docs: getPublicDocs(locale),
    })),
    publicPaths: [
      "/",
      "/downloads/",
      "/status/",
      "/app/",
      "/app/environment/",
      "/app/fonts/",
      "/app/history/",
      "/app/projects/",
      "/app/storage/",
      "/admin/system/",
      "/admin/fonts/",
      "/admin/notifications/",
      "/admin/settings/",
      "/admin/backups/",
      "/openapi/gateway.openapi.yaml",
      "/openapi/renderer.openapi.yaml",
    ],
    openApis: [
      openApi("Gateway OpenAPI", "gateway.openapi.yaml"),
      openApi("Renderer OpenAPI", "renderer.openapi.yaml"),
    ],
    resolveCliHelp: cliHelp,
  };
}

export function checkRepositoryDocs(): void {
  const catalogProblems = [
    ...validateSiteCatalogs(),
    ...validateAppCatalogs(),
    ...validateAdminCatalogs(),
    ...validateUploadCatalogs(),
  ];
  if (catalogProblems.length) throw new Error(catalogProblems.join("\n"));
  assertPublicDocsValid(repositoryDocsValidationInput());
  const root = JSON.parse(
    readFileSync(join(repositoryRoot, "package.json"), "utf8"),
  ) as { version: string };
  const stable = JSON.parse(
    readFileSync(
      join(repositoryRoot, "docs/self-hosting-release.json"),
      "utf8",
    ),
  ) as { version: string };
  validateSelfHostingVersion(
    stable.version,
    root.version,
    Object.fromEntries(
      selfHostingVersionPaths.map((path) => [
        path,
        readFileSync(join(repositoryRoot, path), "utf8"),
      ]),
    ),
  );
}

/** RC builds continue to recommend a verified Stable, never the unpublished RC.
 * A Stable promotion must update the pointer and all pinned entry points. */
export function validateSelfHostingVersion(
  stable: string,
  current: string,
  documents: Record<string, string>,
): void {
  validStableVersion(stable);
  const release = parseReleaseVersion(current);
  if (
    (!release.prerelease && current !== stable) ||
    (release.prerelease && compareReleaseVersions(stable, current) >= 0)
  )
    throw new Error(
      "Self-hosting guide must track the verified Stable release",
    );
  for (const path of selfHostingVersionPaths) {
    const text = documents[path] ?? "";
    const tags = [
      ...text.matchAll(
        /https:\/\/github\.com\/n624-dev\/latex-renderer\/releases\/tag\/[^\s)<>"'`]+/g,
      ),
    ].map((match) => match[0]);
    const archives = [
      ...text.matchAll(
        /latex-renderer-server-([0-9]+\.[0-9]+\.[0-9]+(?:-rc\.[0-9]+)?)(?:-managed)?\.tar\.gz/g,
      ),
    ].map((match) => match[0]);
    const guideBody = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
    const guideVersions = [
      ...guideBody.matchAll(/\bv(\d+\.\d+\.\d+(?:-[\w-]+(?:\.[\w-]+)*)?)/g),
    ].map((match) => match[1]);
    if (
      tags.length === 0 ||
      tags.some((tag) => tag !== `${releaseTagUrl}${stable}`) ||
      archives.some((archive) => archive !== serverArchive(stable)) ||
      guideVersions.some((version) => version !== stable) ||
      (path !== "README.md" && archives.length === 0) ||
      (selfHostingGuides.includes(path) &&
        !pinsDownloadBlock(guideBody, stable))
    )
      throw new Error(`Inconsistent pinned self-hosting release: ${path}`);
  }
  const guide = documents[japaneseSelfHostingGuide] ?? "";
  if (
    !guide.includes(`## v${stable}をダウンロードして検証`) ||
    guide.includes("上記Stable bundleにはまだ含まれません")
  )
    throw new Error(
      "Self-hosting download or authentication availability is stale",
    );
}

function pinsDownloadBlock(guide: string, stable: string): boolean {
  const bashBlocks = guide.matchAll(/^> ```bash\r?\n([\s\S]*?)^> ```\r?$/gm);
  const downloads = [...bashBlocks].filter(([block]) =>
    block.includes(releaseApiUrlPrefix),
  );
  const block = downloads[0]?.[1];
  if (downloads.length !== 1 || block === undefined) return false;
  const shell = block.replace(/^> ?/gm, "").replaceAll("\r\n", "\n");
  return shell === selfHostingDownloadBlock(stable);
}

// Every localized guide uses the same download and verification commands.
function selfHostingDownloadBlock(stable: string): string {
  return `version=${stable}
repository=n624-dev/latex-renderer
asset="${serverArchive(stable).replace(stable, "$version")}"
unset bundle_root
work_dir=$(mktemp -d) &&
bash -euo pipefail -s -- "$version" "$repository" "$asset" "$work_dir" <<'BASH' && bundle_root="$work_dir/latex-renderer-server-$version"
version=$1
repository=$2
asset=$3
work_dir=$4
release_json="$work_dir/release.json"

curl --proto '=https' --tlsv1.2 --fail --silent --show-error \\
  "${releaseApiUrlPrefix}v$version" \\
  --output "$release_json"
jq -e --arg version "$version" --arg asset "$asset" '
  .immutable == true and
  .tag_name == ("v" + $version) and
  any(.assets[]; .name == $asset and (.digest | test("^sha256:[a-f0-9]{64}$")))
' "$release_json"

asset_url=$(jq -r --arg asset "$asset" '.assets[] | select(.name == $asset) | .browser_download_url' "$release_json")
asset_digest=$(jq -r --arg asset "$asset" '.assets[] | select(.name == $asset) | .digest' "$release_json")
curl --proto '=https' --tlsv1.2 --fail --location --silent --show-error \\
  "$asset_url" --output "$work_dir/$asset"
printf '%s  %s\\n' "\${asset_digest#sha256:}" "$work_dir/$asset" | sha256sum --check -
attestation_response="$work_dir/attestations.json"
attestation_bundle="$work_dir/attestations.jsonl"
curl --proto '=https' --tlsv1.2 --fail --silent --show-error \\
  "https://api.github.com/repos/$repository/attestations/$asset_digest" \\
  --output "$attestation_response"
jq -ce '.attestations | length > 0' "$attestation_response" >/dev/null
jq -c '.attestations[].bundle' "$attestation_response" > "$attestation_bundle"
gh attestation verify "$work_dir/$asset" \\
  --bundle "$attestation_bundle" \\
  --repo "$repository" \\
  --signer-workflow "$repository/.github/workflows/server-release.yml" \\
  --source-ref "refs/tags/v$version" \\
  --deny-self-hosted-runners

tar -xzf "$work_dir/$asset" -C "$work_dir"
BASH
`;
}

function openApi(name: string, filename: string) {
  return {
    name,
    publicPath: `/openapi/${filename}`,
    source: readFileSync(join(repositoryRoot, "openapi", filename), "utf8"),
  };
}

function cliHelp(commandPath: string): string | undefined {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      join(repositoryRoot, "apps/cli/src/index.ts"),
      ...(commandPath === "" ? [] : commandPath.split(" ")),
      "--help",
    ],
    {
      cwd: repositoryRoot,
      encoding: "utf8",
      env: { ...process.env, N624_LATEX_COMMAND: "1" },
    },
  );
  return result.status === 0 ? result.stdout : undefined;
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  checkRepositoryDocs();
  for (const path of outdatedTranslations(repositoryDocsValidationInput()))
    process.stdout.write(
      `Warning: ${path} is behind the Japanese page. Readers see a notice until it is updated.\n`,
    );
  process.stdout.write(
    `Public documentation validation passed (${publicDocs.length} guides in ${displayLocales.length} languages).\n`,
  );
}
