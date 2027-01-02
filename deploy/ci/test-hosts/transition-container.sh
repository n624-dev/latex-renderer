# Sourced by container-restart.sh on a disposable hosted runner.
# shellcheck shell=bash disable=SC2034,SC2154 # Shares the caller's variables.
predecessor=${HTTPS_PREDECESSOR_GUEST:-false}
config_recovery=${HTTPS_CONFIG_RECOVERY:-false}
if [[ $predecessor == true || $config_recovery == true ]]; then
    [[ $GITHUB_WORKFLOW_REF == n624-dev/latex-renderer/.github/workflows/server-update-validation.yml@refs/heads/test/v1.13-hosts ]]
    [[ $GITHUB_REF == refs/heads/test/v1.13-hosts && $GITHUB_SHA == "$SOURCE_COMMIT" ]]
    [[ $label == debian && $mode == classic && $TRANSITION_BASELINE == earliest ]]
    [[ $CI_ARCHITECTURE == amd64 || $CI_ARCHITECTURE == arm64 ]]
    [[ $INGRESS_REHEARSAL == true && $HOSTNAME_ACCEPTANCE == false ]]
fi
if [[ $config_recovery == true ]]; then
    [[ $predecessor == false && $RECOVERY_CELL == "debian-$CI_ARCHITECTURE-classic" ]]
    [[ $GITHUB_RUN_ID =~ ^[1-9][0-9]*$ && $GITHUB_RUN_ATTEMPT =~ ^[1-9][0-9]*$ ]]
else
    [[ $config_recovery == false ]]
fi
if [[ $predecessor == true ]]; then
    [[ $RELEASE_TAG =~ ^v1\.13\.0-rc\.[1-9][0-9]*$ && $RELEASE_TAG != *-rc.1 ]]
    [[ ${HTTPS_PREDECESSOR_ID:-} =~ ^[1-9][0-9]*$ && ${HTTPS_BUILDS_DIGEST:-} =~ ^sha256:[a-f0-9]{64}$ ]]
    receipt=$RUNNER_TEMP/transition-assets/https-predecessor/builds.json
    receipt_digest=$(sha256sum "$receipt")
    [[ sha256:${receipt_digest%% *} == "$HTTPS_BUILDS_DIGEST" ]]
else
    [[ $predecessor == false ]]
fi
stage=boot
before=$(wait_for_boot)
test "$(guest dpkg --print-architecture)" = "$CI_ARCHITECTURE"
guest grep -Fx "ID=$label" /etc/os-release
stage=assets
guest mkdir /assets /repo
run_docker 90s cp "$RUNNER_TEMP/transition-assets/." "$name:/assets"
run_docker 60s cp "$RUNNER_TEMP/transition-repo/." "$name:/repo"
if [[ $predecessor == true ]]; then
    # Preserve the runner build independently of the public file: APT source.
    stage=https-package-name
    packages=("$RUNNER_TEMP"/transition-repo/*.deb)
    deb_version=${RELEASE_TAG#v}
    deb_name=n624-latex_${deb_version/-rc./~rc.}_${CI_ARCHITECTURE}.deb
    [[ ${#packages[@]} == 1 && ${packages[0]##*/} == "$deb_name" ]]
    [[ -f ${packages[0]} && ! -L ${packages[0]} ]]
    stage=https-package-metadata
    [[ $(stat -c %u:%h:%a "${packages[0]}") == "$EUID:1:644" ]]
    package_digest=$(sha256sum "${packages[0]}")
    stage=https-package-copy
    guest mkdir -m 0700 /ci-native
    guest test ! -L "/repo/$deb_name"
    guest test -f "/repo/$deb_name"
    run_docker 60s exec "$name" install -o root -g root -m 0644 "/repo/$deb_name" "/ci-native/$deb_name"
    stage=https-package-digest
    native_digest=$(guest sha256sum "/ci-native/$deb_name")
    [[ ${native_digest%% *} == "${package_digest%% *}" ]]
    stage=assets
fi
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
if [[ $predecessor == true ]]; then evidence=$RUNNER_TEMP/serving-a.jsonl; fi
if [[ $config_recovery == true ]]; then evidence=$RUNNER_TEMP/config-recovery.jsonl; fi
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
    if [[ $predecessor == false ]]; then
        for script in ingress_evidence.py ingress-access.mjs; do
            run_docker 10s cp "$fixture_dir/$script" "$name:/usr/local/lib/$script"
        done
    fi
