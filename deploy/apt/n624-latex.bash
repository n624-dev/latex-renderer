_n624_latex_server_completion() {
  local words
  case "$COMP_CWORD:${COMP_WORDS[1]}:${COMP_WORDS[2]}" in
    1:*) words="server" ;;
    2:server:*) words="setup ai config auth notifications ticket-keys restore recovery update-preflight updater-bootstrap" ;;
    3:server:notifications) words="status set test disable --help" ;;
    4:server:notifications)
      case "${COMP_WORDS[3]}" in
        set|test|disable) words="webhook smtp" ;;
        *) return ;;
      esac ;;
    5:server:notifications)
      case "${COMP_WORDS[3]}:${COMP_WORDS[4]}" in
        set:webhook|set:smtp) words="--stdin" ;;
        disable:webhook|disable:smtp) words="--yes" ;;
        *) return ;;
      esac ;;
    3:server:ai|3:server:chatgpt) words="https --help --connect --skip --status --stop --retire-key" ;;
    *:server:ai|*:server:chatgpt)
      if [[ ${COMP_WORDS[3]} == https ]]; then
        if [[ $COMP_CWORD == 4 ]]; then words="status enable disable --help"; else words="--json --approval"; fi
      else
        # Bash splits an HTTPS origin at each colon by default.
        [[ ${COMP_WORDS[3]} == --connect ]] || return
        case "$COMP_CWORD" in
          5) [[ ${COMP_WORDS[4]} =~ ^[\'\"]?https:// ]] || return ;;
          7|9) [[ ${COMP_WORDS[4]} == https && ${COMP_WORDS[5]} == : && ${COMP_WORDS[6]} == //* ]] || return
               [[ $COMP_CWORD == 7 || ${COMP_WORDS[7]} == : ]] || return ;;
          *) return ;;
        esac
        words="--rotate-agent-key"
      fi ;;
    *) return ;;
  esac
  mapfile -t COMPREPLY < <(compgen -W "$words" -- "${COMP_WORDS[COMP_CWORD]}")
}
complete -o default -F _n624_latex_server_completion n624-latex
