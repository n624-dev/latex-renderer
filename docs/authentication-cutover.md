# Reviewed authentication changes

Use a verified versioned release with the server settings CLI and authentication
recovery unit. The authentication change runs locally with OS root privileges.

## Supported policies

Existing `AUTH_MODE=cloudflare-access|password|oidc` retains its original behavior.
New configuration uses either `AUTH_BACKEND=cloudflare-access`, or:

```dotenv
AUTH_BACKEND=native
AUTH_PASSWORD_ENABLED=true
AUTH_OIDC_ENABLED=true
OIDC_DISPLAY_NAME=School Account
```

At least one native method is required. Both flags must be explicit booleans;
`AUTH_MODE` and new keys cannot coexist. The display label is presentation text
only. It is written as one unquoted `renderer.env` line, so setup rejects a
label that starts with a quote (`"`, `'` or `` ` ``) or contains a backslash or
`#`. A quote after the first character is accepted.
Password-only, OIDC-only and both work with standalone or Cloudflare
hosting. Access still requires Cloudflare hosting and both verified audiences.
Cloudflare hosting is not itself an authentication backend.

When upgrading, an installed label that setup now rejects keeps working for
sign-in, and setup can still read it. Setup refuses to preview or apply a
review that keeps that label, and asks for the OIDC display name to be
changed. Change `authentication.oidc.displayName` in the Authentication
category. The label change and other settings can be applied in the same
review.

With both methods enabled, first owner bootstrap uses Password. Provision OIDC
later with explicit issuer/subject on that same owner. Matching email never links
identities; no switch resets an owner or regenerates existing credentials.

## Prepare and review

Open existing-host Setup Web or CUI and choose a target sign-in method in the
Authentication category. When the target policy requires Owner preparation,
the wizard collects the explicit credential and runs preparation before the
switch. For automation, use the
[reviewed Owner preparation command](server-settings-wizard.md#existing-owner-preparation).
Keep old credentials until private-window login succeeds. The OIDC redirect
URI remains `PUBLIC_ORIGIN/auth/oidc/callback`.

The following target policy retains Password and enables OIDC on a Native
deployment.

```sh
# Bash
settings=(
  --set authentication.oidcEnabled=true
  --set authentication.oidc.issuer=https://identity.example.test/tenant
  --set authentication.oidc.clientId=configured-client-id
  --set 'authentication.oidc.displayName=School Account'
)
sudo n624-latex server config preview "${settings[@]}"
sudo n624-latex server config apply --approval "$approval" "${settings[@]}"
```

Use the ID from the preview after reviewing the settings and impact. An existing
Cloudflare host can switch between Access and Native. The existing-host cutover
preserves deployment mode and public origin.

## Apply and confirm

This root-only command shares the application/TeX mutation lock. The selected consumers must already be active or available through their activation sockets. Before stopping anything it
verifies required secrets, an active owner with an explicitly registered enabled
method, and both current local policy endpoints. These checks cannot prove an
external provider or password is usable: verify real login yourself. Do not edit
config, secret files or owner identities concurrently outside normal tooling.
Read-only owner checking never creates or repairs an account. No new command is
added to sudoers or exposed to CI/browser clients.

Order: durable private journal → stop both consumers → confirm stopped → atomic
EnvironmentFile replacement → start both → verify both `/auth/config` policies →
durable commit → remove journal. Unit execution and local HTTP readiness have
finite timeouts/retries. Errors and HTTP bodies are not copied into privileged
logs. Stale review, incomplete credentials or missing owner fail before stopping
services. A pending journal blocks release deployment and another apply.

Finally verify owner login with every enabled method in a private window. Only
then remove unused old credentials/identities through normal tooling. Each
consumer permanently retires incompatible cookies before starting its listener;
the other enabled method's valid sessions are retained.

## Failure, interruption and restart

The setup recovery command handles authentication-only changes (journal
format 1), settings changes (format 2), and OIDC secret staging (format 3).
Keep the matching release installed while any setup journal exists.

Ordinary failure attempts a coordinated stop, old config restore and restart with
readiness checks. Incomplete recovery retains the private journal and refuses
further apply/deployment. Inspect only private host state and run:

```sh
sudo n624-latex server config status
sudo n624-latex server config recover
```

`latex-renderer-authentication-recovery.service` is required/ordered before both
consumers. At boot a pending transaction restores the old config **before** either
listener starts; a durable committed transaction keeps the new config. With no
journal, startup recovery writes no configuration and does not recursively take
an updater's already-held mutation lock. Recovery refuses corrupt/unknown records,
unsafe permissions/links, running consumers during boot recovery, and outside
config edits. Resolve those manually; do not delete a journal to bypass the guard.

The journal is under `/etc/latex-renderer/authentication-transaction/` (`0700`),
with at most one bounded `0600` record and two bounded temporary files. It contains
private before/after EnvironmentFile contents: never upload or commit it. Records
are removed after commit/recovery and directory changes are fsynced. There is no
accumulated history. Known interrupted temporary files are collected on the next
operation, not by recursively deleting arbitrary directories.

**Recovery never restores the database.** Cookies retired while trying the new
policy stay revoked even when old config is restored. Log in again. A DB backup
restore could revive cookies and is not authentication rollback.

This command does not downgrade an application release. Older releases cannot
understand new host keys, and a dual-method policy cannot be represented by old
`AUTH_MODE`. Do not downgrade with a new-format EnvironmentFile or live consumers;
release/legacy-format migration requires a separate reviewed operator procedure.

## Runtime settings on an existing host

Use `server config schema` to list the 20 reviewed host limits and six idle
settings. To apply a subset, pass only those flags to preview and repeat them
with `config apply --approval`. The existing-host transaction preserves
DB/storage paths, the renderer image and Ingress. Job timeouts are capped at
840 seconds to retain the Worker drain margin.

All selected limit consumers must already be active. Standalone selects the
Gateway as well as the five common services; Cloudflare selects only the common
services and never starts/stops an unrelated Standalone Gateway. Selection is
fixed by the validated installed deployment profile, not by a caller's unit list.
Preflight verifies secrets,
the existing active owner's explicitly provisioned login method, TLS/interface
requirements and enabled native OIDC Discovery. It then checks current health
before journaling/stopping anything. The renderer API, Admin, Remote MCP and
Internal API stop before the worker, whose active render drains normally. The
Standalone Gateway stops before its required Internal API so systemd's propagated
stop cannot leave it behind. Only after all are stopped is one env published.
All selected HTTP listeners resume and must be operational; an idle backend is
healthy when its listener is available. Other selected services must be active;
both `/auth/config` policies and the renderer `3100`/Internal API `3103` health
responses must match, including Gateway `3105` health on Standalone. An active
service without a reachable healthy Gateway does not certify successful apply.
No root shell, caller-selected unit list, new sudo permission,
automatic disk expansion, provider fallback, credential generation, DB restore
or Image Manager operation is introduced. Nginx and Cloudflare are not restarted.
Full server settings also quiesce Web so HTTP idle settings apply consistently;
auth-only changes retain their narrower consumer set. See
[HTTP service lifecycle](http-service-idle.md).

Failure uses the same durable recovery command and journal as auth-only changes.
Format-2 recovery selects consumers from the durable journal's before profile
and checks they are stopped at boot before restoring
an uncommitted configuration. A committed record retains the new config; corrupt
state or outside edits require operator review and block further apply/deployment.
Foreground rollback restores and verifies the selected Gateway too; a failed
Gateway start or readiness check retains the journal for explicit recovery.
Old release recovery that understands only format 1 must not be used for a live
format-2 journal. Verify real owner login and a representative render afterwards;
local health does not prove external login or successful Docker rendering.

CLI refusal keeps its fixed failure message and adds only an allowlisted
`phase` code for the last operation entered (for example `review-read`,
`recovery-order` or `readiness`). This is a diagnostic hint, not proof of the
original cause if recovery also ran. Exception text, response bodies, paths and
environment/credential values are never included; CUI/Web keep their existing
fixed frontend failure message. No additional diagnostic files or accumulating
management state are created.

## Test coverage and limits

Normal tests use temporary private files, actual SQLite and bounded injected
service adapters. They include failure before/after publication, ENOSPC, broken
recovery, stale config, corrupt state, unsafe links, durable commit cleanup and a
real SIGKILL followed by reopened-store recovery. Native Password/signed OIDC
login passes through the shared public environment factory and real Admin/Remote
MCP routes. Existing browser tests check method visibility and escaping.
No test certifies production root/systemd, a real external IdP, Cloudflare
policy, or production TLS.
