#!/bin/sh
set -eu

# Preview conversion never initializes TeX/font caches or reads Source. Its
# read-only input is the already published PDF, selected by the Worker lease.
if [ "${LATEX_RENDER_STAGE:-all}" = preview ]; then
  umask 0007
  preview_started=$(date +%s)
  page=${LATEX_PREVIEW_PAGE:-}
  case "$page" in ''|*[!0-9]*|0*) exit 78 ;; esac
  [ "$page" -le 100 ] || exit 78
  mkdir -p /work/output/previews
  [ -f /work/pdf/result.pdf ] || exit 79
  timeout -s TERM -k 2 60 pdftoppm -f "$page" -l "$page" -singlefile -png -r 150 \
    /work/pdf/result.pdf "/work/output/previews/page-$page" > /work/output/compile.log 2>&1
  [ -s "/work/output/previews/page-$page.png" ] || exit 71
  printf 'RENDERER_METRIC stage=preview_page elapsed_seconds=%s memory_peak_bytes=%s cpu_usage_usec=%s\n' \
    "$(($(date +%s)-preview_started))" \
    "$(cat /sys/fs/cgroup/memory.peak 2>/dev/null || printf unknown)" \
    "$(awk '$1=="usage_usec" {print $2}' /sys/fs/cgroup/cpu.stat 2>/dev/null || printf unknown)" >> /work/output/compile.log
  exit 0
fi

export LATEX_ENGINE=${LATEX_ENGINE-lualatex}
case "$LATEX_ENGINE" in
  lualatex) latexmk_mode=-lualatex ;;
  pdflatex) latexmk_mode=-pdf ;;
  xelatex) latexmk_mode=-xelatex ;;
  uplatex|platex)
    if ! grep -Fxq 'collection-langjapanese' /opt/renderer/language-collections.txt 2>/dev/null; then
      printf '%s\n' 'renderer: the selected TeX engine requires the Japanese Runtime collection' >&2
      exit 78
    fi
    latexmk_mode=-pdfdvi
    ;;
  *) printf '%s\n' 'renderer: unsupported TeX engine' >&2; exit 78 ;;
esac

export HOME=/tmp/home
export TEXMFHOME=/tmp/texlive/texmf-home
export TEXMFCONFIG=/tmp/texlive/texmf-config
export TEXMFVAR=/tmp/texlive/texmf-var
export TEXMFCNF=/opt/renderer:
export TEXMFCACHE=/tmp/texlive/texmf-var:/opt/texlive/2026/texmf-var
export PAR_GLOBAL_TEMP=/opt/renderer/biber-cache
unset PAR_GLOBAL_CLEAN PAR_GLOBAL_TMPDIR PAR_TEMP PAR_CLEAN

# The host storage tree supplies a narrowly scoped default ACL for this
# rootless container's subordinate UID/GID. Keep generated files group-private
# and never widen the bind mount to every host user.
umask 0007
mkdir -p "$HOME" "$TEXMFHOME" "$TEXMFCONFIG" "$TEXMFVAR" /work/output/previews
prepare_output_dirs() {
  output_root=$1
  # TeX writes chapters/ch1.aux under -outdir for \include{chapters/ch1}.
  # Mirror directories from the validated, read-only input; find does not
  # follow symlinks, and -exec preserves spaces and Unicode in path names.
  find /work/input -mindepth 1 -type d -exec sh -c '
    output_root=$1
    shift
    for input_dir do
      relative=${input_dir#/work/input/}
      [ "$relative" != "$input_dir" ] || exit 78
      mkdir -p -- "$output_root/$relative"
    done
  ' sh "$output_root" {} +
}
prepare_output_dirs /work/output
if [ "$LATEX_ENGINE" = lualatex ]; then
  mkdir -p "$TEXMFVAR/luatex-cache/generic"
  cp -R /opt/texlive/2026/texmf-var/luatex-cache/generic/names \
    "$TEXMFVAR/luatex-cache/generic/"
fi

# Lua's default collector waits for the live heap to double between cycles.
# A smaller pause can release transient font-loader tables earlier. It does
# not remove fonts, change TeX limits or force a full collection per page.
# Keep standard behavior by default: the disposable-runner comparison has not
# demonstrated a consistent memory or timing benefit from the tuned policy.
case "${RENDERER_LUA_GC_MODE:-standard}" in
  balanced)
    printf '%s\n' 'collectgarbage("setpause", 120)' 'collectgarbage("setstepmul", 200)' \
      > /tmp/renderer-memory.lua
    export RENDERER_LUA_GC_SCRIPT=/tmp/renderer-memory.lua
    ;;
  standard) unset RENDERER_LUA_GC_SCRIPT ;;
  *) printf '%s\n' 'renderer: invalid Lua GC mode' >&2; exit 78 ;;
