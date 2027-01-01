#!/usr/bin/env bash
set -euo pipefail

fixture_dir=$(cd -- "$(dirname -- "$0")" && pwd)
# shellcheck source=deploy/ci/test-hosts/check-reboot.sh
source "$fixture_dir/check-reboot.sh"

label=$1
base_image=$2
mode=${3:-}
network=(--network none)
build=()
if [[ -n $mode ]]; then
    [[ $mode == classic || $mode == compact ]]
    [[ $RUNNER_ENVIRONMENT == github-hosted && $GITHUB_ACTIONS == true ]]
    build=(--build-arg TRANSITION=yes)
    network=(--network bridge --add-host latex-renderer-ci.test:127.0.0.1 --add-host api.github.com:host-gateway)
fi
if [[ ! "$base_image" =~ @sha256:[0-9a-f]{64}$ ]]; then
    echo 'The container test host requires a digest-pinned base image.' >&2
    exit 1
fi

name="stage0-host-$(cat /proc/sys/kernel/random/uuid)"
image="stage0-test-host:$name"

run_docker() {
    local limit=$1
    shift
    timeout --kill-after=5s "$limit" docker "$@"
}

stage=build
if [[ ${HTTPS_CONFIG_RECOVERY:-false} == true ]]; then
    # Only the allowlisted artifact can leave this guest, including on failure.
    exec >/dev/null 2>&1
elif [[ ${HTTPS_PREDECESSOR_GUEST:-false} == true ]]; then
    # Only the two public guest records may reach the job log. In particular
    # the deployment helper can report failures on stdout as well as stderr.
    exec 2>/dev/null > >(
        flags='"prerequisitesOnly":true,"published":false,"qualified":false'
        builds='^https-builds-guest \{'
        builds+=$flags
        builds+=',"phase":"(pause|apply)","predecessorGuest":true,"architecture":"(amd64|arm64)"'
        builds+=',"receipt":"sha256:[a-f0-9]{64}","previous":"sha256:[a-f0-9]{64}","current":"sha256:[a-f0-9]{64}"\}$'
        restore='^https-encrypted-restore \{"architecture":"(amd64|arm64)","version":"1\.13\.0-rc\.[1-9][0-9]*"'
        restore+=',"commit":"[a-f0-9]{40}","digest":"sha256:[a-f0-9]{64}","recovery":"rp-[0-9]{13}-[a-f0-9]{12}"'
        restore+=',"ciphertext":"[a-f0-9]{64}","sqliteUserVersion":[0-9]+,"schema":[0-9]+,"storageFiles":[0-9]+'
        restore+=',"database":true,"ownerLogin":true,"logout":true,"freshRender":true,'
        LC_ALL=C grep --line-buffered -aE -e "$builds" -e "$restore$flags"'\}$'
    )
fi
copy_evidence() {
    # Replace the previous copy only with complete records from this boot.
    guest head -c 16385 /var/lib/transition.jsonl > "$evidence.next" &&
        (( $(wc -c < "$evidence.next") <= 16384 )) &&
        jq -e . "$evidence.next" >/dev/null &&
        mv "$evidence.next" "$evidence"
}

