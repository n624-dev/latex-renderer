#!/usr/bin/env bash

# The host script supplies guest, boot_identity, and restart_host.
wait_for_boot() {
    local previous=${1:-} current deadline=$((SECONDS + 150))
    while (( SECONDS < deadline )); do
        if current=$(boot_identity 2>/dev/null) && [[ -n "$current" && "$current" != "$previous" ]] &&
            guest systemctl is-active --quiet stage0-record.service 2>/dev/null; then
            printf '%s\n' "$current"
            return
        fi
        sleep 2
    done
    echo 'Timed out waiting for a fresh systemd boot and the host test units.' >&2
    return 1
}

check_reboot() {
    local label=$1 before after marker
    local fixture=(/usr/bin/python3 -I -B -S /usr/local/lib/stage0-host-state.py)
    before=$(wait_for_boot)
    marker=$(guest "${fixture[@]}" seed)
    guest "${fixture[@]}" verify-first "$marker"

    restart_host

    after=$(wait_for_boot "$before")
    guest "${fixture[@]}" verify-second "$marker"
    local result="$label ($before → $after): fresh systemd PID 1, ordered unit runs, cleared /run, and persistent /opt, /etc, and /var verified."
    printf '%s\n' "$result"
    if [[ -n ${GITHUB_STEP_SUMMARY:-} ]]; then
        printf '%s\n' "$result" >> "$GITHUB_STEP_SUMMARY"
    fi
}