else
    [[ $ingress == false ]]
fi
# A separate guest keeps every historical reboot and recovery assertion intact.
if [[ ${TRANSITION_BASELINE:-earliest} == stable-host ]]; then
    [[ $GITHUB_WORKFLOW_REF == n624-dev/latex-renderer/.github/workflows/server-update-validation.yml@refs/heads/test/v1.13-hosts ]]
    [[ $GITHUB_REF == refs/heads/test/v1.13-hosts && $GITHUB_SHA == "$SOURCE_COMMIT" ]]
    [[ $ingress == false && $hostname_acceptance == false && $predecessor == false && $config_recovery == false ]]
    cell=$label-$CI_ARCHITECTURE-$mode
    [[ $cell == debian-amd64-classic || $cell == ubuntu-arm64-compact ]]
    stage=apply
    limit=$((185 * 60 + spare))
    run_docker "${limit}s" "${driver[@]}" -e CI_UPDATE_BASELINE=stable-host \
        -e DIAGNOSE_FONT_503 \
        -e TRANSITION_PHASE=apply -e "TRANSITION_PHASE_SECONDS=$limit" -e TRANSITION_MODE \
        -e HOST_LABEL -e CI_ARCHITECTURE -e GITHUB_SHA -e INGRESS_REHEARSAL \
        "$name" /usr/local/bin/node --use-system-ca deploy/ci/update-e2e.mjs \
        "$artifact" "$RELEASE_TAG" "$SOURCE_COMMIT" "sha256:${digest%% *}" \
        /assets/PROVENANCE.jsonl "${ref[@]}"
    stage=evidence
    copy_evidence
    jq -se --arg cell "$cell" --arg sha "$SOURCE_COMMIT" --arg tag "$RELEASE_TAG" \
        --arg digest "sha256:${digest%% *}" -f "$fixture_dir/stable-host.jq" "$evidence"
    return
fi
# Only the first phase downloads published releases. The later phases resume from
# the saved state in update-e2e.mjs before it reaches any download. Restarting
# the container keeps the kernel boot ID that provisioning recorded.
marker=$(guest /usr/bin/python3 -I -B -S /usr/local/lib/stage0-host-state.py seed)
restart_transition() {
    guest touch /run/transition
    restart_host
    if [[ $config_recovery == true && $phase == apply ]]; then
        # Start in parallel with readiness. Do not wait for multi-user.target
        # or a second Docker round trip before watching the installed timer.
        run_docker 360s "${driver[@]}" -i -e CI_UPDATE_BASELINE=transition \
            -e TRANSITION_PHASE=apply -e TRANSITION_PHASE_SECONDS=900 \
            -e TRANSITION_MODE -e TRANSITION_BASELINE -e INGRESS_REHEARSAL -e HOSTNAME_ACCEPTANCE \
            "$name" /usr/bin/python3 -I -B -S deploy/ci/test-hosts/https-recovery-watch.py \
            < "$evidence" > "$evidence.next" &
        observer=$!
    fi
    before=$(wait_for_boot "$before")
    guest test ! -e /run/transition
    prepare_boot
    for dir in opt etc var/lib; do
        test "$(guest cat "/$dir/stage0-host/marker")" = "$marker"
    done
}
if [[ -n ${HTTPS_PREDECESSOR_ID:-} || -n ${HTTPS_BUILDS_DIGEST:-} ]]; then
    [[ ${HTTPS_PREDECESSOR_ID:-} =~ ^[1-9][0-9]*$ && ${HTTPS_BUILDS_DIGEST:-} =~ ^sha256:[a-f0-9]{64}$ ]]
    driver+=(-e HTTPS_PREDECESSOR_ID -e HTTPS_BUILDS_DIGEST -e GITHUB_RUN_ATTEMPT -e GITHUB_SHA
        -e CI_ARCHITECTURE -e HOST_LABEL)
    if [[ $predecessor == true ]]; then
        driver+=(-e HTTPS_PREDECESSOR_GUEST -e "CI_NATIVE_PACKAGE_SHA256=${package_digest%% *}")
    fi
