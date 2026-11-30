#!/bin/sh
# Run the smoke script's PDF assertions against controlled command output.
run_smoke_container() (
  export SMOKE_OUTPUT=$2
  shift 2
  while [ "$1" != fixture-image ]; do
    case "$1" in
      --env) export "${2?}"; shift 2 ;;
      --mount)
        input=${2#type=bind,src=}
        input=${input%,dst=/work/input,readonly}
        shift 2
        ;;
      *) shift ;;
    esac
  done
  shift

  case "$LATEX_ENGINE" in
    uplatex|platex)
      grep -F 'title = {日本語文献の組版}' "$input/refs.bib" || exit 91
      grep -Fx 'Hello~\cite{qa}.' "$input/main.tex" || exit 91
      if grep -F '日本語文献の組版' "$input/main.tex"; then exit 91; fi
      title='日本語文献の組版'
      body='日本語の文書'
      ;;
    *) title='Biber QA'; body='' ;;
  esac
  case "$LATEX_ENGINE" in
    lualatex|xelatex)
      grep -F '\setmainfont{texgyrepagella-regular.otf}' "$input/main.tex" || exit 91
      grep -F 'BoldFont = texgyrepagella-bold.otf' "$input/main.tex" || exit 91
      grep -F 'ItalicFont = texgyrepagella-italic.otf' "$input/main.tex" || exit 91
      ;;
  esac

  if [ "$LATEX_ENGINE" = "$TEST_BAD_ENGINE" ] && [ "$TEST_MISSING" = title ]; then
    title='文字化けした書誌題名'
  fi
  mkdir "$SMOKE_OUTPUT/previews"
  printf '%s\n' fixture > "$SMOKE_OUTPUT/result.pdf"
  printf '%s\n' fixture > "$SMOKE_OUTPUT/previews/page-1.png"
  printf '%s\n' "Running '$LATEX_ENGINE -no-shell-escape " "Running 'biber " > "$SMOKE_OUTPUT/compile.log"
  printf '%s\n' 'Fixture Press' > "$SMOKE_OUTPUT/main.bbl"
  printf '%s\n' "$body" 'Hello [1].' "$title" > "$SMOKE_OUTPUT/mock-text"
  encoding_suffix=
  if [ "$LATEX_ENGINE" = xelatex ]; then encoding_suffix=-Identity-H; fi
  for face in Regular Bold Italic; do
    if [ "$LATEX_ENGINE" = "$TEST_BAD_ENGINE" ] && [ "$TEST_MISSING" = "$face" ]; then
      # A longer name containing the requested name must also be rejected.
      printf '%s\n' "ABCDEF+TeXGyrePagella-${face}Substitute$encoding_suffix CID Type 0C"
    else
      printf '%s\n' "ABCDEF+TeXGyrePagella-$face$encoding_suffix CID Type 0C"
    fi
  done > "$SMOKE_OUTPUT/mock-fonts"

  assertions=$(printf '%s\n' "$2" | sed '
    s|/opt/renderer/compile.sh|:|
    s|/work/output/|"$SMOKE_OUTPUT"/|g
    s|/tmp/smoke-|"$SMOKE_OUTPUT"/smoke-|g
  ')
  sh -ec '
    pdftotext() { cp "$SMOKE_OUTPUT/mock-text" "$4"; }
    pdffonts() { cat "$SMOKE_OUTPUT/mock-fonts"; }
  '"$assertions" # The child shell stops on the first failed assertion.
)
