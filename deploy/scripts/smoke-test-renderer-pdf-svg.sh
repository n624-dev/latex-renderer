#!/bin/sh
set -eu

image=$(docker image inspect --format '{{.Id}}' "${1:?Installed Runtime image required}")
case "$image" in sha256:*) ;; *) exit 64 ;; esac
repo_root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
. "$repo_root/deploy/scripts/smoke-container.sh"
root=$(mktemp -d "${TMPDIR:-/tmp}/renderer-pdf-svg.XXXXXXXX")
trap 'rm -rf "$root"' EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM
chmod 0755 "$root"
mkdir -m 0755 "$root/input" "$root/canonical"
cp "$repo_root/tests/fixtures/runtime-pdf-svg/paired.tex" "$root/input/"
chmod 0644 "$root/input/paired.tex"

container_script=$(cat <<'SH'
/opt/renderer/compile.sh
export LC_ALL=C.UTF-8
cd /work/output
case "$LATEX_RENDER_STAGE" in
  pdf) pdftotext -f 4 -l 4 -layout result.pdf observed.txt ;;
  svg)
    [ ! -e result.pdf ]
    capture=/tmp/svg-capture/output/objects.pdf
    pdftotext -f 2 -l 2 -layout "$capture" observed.txt
    pdftocairo -svg -f 2 -l 2 "$capture" capture-page.svg
    ;;
esac
SH
)

render() {
  name=$1 stage=$2 epoch=$3 seed=$4
  shift 4
  output="$root/$name"
  mkdir -m 0700 "$output"
  if ! run_smoke_container "$image" "$output" \
    --network none --read-only --cap-drop ALL \
    --security-opt "seccomp=$repo_root/deploy/security/seccomp.json" \
    --pids-limit 128 --memory 1g --memory-swap 1g --cpus 1.5 \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=512m \
    --env LATEX_ENGINE=lualatex --env LATEX_ENTRYPOINT=paired.tex --env LATEX_OUTPUTS=pdf,svg \
    --env "LATEX_RENDER_STAGE=$stage" --env MAX_SVG_OBJECTS=2 \
    --env "SOURCE_DATE_EPOCH=$epoch" --env FORCE_SOURCE_DATE=1 --env TZ=UTC \
    --env "LR_FIXTURE_SEED=$seed" \
    --mount "type=bind,src=$root/input,dst=/work/input,readonly" "$@" \
    --entrypoint /bin/sh "$image" -ec "$container_script" > "$root/$name.log" 2>&1; then
    printf 'PDF/SVG comparison fixture failed during %s\n' "$name" >&2
    cat "$root/$name.log" >&2
    if [ -r "$output/compile.log" ]; then tail -100 "$output/compile.log" >&2; fi
    exit 70
  fi
}

render pdf pdf 1714998840 375
cp "$root/pdf/result.pdf" "$root/pdf/result.synctex.gz" "$root/canonical/"
chmod 0444 "$root/canonical/result.pdf" "$root/canonical/result.synctex.gz"
canonical_mount="type=bind,src=$root/canonical,dst=/work/pdf,readonly"
render same svg 1714998840 375 --mount "$canonical_mount"
render date svg 1715085240 375 --mount "$canonical_mount"
render seed svg 1714998840 376 --mount "$canonical_mount"

printf 'PDF/SVG fixture Runtime: %s\n' "$image"
node "$repo_root/deploy/scripts/verify-renderer-pdf-svg.mjs" "$root"