fi
if [[ $config_recovery == true ]]; then
    packages=("$RUNNER_TEMP"/transition-repo/*.deb)
    [[ ${#packages[@]} == 1 ]]
    package_digest=$(sha256sum "${packages[0]}")
    archive_digest=$(sha256sum "$RUNNER_TEMP/transition-assets/${artifact##*/}")
    [[ ${archive_digest%% *} == "${digest%% *}" ]]
    export RECOVERY_PACKAGE=${package_digest%% *} RECOVERY_ARCHIVE=sha256:${archive_digest%% *}
    driver+=(-e HTTPS_CONFIG_RECOVERY -e HTTPS_PREDECESSOR_GUEST -e RECOVERY_CELL
        -e GITHUB_REF -e GITHUB_RUN_ATTEMPT -e GITHUB_SHA -e CI_ARCHITECTURE -e HOST_LABEL
        -e RECOVERY_PACKAGE -e RECOVERY_ARCHIVE -e RELEASE_TAG)
    pause_boot=${before##*/}
fi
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
    if [[ $config_recovery == true && $phase == apply ]]; then stage=config-copy; fi
    copy_evidence
    if [[ $predecessor == true && $phase == apply ]]; then break; fi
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
    if [[ $config_recovery == true && $phase == apply ]]; then
        stage=config-pending
        apply_boot=${before##*/}
        CI_UPDATE_BASELINE=transition TRANSITION_PHASE=apply node --input-type=module -e '
          import {readFileSync} from "node:fs";
          import {checkPending,recoveryBinding} from "./deploy/ci/test-hosts/https-recovery-guest.mjs";
          const {pending,paused} = checkPending(readFileSync(process.argv[1],"utf8"), recoveryBinding(process.env));
          if (paused !== process.argv[2] || pending.boot !== process.argv[3]) process.exit(1);
        ' "$evidence" "$pause_boot" "$apply_boot"
    fi
    stage=restart-after-$phase
    restart_transition
    if [[ $config_recovery == true && $phase == apply ]]; then
        stage=config-observe
        wait "$observer"
        break
    fi
    if [[ $ingress == true && $phase == apply ]]; then
        if [[ $label == debian && $CI_ARCHITECTURE == amd64 && $mode == compact && ${TRANSITION_BASELINE:-earliest} == earliest ]]; then
            # Spend only unused phase time on one additional systemd boot.
            stage=ingress-online
            (( spare >= 900 ))
            run_docker 360s "${driver[@]}" -e INGRESS_REHEARSAL=true -e HOSTNAME_ACCEPTANCE=false \
                "$name" /usr/local/bin/node --input-type=module -e \
                'import {afterOnlineBoot} from "./deploy/ci/test-hosts/ingress-fixture.mjs"; await afterOnlineBoot()'
            copy_evidence
            stage=restart-after-online
            restart_transition
        fi
        stage=ingress-expiry
        run_docker 180s exec "$name" /usr/bin/python3 -I -B -S /usr/local/lib/ingress_evidence.py expired
        copy_evidence
        break
    fi
done
stage=evidence
if [[ $config_recovery == true ]]; then
    (( $(wc -c < "$evidence.next") <= 4096 ))
    CI_UPDATE_BASELINE=transition TRANSITION_PHASE=apply node --input-type=module -e '
      import {readFileSync} from "node:fs";
      import {checkedRecovery} from "./deploy/ci/test-hosts/https-recovery-guest.mjs";
      const path = process.argv[1];
      process.stdout.write(checkedRecovery(readFileSync(path,"utf8"),readFileSync(path+".next","utf8"),
        process.env,process.argv.slice(2)));
    ' "$evidence" "$pause_boot" "$apply_boot" "${before##*/}" > "$RUNNER_TEMP/transition.jsonl"
elif [[ $predecessor == true ]]; then
    packages=("$RUNNER_TEMP"/transition-repo/*.deb)
    [[ ${#packages[@]} == 1 ]]
    package_digest=$(sha256sum "${packages[0]}")
    jq -sce --arg sha "$SOURCE_COMMIT" --arg digest "sha256:${digest%% *}" --arg tag "$RELEASE_TAG" \
        --arg arch "$CI_ARCHITECTURE" --arg package "${package_digest%% *}" \
        --arg run "$GITHUB_RUN_ID/$GITHUB_RUN_ATTEMPT" --arg transfer "$HTTPS_PREDECESSOR_ID" \
        --arg pin "$HTTPS_BUILDS_DIGEST" --slurpfile builds "$receipt" \
        -f "$fixture_dir/https-serving-evidence.jq" "$evidence" > "$evidence.next"
    mv "$evidence.next" "$RUNNER_TEMP/transition.jsonl"
elif [[ $hostname_acceptance == true ]]; then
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
        test -s "$RUNNER_TEMP/font-proof/handoff.json"
    fi
fi
