#!/bin/sh
set -eu
export PATH=/usr/bin:/usr/sbin:/bin:/sbin

if [ "$(id -u)" -ne 0 ]; then
  echo "deploy-production-release.sh must run as root" >&2
  exit 77
fi
driver_root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
# runLogged passes the helper's open description on 3. The guarded shell
# uses 3 for Node and only preserves 8/9 on the locked driver entry.
if [ "$#" -eq 1 ] && { [ "${LATEX_RENDERER_PARENT_MUTATION_LOCK:-}" = application-update ] ||
  { [ "${UPDATE_MANAGER_STATE_ROOT:-}" = /var/lib/latex-renderer/update-manager ] &&
    [ "${UPDATE_MANAGER_SOCKET:-}" = /run/latex-renderer/update-manager.sock ]; }; }; then
  exec 9<&3 8<&-
  set -- "$1" --direct-mutation-lock-held
fi
# shellcheck disable=SC2093 # The runtime executes the guarded body below.
exec /usr/bin/python3 -I -B -S /usr/local/libexec/privileged-runtime.py \
  deployment-driver deploy-production-release "$driver_root" "$@"

# Guarded driver body
readonly LATEX_RENDERER_DEPLOY_NODE LATEX_RENDERER_USER_NODE
if [ "$#" -ne 1 ] && { [ "$#" -ne 2 ] || [ "$2" != --direct-mutation-lock-held ]; }; then
  echo "usage: deploy-production-release.sh RELEASE_ID" >&2
  exit 64
fi

release_id=$1
# Public checks use issuers added to the OS store.
export NODE_USE_SYSTEM_CA=1
parent_mutation_lock=${LATEX_RENDERER_PARENT_MUTATION_LOCK:-}
# Compatibility for the updater release immediately before the explicit marker
# was introduced. Update Manager passes these fixed service variables to its
# deployment child; a normal sudo deployment has neither one.
if [ -z "$parent_mutation_lock" ] && \
   [ "${UPDATE_MANAGER_STATE_ROOT:-}" = /var/lib/latex-renderer/update-manager ] && \
   [ "${UPDATE_MANAGER_SOCKET:-}" = /run/latex-renderer/update-manager.sock ]; then
  parent_mutation_lock=application-update
fi
case "$parent_mutation_lock" in
  ''|application-update) ;;
  *) echo "LATEX_RENDERER_PARENT_MUTATION_LOCK is invalid" >&2; exit 64 ;;
esac
if ! command -v setfacl >/dev/null 2>&1; then
  echo "setfacl is required; install the acl package before starting deployment" >&2
  exit 69
fi
if ! command -v unzip >/dev/null 2>&1; then
  echo "unzip is required; install the unzip package before starting deployment" >&2
  exit 69
fi
source_root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
tools_root=${LATEX_RENDERER_DEPLOY_TOOLS_ROOT:-$source_root}
if [ "$tools_root" != "$source_root" ]; then
  [ "$parent_mutation_lock" = application-update ] || { echo "Separate deployment tools require a locked root helper" >&2; exit 78; }
  "$LATEX_RENDERER_DEPLOY_NODE" "$source_root/deploy/scripts/release-assembly.mjs" --assert-sealed-control-tree "$tools_root"
fi
# A forward deployment can still be running the preceding Updater slot.
# Rollback uses this driver's copy from the active slot with older source.
retention="$source_root/deploy/scripts/release-retention.mjs"
if [ "${LATEX_RENDERER_APPLICATION_ROLLBACK:-}" = 1 ]; then
  retention="$tools_root/deploy/scripts/release-retention.mjs"
fi
if [ "${2:-}" = --direct-mutation-lock-held ]; then
  selection_lock=$("$LATEX_RENDERER_DEPLOY_NODE" "$retention" admit)
else
  [ -z "$parent_mutation_lock" ] || exit 78
  "$LATEX_RENDERER_DEPLOY_NODE" "$retention" check-journal
fi
web_service=latex-renderer-admin-web.service
ingress_was_active=false
if systemctl is-active --quiet latex-renderer-ingress.service; then
  ingress_was_active=true
elif [ "$parent_mutation_lock" = application-update ]; then
  # Rollback uses this driver with the older application's source tree.
  recovery_reader="$source_root/deploy/scripts/ingress-was-active.mjs"
  if [ ! -f "$recovery_reader" ]; then
    recovery_reader="$tools_root/deploy/scripts/ingress-was-active.mjs"
  fi
  ingress_was_active=$("$LATEX_RENDERER_DEPLOY_NODE" "$recovery_reader")
fi
lan_authority_active=false
if systemctl is-active --quiet latex-renderer-lan-authority.service; then
  lan_authority_active=true
fi
if systemctl is-enabled --quiet latex-renderer-web.service || \
   systemctl is-active --quiet latex-renderer-web.service || \
   systemctl is-enabled --quiet latex-renderer-web.socket || \
   systemctl is-active --quiet latex-renderer-web.socket; then
  web_service=latex-renderer-web.service