esac

cd /work/input
# Both the canonical PDF and the separate SVG capture may invoke BibTeX from
# their writable output directory. Keep the validated read-only Source tree
# searchable, including custom styles in subdirectories; retain TeX defaults.
export BIBINPUTS="/work/input//:"
export BSTINPUTS="/work/input//:"
renderer_log=/tmp/renderer-compile.log
: > "$renderer_log"
# Output transfer multiplexes the observation stream onto Docker stderr.
# Keep diagnostics from all document readers off that channel as well.
exec 2>> "$renderer_log"
renderer_stage=setup
renderer_stage_started=$(date +%s)
renderer_oom_start=$(awk '$1=="oom_kill" {print $2}' /sys/fs/cgroup/memory.events 2>/dev/null || true)
# The Worker opts into observations on stdout. TeX output goes to the log.
emit_observation() {
  if [ "${LATEX_RENDER_TELEMETRY:-0}" = 1 ]; then printf "$@"; fi
}
# Only report the inherited environment, before invoking any input reader.
emit_observation 'RENDERER_ENV locale=%s timezone=%s\n' "${LC_ALL:-${LC_TIME:-${LANG:-}}}" "${TZ:-}"
# Recorder lines are evidence of reads from the final TeX pass. Match only
# exact paths in the immutable inventory, and keep this off the public log.
observe_resources() {
  [ "${LATEX_RENDER_TELEMETRY:-0}" = 1 ] || return 0
  recorder=$1
  [ -f "$recorder" ] && [ ! -L "$recorder" ] && [ -s "$recorder" ] || return 0
  [ -s /opt/renderer/resource-inventory.tsv ] || return 0
  bytes=$(stat -c %s -- "$recorder") || return 0
  clipped=0
  if [ "$bytes" -gt 262144 ]; then clipped=1; fi
  head -c 262144 -- "$recorder" | LC_ALL=C awk -F '\t' -v clipped="$clipped" '
    FILENAME == "-" {
      # Delay processing one line so a partial line at the cap is ignored.
      if (NR > 1) observe(line)
      line = $0
      next
    }
    # Finish collecting paths before the first inventory record is processed.
    FNR == 1 && !clipped { observe(line) }
    $1 in paths {
      owner = $2 "\t" $3
      if ($1 in owners && owners[$1] != owner) ambiguous[$1] = 1
      owners[$1] = owner
    }
    function observe(line,   path, scope) {
      if (line ~ /^PWD /) { cwd = substr(line, 5); return }
      if (line !~ /^INPUT /) return
      path = substr(line, 7)
      if (path ~ /^\/(opt\/(texlive|renderer)|usr\/share\/(fonts|texmf|texlive|poppler)|etc\/(fonts|texmf)|var\/lib\/texmf)\//) {
        scope = "runtime"
      } else if (path ~ /^\/work\/input\//) {
        path = substr(path, 13)
        scope = "source"
      } else if (cwd == "/work/input" && path !~ /^\//) {
        sub(/^\.\//, "", path)
        scope = "source"
      } else return
      if (path == "" || path ~ /[[:cntrl:]\\]/ || path ~ /(^|\/)\.\.?($|\/)/ || path ~ /\/\//) return
      if (path in paths) return
      if (length(path) > 240 || count == 96) { limited = 1; return }
      paths[path] = scope
      order[++count] = path
    }
    END {
      if (cwd == "") exit
      for (i = 1; i <= count; i++) {
        path = order[i]
        fields = (!ambiguous[path] && (path in owners)) ? "\t" owners[path] : ""
        printf "RENDERER_RESOURCE\t%s\t%s%s\n", paths[path], path, fields
      }
      printf "RENDERER_RESOURCES_END truncated=%d\n", (clipped || limited)
    }
  ' - /opt/renderer/resource-inventory.tsv || true
}
record_stage() {
  renderer_now=$(date +%s)
  renderer_peak=$(cat /sys/fs/cgroup/memory.peak 2>/dev/null || printf unknown)
  renderer_oom=$(awk '$1=="oom_kill" {print $2}' /sys/fs/cgroup/memory.events 2>/dev/null || true)
  renderer_cpu=$(awk '$1=="usage_usec" {print $2}' /sys/fs/cgroup/cpu.stat 2>/dev/null || true)
  renderer_io=unknown
  renderer_io=$(awk '{for(i=2;i<=NF;i++){split($i,p,"=");if(p[1]=="rbytes"){r+=p[2];nr=1}if(p[1]=="wbytes"){w+=p[2];nw=1}}} END {if(nr&&nw)printf "%.0f:%.0f",r,w;else printf "unknown"}' /sys/fs/cgroup/io.stat 2>/dev/null) || renderer_io=unknown
  renderer_temporary=unknown
  if renderer_disk=$(du -sk /tmp /work/output 2>/dev/null); then
    renderer_temporary=$(printf '%s\n' "$renderer_disk" | awk '{n+=$1} END {printf "%.0f",n*1024}')
  fi
  renderer_memory_parts=$(awk '$1=="anon" {a=$2; na=1} $1=="file" {f=$2; nf=1} $1=="shmem" {s=$2; ns=1} END {if(na&&nf&&ns) printf "%.0f:%.0f:%.0f",a,f,s; else printf "unknown"}' /sys/fs/cgroup/memory.stat 2>/dev/null) || renderer_memory_parts=unknown
  case "$renderer_peak" in ''|*[!0-9]*) renderer_peak=unknown ;; esac
  case "$renderer_oom" in ''|*[!0-9]*) renderer_oom=unknown ;; esac
  case "$renderer_cpu" in ''|*[!0-9]*) renderer_cpu=unknown ;; esac
  renderer_elapsed=$((renderer_now-renderer_stage_started))
  printf 'RENDERER_METRIC stage=%s elapsed_seconds=%s memory_peak_bytes=%s oom_kill=%s cpu_usage_usec=%s io_read_write_bytes=%s sampled_temporary_bytes=%s sampled_memory_anon_file_shmem_bytes=%s\n' \
    "$renderer_stage" "$renderer_elapsed" "$renderer_peak" "$renderer_oom" "$renderer_cpu" "$renderer_io" "$renderer_temporary" "$renderer_memory_parts" >> "$renderer_log"
  emit_observation 'RENDERER_METRIC stage=%s elapsed_seconds=%s\n' "$renderer_stage" "$renderer_elapsed"
  emit_observation 'RENDERER_BOUNDARY stage=%s epoch_seconds=%s memory_peak_bytes=%s oom_kill=%s cpu_usage_usec=%s io_read_write_bytes=%s sampled_temporary_bytes=%s sampled_memory_anon_file_shmem_bytes=%s\n' \
    "$renderer_stage" "$renderer_now" "$renderer_peak" "$renderer_oom" "$renderer_cpu" "$renderer_io" "$renderer_temporary" "$renderer_memory_parts"
  renderer_stage_started=$renderer_now
}
# Use the same confined Perl as the output probe. Try every file and
# ignore only missing files (a job may have no input PDFs).
remove_files() {
  /usr/bin/perl -e '
    my $failed = 0;
    for my $file (@ARGV) {
      next if unlink($file) || $!{ENOENT};
      warn "Cannot remove $file: $!\n";
      $failed = 1;
    }
    exit $failed;
  ' -- "$@"
}
# TeX may need /work/output/compile.log itself when the entrypoint is
# compile.tex. Keep renderer output private until every TeX pass has exited.
publish_renderer_log() {
  status=$?
  trap - EXIT
  record_stage || true
  case "$renderer_oom_start:$renderer_oom" in *unknown*|:*|*:) ;; *)
    if [ "$renderer_oom" -gt "$renderer_oom_start" ] &&
       [ "${preview_failure_oom_baseline:-unknown}" != "$renderer_oom_start" ]; then
      printf '%s\n' 'renderer: memory limit exceeded' >> "$renderer_log"
      status=84
    fi ;;
  esac
  [ ! -d /work/output/compile.log ] || exit 80
  # A file moved from /tmp keeps its tmpfs ACL, so the host worker cannot read
  # it through a rootless Docker bind mount. Create the replacement inside the
  # output tree to inherit that tree's default ACL before publishing it.
  publish_log_tmp=$(mktemp /work/output/.renderer-compile.XXXXXXXX) || exit 80
  if ! cat "$renderer_log" > "$publish_log_tmp" ||
     ! chmod 0660 "$publish_log_tmp" ||
     ! mv -f -- "$publish_log_tmp" /work/output/compile.log; then
    remove_files "$publish_log_tmp"
    exit 80
  fi
  exit "$status"
}
trap publish_renderer_log EXIT
entrypoint=${LATEX_ENTRYPOINT:-main.tex}
case "$entrypoint" in /*|*\\*|*[[:cntrl:]]*) printf '%s\n' 'renderer: invalid entrypoint' >> "$renderer_log"; exit 78 ;; esac
case "/$entrypoint/" in */../*|*/./*|*//*) printf '%s\n' 'renderer: invalid entrypoint' >> "$renderer_log"; exit 78 ;; esac
case "$entrypoint" in *.[tT][eE][xX]) ;; *) printf '%s\n' 'renderer: invalid entrypoint' >> "$renderer_log"; exit 78 ;; esac
output_name=${entrypoint##*/}
output_name=${output_name%.*}.pdf
outputs=${LATEX_OUTPUTS:-pdf}
render_stage=${LATEX_RENDER_STAGE:-all}
case "$render_stage" in all|pdf|svg) ;; *) exit 78 ;; esac
case "$outputs" in
  pdf) svg_requested=false ;;
  pdf,svg|svg,pdf) svg_requested=true ;;
  *) printf '%s\n' 'renderer: outputs must be pdf or pdf,svg' >> "$renderer_log"; exit 78 ;;
