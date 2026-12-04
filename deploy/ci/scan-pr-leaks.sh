#!/usr/bin/env bash
set -euo pipefail

base_sha=$1
head_sha=$2
merge_sha=$3
controls_dir=$(dirname -- "${BASH_SOURCE[0]}")

# On pull_request, GitHub checks out a test merge of these two commits.
# Its patch against the base parent is the patch a squash merge would apply.
if [[ $(git show -s --format=%P "$merge_sha") != "$base_sha $head_sha" ]]; then
  echo 'Expected the GitHub PR merge commit with the event base and head as its parents.' >&2
  exit 1
fi

version=8.24.3
archive_name="gitleaks_${version}_linux_x64.tar.gz"
archive_sha256=9991e0b2903da4c8f6122b5c3186448b927a5da4deef1fe45271c3793f4ee29c
work_dir=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:?Set TMPDIR outside GitHub Actions}}/gitleaks-pr.XXXXXX")
trap 'rm -rf -- "$work_dir"' EXIT
archive="$work_dir/$archive_name"

curl --fail --show-error --silent --location \
  --proto '=https' --tlsv1.2 --retry 3 --retry-all-errors \
  --connect-timeout 15 --max-time 120 \
  "https://github.com/gitleaks/gitleaks/releases/download/v${version}/${archive_name}" \
  --output "$archive"
printf '%s  %s\n' "$archive_sha256" "$archive" | sha256sum --strict --check -
tar -xzf "$archive" -C "$work_dir" --no-same-owner --no-same-permissions gitleaks

# Gitleaks also reads .gitleaksignore from the scanned repository. Use a bare
# repository that shares only Git objects with the PR checkout.
repository="$work_dir/repository.git"
objects_dir=$(git rev-parse --path-format=absolute --git-path objects)
git init --bare --quiet --template= "$repository"
printf '%s\n' "$objects_dir" > "$repository/objects/info/alternates"

scan=("$work_dir/gitleaks" git --config "$controls_dir/.gitleaks.toml"
  --gitleaks-ignore-path "$controls_dir/.gitleaksignore" --verbose --redact=100 "$repository")
status=0

# Scan every non-merge commit reachable from the head but not the base,
# including commits brought in from other branches. Git traverses every
# merge parent. Merge patches against a parent are excluded here: a merge of
# the base branch into the PR would otherwise replay content that is already
# on the base.
echo 'Scanning all non-merge commits introduced by the pull request.'
"${scan[@]}" --log-opts="-p --no-merges ${base_sha}..${head_sha}" || status=$?

# Scan what each merge in the pull request changed relative to Git's
# automatic merge of its parents, such as a conflict resolution. This keeps
# content a later merge removes again, which the squash diff would not show.
echo 'Scanning merge resolutions introduced by the pull request.'
"${scan[@]}" --log-opts="-p --diff-merges=remerge --merges ${base_sha}..${head_sha}" || status=$?

# Git skips remerge diffs for octopus merges. For each octopus merge, scan the
# change from its first parent to its own tree, leaving out files whose
# content already matches the pull request base. Content the merge adds,
# including edits recorded while merging, is scanned. Base content brought in
# by another parent is not replayed.
echo 'Scanning octopus merges introduced by the pull request.'
octopus_index="$work_dir/octopus-index"
while read -r octopus; do
  [[ -n "$octopus" ]] || continue
  # Paths whose content in the merge differs from the base. Raw NUL-separated
  # output keeps every filename literal; no path is passed as a pathspec.
  declare -A differs_from_base=()
  while IFS= read -r -d '' header && IFS= read -r -d '' path; do
    differs_from_base["$path"]=1
  done < <(git diff-tree -z -r --no-renames "$base_sha" "$octopus")
  GIT_INDEX_FILE="$octopus_index" git read-tree "${octopus}^1"
  # Take the merge's entry for each path it changed relative to its first
  # parent, unless that content already matches the base. Mode 0 removes it.
  while IFS= read -r -d '' header && IFS= read -r -d '' path; do
    [[ -n "${differs_from_base[$path]+set}" ]] || continue
    read -r _ new_mode _ new_object _ <<<"${header#:}"
    printf '%s %s\t%s\0' "$new_mode" "$new_object" "$path"
  done < <(git diff-tree -z -r --no-renames "${octopus}^1" "$octopus") \
    | GIT_INDEX_FILE="$octopus_index" git update-index -z --index-info
  unset differs_from_base
  tree=$(GIT_INDEX_FILE="$octopus_index" git write-tree)
  added=$(git -c user.name=scan -c user.email=scan@invalid \
    commit-tree "$tree" -p "${octopus}^1" -m "Octopus merge $octopus without base content")
  "${scan[@]}" --log-opts="-p --max-count=1 ${added}" || status=$?
done < <(git rev-list --min-parents=3 "${base_sha}..${head_sha}")

# --diff-merges=1 emits the test merge's patch against its first parent, the base.
echo 'Scanning the combined squash diff against the pull request base.'
"${scan[@]}" --log-opts="-p --diff-merges=1 --max-count=1 ${merge_sha}" || status=$?

exit "$status"
