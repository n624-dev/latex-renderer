#!/bin/sh
set -eu
snapshot=${1:?Debian snapshot required}
shift
[ "$#" -gt 0 ] || exit 64
case "$snapshot" in
  [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z) ;;
  *) echo 'Invalid Debian snapshot' >&2; exit 64 ;;
esac
total=${DEBIAN_INSTALL_TIMEOUT_SECONDS:-1200}
transfer=${DEBIAN_ACQUIRE_TIMEOUT_SECONDS:-30}
retries=${DEBIAN_ACQUIRE_RETRIES:-3}
stage_timeout=${DEBIAN_ACQUIRE_STAGE_TIMEOUT_SECONDS:-180}
for value in "$total" "$transfer" "$retries" "$stage_timeout"; do
  case "$value" in ''|*[!0-9]*|??????????*) echo 'Invalid Debian acquisition limit' >&2; exit 64 ;; esac
done
[ "$total" -ge 1 ] && [ "$total" -le 3600 ] &&
  [ "$transfer" -ge 1 ] && [ "$transfer" -le 120 ] &&
  [ "$retries" -le 5 ] &&
  [ "$stage_timeout" -ge 1 ] && [ "$stage_timeout" -le 600 ] || { echo 'Debian acquisition limit out of range' >&2; exit 64; }
# An inactivity timeout alone does not bound slow responses or server retry
# delays. GNU timeout also bounds the entire signed acquisition/install phase
# and terminates its process group (forcefully after a 15-second grace).
exec timeout --signal=TERM --kill-after=15s "${total}s" \
  sh -eu -s -- "$snapshot" "$transfer" "$retries" "$stage_timeout" "$@" <<'APT_INSTALL'