esac

canonical_pdf=/work/output/result.pdf
if [ "$render_stage" = svg ]; then
  [ "$svg_requested" = true ] || exit 78
  canonical_pdf=/work/pdf/result.pdf
  [ -f "$canonical_pdf" ] && [ -f /work/pdf/result.synctex.gz ] || exit 79
else

if [ "$render_stage" = pdf ] && [ "$outputs" = pdf ] &&
   [ "${LATEX_FIRST_PREVIEW:-eager}" = deferred ] && [ "${LATEX_REUSE_INPUT_CHECKS:-0}" = 1 ]; then
  emit_observation 'RENDERER_INPUT_CHECKS warm\n'
  # The Worker matched a successful preview on this Runtime with identical
  # media inputs. The compiler still starts with an empty output directory.
  printf '%s\n' 'renderer: work cache used (input media checks)' >> "$renderer_log"
else
  emit_observation 'RENDERER_INPUT_CHECKS cold\n'
  # Parse hostile image/PDF metadata inside this sandbox before TeX sees it.
  if ! timeout -s TERM -k 2 30 sh -c "find /work/input -type f \( -iname '*.png' -o -iname '*.jpg' -o -iname '*.jpeg' \) -print0 | xargs -0 -r identify -format '%w %h\\n' --" > /tmp/image-dimensions; then
    printf '%s\n' 'renderer: input image metadata validation failed' >> "$renderer_log"
    exit 73
  fi
  if ! awk '{p=$1*$2; if ($1>20000 || $2>20000 || p>50000000) exit 1; total+=p} END {if(total>100000000) exit 1}' /tmp/image-dimensions; then
    printf '%s\n' 'renderer: input image pixel limit exceeded' >> "$renderer_log"
    exit 74
  fi

  : > /tmp/pdf-pages
  find /work/input -type f -iname '*.pdf' -print | while IFS= read -r input_pdf; do
    if ! timeout -s TERM -k 2 10 pdfinfo "$input_pdf" > /tmp/pdf-info; then exit 75; fi
    pages=$(awk '/^Pages:/ {print $2}' /tmp/pdf-info)
    case "$pages" in ''|*[!0-9]*) exit 75 ;; esac
    if [ "$pages" -gt 100 ] || ! awk '/^Page size:/ {if($3>20000 || $5>20000) exit 1}' /tmp/pdf-info; then exit 76; fi
    printf '%s\n' "$pages" >> /tmp/pdf-pages
    # Older workers and standalone runs may only mount /work/input.
    xref_pdf=/mnt/input/${input_pdf#/work/input/}
    if ! [ "$xref_pdf" -ef "$input_pdf" ]; then xref_pdf=$input_pdf; fi
    if ! timeout -s TERM -k 2 10 qpdf --show-xref "$xref_pdf" > /tmp/pdf-xref; then exit 77; fi
    if ! awk 'NR>100000 {exit 1}' /tmp/pdf-xref; then exit 76; fi
  done || {
    case $? in
      77) printf '%s\n' 'renderer: qpdf could not check the input PDF' >> "$renderer_log" ;;
      *) printf '%s\n' 'renderer: input PDF complexity limit exceeded' >> "$renderer_log" ;;
    esac
    exit 76
  }
  if ! awk '{total+=$1} END {if(total>100) exit 1}' /tmp/pdf-pages; then
    printf '%s\n' 'renderer: total input PDF page limit exceeded' >> "$renderer_log"
    exit 76
  fi
  remove_files /tmp/image-dimensions /tmp/pdf-pages /tmp/pdf-info /tmp/pdf-xref