fi
cd "$source_root"
build_root=${LATEX_RENDERER_BUILD_ROOT:-$source_root}
case "$build_root" in /*) ;; *) echo "LATEX_RENDERER_BUILD_ROOT must be an absolute path" >&2; exit 64 ;; esac
build_root=$(readlink -f -- "$build_root")
if [ ! -d "$build_root" ]; then
  echo "Deployment build root does not exist: $build_root" >&2
  exit 66
fi
if [ "$parent_mutation_lock" = application-update ] && [ "$build_root" = "$source_root" ]; then
  echo "Application Update Manager must use a separate non-root build tree" >&2
  exit 78
fi
public_asset_root=$source_root
if [ "$build_root" != "$source_root" ]; then
  if ! build_format=$("$LATEX_RENDERER_DEPLOY_NODE" "$source_root/deploy/scripts/release-assembly.mjs" \
    --deployment-build-format "$source_root" "$release_id"); then
    echo "Follow the Updater transition instructions in docs/independent-updater.md. Review any pending recovery point before retrying." >&2
    exit 78
  fi
  if [ "$build_format" = transition ]; then
    "$LATEX_RENDERER_DEPLOY_NODE" "$source_root/deploy/scripts/update-manager-helper.mjs" --check-deployment-account
    public_asset_root=$build_root
  fi
fi
temporary_root=
admin_local_root=
client_smoke_root=
mcpb_verify_root=
gateway_runtime_config=
deployment_quiesced=false
deployment_finished=false
direct_mutation_lock=false
. "$source_root/deploy/scripts/deployment-checks.sh"
# Display-only steps for the admin page. The privileged update helper creates
# this file for its own operation. Rollback can source older checks above, so
# keep this here. A failed write must not affect the deployment.
progress_step() {
  [ "$parent_mutation_lock" = application-update ] || return 0
  progress_record=/run/latex-renderer-update-progress
  [ -f "$progress_record" ] || return 0
  { printf '%s %s\n' "$1" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >>"$progress_record"; } 2>/dev/null || :
}
progress_step preflight
deployment_checkpoint preflight

acquire_direct_mutation_lock() {
  # The full release provides this launcher. Updater slots use the parent lock.
  exec "$LATEX_RENDERER_DEPLOY_NODE" "$source_root/deploy/scripts/direct-mutation-lock.mjs" \
    /bin/sh "$source_root/deploy/scripts/deploy-production-release.sh" "$release_id" --direct-mutation-lock-held
}

# The final production smoke submits a real render job. Reject maintenance
# before changing the active release, and recheck after the build in case an
# operator enabled it while deployment dependencies were being prepared.
require_normal_maintenance_for_smoke() {
  database=/var/lib/latex-renderer/renderer.sqlite3
  [ -f "$database" ] || return 0 # First install has no application DB yet.
  maintenance_json=$(sqlite3 -readonly "$database" \
    "SELECT value_json FROM system_settings WHERE key='maintenance_mode';") || {
    echo "Cannot read maintenance mode before deployment" >&2
    return 78
  }
  if [ "$maintenance_json" != '"normal"' ]; then
    echo "Application deployment requires normal maintenance mode for its production render smoke" >&2
    return 78
  fi
}

http_control() {
  http_tools=$source_root
  if [ "${LATEX_RENDERER_APPLICATION_ROLLBACK:-}" = 1 ] && [ "$1" = prepare ]; then
    http_tools=$tools_root
  fi
  LATEX_RENDERER_PARENT_MUTATION_LOCK="$parent_mutation_lock" \
    "$LATEX_RENDERER_DEPLOY_NODE" "$http_tools/deploy/scripts/http-services.mjs" "$@"
}

prepare_output_for_release() {
  output_release=$1
  shift
  if [ -f "$output_release/deploy/scripts/prepare-renderer-output.mjs" ]; then
    "$LATEX_RENDERER_DEPLOY_NODE" "$output_release/deploy/scripts/prepare-renderer-output.mjs" "$@" 8<&- 9<&- || return
    install -o root -g root -m 0644 "$output_release/deploy/systemd/latex-renderer-output.service" /etc/systemd/system/ || return
    if [ -f "$output_release/deploy/systemd/latex-renderer-output-quota.socket" ]; then
      install -o root -g root -m 0644 \
        "$output_release/deploy/systemd/latex-renderer-output-quota.socket" \
        "$output_release/deploy/systemd/latex-renderer-output-quota@.service" /etc/systemd/system/ || return
    fi
    # Make the active release's output units visible before the Worker restarts.
    systemctl daemon-reload
  fi
}

# Configuration and private state live outside the release tree. Restart the
# native bridge against the new signed binary; never re-enroll or replace keys
# as a side effect of an application update.
restore_lan_services() {
  if [ -f /etc/latex-renderer/lan-https-client.json ]; then
    if ! "$LATEX_RENDERER_DEPLOY_NODE" /opt/latex-renderer/current/deploy/lan-https/cli.mjs client check \
      --config /etc/latex-renderer/lan-https-client.json ||
      ! systemctl restart latex-renderer-ingress.service latex-renderer-lan-https.service; then
      systemctl stop latex-renderer-lan-https.service latex-renderer-ingress.service || true
      return 1
    fi
    systemctl start latex-renderer-lan-renew.timer || return 1
    systemctl is-active --quiet latex-renderer-ingress.service || return 1
    systemctl is-active --quiet latex-renderer-lan-https.service || return 1
    systemctl is-active --quiet latex-renderer-lan-renew.timer || return 1
  elif [ "${ingress_was_active:-false}" = true ]; then
    if ! systemctl restart latex-renderer-ingress.service; then
      systemctl stop latex-renderer-ingress.service || true
      return 1
    fi
    systemctl is-active --quiet latex-renderer-ingress.service || return 1
  fi
  if [ "$lan_authority_active" = true ]; then
    systemctl restart latex-renderer-lan-authority.service || return 1
    systemctl is-active --quiet latex-renderer-lan-authority.service || return 1
  fi
}

record_phase() {
  [ "$direct_mutation_lock" = true ] || return 0
  # The guarded driver accepts only alphanumeric release IDs plus dot, dash and underscore.
  record=/run/latex-renderer-direct-deployment.json
  if ! pending=$(mktemp "$record.XXXXXX") ||
    ! printf '{"pid":%s,"startTicks":"%s","started":"%s","release":"%.255s","phase":"%s","exitCode":%s}\n' \
    "$$" "$driver_ticks" "$driver_started" "$release_id" "$1" "${2:-null}" >"$pending" ||
    ! mv -fT "$pending" "$record"; then
    [ "$1" != preparing ] || rm -f "$record" || true
    [ -z "$pending" ] || rm -f "$pending" || true
  fi
}

restore_services_after_failure() {
  recovery_failed=false
  (echo "Deployment did not finish; restoring local services on the active release." >&2) || true
  if [ "${deployment_quiesced:-}" = pending ]; then
    # No release or output settings have changed. Start the preflight
    # services and Image Manager dependents without cycling running units.
    for unit in $quiesce_units; do
      case "$unit" in
        *.timer|*.socket|latex-renderer-image-manager.service|latex-renderer-image-refresh.service) systemctl start "$unit" || recovery_failed=true ;;
        *) http_control start "$unit" || recovery_failed=true ;;
      esac
    done
    if [ "$recovery_failed" = true ]; then
      (echo "One or more local services could not be restored; inspect systemd state before retrying." >&2) || true
    fi
    return 0
  fi
  systemctl start latex-renderer-update-manager.service >/dev/null 2>&1 || recovery_failed=true
  systemctl start latex-renderer-image-manager.service >/dev/null 2>&1 || recovery_failed=true
  http_control prepare /opt/latex-renderer/current >/dev/null 2>&1 || recovery_failed=true
  http_control restart latex-renderer-api.service latex-renderer-internal-api.service \
    latex-renderer-admin-api.service "$web_service" latex-renderer-remote-mcp.service \
    >/dev/null 2>&1 || recovery_failed=true
  http_control stop latex-renderer-worker.service >/dev/null 2>&1 && \
    prepare_output_for_release /opt/latex-renderer/current >/dev/null 2>&1 && \
    http_control restart latex-renderer-worker.service >/dev/null 2>&1 || recovery_failed=true
  restore_lan_services >/dev/null || recovery_failed=true
  if [ "${deployment_mode:-}" = standalone ]; then
    http_control restart latex-renderer-standalone-gateway.service >/dev/null 2>&1 || recovery_failed=true
    http_control ready latex-renderer-standalone-gateway.service >/dev/null 2>&1 || recovery_failed=true
  fi
  systemctl start \
    latex-renderer-update-refresh.timer \
    latex-renderer-image-refresh.timer \
    latex-renderer-image-operation-watchdog.timer \
    latex-renderer-image-log-cleanup.timer >/dev/null 2>&1 || recovery_failed=true
  if [ "$recovery_failed" = true ]; then
    (echo "One or more local services could not be restored; inspect systemd state before retrying." >&2) || true
  else
    (echo "Local services restored after deployment failure." >&2) || true
  fi
}

agent_guard=
cleanup() {
  status=$?
  trap - EXIT INT TERM HUP
  if [ "$status" -ne 0 ]; then
    (deployment_report_failure "$status") || true
  fi
  cleanup_failed=false
  [ -z "$gateway_runtime_config" ] || rm -f -- "$gateway_runtime_config" || cleanup_failed=true
  [ -z "$admin_local_root" ] || rm -rf -- "$admin_local_root" || cleanup_failed=true
  [ -z "$client_smoke_root" ] || rm -rf -- "$client_smoke_root" || cleanup_failed=true
  [ -z "$mcpb_verify_root" ] || rm -rf -- "$mcpb_verify_root" || cleanup_failed=true
  [ -z "$temporary_root" ] || rm -rf -- "$temporary_root" || cleanup_failed=true
  if [ "$cleanup_failed" = true ]; then
    (echo "Deployment temporary-file cleanup failed; inspect private host state." >&2) || true
    [ "$status" -ne 0 ] || status=1
  fi
  if [ "$deployment_quiesced" != false ] && [ "$deployment_finished" != true ]; then
    [ "$direct_mutation_lock" != true ] || record_phase recovering
    restore_services_after_failure
  fi
  if [ -n "${agent_guard:-}" ]; then
    if ! rm -f -- "$agent_guard" || ! systemctl daemon-reload; then
      echo "Failed to remove the temporary MCP agent start condition." >&2
      [ "$status" -ne 0 ] || status=1
    fi
  fi
  if [ "$direct_mutation_lock" = true ]; then
    # Close only our copies. An interrupted child can still be selecting
    # current on the same open descriptions.
    record_phase finished "$status"
    exec 8<&- 9<&-
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

environment_file=/etc/latex-renderer/renderer.env
if [ ! -f "$environment_file" ]; then
  echo "renderer environment file not found: $environment_file" >&2
  exit 66
fi
if [ "${2:-}" = --direct-mutation-lock-held ] && [ -z "$parent_mutation_lock" ]; then
  "$LATEX_RENDERER_DEPLOY_NODE" "$source_root/deploy/scripts/direct-mutation-lock.mjs" --verify
  driver_ticks=$(awk '{print $22}' "/proc/$$/stat")
  driver_started=$(date -u +%FT%TZ)
  direct_mutation_lock=true
  record_phase preparing
elif [ -z "$parent_mutation_lock" ]; then
  acquire_direct_mutation_lock
fi
temporary_root=$(mktemp -d /tmp/latex-renderer-deploy.XXXXXX)
profile_validator="$source_root/deploy/scripts/validate-production-profile.mjs"
profile_plan=$("$LATEX_RENDERER_DEPLOY_NODE" "$profile_validator" "$environment_file" --profile-plan)
preflight_password_enabled=$("$LATEX_RENDERER_DEPLOY_NODE" "$profile_validator" --plan-field passwordEnabled "$profile_plan")
if [ "$preflight_password_enabled" = true ] && \
   [ ! -f /etc/latex-renderer/secrets/auth-password-pepper ]; then
  (umask 077; dd if=/dev/urandom \
    of=/etc/latex-renderer/secrets/auth-password-pepper \
    bs=32 count=1 status=none)
  chown root:latex-renderer \
    /etc/latex-renderer/secrets/auth-password-pepper
  chmod 0440 /etc/latex-renderer/secrets/auth-password-pepper
fi
verified_plan=$("$LATEX_RENDERER_DEPLOY_NODE" "$profile_validator" "$environment_file" --plan)
if [ "$profile_plan" != "$verified_plan" ]; then
  echo "Production authentication plan changed during secret preparation" >&2
  exit 75
fi
profile_field() {
  "$LATEX_RENDERER_DEPLOY_NODE" "$profile_validator" --plan-field "$1" "$verified_plan"
}
deployment_mode=$(profile_field deploymentMode)
if [ "$deployment_mode" = cloudflare ]; then
  deployment_environment_file=${LATEX_RENDERER_DEPLOYMENT_ENV_FILE:-/etc/latex-renderer/deployment.env}
  case "$deployment_environment_file" in /*) ;; *) echo "LATEX_RENDERER_DEPLOYMENT_ENV_FILE must be an absolute path" >&2; exit 64 ;; esac
  if [ ! -f "$deployment_environment_file" ]; then
    echo "deployment environment file not found: $deployment_environment_file" >&2
    exit 66
  fi
  deployment_environment_file=$(readlink -f -- "$deployment_environment_file")
  case "$deployment_environment_file" in "$source_root"/*) echo "Production deployment environment must be stored outside the Git worktree" >&2; exit 78 ;; esac
  if [ "$(stat -c '%u:%a' "$deployment_environment_file")" != "0:600" ]; then
    echo "Production deployment environment must be owned by root with mode 0600" >&2
    exit 78
  fi
  set -a
  # This is trusted root-owned shell syntax so values can be quoted safely.
  # shellcheck source=/dev/null
  . "$deployment_environment_file"
  set +a
  export PATH=/usr/bin:/usr/sbin:/bin:/sbin
fi
if [ "$deployment_mode" = cloudflare ]; then
  if ! printf '%s\n' "${CLOUDFLARE_ACCOUNT_ID:-}" | grep -Eq '^[0-9a-fA-F]{32}$'; then
    echo "CLOUDFLARE_ACCOUNT_ID must be a 32-character hexadecimal ID" >&2
    exit 65
  fi
  if ! printf '%s\n' "${CLOUDFLARE_TUNNEL_ID:-}" | grep -Eq '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'; then
    echo "CLOUDFLARE_TUNNEL_ID must be a UUID" >&2
    exit 65
  fi
  case "${CLOUDFLARE_ZONE_NAME:-}" in *.*) ;; *) echo "CLOUDFLARE_ZONE_NAME must be a DNS zone name" >&2; exit 65 ;; esac
  gateway_worker_config=${GATEWAY_WORKER_CONFIG_FILE:-/etc/latex-renderer/gateway-worker.wrangler.jsonc}
  case "$gateway_worker_config" in /*) ;; *) echo "GATEWAY_WORKER_CONFIG_FILE must be an absolute path" >&2; exit 64 ;; esac
  if [ ! -f "$gateway_worker_config" ]; then
    echo "Gateway Worker configuration file not found: $gateway_worker_config" >&2
    exit 66
  fi
  gateway_worker_config=$(readlink -f -- "$gateway_worker_config")
  case "$gateway_worker_config" in "$source_root"/*) echo "Gateway Worker production configuration must be stored outside the Git worktree" >&2; exit 78 ;; esac
  if [ "$(stat -c '%u:%a' "$gateway_worker_config")" != "0:600" ]; then
    echo "Gateway Worker production configuration must be owned by root with mode 0600" >&2
    exit 78
  fi
fi
public_origin=$(profile_field publicOrigin)
export PUBLIC_ORIGIN="$public_origin"

sync_user=${SUDO_USER:-$(stat -c '%U' "$source_root")}
sync_uid=$(id -u "$sync_user")
if [ "$sync_uid" -eq 0 ] || [ "$(stat -c '%u' "$build_root")" != "$sync_uid" ]; then
  echo "Deployment requires a non-root-owned build tree and its non-root owner" >&2
  exit 77
fi
sync_pnpm_bin="$build_root/.deployment-tooling/bin"
tool_guard=/usr/local/libexec/privileged-runtime.py
if [ -f "$tools_root/deploy/scripts/privileged-runtime.py" ]; then
  tool_guard="$tools_root/deploy/scripts/privileged-runtime.py"
fi
# The guard checks the release tools and starts package commands as the build
# owner. Direct deployment keeps its mutation descriptors in this driver.
run_deployment_pnpm() {
  /usr/bin/python3 -I -B -S "$tool_guard" deployment-run "$sync_user" "$build_root" "$source_root" "$@" 8<&- 9<&-
}
run_deployment_pnpm prepare
if [ ! -x "$sync_pnpm_bin/pnpm" ]; then
  echo "pnpm executable not found for deployment user: $sync_pnpm_bin/pnpm" >&2
  exit 69
fi
sync_group=$(id -gn "$sync_user")
require_normal_maintenance_for_smoke
deployment_checkpoint dependency-install
run_deployment_pnpm install --frozen-lockfile
# Probe the same OAuth fallback and API read permissions used after cutover.
# Without --apply these commands only inspect and plan route synchronization.
# Exit 2 means a valid plan has changes; authentication/API errors still abort.
if [ "$deployment_mode" = cloudflare ]; then
  deployment_checkpoint cloudflare-preflight
  run_deployment_pnpm exec node "$source_root/deploy/scripts/sync-public-worker-routes.mjs" || [ "$?" -eq 2 ]
  run_deployment_pnpm exec node "$source_root/deploy/scripts/sync-cloudflare-tunnel-config.mjs" || [ "$?" -eq 2 ]
fi
if [ "$deployment_mode" = cloudflare ]; then
  gateway_runtime_config=$(mktemp "$build_root/apps/gateway-worker/.wrangler.production.XXXXXX.jsonc")
  install -o "$sync_user" -g "$sync_group" -m 0600 "$gateway_worker_config" "$gateway_runtime_config"
fi

if [ "$build_root" = "$source_root" ]; then
  deployment_checkpoint production-build
  run_deployment_pnpm build:production-services
  run_deployment_pnpm build:client
fi
[ -f "$build_root/client-dist/manifest.json" ] || {
  echo "production client distribution was not generated before release copy" >&2
  exit 70
}
if [ "$deployment_mode" = cloudflare ]; then
  # Verify the exact generated client before any service cutover. Static assets
  # are prepared from those files without rebuilding or re-signing the client.
  deployment_checkpoint prepared-client-verification
  run_deployment_pnpm verify:mcpb
  run_deployment_pnpm exec node "$build_root/apps/public-web/build.mjs"
fi

# Freeze all TeX environment mutations before prepare-host changes the current
# release symlink, renderer.env, inventory, or persisted Image Manager state.
# The quiesce helper is backward-compatible with the release immediately before
# /v1/quiesce by stopping normal mutation callers before checking active state.
progress_step switch
deployment_checkpoint quiesce-and-prepare-host
# The remote MCP socket Wants the enabled agent. Keep a manually stopped
# agent down even when deployment or failure recovery reopens that socket.
# An agent that failed, waits for its restart or stopped together with the
# socket was not stopped by hand and starts again with the socket.
agent_unit=latex-renderer-public-mcp-agent.service
if systemctl is-enabled --quiet "$agent_unit" &&
   [ "$(systemctl show --property=ActiveState --value "$agent_unit")" = inactive ] &&
   systemctl is-active --quiet latex-renderer-remote-mcp.socket; then
  agent_guard_dir="/run/systemd/system/$agent_unit.d"
  mkdir -p "$agent_guard_dir"
  agent_guard="$agent_guard_dir/90-deploy-$$.conf"
  printf '[Unit]\nConditionPathExists=!/proc/%s\n' "$$" > "$agent_guard"
  systemctl daemon-reload
fi
quiesce_units=
for unit in latex-renderer-image-manager.service latex-renderer-internal-api.service \
  latex-renderer-standalone-gateway.service latex-renderer-admin-api.service latex-renderer-remote-mcp.service \
  latex-renderer-worker.service latex-renderer-output-quota.socket latex-renderer-image-refresh.service \
  latex-renderer-image-refresh.timer latex-renderer-image-operation-watchdog.timer; do
  case "$unit" in
    *.timer|*.socket|latex-renderer-image-manager.service|latex-renderer-image-refresh.service) systemctl is-active --quiet "$unit" ;;
    *) http_control active "$unit" ;;
  esac && quiesce_units="$quiesce_units $unit"
done
# A pending trap can run immediately after the helper stops services.
deployment_quiesced=pending
sh "$source_root/deploy/scripts/quiesce-image-manager.sh"
deployment_quiesced=true
record_phase "services stopped"
require_normal_maintenance_for_smoke
# The trusted tools may be newer than the target release during rollback.
image_policy_tool="$tools_root/deploy/scripts/image-update-policy.mjs"
if [ -f "$image_policy_tool" ]; then
  "$LATEX_RENDERER_DEPLOY_NODE" "$image_policy_tool" --prepare-deployment "$environment_file"
fi
# Close both admission paths before changing any mount or quota geometry.
# A fresh host has neither Worker unit until host preparation installs them.
http_control stop latex-renderer-worker.service
# Apply receipt permissions even when prepare-host.sh comes from older tooling.
if [ -f "$source_root/deploy/scripts/prepare-backup-verification.sh" ]; then
  sh "$source_root/deploy/scripts/prepare-backup-verification.sh"
fi
# Older host tools install the gateway unit but can omit its journal policy.
if [ "$tools_root" != "$source_root" ] &&
   [ -f "$source_root/deploy/systemd/journald@latex-renderer-mcp-gateway.conf" ]; then
  install -o root -g root -m 0644 "$source_root/deploy/systemd/journald@latex-renderer-mcp-gateway.conf" /etc/systemd/
fi
if [ -f "$source_root/deploy/scripts/security-advisories.mjs" ]; then
  runtime_policy_root=$source_root
  runtime_restore=gated
  # Install the guard, or replace an older unconditional one, while the
  # legacy release is still selected, before host preparation can fail and
  # cleanup restarts the legacy manager. The guard follows current across
  # the switch.
  if [ ! -f /opt/latex-renderer/current/deploy/scripts/security-advisories.mjs ]; then
    "$LATEX_RENDERER_DEPLOY_NODE" "$runtime_policy_root/deploy/scripts/install-manager-tmpfiles.mjs" \
      --configure-runtime-restore /opt/latex-renderer/current
    systemctl daemon-reload
  fi
else
  runtime_policy_root=$tools_root
  runtime_restore=preserve
  "$LATEX_RENDERER_DEPLOY_NODE" "$runtime_policy_root/deploy/scripts/install-manager-tmpfiles.mjs" \
    --configure-runtime-restore "$source_root"
fi
record_phase switching
# Match the reader used for admission. The previous slot's preparation
# script may switch current without verifying the locks or journals.
if [ "${LATEX_RENDERER_APPLICATION_ROLLBACK:-}" != 1 ]; then
  tools_root=$source_root
fi
LATEX_RENDERER_DIRECT_MUTATION_LOCK=true \
LATEX_RENDERER_PREPARE_SOURCE="$source_root" \
  sh "$tools_root/deploy/scripts/prepare-host.sh" "$release_id"
tools_root=${LATEX_RENDERER_DEPLOY_TOOLS_ROOT:-$source_root}
# Keep the guard through a failed forward deployment that still points to
# the legacy application. Host preparation switches current before returning.
if [ "$runtime_restore" = gated ]; then
  "$LATEX_RENDERER_DEPLOY_NODE" "$runtime_policy_root/deploy/scripts/install-manager-tmpfiles.mjs" \
    --configure-runtime-restore /opt/latex-renderer/current
fi
prepare_output_for_release "$source_root" --install-tools
if [ -f "$source_root/deploy/systemd/latex-renderer-backup-control.socket" ]; then
  install -o root -g root -m 0644 \
    "$source_root/deploy/systemd/latex-renderer-backup.service" \
    "$source_root/deploy/systemd/latex-renderer-backup-control.socket" \
    "$source_root/deploy/systemd/latex-renderer-backup-control@.service" \
    "$source_root/deploy/systemd/latex-renderer-backup-verify.service" /etc/systemd/system/
  systemctl daemon-reload
fi
if [ -f "$source_root/deploy/systemd/latex-renderer-host-runtime-refresh.path" ]; then
  install -o root -g root -m 0644 \
    "$source_root/deploy/systemd/latex-renderer-host-runtime-recovery.service" \
    "$source_root/deploy/systemd/latex-renderer-host-runtime-refresh.service" \
    "$source_root/deploy/systemd/latex-renderer-host-runtime-refresh.path" \
    "$source_root/deploy/systemd/latex-renderer-host-runtime-refresh.timer" /etc/systemd/system/
  systemctl daemon-reload
fi
# The running Updater supplies the trusted publication tools, which can predate
# socket activation. Install this verified release's listener definitions before
# reconciling or starting its consumers, even when those older tools omit them.
if [ -f "$source_root/deploy/scripts/http-idle-server.mjs" ]; then
  for socket in "$source_root"/deploy/systemd/*.socket; do
    if [ "${LATEX_RENDERER_APPLICATION_ROLLBACK:-}" = 1 ] && [ "${socket##*/}" = latex-renderer-update-manager.socket ]; then
      continue
    fi
    install -o root -g root -m 0644 "$socket" /etc/systemd/system/
  done
  if [ -f "$source_root/deploy/systemd/latex-renderer-worker-reconcile.service" ]; then
    install -o root -g root -m 0644 \
      "$source_root/deploy/systemd/latex-renderer-worker-reconcile.service" \
      "$source_root/deploy/systemd/latex-renderer-worker-reconcile.timer" /etc/systemd/system/
    install -o root -g root -m 0644 \
      "$source_root/deploy/systemd/latex-renderer-engine-idle.service" \
      "$source_root/deploy/systemd/latex-renderer-engine-idle.timer" \
      "$source_root/deploy/systemd/latex-renderer-image-operation-watchdog.service" /etc/systemd/system/
    install -o root -g root -m 0644 "$source_root/deploy/systemd/latex-renderer-status@.service" /etc/systemd/system/
    "$LATEX_RENDERER_DEPLOY_NODE" "$runtime_policy_root/deploy/scripts/install-manager-tmpfiles.mjs"
  fi
  systemctl daemon-reload
  http_control prepare "$source_root"
