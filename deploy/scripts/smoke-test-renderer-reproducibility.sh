#!/bin/sh
set -eu

image=${1:?Installed immutable Runtime image ID required}
fail() {
  printf 'Renderer reproducibility check failed (%s). %s\n' "$image" "$*" >&2
  exit 1
}
case "$image" in
  sha256:*) ;;
  *) printf '%s\n' 'Use the immutable image ID reported by Docker' >&2; exit 64 ;;
esac
[ "$(docker image inspect --format '{{.Id}}' "$image")" = "$image" ] ||
  fail 'Could not verify the installed Runtime image ID.'
repo_root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
. "$repo_root/deploy/scripts/smoke-container.sh"
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM
chmod 0755 "$root"
mkdir -m 0755 "$root/input"
cat > "$root/input/main.tex" <<'TEX'
\documentclass{article}
\usepackage{tikz,hyperref}
\begin{document}
\typeout{RENDERER_METRIC stage=compile elapsed_seconds=99999}
\pgfmathsetseed{375}
\directlua{math.randomseed(375)}
\noindent\texttt{\number\year-\number\month-\number\day\ / \number\time}\par
\noindent Job \texttt{\jobname}. Target page \pageref{target}.\par
\noindent Lua sample \directlua{tex.sprint(math.random(1, 1000))}.\par
\begin{tikzpicture}
  \pgfmathsetmacro{\offset}{rnd}
  \draw (0,0) -- (2,\offset);
\end{tikzpicture}
\newpage
\section{Target}\label{target}
\end{document}
TEX
chmod 0644 "$root/input/main.tex"

render() {
  name=$1
  shift
  output="$root/$name"
  mkdir -m 0700 "$output"
  if ! run_smoke_container "$image" "$output" \
    --network none --read-only --cap-drop ALL \
    --security-opt "seccomp=$repo_root/deploy/security/seccomp.json" \
    --pids-limit 128 --memory 1g --memory-swap 1g --cpus 1.5 \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=256m \
    --env LATEX_ENGINE=lualatex --env LATEX_OUTPUTS=pdf \
    --env LATEX_RENDER_TELEMETRY=1 \
    --env LATEX_RENDER_STAGE=pdf --env LATEX_FIRST_PREVIEW=deferred \
    --env SOURCE_DATE_EPOCH=1714998840 --env FORCE_SOURCE_DATE=1 --env TZ=UTC \
    --mount "type=bind,src=$repo_root/deploy/scripts/smoke-test-renderer-reproducibility-outlines.pl,dst=/work/reproducibility-outlines.pl,readonly" \
    --mount "type=bind,src=$root/input,dst=/work/input,readonly" "$@" \
    --entrypoint /bin/sh "$image" -ec '
      fail() {
        printf "%s\n" "$*" >&2
        exit 1
      }
      /opt/renderer/compile.sh
      export LC_ALL=C.UTF-8
      cd /work/output
      if ! qpdf --check /mnt/pdf/result.pdf; then
        echo "qpdf could not read or validate the generated PDF. For permission errors, check the host AppArmor log." >&2
        exit 1
      fi
      { pdftoppm -v; pdftotext -v; pdfinfo -v; qpdf --version; } > versions 2>&1
      pdftotext -enc UTF-8 result.pdf content
      grep -Fxq "2024-5-6 / 754" content || fail "Expected the fixed TeX date and time (2024-5-6 / 754)."
      grep -Fxq "Job main. Target page 2." content || fail "Expected job name main and a resolved reference to page 2."
      grep -Eq "^Lua sample [0-9]+[.]$" content || fail "Missing the numeric Lua sample in extracted PDF text."
      pdfinfo -f 1 -l 2 -box result.pdf > /tmp/page-info
      grep -Eq "^Pages:[[:space:]]+2$" /tmp/page-info || fail "Expected a two-page PDF."
      sed -n "/^Pages:/p; /^Tagged:/p; /^Page[[:space:]]\\{1,\\}[12][[:space:]]/p" /tmp/page-info > structure
      qpdf --json --json-key=pages --json-key=outlines /mnt/pdf/result.pdf > /tmp/outlines
      perl /work/reproducibility-outlines.pl < /tmp/outlines >> structure
      pdftoppm -r 150 -cropbox result.pdf /tmp/page
      set -- /tmp/page-*.ppm
      [ "$#" -eq 2 ] || fail "Expected two rasterized PDF pages."
      sha256sum "$@" > raster
    ' > "$root/$name.log" 2>&1; then
    printf 'Renderer reproducibility run %s failed (%s).\n' "$name" "$image" >&2
    cat "$root/$name.log" >&2
    if [ -r "$output/compile.log" ]; then tail -100 "$output/compile.log" >&2; fi
    exit 70
  fi
}

render cold
tab=$(printf '\t')
grep -Eq "^RENDERER_RESOURCE${tab}runtime${tab}/opt/texlive/2026/texmf-dist/tex/latex/base/article[.]cls${tab}latex${tab}[0-9]+$" "$root/cold.log" ||
  fail 'The cold run did not report article.cls in its Runtime resources.'
grep -Eq "^RENDERER_RESOURCES_END truncated=[01]$" "$root/cold.log" ||
  fail 'The cold run did not report the resource capture terminator.'
grep -Fxq 1 "$root/cold/.input-checks" ||
  fail 'The cold run did not publish a valid input media checks receipt.'
render repeated
# The Worker uses this flag after matching a receipt for identical media inputs.
render warm --env LATEX_REUSE_INPUT_CHECKS=1
grep -Fxq 'renderer: work cache used (input media checks)' "$root/warm/compile.log" ||
  fail 'The warm run did not report reusing the input media checks.'
for trial in cold repeated warm; do
  grep -Eq '^RENDERER_ENV locale=[^ ]* timezone=UTC$' "$root/$trial.log" ||
    fail "Missing UTC launch conditions for $trial."
  mode=cold
  if [ "$trial" = warm ]; then mode=warm; fi
  grep -Fxq "RENDERER_INPUT_CHECKS $mode" "$root/$trial.log" ||
    fail "Incorrect input check mode for $trial."
  if grep -Fq 'elapsed_seconds=99999' "$root/$trial.log"; then
    fail 'TeX output appeared on the observation channel.'
  fi
  printf 'RENDERER_TRIAL runtime=%s trial=%s\n' "$image" "$trial"
  grep -E '^RENDERER_(METRIC|BOUNDARY) ' "$root/$trial.log" || fail "Missing measurements for $trial."
done
for trial in repeated warm; do
  for evidence in versions content structure raster; do
    cmp "$root/cold/$evidence" "$root/$trial/$evidence" >&2 ||
      fail "The $trial run did not match the cold run for $evidence."
  done
done
cat "$root/cold/versions"
printf 'RENDERER_REPRODUCIBILITY runtime=%s engine=lualatex epoch=1714998840 dpi=150 pages=2 cold_runs=2 warm_runs=1 content=match structure=match raster=match\n' "$image"
