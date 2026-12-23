# Sourced by the sealed deployment script; labels are static code, never URLs.
deployment_checkpoint() {
  deployment_step=$1
  printf 'Deployment check: %s\n' "$deployment_step" >&2
}

deployment_report_failure() {
  printf 'Deployment failed: step=%s exit=%s\n' "$deployment_step" "$1" >&2
}

deployment_json() {
  LATEX_RENDERER_DEPLOYMENT_MODE=${deployment_mode:-} \
    "$LATEX_RENDERER_DEPLOY_NODE" "$source_root/deploy/scripts/deployment-json-check.mjs" \
    "$deployment_step" "$@"
}

# No pipeline: a matching partial body must not hide a failed curl transfer.
# A subshell keeps request-local variables out of the caller's cleanup state.
deployment_fetch() (
  fetch_url=$1
  fetch_output=$2
  fetch_status=000
  fetch_exit=0
  fetch_status=$(curl --fail --silent --connect-timeout 10 --max-time "${3:-30}" \
    --max-filesize 4194304 --output "$fetch_output" --write-out '%{http_code}' \
    "$fetch_url" 2>/dev/null) || fetch_exit=$?
  if [ "$fetch_exit" -ne 0 ] || [ "$fetch_status" != 200 ]; then
    printf 'Deployment HTTP check failed: step=%s curl_exit=%s http_status=%s\n' \
      "$deployment_step" "$fetch_exit" "$fetch_status" >&2
    return 1
  fi
)

deployment_expect_body() (
  deployment_fetch "$1" "$temporary_root/check-response" "${3:-30}" || return 1
  if ! grep -Fq -- "$2" "$temporary_root/check-response" 2>/dev/null; then
    printf 'Deployment HTTP check failed: step=%s reason=expected-content-missing\n' \
      "$deployment_step" >&2
    return 1
  fi
)

# Only the public asset URLs (already carrying a release query) use this loop.
deployment_public_asset() (
  check=$1
  url=$2
  shift 2
  if [ "$deployment_mode" != cloudflare ]; then
    "$check" "$url" "$@"
    return $?
  fi
  deadline=$(($(date +%s) + 120))
  attempt=1
  fetch_timeout=30
  while :; do
    if diagnostic=$("$check" "$url&attempt=$attempt" "$@" "$fetch_timeout" 2>&1); then
      return 0
    fi
    remaining=$((deadline - $(date +%s)))
    if [ "$attempt" -ge 24 ] || [ "$remaining" -le 5 ]; then
      printf '%s\n' "$diagnostic" >&2
      return 1
    fi
    printf 'Retrying: %s\n' "$diagnostic" >&2
    sleep 5
    attempt=$((attempt + 1))
    fetch_timeout=$((deadline - $(date +%s)))
    [ "$fetch_timeout" -gt 0 ] || { printf '%s\n' "$diagnostic" >&2; return 1; }
    [ "$fetch_timeout" -le 30 ] || fetch_timeout=30
  done
)
