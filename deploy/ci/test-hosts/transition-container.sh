# Sourced by container-restart.sh on a disposable hosted runner.
# shellcheck shell=bash disable=SC2034,SC2154 # Shares the caller's variables.
stage=boot
before=$(wait_for_boot)
test "$(guest dpkg --print-architecture)" = "$CI_ARCHITECTURE"
guest grep -Fx "ID=$label" /etc/os-release
stage=assets
guest mkdir /assets /repo
run_docker 90s cp "$RUNNER_TEMP/transition-assets/." "$name:/assets"
run_docker 60s cp "$RUNNER_TEMP/transition-repo/." "$name:/repo"
work=/home/runner/work/transition
guest mkdir -p "$work"
guest tar --no-same-owner -xzf /assets/checkout.tar.gz -C "$work"
guest install -m 0755 /assets/node24 /usr/local/bin/latex-renderer-ci-node24
guest install -m 0755 /assets/node24 /usr/local/bin/node
guest chmod 755 /repo
guest systemctl mask docker.service docker.socket containerd.service
guest systemctl start systemd-logind.service
# The deployment loads the renderer profile on this disposable kernel.
prepare_boot() {
    guest mountpoint -q /sys/kernel/security || guest mount -t securityfs securityfs /sys/kernel/security
    run_docker 150s exec "$name" systemctl start multi-user.target
    guest grep -Fx systemd /proc/1/comm
}
prepare_boot
guest touch /var/lib/transition.jsonl
evidence=$RUNNER_TEMP/transition.jsonl
driver=(exec --workdir "$work" -e RUNNER_ENVIRONMENT -e GITHUB_ACTIONS -e GITHUB_RUN_ID
    -e GITHUB_WORKFLOW_REF -e SUDO_USER=runner -e DEBIAN_FRONTEND=noninteractive)