fi
if [ -f "$source_root/deploy/systemd/latex-renderer-lan-https.service" ]; then
  install -o root -g root -m 0644 \
    "$source_root/deploy/systemd/latex-renderer-lan-https.service" \
    "$source_root/deploy/systemd/latex-renderer-lan-authority.service" \
    "$source_root/deploy/systemd/latex-renderer-lan-renew.service" \
    "$source_root/deploy/systemd/latex-renderer-lan-renew.timer" /etc/systemd/system/
  install -o root -g root -m 0644 "$source_root/deploy/systemd/journald@latex-renderer-lan.conf" /etc/systemd/journald@latex-renderer-lan.conf
  systemctl daemon-reload
fi
if [ -f /etc/latex-renderer-lan-authority/authority.json ] && \
   [ -L /opt/latex-renderer-lan-authority/current ]; then
  "$LATEX_RENDERER_DEPLOY_NODE" "$source_root/deploy/lan-https/install-authority.mjs" "$source_root"
fi
if [ "$deployment_mode" = cloudflare ]; then
  /opt/latex-renderer/current/deploy/scripts/configure-host-access.sh
fi

if [ ! -f /etc/latex-renderer/secrets/image-manager-token ]; then
  (umask 077; openssl rand -hex 32 > /etc/latex-renderer/secrets/image-manager-token)