fi
unset LATEX_REUSE_INPUT_CHECKS

record_stage
renderer_stage=compile
compile_status=0
run_latex() {
  timeout -s TERM -k 2 "$1" latexmk -norc -r /opt/renderer/latexmkrc "$latexmk_mode" -interaction=nonstopmode -halt-on-error \
    -file-line-error -recorder -synctex=1 -outdir=/work/output ${2:+-g} "/work/input/$entrypoint"
}

# Let latexmk discover dependencies from this revision's fresh auxiliary files.
run_latex 300 "" >> "$renderer_log" 2>&1 || compile_status=$?

if [ "$compile_status" -ne 0 ]; then
  if [ "$compile_status" -eq 124 ] || [ "$compile_status" -eq 137 ]; then
    printf '%s\n' 'renderer: LaTeX compile timed out' >> "$renderer_log"
    exit 81
  fi
  exit "$compile_status"
fi
observe_resources "/work/output/${output_name%.pdf}.fls"

if [ ! -f "/work/output/$output_name" ]; then
  printf '%s\n' 'renderer: entrypoint PDF was not produced' >> "$renderer_log"
  exit 70
fi

# result.tex already produces the canonical name; mv would fail on itself.
if [ "$output_name" != result.pdf ]; then
  mv "/work/output/$output_name" /work/output/result.pdf
