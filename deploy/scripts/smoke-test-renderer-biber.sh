#!/bin/sh
set -eu

image=${1:-latex-renderer:ci}
case "${2:-standard}" in
  standard) engines="lualatex pdflatex xelatex" ;;
  japanese) engines="lualatex pdflatex xelatex uplatex platex" ;;
  *) printf '%s\n' 'Unknown renderer validation profile' >&2; exit 64 ;;
esac
repo_root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
. "$repo_root/deploy/scripts/smoke-container.sh"
fixture="$repo_root/tests/fixtures/runtime-biber"
smoke_root=$(mktemp -d "${TMPDIR:-/tmp}/renderer-biber.XXXXXXXX")
trap 'rm -rf "$smoke_root"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
chmod 0755 "$smoke_root"

for engine in $engines; do
  sample="$smoke_root/$engine"
  input="$sample/input"
  output="$sample/output"
  mkdir -p "$input" "$output"
  references=refs.bib
  title='Biber QA'
  font_family=
  case "$engine" in
    lualatex|xelatex)
      document_class='\documentclass{article}'
      font_family='TeXGyrePagella'
      ;;
    pdflatex) document_class='\documentclass{report}' ;;
    uplatex|platex)
      references=refs-ja.bib
      title='日本語文献の組版'
      case "$engine" in
        uplatex) document_class='\documentclass[uplatex,dvipdfmx]{jsarticle}' ;;
        platex) document_class='\documentclass[dvipdfmx]{jsarticle}' ;;
      esac
      ;;
  esac
  cp "$fixture/$references" "$input/refs.bib"
  {
    printf '%s\n' "$document_class"
    case "$engine" in
      lualatex|xelatex)
        printf '%s\n' '\usepackage{fontspec}' '\setmainfont{texgyrepagella-regular.otf}[' \
          '  BoldFont = texgyrepagella-bold.otf,' '  ItalicFont = texgyrepagella-italic.otf' ']'
        ;;
      pdflatex) printf '%s\n' '\usepackage[T1]{fontenc}' '\usepackage{lmodern}' ;;
    esac
    # Replace the standalone fixture's document class and keep its shared Biber setup.
    tail -n +2 "$fixture/main.tex" | while IFS= read -r line; do
      printf '%s\n' "$line"
      if [ "$line" = '\begin{document}' ]; then
        case "$engine" in
          uplatex|platex) printf '%s\n\n' '日本語の文書' ;;
        esac
      fi
    done
  } > "$input/main.tex"
  chmod 0755 "$sample" "$input"
  chmod 0644 "$input/main.tex" "$input/refs.bib"
  console="$sample/console.log"
  if run_smoke_container "$image" "$output" \
    --network none --read-only --cap-drop ALL \
    --security-opt "seccomp=$repo_root/deploy/security/seccomp.json" \
    --pids-limit 128 --memory 1g --cpus 1.5 \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=256m \
    --entrypoint /bin/sh \
    --env "LATEX_ENGINE=$engine" --env LATEX_ENTRYPOINT=main.tex --env LATEX_OUTPUTS=pdf \
    --env "EXPECTED_TITLE=$title" --env "EXPECTED_FONT_FAMILY=$font_family" \
    --mount "type=bind,src=$input,dst=/work/input,readonly" \
    "$image" -ec '
      /opt/renderer/compile.sh
      test -s /work/output/result.pdf
      test -s /work/output/previews/page-1.png
      grep -F "Running '\''$LATEX_ENGINE -no-shell-escape " /work/output/compile.log
      grep -F "Running '\''biber " /work/output/compile.log
      grep -F "Fixture Press" /work/output/main.bbl
      pdftotext -enc UTF-8 /work/output/result.pdf /tmp/smoke-text
      grep -F "Hello [1]." /tmp/smoke-text
      grep -F -- "$EXPECTED_TITLE" /tmp/smoke-text || {
        printf "Missing bibliography title in PDF: %s\n" "$EXPECTED_TITLE" >&2
        exit 1
      }
      case "$LATEX_ENGINE" in
        uplatex|platex) grep -F "日本語の文書" /tmp/smoke-text ;;
      esac
      if [ -n "$EXPECTED_FONT_FAMILY" ]; then
        pdffonts /work/output/result.pdf > /tmp/smoke-fonts
        for face in Regular Bold Italic; do
          # xdvipdfmx can append the PDF font encoding to the PostScript name.
          grep -E "^([A-Z]{6}[+])?$EXPECTED_FONT_FAMILY-$face(-Identity-H)?[[:space:]]" /tmp/smoke-fonts || {
            printf "Missing font in PDF: %s-%s\n" "$EXPECTED_FONT_FAMILY" "$face" >&2
            cat /tmp/smoke-fonts >&2
            exit 1
          }
        done
      fi
    ' > "$console" 2>&1; then
    printf 'Renderer Biber PDF/bibliography/PNG smoke test passed for %s with noexec /tmp.\n' "$engine"
  else
    status=$?
    printf 'Renderer Biber smoke test failed for %s with exit code %s.\n' "$engine" "$status" >&2
    cat "$console" >&2
    if [ -s "$output/compile.log" ]; then tail -n 200 "$output/compile.log" >&2; fi
    exit "$status"
  fi
done
