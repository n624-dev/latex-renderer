#!/bin/sh
set -eu

if [ "$(id -u)" -ne 0 ]; then
  echo "smoke-test-production.sh must run as root" >&2
  exit 77
fi

source_root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
database=/var/lib/latex-renderer/renderer.sqlite3
pepper=/etc/latex-renderer/secrets/api-key-pepper
smoke_user=latex-renderer
smoke_group=$(id -gn "$smoke_user")
smoke_gid=$(id -g "$smoke_user")
admin_cli="$source_root/apps/admin-local/dist/index.js"
render_cli="$source_root/client-dist/latex-renderer-client/app/latex-render.cjs"
temporary_root=$(mktemp -d /tmp/latex-renderer-smoke.XXXXXX)
smoke_pepper="$temporary_root/api-key-pepper"
key_id=
service_account_id=

run_smoke_admin() {
  3<&- 4<&- 5<&- 6<&- 7<&- runuser -u "$smoke_user" -- env \
    LATEX_RENDERER_ADMIN_GID="$smoke_gid" \
    DATABASE_PATH="$database" API_KEY_PEPPER_ID=v1 API_KEY_PEPPER_FILE="$smoke_pepper" \
    "${LATEX_RENDERER_USER_NODE:-/usr/local/bin/node}" "$admin_cli" smoke-key "$@"
}

cleanup() {
  status=$?
  trap - EXIT HUP INT TERM
  if [ -n "$key_id" ] && [ -n "$service_account_id" ]; then
    if ! run_smoke_admin revoke \
      --key-id "$key_id" --service-account "$service_account_id" --yes >/dev/null 2>&1; then
      echo "Production smoke credential revocation failed" >&2
      status=1
    fi
  fi
  rm -rf -- "$temporary_root"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

chown "$smoke_user:$smoke_group" "$temporary_root"
chmod 0700 "$temporary_root"
install -o "$smoke_user" -g "$smoke_group" -m 0400 "$pepper" "$smoke_pepper"

owner_id=${LATEX_RENDER_SMOKE_OWNER_ID:-$(sqlite3 "$database" "SELECT id FROM users WHERE role='owner' AND status='active' ORDER BY created_at,id LIMIT 1;" 2>/dev/null || true)}
if [ -z "$owner_id" ]; then
  echo "an active owner or LATEX_RENDER_SMOKE_OWNER_ID is required" >&2
  exit 64
fi
public_origin=$(sed -n 's/^PUBLIC_ORIGIN=//p' /etc/latex-renderer/renderer.env | tail -n 1)
if [ -z "$public_origin" ]; then
  echo "PUBLIC_ORIGIN is missing from /etc/latex-renderer/renderer.env" >&2
  exit 65
fi

run_smoke_render() {
  3<&- 4<&- 5<&- 6<&- 7<&- runuser -u "$smoke_user" -- env \
    -u LATEX_RENDER_API_KEY -u LATEX_RENDER_PROFILE \
    XDG_CONFIG_HOME="$temporary_root/config" \
    LATEX_RENDER_BASE_URL="$public_origin" \
    "${LATEX_RENDERER_USER_NODE:-/usr/local/bin/node}" "$render_cli" "$@"
}

printf 'Production smoke check: local-credentials-cleanup\n' >&2
run_smoke_admin cleanup-jobs --yes >/dev/null

printf 'Production smoke check: local-credentials-create\n' >&2
run_smoke_admin create \
  --owner-id "$owner_id" --yes > "$temporary_root/key.json"

token=$("${LATEX_RENDERER_DEPLOY_NODE:-/usr/local/bin/node}" -e 'const x=require(process.argv[1]);process.stdout.write(x.token)' "$temporary_root/key.json")
key_id=$("${LATEX_RENDERER_DEPLOY_NODE:-/usr/local/bin/node}" -e 'const x=require(process.argv[1]);process.stdout.write(x.keyId)' "$temporary_root/key.json")
service_account_id=$("${LATEX_RENDERER_DEPLOY_NODE:-/usr/local/bin/node}" -e 'const x=require(process.argv[1]);process.stdout.write(x.serviceAccountId)' "$temporary_root/key.json")

install -d -o "$smoke_user" -g "$smoke_group" -m 0700 \
  "$temporary_root/config" "$temporary_root/project"
printf '%s\n' \
  '\documentclass{ltjsarticle}' \
  '\usepackage{tikz}' \
  '\begin{document}' \
  '\section*{Production smoke test}' \
  '日本語とEnglishのLaTeXレンダリング確認。' \
  '\begin{tikzpicture}' \
  '\draw[blue,thick] (0,0) rectangle (4,1);' \
  '\node at (2,0.5) {日本語 / English};' \
  '\end{tikzpicture}' \
  '\end{document}' > "$temporary_root/main.tex"
install -o "$smoke_user" -g "$smoke_group" -m 0400 \
  "$temporary_root/main.tex" "$temporary_root/project/main.tex"

printf 'Production smoke check: client-login\n' >&2
printf '%s' "$token" | run_smoke_render auth login --api-key-stdin >/dev/null
token=

printf 'Production smoke check: render-and-preview\n' >&2
run_smoke_render render "$temporary_root/project" --json > "$temporary_root/render.json" || {
  # The client output names the failing stage without credentials or tickets.
  head -c 16384 "$temporary_root/render.json" >&2
  echo "Production smoke render failed" >&2
  exit 1
}
cat "$temporary_root/render.json"

printf 'Production smoke check: artifact-verification\n' >&2
job_id=$("${LATEX_RENDERER_DEPLOY_NODE:-/usr/local/bin/node}" -e '
  const value=require(process.argv[1]);
  const serialized=JSON.stringify(value);
  if(value.success!==true||value.command!=="render"||value.result?.job?.status!=="succeeded")process.exit(1);
  if(/apiKey|uploadTicket|jobTicket/i.test(serialized))process.exit(1);
  process.stdout.write(value.result.job.id);
' "$temporary_root/render.json")
test -n "$job_id"
test -s "$temporary_root/project/.render/result.pdf"
test -s "$temporary_root/project/.render/previews/page-1.png"
"${LATEX_RENDERER_DEPLOY_NODE:-/usr/local/bin/node}" -e 'const f=require("node:fs");const b=f.readFileSync(process.argv[1]);if(b.subarray(0,5).toString()!=="%PDF-")process.exit(1)' "$temporary_root/project/.render/result.pdf"
"${LATEX_RENDERER_DEPLOY_NODE:-/usr/local/bin/node}" -e 'const f=require("node:fs");const b=f.readFileSync(process.argv[1]);if(!b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))process.exit(1)' "$temporary_root/project/.render/previews/page-1.png"
"${LATEX_RENDERER_DEPLOY_NODE:-/usr/local/bin/node}" -e 'const x=require(process.argv[1]);if(x.success!==true)process.exit(1)' "$temporary_root/project/.render/errors.json"

printf 'Production smoke check: job-cleanup\n' >&2
run_smoke_render jobs delete "$job_id" --yes --json > "$temporary_root/delete.json" || {
    echo "Production smoke job deletion failed" >&2
    exit 1
  }
"${LATEX_RENDERER_DEPLOY_NODE:-/usr/local/bin/node}" -e 'const x=require(process.argv[1]);if(x.success!==true||x.command!=="jobs.delete")process.exit(1)' "$temporary_root/delete.json"

echo "Production smoke test passed: Japanese/English PDF and PNG preview were rendered."