transition_failure() {
    local status=$1 evidence="$RUNNER_TEMP/transition.jsonl" failure
    if [[ ${HTTPS_PREDECESSOR_GUEST:-false} == true || ${HTTPS_CONFIG_RECOVERY:-false} == true ]]; then
        # A failed preparation can have decrypted files and a live listener.
        # Export only fixed stage names, never guest diagnostics or partial JSONL.
        local detail
        if [[ $stage == pause || $stage == apply ]]; then
            if ! detail=$(guest head -c 64 /run/transition-stage 2>/dev/null); then
                stage=$stage/marker-unavailable
                detail=
            elif [[ -z $detail ]]; then
                stage=$stage/marker-empty
            fi
            case "$detail" in
                candidate-verification|https-builds-verification|fence|fenced-boot|preflight-retry)
                    stage=$stage/$detail ;;
                https-trial-smoke-*|config-smoke-*)
                    if [[ $stage == apply && ( ( ${HTTPS_PREDECESSOR_GUEST:-false} == true && $detail == https-trial-smoke-* ) ||
                        ( ${HTTPS_CONFIG_RECOVERY:-false} == true && $detail == config-smoke-* ) ) ]]; then
                        case "${detail#*-smoke-}" in
                            credentials-cleanup|credentials-create|login|render|artifacts|job-cleanup|revocation)
                                stage=$stage/$detail ;;
                        esac
                    fi ;;
                ingress-*)
                    if [[ $stage == apply && ${HTTPS_CONFIG_RECOVERY:-false} == true ]] &&
                        printf '%s' "$detail" | /usr/bin/python3 -I -B -S "$fixture_dir/transition_failure.py" ingress-stage; then
                        stage=$stage/$detail
                    fi ;;
                https-stage|https-bootstrap|https-preflight|https-historical|https-deb|https-deb-file|https-deb-owner|https-deb-mode|https-deb-match|https-dpkg|https-extract|https-payload|https-launcher|\
                https-policy|https-verifier|https-maintenance|https-transfer|https-dispatch|https-updater|https-apply|https-deployed|\
                https-publication|https-runtime|https-trial|https-rebind|https-restart|https-manager-socket|https-units-ready|\
                https-trial-check|https-controller|https-image-node|https-update-node|https-manager-pids|\
                https-trial-smoke|https-post-smoke|https-trial-lock|https-confirm|https-host-recheck|https-inventory|https-notify|https-recovery|\
                https-point-create|https-point-check|https-serving|https-snapshot|https-decrypt|https-tls|\
                https-seed|https-services|https-gateway|https-gateway-pid|https-gateway-cwd|https-gateway-exe|\
                https-gateway-owner|https-gateway-unit|https-gateway-proc|https-gateway-activation-tcp|https-gateway-systemd-fd|\
                https-gateway-tcp|https-gateway-fd|https-gateway-inode|https-ingress-files|https-ingress-confirm|\
                https-listener|https-routes|https-recheck|https-cleanup)
                    if [[ ${HTTPS_PREDECESSOR_GUEST:-false} == true ]]; then stage=$stage/$detail; fi ;;
                bootstrap|controller-apply|runtime-rebuild|candidate-smoke|config-fixture|config-smoke|config-resume|config-applied|config-pause|config-context|\
                https-pair|https-pair-runtime|https-pair-template|https-pair-controls|https-pair-readers|https-pair-guard|https-pair-recheck|\
                config-enable|config-services|config-runtime|config-recording|config-guest|config-lock|config-release|config-access|\
                config-selection|config-sample|config-environment|config-installation|config-unit|config-nginx|config-service|\
                config-service-state|config-service-reload|config-service-pid|config-service-pre|config-service-start|config-service-hup|\
                config-classify|config-pair|config-tls|config-worker|config-files|config-intent|config-routes|\
                config-inspect|config-seed|config-journal|config-rejection|config-recheck|config-binding|config-append|\
                config-stop)
                    if [[ ${HTTPS_CONFIG_RECOVERY:-false} == true ]]; then stage=$stage/$detail; fi ;;
            esac
        fi
        jq -cn --arg stage "$stage" --argjson status "$status" '{phase:"failed",$stage,$status}' >> "$evidence"
        return
    fi
    if [[ ${HOSTNAME_ACCEPTANCE:-false} == true && ($stage == hostname || $stage == evidence) ]]; then
        # Never relay the terminal, journal, HTTP data or guest logs after sign-in.
        jq -cn --arg stage "$stage" --argjson status "$status" '{phase:"failed",$stage,$status}' >> "$evidence"
        return
    fi
    guest cat /run/ci-release-failure > "$RUNNER_TEMP/ci-release-failure" 2>/dev/null || true
    copy_evidence 2>/dev/null || true
    rm -f "$evidence.next"
    if ! failure=$(run_docker 15s exec -i "$name" /usr/bin/python3 -I -B -S - "$stage" "$status" \
        < "$fixture_dir/transition_failure.py" 2>/dev/null) || [[ -z $failure ]]; then
        failure=$(jq -cn --arg stage "$stage" --argjson status "$status" \
            '{phase:"failed", $stage, $status, units:[], journal:[]}')
    fi
    printf '%s\n' "$failure" >> "$evidence"
    run_docker 15s exec -i "$name" /usr/bin/python3 -I -B -S - logs \
        < "$fixture_dir/transition_failure.py" >&2 || true
}