fi
chown root:root /etc/latex-renderer/secrets/image-manager-token
chmod 0400 /etc/latex-renderer/secrets/image-manager-token
if [ ! -f /etc/latex-renderer/secrets/update-manager-token ]; then
  (umask 077; openssl rand -hex 32 > /etc/latex-renderer/secrets/update-manager-token)
fi
chown root:root /etc/latex-renderer/secrets/update-manager-token
chmod 0400 /etc/latex-renderer/secrets/update-manager-token

"$LATEX_RENDERER_DEPLOY_NODE" "$source_root/deploy/scripts/application-database-file.mjs"
admin_local_root=$(mktemp -d /tmp/latex-renderer-admin-local.XXXXXX)
chown latex-renderer:latex-renderer "$admin_local_root"
chmod 0700 "$admin_local_root"
install -o latex-renderer -g latex-renderer -m 0400 \
  /etc/latex-renderer/secrets/api-key-pepper \
  "$admin_local_root/api-key-pepper"
3<&- 4<&- 5<&- 6<&- 7<&- runuser -u latex-renderer -- env \
  DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3 \
  RENDERER_ENV_FILE="$environment_file" \
  API_KEY_PEPPER_ID=v1 \
  API_KEY_PEPPER_FILE="$admin_local_root/api-key-pepper" \
  LATEX_RENDERER_ADMIN_GID="$(id -g latex-renderer)" \
  "$LATEX_RENDERER_USER_NODE" /opt/latex-renderer/current/apps/admin-local/dist/index.js 8<&- 9<&- \
  web-principals ensure --yes

