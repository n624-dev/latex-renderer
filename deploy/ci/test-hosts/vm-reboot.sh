#!/usr/bin/env bash
set -euo pipefail

fixture_dir=$(cd -- "$(dirname -- "$0")" && pwd)
# shellcheck source=deploy/ci/test-hosts/check-reboot.sh
source "$fixture_dir/check-reboot.sh"

test "$(uname -m)" = x86_64
work=$(mktemp -d "${TMPDIR:?Set TMPDIR for the VM files}/stage0-vm.XXXXXX")
vm_pid=
cleanup() {
    local status=$?
    if [[ -n "$vm_pid" ]]; then
        kill "$vm_pid" 2>/dev/null || true
        if ! timeout --kill-after=2s 10s tail --pid="$vm_pid" -f /dev/null; then
            kill -KILL "$vm_pid" 2>/dev/null || true
        fi
    fi
    if (( status != 0 )) && [[ -f "$work/console.log" ]]; then
        tail -n 80 "$work/console.log" >&2
    fi
    rm -rf -- "$work"
}
trap cleanup EXIT

image_build=20261209-2687
image_checksum=5edd7292735159fc16780bd3a4316e35a3efd1cfd0bf4f8696ebb59142c764d793a4b274bbae704c7cf63b8de8dc8bff03ac8ec2c4f6e1d5e7bd0d13607afb9b
curl --fail --silent --show-error --location --retry 2 --max-time 180 \
    --output "$work/disk.qcow2" \
    "https://cloud.debian.org/images/cloud/trixie/$image_build/debian-13-genericcloud-amd64-$image_build.qcow2"
printf '%s  %s\n' "$image_checksum" "$work/disk.qcow2" | sha512sum --check --strict

ssh-keygen -q -t ed25519 -C stage0-test-host -N '' -f "$work/client-key"
cat > "$work/meta-data" <<'EOF'
instance-id: stage0-test-host
local-hostname: stage0-test-host
EOF
cat > "$work/user-data" <<EOF
#cloud-config
ssh_pwauth: false
ssh_authorized_keys:
  - $(cat "$work/client-key.pub")
EOF
genisoimage -quiet -output "$work/seed.iso" -volid cidata -joliet -rock \
    "$work/user-data" "$work/meta-data"

qemu-system-x86_64 -accel kvm -cpu host -smp 2 -m 1536 \
    -display none -monitor none -serial "file:$work/console.log" \
    -drive "file=$work/disk.qcow2,format=qcow2,if=virtio" \
    -drive "file=$work/seed.iso,format=raw,media=cdrom,readonly=on" \
    -netdev user,id=net0,restrict=on,hostfwd=tcp:127.0.0.1:2222-:22 \
    -device virtio-net-pci,netdev=net0 </dev/null &
vm_pid=$!

guest_timeout() {
    local limit=$1
    shift
    timeout --kill-after=5s "$limit" ssh -F /dev/null -p 2222 -i "$work/client-key" \
        -o BatchMode=yes -o ConnectTimeout=3 -o IdentitiesOnly=yes \
        -o StrictHostKeyChecking=accept-new -o "UserKnownHostsFile=$work/known_hosts" \
        debian@127.0.0.1 sudo -n "$@"
}

guest() {
    guest_timeout 10s "$@"
}

boot_identity() {
    guest cat /proc/sys/kernel/random/boot_id
}

restart_host() {
    guest systemd-run --unit=stage0-reboot --on-active=2s /usr/bin/systemctl reboot
}

deadline=$((SECONDS + 150))
until guest true 2>/dev/null; do
    if ! kill -0 "$vm_pid" || (( SECONDS >= deadline )); then
        echo 'The Debian VM did not become ready over SSH.' >&2
        exit 1
    fi
    sleep 2
done

guest tee /usr/local/lib/stage0-host-state.py < "$fixture_dir/guest_state.py" >/dev/null
guest /usr/bin/python3 -I -B -S /usr/local/lib/stage0-host-state.py install
guest systemctl enable --now stage0-record.service
check_reboot 'Debian 13 VM on x86_64 (kernel boot IDs)'

# Repeat the transaction probe with kernel reboots at both boundaries.
guest groupadd -g 1234 latex-renderer
guest useradd -M -u 1234 -g 1234 latex-renderer
guest useradd -M -u 1235 -g 1234 latex-renderer-update
guest mkdir -p /usr/local/libexec
for script in prepare-legacy-upgrade privileged-runtime; do
    guest tee "/usr/local/libexec/$script.py" < "$fixture_dir/../../scripts/$script.py" >/dev/null
done
guest tee /test.py < "$fixture_dir/preflight.py" >/dev/null
for phase in pause resume completed; do
    guest touch /run/disposable-preflight-guest
    guest_timeout 150s /usr/bin/python3 -I -B -S /test.py "$phase"
    echo "Preflight $phase passed" >> "$TMPDIR/kvm-reboot.txt"
    if [[ $phase != completed ]]; then
        before=$(boot_identity)
        restart_host
        after=$(wait_for_boot "$before")
        echo "Preflight $phase kernel reboot $before → $after" | tee -a "$GITHUB_STEP_SUMMARY" "$TMPDIR/kvm-reboot.txt"
    fi
done
