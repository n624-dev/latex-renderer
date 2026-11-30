#!/bin/sh
set -eu

image=${1:?Installed immutable Runtime image ID required}
case "$image" in sha256:*) ;; *) exit 64 ;; esac
[ "$(docker image inspect --format '{{.Id}}' "$image")" = "$image" ]
repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
. "$repo_root/deploy/scripts/smoke-container.sh"
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM
chmod 0755 "$root"
mkdir -m 0755 "$root/input" "$root/seed"
cat > "$root/input/main.tex" <<'TEX'
\documentclass{article}
\usepackage{tikz,hyperref}
\begin{document}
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
      /opt/renderer/compile.sh
      export LC_ALL=C.UTF-8
      cd /work/output
      qpdf --check result.pdf
      { pdftoppm -v; pdftotext -v; pdfinfo -v; qpdf --version; } > versions 2>&1
      pdftotext -enc UTF-8 result.pdf content
      grep -Fxq "2024-5-6 / 754" content
      grep -Fxq "Job main. Target page 2." content
      grep -Eq "^Lua sample [0-9]+[.]$" content
      pdfinfo -f 1 -l 2 -box result.pdf > /tmp/page-info
      grep -Eq "^Pages:[[:space:]]+2$" /tmp/page-info
      sed -n "/^Pages:/p; /^Tagged:/p; /^Page[[:space:]]\\{1,\\}[12][[:space:]]/p" /tmp/page-info > structure
      qpdf --json --json-key=pages --json-key=outlines result.pdf > /tmp/outlines
      perl /work/reproducibility-outlines.pl < /tmp/outlines >> structure
      pdftoppm -r 150 -cropbox result.pdf /tmp/page
      set -- /tmp/page-*.ppm
      [ "$#" -eq 2 ]
      sha256sum "$@" > raster
    ' > "$root/$name.log" 2>&1; then
    cat "$root/$name.log" >&2
    if [ -r "$output/compile.log" ]; then tail -100 "$output/compile.log" >&2; fi
    exit 70
  fi
}

render cold
tab=$(printf '\t')
grep -Eq "^RENDERER_RESOURCE${tab}runtime${tab}/opt/texlive/2026/texmf-dist/tex/latex/base/article[.]cls${tab}latex${tab}[0-9]+$" "$root/cold.log"
grep -Eq "^RENDERER_RESOURCES_END truncated=[01]$" "$root/cold.log"
for extension in aux toc out bbl fdb_latexmk; do
  if [ -s "$root/cold/main.$extension" ]; then
    cp "$root/cold/main.$extension" "$root/seed/"
  fi
done
[ -s "$root/seed/main.aux" ]
chmod -R a+rX "$root/seed"
render repeated
render warm --mount "type=bind,src=$root/seed,dst=/work/seed,readonly"
grep -Fxq 'renderer: work cache used' "$root/warm/compile.log"
for trial in repeated warm; do
  for evidence in versions content structure raster; do
    cmp "$root/cold/$evidence" "$root/$trial/$evidence"
  done
done
cat "$root/cold/versions"
printf 'RENDERER_REPRODUCIBILITY runtime=%s engine=lualatex epoch=1714998840 dpi=150 pages=2 cold_runs=2 warm_runs=1 content=match structure=match raster=match\n' "$image"