systemctl daemon-reload
if [ "${LATEX_RENDERER_APPLICATION_ROLLBACK:-}" != 1 ]; then
  http_control enable latex-renderer-update-manager.service
  updater_handoff_pid=$(http_control deployment-updater start)
  if [ -n "$updater_handoff_pid" ]; then
    echo "Keeping the live legacy Updater until operation commit; independent activation will restore its supervised listener."
  fi
fi
/opt/latex-renderer/current/deploy/scripts/wait-update-manager-socket.sh
runtime_mode=$("$LATEX_RENDERER_DEPLOY_NODE" "$source_root/deploy/scripts/runtime-mode.mjs")
if [ "$runtime_mode" = compact ]; then
  sh "$source_root/deploy/scripts/configure-rootless-docker.sh" 8<&- 9<&-
fi
if [ "$runtime_restore" = gated ] || [ "$runtime_mode" = compact ] || [ "$parent_mutation_lock" = application-update ]; then
  sh "$source_root/deploy/scripts/wait-rootless-docker.sh" 3<&- 4<&- 5<&- 6<&- 7<&- 8<&- 9<&-
fi
if [ "$runtime_restore" = gated ]; then
  # Every deployment path, including the Update Manager, queues migration of a
  # Runtime seeded from an older release for the scheduled refresh.
  set -- --cold --defer-rebuild --reconcile-legacy
  if [ "$direct_mutation_lock" = true ]; then
    configured_image=$("$LATEX_RENDERER_DEPLOY_NODE" --input-type=module - "$environment_file" <<'NODE'
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
console.log(parseEnv(readFileSync(process.argv[2], "utf8")).RENDERER_IMAGE ?? "");
NODE
    )
    if [ "$configured_image" = sha256:0000000000000000000000000000000000000000000000000000000000000000 ]; then
      # Let the offline Image Manager initialize policy and bootstrap the first
      # Runtime under our lock, before starting its HTTP service or consumers.
      set -- --cold --bootstrap-initial-runtime
    fi
  fi
  restore_script="$source_root/deploy/scripts/restore-managed-runtime.sh"
  restore_hash=$(sha256sum "$restore_script")
  case "${restore_hash%% *}" in
    a42c7a3289fbefbad9db9ef3e92cf887f345e97f2ab5a11eb1ab765106e5f4ae|a23991e06523902df5ba7ae7de35083e7e92b24ac8b1aa7a4205b488b8d8cfd1)
      # v1.7.4 and v1.7.5–v1.7.8 predate --deployment-node. Adapt only
      # these sealed scripts in memory. Keep their flag parsers intact.
      restore_body=$(sed 's|runuser -u |runuser 3<\&- 4<\&- 5<\&- 6<\&- 7<\&- -u |g
        s|/usr/local/bin/node|"$LATEX_RENDERER_DEPLOY_NODE"|g
        s|--env-file-if-exists="$renderer_env"|"$restore_option"|g' "$restore_script")
      LATEX_RENDERER_RESTORE_LOCK_HELD=1 \
        restore_option="--import=data:text/javascript,await(await%20import('file://$tools_root/deploy/scripts/environment.mjs')).loadRestoreSettings()" \
        sh -eu -c "$restore_body" "$restore_script" "$@" 8<&- 9<&-
      ;;
    *)
      LATEX_RENDERER_RESTORE_LOCK_HELD=1 sh "$source_root/deploy/scripts/restore-managed-runtime.sh" --deployment-node "$LATEX_RENDERER_DEPLOY_NODE" "$@" 8<&- 9<&-
      ;;
  esac
