#!/bin/sh
set -eu

if [ "$#" -lt 2 ] || [ "$#" -gt 4 ]; then
  echo "usage: build-server-release-assets.sh RELEASE_TAG OUTPUT_DIRECTORY [VALIDATED_CANDIDATE_TAG] [--validation-only]" >&2
  exit 64
fi

release_tag=$1
output_directory=$2
validated_candidate_tag=${3:-}
validation_only=false
case "${4:-}" in
  '') ;;
  --validation-only) validation_only=true ;;
  *) echo "Unknown artifact build mode" >&2; exit 64 ;;
esac
if [ "$validation_only" = true ]; then
  case "$release_tag" in *-rc.*) ;; *) echo "Branch validation requires an RC package version" >&2; exit 64 ;; esac
fi
if ! printf '%s\n' "$release_tag" | grep -Eq '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.[1-9][0-9]*)?$'; then
  echo "release tag must use vX.Y.Z or vX.Y.Z-rc.N" >&2
  exit 64
fi
if [ -n "$validated_candidate_tag" ]; then
  if ! printf '%s\n' "$validated_candidate_tag" | grep -Eq '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)-rc\.[1-9][0-9]*$' ||
     [ "${validated_candidate_tag%-rc.*}" != "$release_tag" ]; then
    echo "validated candidate tag must match the stable release core" >&2
    exit 64
  fi
fi
case "$release_tag" in
  *-rc.*)
    if [ -n "$validated_candidate_tag" ]; then
      echo "release candidate assets must not declare a validated candidate" >&2
      exit 64
    fi
    ;;
  *)
    if [ -z "$validated_candidate_tag" ]; then
      echo "stable release assets require the validated release candidate tag" >&2
      exit 64
    fi
    ;;
esac
case "$output_directory" in
  /*) ;;
  *) echo "output directory must be absolute" >&2; exit 64 ;;
esac

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
version=${release_tag#v}
source_ref=$release_tag
if [ "$validation_only" = true ]; then source_ref=HEAD; fi
commit=$(git -C "$repository_root" rev-list -n 1 "$source_ref")
if [ -z "$commit" ] || [ "$(git -C "$repository_root" rev-parse HEAD)" != "$commit" ]; then
  echo "$release_tag must point at the checked-out commit" >&2
  exit 65
fi
if [ "$(node -p "require('$repository_root/package.json').version")" != "$version" ]; then
  echo "package version does not match $release_tag" >&2
  exit 65
fi

work_directory=$(mktemp -d)
cleanup() { rm -rf -- "$work_directory"; }
trap cleanup EXIT INT TERM HUP

top="latex-renderer-server-$version"
archive=$(node --input-type=module -e '
  const { serverArchive } = await import(process.argv[1]);
  console.log(serverArchive(process.argv[2]));
' "$repository_root/deploy/scripts/release-build-policy.mjs" "$version")
stage="$work_directory/$top"
mkdir -p "$stage" "$output_directory"
if [ -n "$(find "$output_directory" -mindepth 1 -maxdepth 1 -print -quit)" ]; then
  echo "output directory must be empty" >&2
  exit 73
fi
git -C "$repository_root" archive "$commit" | tar -x -C "$stage"

# The repository uses one systemd alias symlink. Release bundles reject
# symlinks, so materialize that known alias as a regular file before applying
# the general no-symlink assertion.
admin_web_unit="$stage/deploy/systemd/latex-renderer-admin-web.service"
if [ "$(readlink "$admin_web_unit")" != "latex-renderer-web.service" ]; then
  echo "unexpected admin Web systemd alias" >&2
  exit 65
fi
cp --remove-destination \
  "$stage/deploy/systemd/latex-renderer-web.service" \
  "$admin_web_unit"
if [ -n "$(find "$stage" -type l -print -quit)" ]; then
  echo "release source bundle must not contain symbolic links" >&2
  exit 65
fi

# Build from the exact archived source; include both native host helpers inside
# the same attested bundle. Production hosts never download a Go toolchain.
if [ -f "$stage/deploy/lan-https/build.mjs" ]; then
  node "$stage/deploy/lan-https/build.mjs" "$stage" "$version" "$commit"
fi

renderer_fingerprint=$(node "$repository_root/deploy/scripts/runtime-image-identity.mjs" --renderer-fingerprint)
legacy_fingerprint=$(node "$repository_root/deploy/scripts/runtime-image-identity.mjs" --release-legacy-fingerprint)
node --input-type=module - "$stage/.latex-renderer-release.json" "$stage/deploy/release-policy.json" "$stage/package.json" "$version" "$release_tag" "$commit" "$legacy_fingerprint" "$validated_candidate_tag" "$renderer_fingerprint" "$validation_only" "$stage" <<'NODE'
import * as fs from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const { releaseBuildFields } = await import(pathToFileURL(join(process.argv[12], "deploy/scripts/release-build-policy.mjs")));
const policy = JSON.parse(fs.readFileSync(process.argv[3], "utf8"));
const packageJson = JSON.parse(fs.readFileSync(process.argv[4], "utf8"));
fs.writeFileSync(process.argv[2], `${JSON.stringify({
  schemaVersion: 1,
  version: process.argv[5],
  tag: process.argv[6],
  commit: process.argv[7],
  repository: "n624-dev/latex-renderer",
  ...releaseBuildFields(policy, process.argv[5]),
  rollbackCompatible: policy.rollbackCompatible,
  requiredNodeMajor: 24,
  supportedNodeMajors: [24, 26],
  packageManager: packageJson.packageManager,
  rendererRuntimeFingerprint: process.argv[8],
  rendererRuntimeIdentity: { schemaVersion: 2, fingerprint: process.argv[10] },
  validatedCandidateTag: process.argv[9] || null,
  provenance: "github-artifact-attestation",
  ...(process.argv[11] === "true" ? { validationOnly: true } : {}),
}, null, 2)}\n`, { mode: 0o644 });
NODE

node --input-type=module - "$repository_root" "$stage" "$version" "$commit" <<'NODE'
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const [root, stage, version, commit] = process.argv.slice(2);
const { packageUpdaterTools } = await import(pathToFileURL(`${root}/deploy/package-updater.mjs`));
await packageUpdaterTools(stage);
const { updaterEnvelope } = await import(pathToFileURL(`${root}/deploy/scripts/updater-slots.mjs`));
await writeFile(`${stage}/.latex-renderer-updater.json`, JSON.stringify(await updaterEnvelope(stage, { version, commit })) + "\n");
NODE

tar \
  --sort=name \
  --mtime='UTC 1970-01-01' \
  --owner=0 --group=0 --numeric-owner \
  -czf "$output_directory/$archive" \
  -C "$work_directory" "$top"
cp "$repository_root/client-dist/latex-renderer-client-$version.zip" "$output_directory/"
cp "$repository_root/client-dist/latex-renderer-local-$version.mcpb" "$output_directory/"
(
  cd "$output_directory"
  sha256sum \
    "$archive" \
    "latex-renderer-client-$version.zip" \
    "latex-renderer-local-$version.mcpb" \
    > SHA256SUMS
)
