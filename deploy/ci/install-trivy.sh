#!/usr/bin/env bash
# Install the checksum-pinned Trivy release on a disposable hosted runner.
set -euo pipefail

version=0.70.0
case "$(uname -m)" in
  x86_64)
    platform=64bit
    checksum=8b4376d5d6befe5c24d503f10ff136d9e0c49f9127a4279fd110b727929a5aa9
    ;;
  aarch64)
    platform=ARM64
    checksum=2f6bb988b553a1bbac6bdd1ce890f5e412439564e17522b88a4541b4f364fc8d
    ;;
  *) exit 65 ;;
esac
work=$(mktemp -d "$RUNNER_TEMP/trivy-install.XXXXXX")
trap 'rm -rf -- "$work"' EXIT
archive="$work/trivy.tar.gz"
curl --fail --show-error --silent --location \
  --proto '=https' --tlsv1.2 --retry 3 --retry-all-errors \
  --connect-timeout 15 --max-time 120 \
  "https://github.com/aquasecurity/trivy/releases/download/v${version}/trivy_${version}_Linux-${platform}.tar.gz" \
  --output "$archive"
printf '%s  %s\n' "$checksum" "$archive" | sha256sum --strict --check -
tar -xzf "$archive" -C "$work" --no-same-owner --no-same-permissions trivy
mkdir -p "$RUNNER_TEMP/trivy-bin"
install -m 0755 "$work/trivy" "$RUNNER_TEMP/trivy-bin/trivy"
"$RUNNER_TEMP/trivy-bin/trivy" --version
printf '%s\n' "$RUNNER_TEMP/trivy-bin" >> "$GITHUB_PATH"