else
  echo "Preserving the configured TeX Runtime for the legacy application release."
fi
http_control enable latex-renderer-image-manager.service
http_control restart latex-renderer-image-manager.service
http_control ready latex-renderer-image-manager.service
echo "Application deployment is using the configured TeX Runtime."
http_control enable latex-renderer-api.service latex-renderer-internal-api.service \
  latex-renderer-admin-api.service "$web_service" latex-renderer-remote-mcp.service latex-renderer-worker.service
http_control restart latex-renderer-api.service latex-renderer-internal-api.service \
  latex-renderer-admin-api.service "$web_service" latex-renderer-remote-mcp.service
http_control restart latex-renderer-worker.service
if [ -f "$source_root/deploy/systemd/journald@latex-renderer-mcp-gateway.conf" ]; then
  systemctl try-restart systemd-journald@latex-renderer-mcp-gateway.service
  systemctl try-restart latex-renderer-public-mcp-gateway.service
fi
# A daemon-reload alone leaves running processes under the old cgroup limits.
if [ -z "$agent_guard" ] && systemctl is-enabled --quiet "$agent_unit"; then
  systemctl try-restart "$agent_unit"
fi
if [ "$deployment_mode" = standalone ]; then
  http_control enable latex-renderer-standalone-gateway.service
  http_control restart latex-renderer-standalone-gateway.service