stage=provision
# Two 30-minute package transfers, offline installs and rootless setup.
provision_limit=6600
started=$SECONDS
run_docker "${provision_limit}s" "${driver[@]}" "$name" /usr/local/bin/node deploy/ci/provision-update-host.mjs transition
# Carry unused time forward. Reserve 40 minutes of the wrapper for the
# build, asset copies, three boots, two restarts and failure collection.
spare=$((provision_limit - (SECONDS - started)))
guest runuser -u runner -- mkdir -p /home/runner/.local/share/pnpm/bin
guest runuser -u runner -- /usr/local/bin/corepack enable --install-directory /home/runner/.local/share/pnpm/bin pnpm
artifact=/assets/latex-renderer-server-${RELEASE_TAG#v}-managed.tar.gz
digest=$(guest sha256sum "$artifact")
ref=()
if [[ $GITHUB_WORKFLOW_REF == */server-update-validation.yml@refs/heads/* ]]; then
    ref=("$GITHUB_REF")
fi
ingress=${INGRESS_REHEARSAL:-false}
hostname_acceptance=${HOSTNAME_ACCEPTANCE:-false}
if [[ $hostname_acceptance == true ]]; then
    [[ $ingress == true && ${#ref[@]} == 1 ]]
else
    [[ $hostname_acceptance == false ]]
fi
if [[ $ingress == true ]]; then
    [[ ${#ref[@]} == 1 ]]
    for script in ingress_evidence.py ingress-access.mjs; do
        run_docker 10s cp "$fixture_dir/$script" "$name:/usr/local/lib/$script"
    done
else
    [[ $ingress == false ]]
fi
# Only the first phase downloads published releases. The later phases resume from
# the saved state in update-e2e.mjs before it reaches any download. Restarting
# the container keeps the kernel boot ID that provisioning recorded.
marker=$(guest /usr/bin/python3 -I -B -S /usr/local/lib/stage0-host-state.py seed)
for phase in pause apply recovered; do
    stage=$phase
    limit=$((85 * 60 + spare))
    if [[ $phase == recovered ]]; then limit=$((15 * 60 + spare)); fi
    if [[ $hostname_acceptance == true && $phase == apply ]]; then
        bridge=$(run_docker 10s inspect --format '{{.NetworkSettings.Networks.bridge.IPAddress}} {{.NetworkSettings.Networks.bridge.Gateway}}' "$name")
        driver+=(-e "HOSTNAME_BRIDGE=$bridge")
    fi
    started=$SECONDS
    run_docker "${limit}s" "${driver[@]}" -e CI_UPDATE_BASELINE=transition \
        -e "TRANSITION_PHASE_SECONDS=$limit" -e "INGRESS_REHEARSAL=$ingress" -e "HOSTNAME_ACCEPTANCE=$hostname_acceptance" \
        -e "TRANSITION_PHASE=$phase" -e "TRANSITION_MODE=$mode" \
        -e "TRANSITION_BASELINE=${TRANSITION_BASELINE:-earliest}" \
        "$name" /usr/local/bin/node --use-system-ca deploy/ci/update-e2e.mjs \
        "$artifact" "$RELEASE_TAG" "$SOURCE_COMMIT" "sha256:${digest%% *}" \
        /assets/PROVENANCE.jsonl "${ref[@]}"
    spare=$((limit - (SECONDS - started)))
    copy_evidence
    if [[ $hostname_acceptance == true && $phase == apply ]]; then
        stage=hostname
        packages=("$RUNNER_TEMP"/transition-repo/*.deb)
        [[ ${#packages[@]} == 1 ]]
        package_digest=$(sha256sum "${packages[0]}")
        timeout --kill-after=20s "$((900 + spare))s" /usr/bin/python3 -I -B -S \
            "$fixture_dir/hostname_acceptance.py" "$name" "${package_digest%% *}" >> "$evidence"
        break
    fi
    if [[ $phase == recovered ]]; then break; fi
    stage=restart-after-$phase
    guest touch /run/transition
    restart_host
    before=$(wait_for_boot "$before")
    guest test ! -e /run/transition
    prepare_boot
    for dir in opt etc var/lib; do
        test "$(guest cat "/$dir/stage0-host/marker")" = "$marker"
    done
    if [[ $ingress == true && $phase == apply ]]; then
        stage=ingress-expiry
        run_docker 180s exec "$name" /usr/bin/python3 -I -B -S /usr/local/lib/ingress_evidence.py expired
        copy_evidence
        break
    fi
done
stage=evidence
if [[ $hostname_acceptance == true ]]; then
    (( $(wc -c < "$evidence") <= 16384 ))
    jq -se --arg sha "$SOURCE_COMMIT" --arg digest "sha256:${digest%% *}" --arg mode "$mode" \
        --arg arch "$CI_ARCHITECTURE" --arg baseline "${TRANSITION_BASELINE:-earliest}" \
        --arg image "$label" --arg package "${package_digest%% *}" --arg tag "$RELEASE_TAG" \
        --arg run "$GITHUB_RUN_ID/$GITHUB_RUN_ATTEMPT" -f "$fixture_dir/hostname-evidence.jq" "$evidence"
elif [[ $ingress == true ]]; then
    jq -se --arg sha "$SOURCE_COMMIT" --arg digest "sha256:${digest%% *}" --arg mode "$mode" \
        --arg arch "$CI_ARCHITECTURE" --arg baseline "${TRANSITION_BASELINE:-earliest}" \
        --arg image "$label" -f "$fixture_dir/ingress-evidence.jq" "$evidence"
else
    jq -se --arg sha "$SOURCE_COMMIT" --arg digest "sha256:${digest%% *}" --arg mode "$mode" \
        --arg arch "$CI_ARCHITECTURE" --arg baseline "${TRANSITION_BASELINE:-earliest}" -f "$fixture_dir/transition-evidence.jq" "$evidence"
    # Spend only unused phase time, after the five restore records pass.
    if [[ ${#ref[@]} == 1 && $label == debian && $mode == classic && ${TRANSITION_BASELINE:-earliest} == earliest ]]; then
        stage=font-inspection
        (( spare > 90 ))
        budget=$((spare > 3630 ? 3600 : spare - 30))
        run_docker "${budget}s" "${driver[@]}" -e SOURCE_COMMIT -e CI_ARCHITECTURE -e GITHUB_RUN_ATTEMPT \
            "$name" /bin/bash deploy/ci/test-hosts/font-guest.sh "sha256:${digest%% *}"
        run_docker 20s cp "$name:/var/lib/font-proof" "$RUNNER_TEMP/font-proof"
        test -s "$RUNNER_TEMP/font-proof/result.json"
    fi
fi
