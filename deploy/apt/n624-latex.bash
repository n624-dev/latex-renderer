_n624_latex_server_completion() {
  local words
  case "$COMP_CWORD:${COMP_WORDS[1]}:${COMP_WORDS[2]}" in
    1:*) words="server admin jobs projects source menu" ;;
    2:admin:*) words="users service-accounts api-keys jobs sources notifications tex system backup ticket-keys update audit auth worker maintenance --json --format --help" ;;
    3:admin:api-keys) words="list get create rotate revoke --help" ;;
    3:admin:users) words="list get create update enable disable set-password unlink-identity requests --help" ;;
    3:admin:service-accounts) words="list get create update enable disable delete --help" ;;
    3:admin:jobs) words="list get download delete bulk-delete cancel retry retry-svg render-targets render-capabilities --help" ;;
    3:admin:sources) words="list get download delete create render reference --help" ;;
    3:admin:notifications) words="list get seen --help" ;;
    3:admin:tex) words="history operation status images languages country policy apply rollback packages fonts --help" ;;
    3:admin:system) words="status config font-updates set-font-updates plan-retention apply-retention --help" ;;
    3:admin:backup) words="status create verify retention --help" ;;
    3:admin:ticket-keys) words="list revoke --help" ;;
    4:admin:users) [[ ${COMP_WORDS[3]} == requests ]] || return
      words="list approve decline --help" ;;
    *:admin:system) [[ ${COMP_WORDS[3]} == apply-retention ]] || return
      words="outputs sources --user --cursor --plan-hash --reason --yes --help" ;;
    *:admin:backup) [[ ${COMP_WORDS[3]} == retention ]] || return
      words="--max-age-days --max-generations --max-total-bytes set --reason --preview-token --yes --help" ;;
    *:admin:api-keys)
      case "${COMP_WORDS[3]}" in
        rotate|revoke) words="--yes --help" ;;
        create) words="--name --scope --service-account --expires-at --help" ;;
        *) return ;;
      esac ;;
    2:jobs:*) words="list get download cancel retry retry-svg manifest compare delete --help" ;;
    2:projects:*) words="list get jobs source create rename delete save render final mark-final unmark-final retention set-retention storage protect unprotect plan-cleanup cleanup cleanup-status --help" ;;
    2:source:*) words="list get download upload --help" ;;
    3:jobs:download) words="--output --pdf-only --include-source --bundle --preview-page --json --help" ;;
    3:jobs:delete|3:projects:delete) words="--yes --json --help" ;;
    3:server:ticket-keys) words="status rotate remove --help" ;;
    3:server:restore) words="preview apply recover --help" ;;
    3:server:config) words="list get status schema preview apply recover ingress-policy backup-retention hostname --help" ;;
    *:server:ticket-keys)
      case "${COMP_WORDS[3]}" in
        rotate|remove) words="--reason --approval --format" ;;
        status) words="--format" ;;
        *) return ;;
      esac ;;
    5:server:restore) [[ ${COMP_WORDS[3]} == apply ]] || return
      words="--approval" ;;
    *:server:config)
      case "${COMP_WORDS[3]}" in
        backup-retention) words="--max-age-days --max-generations --max-total-bytes --confirm --create --format --help" ;;
        apply) words="--set --reset --scope --file --reason --format --approval --help" ;;
        *) return ;;
      esac ;;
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
