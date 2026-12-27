#!/bin/sh
set -eu

image=${1:?Installed immutable Runtime image ID required}
mode=${2:-templates}
case "$image" in
  sha256:*) ;;
  *) printf '%s\n' 'Use the immutable image ID reported by Docker' >&2; exit 64 ;;
esac
[ "$(docker image inspect --format '{{.Id}}' "$image")" = "$image" ]
case "$mode" in
  templates) samples='japanese-math japanese-report tikz-figure' ;;
  tagged-ja) samples='japanese-tagged' ;;
  tagged-ja-semantics) samples='japanese-tagged-semantics' ;;
  date-profile) samples='date-a date-b' ;;
  *) printf '%s\n' 'Unknown authoring fixture set' >&2; exit 64 ;;
esac
repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
. "$repo_root/deploy/scripts/smoke-container.sh"
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM
chmod 0755 "$root"
mkdir -m 0755 "$root/input"
for sample in $samples; do
  set --
  case "$sample" in
    date-a|date-b)
      case "$sample" in
        date-a) epoch=1714998840; expected='2024-5-6 / 754' ;;
        date-b) epoch=1715072700; expected='2024-5-7 / 545' ;;
      esac
      cat > "$root/input/main.tex" <<'TEX'
\documentclass{article}
\begin{document}
\noindent\texttt{\number\year-\number\month-\number\day\ / \number\time}
\end{document}
TEX
      set -- --env "SOURCE_DATE_EPOCH=$epoch" --env FORCE_SOURCE_DATE=1 \
        --env TZ=UTC --env "EXPECTED_DATE_TEXT=$expected"
      ;;
    *)
      cp "$repo_root/integrations/latex-renderer/skills/latex-renderer/assets/$sample.tex" "$root/input/main.tex"
      ;;
  esac
  # The read-only input is opened by the container's unprivileged user.
  chmod 0644 "$root/input/main.tex"
  if [ "$sample" = japanese-tagged-semantics ]; then
    set -- --mount "type=bind,src=$repo_root/deploy/scripts/smoke-test-renderer-tagged-semantics.pl,dst=/work/tagged-semantics.pl,readonly" "$@"
  fi
  output="$root/$sample"
  mkdir -m 0700 "$output"
  run_smoke_container "$image" "$output" \
    --network none --read-only --cap-drop ALL \
    --security-opt "seccomp=$repo_root/deploy/security/seccomp.json" \
    --pids-limit 128 --memory 1g --cpus 1.5 \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=256m \
    --entrypoint /bin/sh --env LATEX_OUTPUTS=pdf --env "SAMPLE=$sample" "$@" \
    --mount "type=bind,src=$root/input,dst=/work/input,readonly" "$image" -ec '
      /opt/renderer/compile.sh
      if ! qpdf --check /mnt/pdf/result.pdf; then
        echo "qpdf could not read or validate the generated PDF. For permission errors, check the host AppArmor log." >&2
        exit 1
      fi
      pdftotext -enc UTF-8 /work/output/result.pdf /tmp/smoke-text
      [ -s /tmp/smoke-text ]
      if [ -n "${EXPECTED_DATE_TEXT:-}" ]; then
        grep -Fx "$EXPECTED_DATE_TEXT" /tmp/smoke-text
        # The Worker publishes the canonical PDF and private SyncTeX map
        # with the same basename. This direct renderer test mirrors that step.
        if [ -f /work/output/main.synctex.gz ]; then
          mv /work/output/main.synctex.gz /work/output/result.synctex.gz
        fi
        test -s /work/output/result.synctex.gz
        synctex view -i 3:0:/work/input/main.tex -o /work/output/result.pdf > /tmp/sync-view
        cat /tmp/sync-view
        grep -qx "Page:1" /tmp/sync-view
        point=$(awk -F: "/^x:/ {x=\$2} /^y:/ {print x \":\" \$2; exit}" /tmp/sync-view)
        [ -n "$point" ]
        synctex edit -o "1:$point:/work/output/result.pdf" > /tmp/sync-edit
        cat /tmp/sync-edit
        grep -Eq "^Input:(/work/input/|[.]/)?main[.]tex$" /tmp/sync-edit
      fi
      if [ "$SAMPLE" = japanese-tagged ]; then
        grep -F "長方形" /tmp/smoke-text
        pdfinfo /work/output/result.pdf > /tmp/smoke-info
        grep -E "^Tagged: +yes$" /tmp/smoke-info
      fi
      if [ "$SAMPLE" = japanese-tagged-semantics ]; then
        grep -F "観測方法" /tmp/smoke-text
        pdftotext -layout -enc UTF-8 /work/output/result.pdf /tmp/smoke-layout
        [ "$(grep -c "開始.*終了" /tmp/smoke-layout)" -ge 2 ]
        pdfinfo /work/output/result.pdf | grep -E "^Tagged: +yes$"
        qpdf --json=2 --json-stream-data=none --json-key=qpdf /mnt/pdf/result.pdf > /tmp/smoke-structure
        perl /work/tagged-semantics.pl < /tmp/smoke-structure
      fi
    ' > "$root/$sample.log" 2>&1 || {
      cat "$root/$sample.log" >&2
      if [ -r "$output/compile.log" ]; then tail -100 "$output/compile.log" >&2; fi
      exit 70
    }
  [ -s "$output/result.pdf" ] && [ -s "$output/previews/page-1.png" ]
  printf 'Authoring fixture %s passed with %s.\n' "$sample" "$image" >&2
done
if [ "$mode" = tagged-ja ]; then
  fixture_sha=$(sha256sum "$repo_root/integrations/latex-renderer/skills/latex-renderer/assets/japanese-tagged.tex" | cut -d ' ' -f 1)
  printf '{"schemaVersion":1,"runtimeImage":"%s","fixtureSha256":"%s","profile":"tagged-ja-v1","machineChecks":["pdf-structure","tagged","japanese-text"],"readingOrder":"not_checked","pdfUa":"not_checked"}\n' "$image" "$fixture_sha"
fi