else
  http_control stop latex-renderer-standalone-gateway.service
  systemctl disable latex-renderer-standalone-gateway.service latex-renderer-standalone-gateway.socket >/dev/null 2>&1 || true
fi
systemctl enable --now \
  latex-renderer-update-recovery-gc.timer \
  latex-renderer-update-refresh.timer \
  latex-renderer-image-refresh.timer \
  latex-renderer-image-operation-watchdog.timer \
  latex-renderer-image-log-cleanup.timer
if [ -f "$source_root/deploy/systemd/latex-renderer-host-runtime-refresh.path" ] &&
   [ -d /opt/latex-renderer/host-runtime ]; then
  # The deployment owns the mutation lock. Run recovery and runtime refresh
  # independently after the release operation exits.
  systemctl enable latex-renderer-host-runtime-recovery.service
  systemctl enable --now latex-renderer-host-runtime-refresh.path latex-renderer-host-runtime-refresh.timer
fi
if systemctl is-enabled --quiet latex-renderer-worker.socket; then
  systemctl enable --now latex-renderer-worker-reconcile.timer
fi
if [ "$runtime_mode" = compact ]; then
  systemctl enable --now latex-renderer-engine-idle.timer
else
  systemctl disable --now latex-renderer-engine-idle.timer
fi

progress_step health
deployment_checkpoint local-service-readiness
http_control ready latex-renderer-api.service latex-renderer-internal-api.service \
  latex-renderer-admin-api.service "$web_service" latex-renderer-remote-mcp.service latex-renderer-worker.service
if [ "${LATEX_RENDERER_APPLICATION_ROLLBACK:-}" != 1 ]; then
  http_control deployment-updater ready "$updater_handoff_pid"
fi
http_control ready latex-renderer-image-manager.service
systemctl enable --now latex-renderer-status.socket
if [ "$deployment_mode" = standalone ]; then
  http_control ready latex-renderer-standalone-gateway.service
fi
for timer in latex-renderer-update-refresh.timer latex-renderer-image-refresh.timer latex-renderer-image-operation-watchdog.timer latex-renderer-image-log-cleanup.timer; do
  systemctl is-active --quiet "$timer"
done
/opt/latex-renderer/current/deploy/scripts/wait-update-manager-socket.sh

restore_lan_services

if [ "$deployment_mode" = cloudflare ]; then
  deployment_checkpoint public-worker-deployment
  systemctl is-active --quiet cloudflared
  run_deployment_pnpm --filter @latex-renderer/gateway-worker exec wrangler deploy --config "$gateway_runtime_config"
  run_deployment_pnpm --filter @latex-renderer/public-web exec wrangler deploy \
    --config "$source_root/apps/public-web/wrangler.jsonc" \
    --assets "$public_asset_root/apps/public-web/dist"
  run_deployment_pnpm exec node "$source_root/deploy/scripts/sync-public-worker-routes.mjs" --apply
fi

client_base="$public_origin/downloads/client"
mcpb_base="$public_origin/downloads/mcpb"
published_root="/opt/latex-renderer/releases/$release_id"
if [ "$deployment_mode" = standalone ]; then
  # Publication may reuse older generated bytes from this exact immutable
  # source. Check what the server actually serves, not a newly signed rebuild.
  local_manifest_path="$published_root/client-dist/manifest.json"
  local_mcpb_manifest_path="$published_root/client-dist/mcpb.json"
else
  local_manifest_path="$source_root/client-dist/manifest.json"
  local_mcpb_manifest_path="$source_root/client-dist/mcpb.json"
fi
archive_path="$temporary_root/client-archive.zip"
deployment_checkpoint client-archive-verification
actual_hash=$("$LATEX_RENDERER_DEPLOY_NODE" "$source_root/deploy/scripts/verify-public-client-assets.mjs" \
  "$client_base" "$local_manifest_path" "$archive_path" "$release_id")
unzip -t "$archive_path" >/dev/null
deployment_checkpoint mcpb-archive-verification
mcpb_hash=$("$LATEX_RENDERER_DEPLOY_NODE" "$source_root/deploy/scripts/verify-public-mcpb-assets.mjs" \
  "$mcpb_base" "$local_mcpb_manifest_path" \
  "$temporary_root/latex-renderer-local.mcpb" "$release_id")
mcpb_verify_root=$(mktemp -d /tmp/latex-renderer-mcpb-verify.XXXXXX)
chown "$sync_user:$sync_group" "$mcpb_verify_root"
chmod 0700 "$mcpb_verify_root"
install -o "$sync_user" -g "$sync_group" -m 0600 \
  "$temporary_root/latex-renderer-local.mcpb" \
  "$mcpb_verify_root/latex-renderer-local.mcpb"
install -o "$sync_user" -g "$sync_group" -m 0600 \
  "$local_mcpb_manifest_path" "$mcpb_verify_root/mcpb.json"
3<&- 4<&- 5<&- 6<&- 7<&- runuser -u "$sync_user" -- "$LATEX_RENDERER_USER_NODE" \
  "$source_root/client/verify-mcpb.mjs" \
  "$mcpb_verify_root/latex-renderer-local.mcpb" \
  "$mcpb_verify_root/mcpb.json" 8<&- 9<&-
cache_buster="release=$release_id&fresh=$(date +%s)"
deployment_checkpoint public-installer-content
deployment_public_asset deployment_expect_body "$client_base/install.mjs?$cache_buster" 'installDistribution'
deployment_checkpoint public-downloads-content
deployment_public_asset deployment_expect_body "$public_origin/downloads/?$cache_buster" 'href="/downloads/client/latest.zip"'

deployment_checkpoint client-smoke-directory
client_smoke_root=$(mktemp -d /tmp/latex-renderer-client-smoke.XXXXXX)
chmod 0700 "$client_smoke_root"
deployment_checkpoint client-installer-download
deployment_public_asset deployment_fetch \
  "$client_base/install.mjs?$cache_buster" \
  "$client_smoke_root/client-install.mjs"