fi
synctex_name=${output_name%.pdf}.synctex.gz
if [ "$svg_requested" = true ]; then
  if [ ! -f "/work/output/$synctex_name" ]; then
    printf '%s\n' 'renderer: SyncTeX map was not produced' >> "$renderer_log"
    exit 79
  fi
  if [ "$synctex_name" != result.synctex.gz ]; then
    mv "/work/output/$synctex_name" /work/output/result.synctex.gz
  fi
fi
set +e
record_stage
renderer_stage=pdfinfo
timeout -s TERM -k 2 10 pdfinfo -f 1 -l 100 -box /work/output/result.pdf > /tmp/output-pdf-info
pdfinfo_status=$?
set -e
if [ "$pdfinfo_status" -eq 124 ] || [ "$pdfinfo_status" -eq 137 ]; then
  printf '%s\n' 'renderer: PDF preview inspection timed out' >> "$renderer_log"
  exit 82
fi
if [ "$pdfinfo_status" -ne 0 ]; then
  printf '%s\n' 'renderer: PDF preview inspection failed' >> "$renderer_log"
  exit 71
fi
pages=$(awk '/^Pages:/ {print $2}' /tmp/output-pdf-info)
case "$pages" in
  ''|*[!0-9]*) exit 71 ;;
esac
if [ "$pages" -lt 1 ] || [ "$pages" -gt 100 ]; then
  printf '%s\n' 'renderer: PDF page limit exceeded' >> "$renderer_log"
  exit 72