cleanup() {
    local status=$? cleanup_start=$SECONDS
    if (( status != 0 )) && [[ -n $mode ]]; then
        transition_failure "$status" || true
    elif (( status != 0 )); then
        run_docker 10s logs --tail 80 "$name" >&2 || true
        guest journalctl -b -u stage0-prepare -u stage0-record --no-pager -n 40 >&2 || true
    fi
    local removed=true guest_removed=true volumes_removed=true guest_status=0 volume_status=0
    run_docker 10s rm -f "$name" >/dev/null 2>&1 || guest_status=$?
    if (( guest_status != 0 )); then guest_removed=false; fi
    local volume_step=volumes volume_limit=30s remaining verify_volumes=false
    if [[ -n $mode && ${HOSTNAME_ACCEPTANCE:-false} == true && ($stage == hostname || $stage == evidence) ]]; then
        volume_limit=90s
        verify_volumes=true
    elif [[ $stage == font-inspection || ${HTTPS_CONFIG_RECOVERY:-false} == true || ${HTTPS_PREDECESSOR_GUEST:-false} == true ]]; then
        # Charge failure collection and guest removal against the 150s grace.
        # Reserve 5s for KILL, 15s each for ls and image rm, and 10s slack.
        local budget=$((105 - (SECONDS - cleanup_start)))
        if (( budget > 90 )); then budget=90; fi
        if (( budget < 1 )); then budget=1; fi
        volume_limit=${budget}s
        verify_volumes=true
    fi
    run_docker "$volume_limit" volume rm "$name-opt" "$name-etc" "$name-var" >/dev/null 2>&1 || volume_status=$?
    if [[ $verify_volumes == true ]] && (( volume_status == 0 )); then
        volume_step=volume-check
        remaining=$(run_docker 10s volume ls --quiet --filter "name=$name-" 2>/dev/null) || volume_status=$?
        if (( volume_status == 0 )) && [[ -n $remaining ]]; then volume_status=1; fi
    fi
    if (( volume_status != 0 )); then volumes_removed=false; fi
    if [[ $guest_removed == false || $volumes_removed == false ]]; then removed=false; fi
    if [[ ${HTTPS_PREDECESSOR_GUEST:-false} == true || ${HTTPS_CONFIG_RECOVERY:-false} == true ]]; then
        local image_status=0 files_status=0 detail
        run_docker 10s image rm "$image" >/dev/null 2>&1 || image_status=$?
        if [[ ${HTTPS_CONFIG_RECOVERY:-false} == true ]]; then
            rm -f "$RUNNER_TEMP/config-recovery.jsonl" "$RUNNER_TEMP/config-recovery.jsonl.next" || files_status=$?
        else
            rm -f "$RUNNER_TEMP/serving-a.jsonl" "$RUNNER_TEMP/serving-a.jsonl.next" || files_status=$?
        fi
        if (( image_status != 0 || files_status != 0 )) || [[ $removed == false ]]; then
            # Preserve the terminal destroy failure even on multiple faults.
            for detail in guest "$volume_step" image files; do
                local code
                case "$detail" in
                    guest) code=$guest_status ;;
                    volumes|volume-check) code=$volume_status ;;
                    image) code=$image_status ;;
                    files) code=$files_status ;;
                esac
                if (( code != 0 )); then
                    if (( code == 124 )); then detail=$detail-timeout; fi
                    printf '{"phase":"failed","stage":"destroy/%s","status":1}\n' "$detail" >> "$RUNNER_TEMP/transition.jsonl"
                fi
            done
            echo '{"phase":"failed","stage":"destroy","status":1}' >> "$RUNNER_TEMP/transition.jsonl"
            exit 1
        fi
        echo '{"phase":"destroyed","guest":true,"volumes":true,"image":true}' >> "$RUNNER_TEMP/transition.jsonl" || exit 1
        exit "$status"
    fi
    run_docker 10s image rm "$image" >/dev/null 2>&1 || true
    if [[ $removed == false && (${HOSTNAME_ACCEPTANCE:-false} == true || $stage == font-inspection) ]]; then
        if [[ $stage == font-inspection && $guest_removed == false ]]; then
            if (( guest_status == 124 )); then
                echo 'destroy-guest-timeout' >&2
            else
                echo 'destroy-guest-failed' >&2
            fi
        fi
        if (( volume_status == 124 )); then
            echo 'destroy-volume-timeout' >&2
        elif (( volume_status != 0 )); then
            echo 'destroy-volume-failed' >&2
        fi
        printf '{"phase":"failed","stage":"destroy","status":1,"guest":%s,"volumes":%s}\n' \
            "$guest_removed" "$volumes_removed" >> "$RUNNER_TEMP/transition.jsonl"
        exit 1
    fi
}
trap cleanup EXIT
if [[ -n $mode ]]; then trap 'exit 124' TERM; fi