deployment_checkpoint client-uninstaller-download
deployment_public_asset deployment_fetch \
  "$client_base/uninstall.mjs?$cache_buster" \
  "$client_smoke_root/client-uninstall.mjs"
chown "$sync_user:$sync_group" \
  "$client_smoke_root/client-install.mjs" \
  "$client_smoke_root/client-uninstall.mjs"
chown "$sync_user:$sync_group" "$client_smoke_root"
deployment_checkpoint client-install
deployment_json "$temporary_root/client-setup.json" 8<&- 9<&- \
  runuser -u "$sync_user" -- "$LATEX_RENDERER_USER_NODE" "$client_smoke_root/client-install.mjs" \
  --base-uri "$client_base/" \
  --install-directory "$client_smoke_root/client" \
  --bin-directory "$client_smoke_root/bin" \
  --skill-target none \
  --mcp-target none \
  --json
deployment_checkpoint client-installed-release
"$LATEX_RENDERER_DEPLOY_NODE" -e '
  const { result } = require(process.argv[1]);
  const { version } = require(process.argv[2]);
  if (result?.version !== version || result.status?.state?.archiveSha256 !== process.argv[3])
    process.exit(1);
' "$temporary_root/client-setup.json" "$local_manifest_path" "$actual_hash"
deployment_checkpoint client-doctor
deployment_json "$temporary_root/client-doctor.json" 8<&- 9<&- \
  runuser -u "$sync_user" -- env PATH="$client_smoke_root/bin:${LATEX_RENDERER_USER_NODE%/*}:$PATH" \
  "$client_smoke_root/bin/latex-render" doctor --json
deployment_checkpoint client-install-doctor-json
"$LATEX_RENDERER_DEPLOY_NODE" -e '
  const fs=require("node:fs");
  for(const file of process.argv.slice(1)){
    const value=JSON.parse(fs.readFileSync(file,"utf8"));
    const serialized=JSON.stringify(value);
    if(value.success!==true||/apiKey|uploadTicket|jobTicket|lrk_/i.test(serialized))process.exit(1);
  }
' "$temporary_root/client-setup.json" "$temporary_root/client-doctor.json"
deployment_checkpoint client-uninstall
deployment_json "$temporary_root/client-remove.json" 8<&- 9<&- \
  runuser -u "$sync_user" -- "$LATEX_RENDERER_USER_NODE" "$client_smoke_root/client-uninstall.mjs" \
  --install-directory "$client_smoke_root/client" \
  --bin-directory "$client_smoke_root/bin" \
  --keep-credential \
  --keep-skills \
  --json
deployment_checkpoint client-uninstall-json
"$LATEX_RENDERER_DEPLOY_NODE" -e '
  const value=require(process.argv[1]);
  if(value.success!==true||value.command!=="setup.remove"||value.result?.removed!==true)process.exit(1);
' "$temporary_root/client-remove.json"
deployment_checkpoint client-uninstall-directory
test ! -e "$client_smoke_root/client"
deployment_checkpoint local-home
deployment_expect_body http://127.0.0.1:3101/ 'data-public-page="home"'
deployment_checkpoint local-admin
deployment_expect_body http://127.0.0.1:3101/admin/ 'data-page="dashboard"'
deployment_checkpoint local-tex
deployment_expect_body http://127.0.0.1:3101/admin/tex-environment/ 'data-page="tex"'
deployment_checkpoint local-health
deployment_expect_body http://127.0.0.1:3104/health '"status":"ok"'
deployment_checkpoint public-rendering-status
attempt=0
until deployment_expect_body "$public_origin/status/?$cache_buster&attempt=$attempt" 'data-rendering-status="online"'; do
  attempt=$((attempt + 1))
  [ "$attempt" -lt 10 ] || { echo "Public rendering status did not become healthy" >&2; exit 1; }
  sleep 2
done

deployment_checkpoint owner-query
active_owner_count=$(sqlite3 /var/lib/latex-renderer/renderer.sqlite3 \
  "SELECT COUNT(*) FROM users WHERE role='owner' AND status='active';")
if [ "$active_owner_count" -gt 0 ]; then
  deployment_checkpoint production-render-smoke
  LATEX_RENDER_BASE_URL="$public_origin" \
    /opt/latex-renderer/current/deploy/scripts/smoke-test-production.sh 8<&- 9<&-
else
  echo "No active owner exists yet; authenticated render smoke is deferred until owner bootstrap."
fi
if [ "$deployment_mode" = cloudflare ]; then
  deployment_checkpoint tunnel-reconciliation
  run_deployment_pnpm exec node "$source_root/deploy/scripts/sync-cloudflare-tunnel-config.mjs" --apply
  deployment_checkpoint public-worker-boundary
  LATEX_RENDER_BASE_URL="$public_origin" \
    "$source_root/deploy/scripts/smoke-test-public-worker-boundary.sh"
fi

progress_step finalize
deployment_checkpoint artifact-pruning
(
  # As at preparation, use the forward release or the active rollback tools.
  if [ "${LATEX_RENDERER_APPLICATION_ROLLBACK:-}" != 1 ]; then
    tools_root=$source_root
  fi
  "$LATEX_RENDERER_DEPLOY_NODE" "$retention" verify-selection "$selection_lock"
  sh "$tools_root/deploy/scripts/prune-production-artifacts.sh" "$release_id"
)

if [ -f "$source_root/deploy/scripts/install-n624-latex.sh" ]; then
  deployment_checkpoint client-launcher
  sh /opt/latex-renderer/current/deploy/scripts/install-n624-latex.sh
fi
if [ -f "$source_root/deploy/systemd/latex-renderer-backup-control.socket" ]; then
  deployment_checkpoint backup-control
  systemctl enable --now latex-renderer-backup-control.socket
fi

deployment_finished=true
# The old controller must finish persisting its operation before it is stopped.
# This separate service retries a busy shared mutation lock at most three times.
if [ "${LATEX_RENDERER_APPLICATION_ROLLBACK:-}" != 1 ]; then
  deployment_checkpoint updater-cutover-scheduling
  systemd-run --quiet --collect --on-active=10s \
    --unit="latex-renderer-updater-cutover-$(date +%s)" \
    /usr/bin/systemctl start latex-renderer-updater-activate.service
fi
echo "Production release deployed and verified: $release_id"
echo "Cross-platform installer: $client_base/install.mjs"
echo "Windows PowerShell installer: $public_origin/downloads/windows/install.ps1"
echo "Client archive SHA-256: $actual_hash"
echo "Claude Desktop MCPB: $mcpb_base/latest.mcpb"
echo "MCPB SHA-256: $mcpb_hash"