fi

# Store only displayed MediaBox dimensions in points. Missing information
# stays unknown, including on Runtimes without numbered page metadata.
page_sizes=$(LC_ALL=C awk -v pages="$pages" '
  $1=="Page" && $2~/^[0-9]+$/ && $3=="MediaBox:" && NF==7 {
    w[$2]=$6-$4; h[$2]=$7-$5
  }
  $1=="Page" && $2~/^[0-9]+$/ && $3=="rot:" && $4~/^(0|90|180|270)$/ {
    rotation[$2]=$4
  }
  END {
    for (i=1;i<=pages;i++) {
      if (i>1) sizes=sizes ","
      if (!(i in rotation) || !(w[i]>0 && h[i]>0 && w[i]<=1000000 && h[i]<=1000000)) {
        sizes=sizes "null"; continue
      }
      turned=(rotation[i]==90 || rotation[i]==270)
      sizes=sizes sprintf("{\"width\":%.2f,\"height\":%.2f}",turned?h[i]:w[i],turned?w[i]:h[i])
      known=1
    }
    if (known) printf ",\"pageSizes\":[%s]",sizes
  }
' /tmp/output-pdf-info)

case "${LATEX_FIRST_PREVIEW:-eager}" in
  eager) ;;
  deferred)
    [ "$render_stage" = pdf ] && [ "$outputs" = pdf ] || exit 78
    printf '{"schemaVersion":2,"pages":%s,"dpi":150,"firstPage":"on-demand"%s}\n' "$pages" "$page_sizes" > /work/output/.preview-info.json
    # Publish the private receipt after TeX exits so it is invisible to TeX.
    (set -C; printf 1 > /work/output/.input-checks) 2>/dev/null || true
    exit 0
    ;;
  *) exit 78 ;;
esac

record_stage || true
renderer_stage=preview
if [ "$render_stage" = pdf ] && [ "$svg_requested" = true ]; then
  # Keep incomplete PNG data out of the artifact path. The staging bind mount
  # supplies the ACL the Worker needs to read a successfully published PNG.
  preview_file=/work/output/previews/page-1.png
  if preview_tmp=$(mktemp /work/output/previews/.renderer-page-1.XXXXXXXX) &&
     timeout -s TERM -k 2 60 pdftoppm -f 1 -l 1 -singlefile -png -r 150 \
       "$canonical_pdf" > "$preview_tmp" 2>> "$renderer_log" &&
     [ "$(od -An -tx1 -N8 "$preview_tmp")" = ' 89 50 4e 47 0d 0a 1a 0a' ] &&
     chmod 0660 "$preview_tmp" &&
     mv -fT -- "$preview_tmp" "$preview_file" 2>> "$renderer_log"; then
    printf '{"schemaVersion":1,"pages":%s,"dpi":150%s}\n' "$pages" "$page_sizes" > /work/output/.preview-info.json
  else
    if [ -n "$preview_tmp" ]; then remove_files "$preview_tmp" || true; fi
    printf '%s\n' 'renderer: initial PNG preview unavailable; this page can be requested again' >> "$renderer_log"
    printf '{"schemaVersion":2,"pages":%s,"dpi":150,"firstPage":"on-demand"%s}\n' "$pages" "$page_sizes" > /work/output/.preview-info.json
    # The OOM count was sampled after PDF validation and before rasterization.
    # Leave any earlier OOM failure to the EXIT trap.
    preview_failure_oom_baseline=$renderer_oom
  fi
  exit 0
fi
set +e
timeout -s TERM -k 2 60 pdftoppm -f 1 -l 1 -singlefile -png -r 150 /work/output/result.pdf /work/output/previews/page-1 >> "$renderer_log"
preview_status=$?
set -e
if [ "$preview_status" -eq 124 ] || [ "$preview_status" -eq 137 ]; then
  printf '%s\n' 'renderer: PDF preview timed out' >> "$renderer_log"
  exit 82