snapshot=$1
transfer=$2
retries=$3
stage_timeout=$4
shift 4
LC_ALL=C
export LC_ALL
apt_log=$(mktemp)
trap 'rm -f -- "$apt_log"' EXIT
# Keep the supervising shell alive while a request ignores TERM, otherwise
# GNU timeout can exit before its force-kill timer reaches that request.
stopping=no
trap 'stopping=yes' TERM
apt_get() {
  exec apt-get -o "Acquire::http::Timeout=$transfer" \
    -o "Acquire::https::Timeout=$transfer" \
    -o "Acquire::Retries=$retries" \
    -o Acquire::http::Pipeline-Depth=0 \
    -o Acquire::https::Pipeline-Depth=0 \
    -o Acquire::Languages=none "$@"
}
run_apt() {
  apt_phase=$1
  apt_bounded=$2
  shift 2
  printf 'DEBIAN_INSTALL_PHASE=%s\n' "$apt_phase"
  started=$(date +%s)
  if [ "$apt_bounded" = yes ]; then
    # Stay in the outer timeout's process group so its final KILL also reaches
    # APT methods. Only acquisition is retried; dpkg installation is separate.
    timeout --foreground --signal=TERM --kill-after=5s "${stage_timeout}s" \
      apt-get -o "Acquire::http::Timeout=$transfer" \
        -o "Acquire::https::Timeout=$transfer" -o "Acquire::Retries=$retries" \
        -o Acquire::http::Pipeline-Depth=0 -o Acquire::https::Pipeline-Depth=0 \
        -o Acquire::Languages=none "$@" > "$apt_log" 2>&1 &
  else
    apt_get "$@" > "$apt_log" 2>&1 &
  fi
  request_pid=$!
  while :; do
    if wait "$request_pid"; then apt_status=0; break; else apt_status=$?; fi
    kill -0 "$request_pid" 2>/dev/null || break
  done
  [ "$stopping" = no ] || apt_status=143
  tail -c 131072 "$apt_log"
  printf 'DEBIAN_APT_STAGE phase=%s seconds=%s exit=%s\n' "$apt_phase" "$(($(date +%s) - started))" "$apt_status"
  return "$apt_status"
}
write_sources() {
  printf '%s\n' \
    "deb [check-valid-until=no] ${scheme}://${mirror}/archive/debian/${snapshot}/ bookworm main" \
    "deb [check-valid-until=no] ${scheme}://${mirror}/archive/debian-security/${snapshot}/ bookworm-security main" \
    > /etc/apt/sources.list
}
transient_acquisition() {
  [ "$apt_status" != 143 ] || return 1
  # An authentication, integrity, TLS trust or local-state error must fail
  # closed, even if another repository also reported a transient network error.
  if grep -Eiq 'NO_PUBKEY|EXPKEYSIG|BADSIG|invalid signature|Hash Sum mismatch|not signed|does not have a Release file|Certificate verification failed|No space left|dpkg was interrupted|not valid yet' "$apt_log"; then
    return 1
  fi
  [ "$apt_status" = 124 ] || grep -Eiq '(^|[^0-9])(403|408|429|5[0-9][0-9])([[:space:]]|$)|Temporary failure resolving|Could not resolve|Could not connect|Connection timed out|Connection failed|Connection reset|Network is unreachable|Timeout was reached|TLS connection was non-properly terminated|TLS handshake.*timed out' "$apt_log"
}
acquire() {
  acquire_phase=$1
  shift
  acquire_attempt=1
  while :; do
    write_sources
    if [ "$acquire_attempt" -gt 1 ] && [ "$1" != update ]; then
      # A different host has different APT list filenames. Verify its same-date
      # signed indexes before resolving the download against that endpoint.
      if run_apt "${acquire_phase}-refresh" yes update --error-on=any; then :; else return "$apt_status"; fi
    fi
    if run_apt "$acquire_phase" yes "$@"; then return 0; fi
    if [ "$acquire_attempt" -ge 2 ] || ! transient_acquisition; then return "$apt_status"; fi
    case "$mirror" in
      snapshot.debian.org) mirror=snapshot-cloudflare.debian.org ;;
      *) mirror=snapshot.debian.org ;;
    esac
    printf 'DEBIAN_APT_RETRY phase=%s endpoint=%s attempt=2\n' "$acquire_phase" "$mirror"
    acquire_attempt=2
  done
}
# Bootstrap CA certificates via signed APT, then require verified HTTPS on
# either official snapshot endpoint. Timestamp and suites never change.
mirror=snapshot.debian.org
scheme=http
write_sources
rm -f /etc/apt/sources.list.d/debian.sources
acquire bootstrap-update update --error-on=any
acquire bootstrap-ca-download install -y --download-only --no-install-recommends ca-certificates
run_apt bootstrap-ca no install -y --no-download --no-install-recommends ca-certificates
scheme=https
write_sources
acquire https-update update --error-on=any
acquire packages-download install -y --download-only --no-install-recommends "$@"
run_apt packages no install -y --no-download --no-install-recommends "$@"
mkdir -p /opt/renderer
case " $* " in
  *" libwoff1 "*)
    # woff2_decompress requires writable paths. Link the same Debian decoder
    # to a pipe-only adapter, in this already pinned and scanned APT layer.
    work=$(mktemp -d)
    inventory() {
      dpkg-query -W -f='${binary:Package}\t${Version}\n' > "$work/packages"
      sort "$work/packages" > "$1"
    }
    inventory "$work/runtime"
    version=$(dpkg-query -W -f='${Version}' libwoff1)
    brotli=$(dpkg-query -W -f='${Version}' libbrotli1)
    acquire decoder-download install -y --download-only --no-install-recommends g++ "libwoff-dev=$version" "libbrotli-dev=$brotli"
    run_apt decoder-build no install -y --no-download --no-install-recommends g++ "libwoff-dev=$version" "libbrotli-dev=$brotli"
    inventory "$work/build"
    comm -23 "$work/runtime" "$work/build" > "$work/changed"
    test ! -s "$work/changed"
    comm -13 "$work/runtime" "$work/build" > /opt/renderer/woff2-build-packages.txt
    # Record exact binary pins from the authenticated indexes while build
    # dependencies are still installed. Never substitute a different suite.
    arch=$(dpkg --print-architecture)
    for package in libwoff1 libbrotli1 libwoff-dev libbrotli-dev g++; do
      installed=$(dpkg-query -W -f='${Version}' "$package")
      apt-cache show "$package=$installed" > "$work/metadata"
      archive=$(sed -n 's/^SHA256: //p' "$work/metadata" | sort -u)
      test "${#archive}" = 64
      printf '%s\n' "$archive" | grep -Eq '^[a-f0-9]{64}$'
      printf '%s\t%s\t%s\t%s\t%s\n' "$snapshot" "$arch" "$package" "$installed" "$archive"
    done > /opt/renderer/woff2-packages.tsv
    helper=/opt/renderer/woff2-reader
    g++ -O2 -fstack-protector-strong -D_FORTIFY_SOURCE=2 -Wl,-z,relro,-z,now \
      -o "$helper" -x c++ - -lwoff2dec <<'READER'