guest() {
    run_docker 10s exec "$name" "$@"
}

boot_identity() {
    # The host PID can be reused. The record unit runs once per systemd boot.
    local started_at invocation_id
    started_at=$(run_docker 10s inspect --format '{{.State.StartedAt}}' "$name") || return 1
    invocation_id=$(guest systemctl show --property=InvocationID --value stage0-record.service) || return 1
    [[ -n "$started_at" && -n "$invocation_id" ]] || return 1
    printf '%s/%s\n' "$started_at" "$invocation_id"
}

check_mounts() {
    local directory
    for directory in /opt /etc /var; do
        if ! guest mountpoint --quiet "$directory"; then
            echo "The test host requires a persistent volume at $directory." >&2
            return 1
        fi
    done
    if [[ $(guest findmnt --raw --noheadings --mountpoint /run --output FSTYPE) != tmpfs ]]; then
        echo 'The test host requires a tmpfs mount at /run.' >&2
        return 1
    fi
}

restart_host() {
    run_docker 45s stop "$name" >/dev/null
    # Per reboot(2), poweroff in a PID namespace terminates init with SIGINT (128 + 2).
    if [[ $(run_docker 10s inspect --format '{{.State.ExitCode}}' "$name") != 130 ]]; then
        echo 'systemd did not stop the container cleanly.' >&2
        return 1
    fi
    run_docker 30s start "$name" >/dev/null
    check_mounts
}

run_docker 360s build "${build[@]}" --build-arg "BASE_IMAGE=$base_image" --tag "$image" "$fixture_dir"
stage=start
# systemd requires a writable cgroup hierarchy on the disposable runner.
run_docker 30s run -d --name "$name" "${network[@]}" --privileged --cgroupns private \
    --stop-timeout 30 --tmpfs /run:rw,nosuid,nodev,mode=0755 \
    --mount "type=volume,src=$name-opt,dst=/opt" \
    --mount "type=volume,src=$name-etc,dst=/etc" \
    --mount "type=volume,src=$name-var,dst=/var" \
    "$image" >/dev/null

test "$(guest uname -m)" = "$(uname -m)"
check_mounts
if [[ -n $mode ]]; then
    source "$fixture_dir/transition-container.sh"
    exit 0
fi
check_reboot "$label container on $(uname -m)"
guest /usr/bin/env -i PATH=/usr/bin:/usr/sbin:/bin:/sbin LANG=C.UTF-8 \
    /usr/bin/node /usr/local/lib/stage0-runuser.mjs
run_docker 30s cp "$(readlink -f "$(command -v node)")" "$name:/usr/local/lib/stage0-node"
run_docker 10s cp "$fixture_dir/../../scripts/privileged-runtime.py" "$name:/usr/local/lib/privileged-runtime.py"
run_docker 60s exec "$name" /usr/bin/python3 -I -B -S /usr/local/lib/stage0-transient.py