fi
if [ "$preview_status" -ne 0 ]; then
  exit "$preview_status"
fi

# Poppler pads page numbers to the document's page-count width. Keep the
# public preview names independent of page count (page-1.png, not page-01.png).
for preview in /work/output/previews/page-*.png; do
  [ -f "$preview" ] || continue
  number=${preview##*/}
  number=${number#page-}
  number=${number%.png}
  number=$(printf '%s\n' "$number" | sed 's/^0*//')
  case "$number" in ''|*[!0-9]*) exit 72 ;; esac
  target="/work/output/previews/page-$number.png"
  if [ "$preview" != "$target" ]; then
    mv "$preview" "$target"
  fi
done
printf '{"schemaVersion":1,"pages":%s,"dpi":150%s}\n' "$pages" "$page_sizes" > /work/output/.preview-info.json

fi
[ "$render_stage" != pdf ] || exit 0

if [ "$svg_requested" = true ]; then
  capture_root=/tmp/svg-capture
  capture=$capture_root/output
  record_stage
  renderer_stage=svg_capture
  if [ -e "$capture_root" ] || [ -L "$capture_root" ]; then
    find "$capture_root" -delete
  fi
  mkdir -p "$capture"
  prepare_output_dirs "$capture"
  # Pass the validated path as data. The wrapper reads it with inert catcodes.
  # TeX searches the output directory before the current directory.
  printf '%s\n' "/work/input/$entrypoint" > "$capture/renderer-entrypoint.path"
  # Stay in /work/input, as for the PDF, so every relative file name resolves
  # the same way. TeX writes only below -outdir.
  set +e
  timeout -s TERM -k 2 "${SVG_CONVERSION_TIMEOUT_SECONDS:-120}" \
    latexmk -norc -r /opt/renderer/latexmkrc "$latexmk_mode" -interaction=nonstopmode \
      -halt-on-error -file-line-error -recorder -jobname=objects \
      -outdir="$capture" /opt/renderer/svg-wrapper.tex \
    >> "$renderer_log" 2>&1
  capture_status=$?
  set -e
  if [ "$render_stage" = svg ]; then observe_resources "$capture/objects.fls"; fi
  if [ "$capture_status" -eq 124 ] || [ "$capture_status" -eq 137 ]; then
    printf '%s\n' 'renderer: SVG capture timed out' >> "$renderer_log"
    exit 83
  fi
  # Without formulas or diagrams TeX writes no PDF, which latexmk reports as a
  # failure. The wrapper fills objects.done only when the last TeX pass reached
  # the end of the document, so an error still counts as a failure.
  if [ "$capture_status" -ne 0 ] && [ -s "$capture/objects.done" ] &&
     [ -f "$capture/objects.meta" ] && [ ! -s "$capture/objects.meta" ] &&
     [ ! -e "$capture/objects.pdf" ]; then
    printf '%s\n' 'renderer: the document has no formulas or diagrams to export as SVG' >> "$renderer_log"
    capture_status=0
  fi
  if [ "$capture_status" -ne 0 ] || [ ! -f "$capture/objects.meta" ]; then
    printf '%s\n' 'renderer: SVG capture failed' >> "$renderer_log"
    exit 79
  fi
  record_stage
  renderer_stage=svg_export
  set +e
  timeout -s TERM -k 2 "${SVG_CONVERSION_TIMEOUT_SECONDS:-120}" \
    /opt/renderer/export-svg.pl "$capture/objects.pdf" "$capture/objects.meta" \
      "$canonical_pdf" /work/output/svg \
    >> "$renderer_log" 2>&1
  export_status=$?
  set -e
  if [ "$export_status" -eq 124 ] || [ "$export_status" -eq 137 ]; then
    printf '%s\n' 'renderer: SVG conversion timed out' >> "$renderer_log"
    exit 83
  fi
  if [ "$export_status" -ne 0 ]; then
    exit "$export_status"
  fi
fi