#include <cstdint>
#include <cstdio>
#include <sys/resource.h>
#include <woff2/decode.h>
#include <woff2/output.h>

int main() {
  struct rlimit files;
  if (getrlimit(RLIMIT_FSIZE, &files) || files.rlim_cur || files.rlim_max) return 70;
  constexpr size_t limit = 32 * 1024 * 1024;
  static uint8_t input[limit + 1], output[limit];
  const size_t length = std::fread(input, 1, sizeof(input), stdin);
  if (std::ferror(stdin) || !std::feof(stdin)) return 70;
  if (!length || length > limit) return 65;
  woff2::WOFF2MemoryOut sink(output, limit);
  if (!woff2::ConvertWOFF2ToTTF(input, length, &sink)) return 65;
  const size_t size = sink.Size();
  if (!size || size > limit) return 65;
  return std::fwrite(output, 1, size, stdout) == size && !std::fflush(stdout) ? 0 : 70;
}
READER
    chmod 0555 "$helper"
    # Purge only packages introduced by compilation. Reject changes to the
    # version or membership of the runtime set, including indirect changes.
    cut -f1 /opt/renderer/woff2-build-packages.txt > "$work/remove"
    set --
    while IFS= read -r package; do set -- "$@" "$package"; done < "$work/remove"
    test "$#" -gt 0
    run_apt decoder-cleanup no -y --no-download purge "$@"
    inventory "$work/final"
    cmp "$work/runtime" "$work/final"
    rm -rf "$work"

    # Keep the Debian notices and supplement the image's package inventory
    # with the local executable, its digest and the two decoder components.
    for package in libwoff1 libbrotli1; do
      test -s "/usr/share/doc/$package/copyright"
    done
    digest=$(sha256sum "$helper")
    digest=${digest%% *}
    printf '%s %s %s %s\n' "$snapshot" "$version" "$brotli" "$digest" > "$helper.pin"
    cat > "$helper.cdx.json" <<SBOM
{"bomFormat":"CycloneDX","specVersion":"1.5","version":1,
 "components":[
  {"type":"application","bom-ref":"reader","name":"woff2-reader","version":"1","hashes":[{"alg":"SHA-256","content":"$digest"}],"licenses":[{"license":{"id":"Apache-2.0"}}]},
  {"type":"library","bom-ref":"woff","name":"libwoff1","version":"$version","licenses":[{"license":{"id":"MIT"}}]},
  {"type":"library","bom-ref":"brotli","name":"libbrotli1","version":"$brotli","licenses":[{"license":{"id":"MIT"}}]}],
 "dependencies":[{"ref":"reader","dependsOn":["woff"]},{"ref":"woff","dependsOn":["brotli"]}]}
SBOM
    ;;
esac
# Do not hide dpkg-query failure behind sort's exit status.
dpkg-query -W -f='${binary:Package}\t${Version}\n' > /opt/renderer/debian-packages.unsorted
LC_ALL=C sort /opt/renderer/debian-packages.unsorted > /opt/renderer/debian-packages.txt
rm -f /opt/renderer/debian-packages.unsorted
rm -rf /var/lib/apt/lists/*
APT_INSTALL
