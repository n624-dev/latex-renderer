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
durable commit → save the previous sign-in policy if changed → remove journal.
Unit execution and local HTTP readiness have
finite timeouts/retries. Errors and HTTP bodies are not copied into privileged
logs. Stale review, incomplete credentials or missing owner fail before stopping
services. A pending journal blocks release deployment and another apply.

Finally verify owner login with every enabled method in a private window. Only
then remove unused old credentials/identities through normal tooling. Each
consumer permanently retires incompatible cookies before starting its listener;
the other enabled method's valid sessions are retained.

## Failure, interruption and restart

The setup recovery command handles authentication-only changes and policy
returns (journal format 1), settings changes (format 2), OIDC secret staging
and retained-secret returns (format 3), and cleanup of retained credentials
(format 6).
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

The private directory `/etc/latex-renderer/authentication-transaction/` (`0700`)
holds two bounded, root-only files (`0600`). Never upload or commit either file.

- `journal.json` contains the private EnvironmentFile before and after the change.
  Recovery removes it when the transaction is complete.
- `return.json` keeps one previous sign-in policy, the approved change hashes
  and credential fingerprints. The password pepper stays in its managed file.
  Keep that file and the owner's registered credentials.

Each activation of an OIDC client secret starts unconfirmed, even if the
same secret was used before. Confirmation requires a successful owner OIDC
sign-in for that exact generation after activation. An installed policy,
secret preparation, provider metadata, readiness and policy or display-name
edits cannot confirm it. For an existing installation without activation
evidence, tracking starts when the backend first observes the live slot.
An earlier login cannot count.

Login records alone cannot identify the client ID or secret generation.
The local confirmation backend therefore requires explicit approval by a
root administrator. The administrator selects an existing owner before a
five-minute window opens. That owner must sign in once through OIDC in a
fresh browser session during the window. Only then can the administrator
approve that sign-in for the active generation.

The server holds the host mutation lock throughout the window. It checks
the registered identity, a new successful login audit event and the owner's
live session, then checks them again before saving. The same host, database,
public address, provider, client, policy and secret generation must still be
in use. If the session ends, the database is restored, multiple logins make
the evidence ambiguous or the process stops, start over with a fresh login.
Approval cannot be reused. Confirmation grants no access and changes no
accounts, keys or sessions.

On the installed server run `sudo n624-latex server auth oidc status`.
To confirm the active secret, run
`sudo n624-latex server auth oidc confirm --owner-id ID` with the existing
owner's user ID. Wait for the prompt **before signing in**. Have the owner
sign in through OIDC in a private window. Press Enter in the terminal, then
type `CONFIRM` only if you verified that sign-in. An already confirmed
generation succeeds without another prompt. Confirmation records a past
sign-in and cannot establish whether the provider will still accept that
secret on return.

Rotation keeps at most one confirmed previous secret with its original
issuer, client ID and policy. Further rotations without confirmation leave
that copy and its retention date unchanged. Rotating a confirmed generation
replaces it. Staging while OIDC is disabled leaves the record alone.

A public address change alone permits rotation, removal and local discard
independently. It does not authorize a return to the old address. Other
sign-in settings and live credentials must still match for rotation or
removal. Disabling OIDC or discarding the retained copy removes that secret.
Completing a return consumes the reviewed record. Status reports only whether
the current generation is confirmed and whether a previous secret is held
and since when. See [Return to a previous sign-in method](#return-to-a-previous-sign-in-method).

To remove the retained copy, run `sudo n624-latex server auth oidc discard`.
Check the retention time and type `DISCARD`. A change to the reviewed record
invalidates consent. The current secret stays in place. Use Ctrl+C to cancel.
Both commands require a terminal and accept no credentials or approval IDs.

**If a secret leaks**, revoke it at the provider immediately. Replace any
affected live credential and discard the retained copy locally. Local cleanup
cannot revoke a provider credential. Keep the private directory out of backups,
diagnostics and support bundles. Never paste its contents into a command.

Recovery checks the expected file hashes before finishing an interrupted
replacement or cleanup. Each replacement uses a fixed temporary file and
syncs the file and directory. Recovery keeps a committed policy in place.

**Recovery never restores the database.** Cookies retired while trying the new
policy stay revoked even when old config is restored. Log in again. A DB backup
restore could revive cookies and is not authentication rollback.

This command does not downgrade an application release. Older releases cannot
understand new host keys, and a dual-method policy cannot be represented by old
`AUTH_MODE`. Do not downgrade with a new-format EnvironmentFile or live consumers;
release/legacy-format migration requires a separate reviewed operator procedure.

## Return to a previous sign-in method

Use the installed Linux server's root terminal. Confirm that it is private
and unrecorded, including sudo I/O, scrollback and session logs. Keep an
independent way to administer the host. Check `sudo n624-latex server config status`
and resolve pending work first. This procedure cannot restore an old public
address or revive a revoked session.

For any destination with OIDC, first verify the [browser handoff](#browser-handoff)
and [ingress protections](#ingress-checks-before-enabling-browser-recovery)
on the serving route. Stop if any hop can record bodies, queries, cookies,
authorization links or response headers. Obtain the expected public HTTPS
origin and provider address independently from trusted deployment records.
Use a private browser window with credential saving disabled.

1. Run `sudo n624-latex server auth return`. Only the output format is
   optional. Never supply an owner ID, pairing code or approval on the command
   line, by pipe, in a file or through the environment. Input is hidden.
2. Type `POLICY` for the previous sign-in settings or `RETAINED` for the
   confirmed previous OIDC client secret. The latter keeps the current policy
   and drops the outgoing secret. There is no automatic fallback.
3. If prompted, enter the existing ID of an active owner registered with the
   destination issuer. Open `/login/recovery/` on the trusted public site.
   Verify HTTPS, hostname and port in the address bar **before** entering
   the one-time terminal code in the form. Never put it in a URL. Verify the
   provider address on the confirmation page before following the link.
   Authenticate as that owner. The browser grants no session or approval.
4. Check the selected operation and destination sign-in mode on the terminal.
   Type exactly `RETURN POLICY` or `RETURN RETAINED` as prompted. On a mismatch
   or unexpected origin, close the window and press Ctrl+C before approving.
   The review lasts at most five minutes. Cancellation or expiry requires
   a new review and, for OIDC, a fresh exchange. After approval wait for
   completion. The browser landing page cannot tell you the result.
5. On success, test a fresh owner login with every enabled method in a new
   private window. Verify that retired sessions still fail. After restoring
   a secret, use the [separate confirmation procedure](#failure-interruption-and-restart)
   with another fresh login. A return consumes the reviewed record.

If the command fails or is interrupted, check `sudo n624-latex server config status`
before retrying. Follow [journal recovery](#failure-interruption-and-restart)
with the same release when needed. Verify the active policy and
`sudo n624-latex server auth oidc status`. Provider failure, a mismatched
owner or an expired proof cannot authorize a swap. Resolve the cause before
starting over. Keep private material out of diagnostics and support reports.

## Local policy return backend

The internal planner checks the previous change without applying it. Separate
backend operations accept policy returns and retained-secret returns.
Only the installed server command starts the private terminal review.

- A policy return rebuilds only the previous authentication settings in the
  current EnvironmentFile. Later changes to unrelated settings stay in place.
  The current policy must match the record and the deployment mode and all
  public URLs must match the previous deployment exactly. If the destination
  enables OIDC, the managed slot must still have the recorded secret and its
  explicit issuer and client binding, even after OIDC was disabled. A retained
  copy carried through a policy edit cannot substitute for that slot.
- The policy operation refuses secret rotations. The separate retained-secret
  operation accepts only a rotation with a confirmed retained generation. Its
  original policy, deployment addresses, issuer and client must match the live
  policy exactly. Both credentials must have their own verified binding.
  The operator must approve the same private review after the provider accepts
  the retained credential. A copied approval or an equivalent live secret
  cannot authorize a swap.

Both paths require the recorded credential fingerprints, including the same
password pepper if either policy uses passwords, and an active owner with a
registered destination method. A password-only return needs no contact with
the current provider. Local checks cannot establish that the owner remembers
the password or that an external service is available.

The local operation must hold the host mutation lock. For any destination
with OIDC, select an active owner registered with that issuer, even if
passwords are also enabled. A fresh OIDC authorization uses
the configured issuer's HTTPS discovery, state cookie, nonce and S256 PKCE.
The local client authenticates the code exchange with the selected secret
alone. It checks the signed ID token against the selected owner's registered
issuer and subject. Email, metadata, past logins, errors and invalid grants
cannot establish acceptance. The provider must enforce client authentication
for this confidential client. A successful exchange cannot detect a provider
that ignores the secret or guarantee future availability.

The host mutation lock covers review, local approval, publication and cleanup.
The private review expires after five minutes or when the ID token expires,
whichever comes first. One attempt consumes it, even on cancellation.

Before changing files or stopping services, the backend checks the boot
dependencies loaded by systemd, even when recovery is active. The effective
`Before` list for `latex-renderer-authentication-recovery.service` must include
`latex-renderer-admin-api.service` and `latex-renderer-remote-mcp.service`.
The effective `Requires` list for `latex-renderer-api.service` must include
the recovery service. Missing dependencies block the return.

The backend checks the destination and requires both consumers and recovery
to be active. It skips the old policy's health check so a broken sign-in method
does not block recovery. After both consumers stop, immediately before the
atomic replacement, it rechecks the host, database, owner registration,
configuration, credentials, exact record, target and any OIDC acceptance.

Both consumers must report the destination policy before commit. A failure
before commit restores the previous configuration and keeps the return
record for a fresh review. Incomplete rollback keeps the journal for recovery.
Revoked sessions stay revoked. The format-1 journal's `policyReturn` field
binds the file hashes and credential evidence to the return. Commit also
records the intent to remove that exact `return.json`, including any retained
secret. After interruption, recovery keeps the committed policy and finishes
cleanup without creating a reverse record. A different record blocks deletion.
Use the matching release until recovery finishes.

### Retained-secret return

The pending format-3 journal holds the original and destination credentials
and bindings in the protected recovery directory. With both consumers stopped,
the backend checks the approved evidence again at each atomic rename. The
managed secret stays at `0440` and its binding at `0600`. The operation restores
the saved service and socket states, probes both consumers and rechecks the
registered owner and provider proof before commit. It leaves the environment,
accounts, keys and sessions alone.

Before commit, recovery restores the original slot and binding even if only
one rename finished. The reviewed record stays available for a fresh attempt.
Commit replaces the pending journal with the new activation details and file
hashes, dropping both credential copies. Recovery can finish replacing the
exact reviewed record with activation tracking alone. A different record or
unexpected slot blocks cleanup. The outgoing secret is never retained for a
reverse return, even if an owner confirmed it. The restored secret starts
unconfirmed. Use the normal confirmation procedure with a later owner OIDC
sign-in. The provider check grants no session and cannot confirm the activation.

### Private terminal interaction

The adapter requires root, interactive input and error streams and a controlling
Linux terminal. It opens `/dev/tty` directly for both directions, disables
echo and readline history and accepts at most 128 input bytes per prompt.
Use only a private, unrecorded terminal. Device checks cannot detect screen
sharing, terminal recording, scrollback collection or privileged session
logging. Verify those protections before running the command.

The operator explicitly selects `POLICY` or `RETAINED`. Only the selected
locked operation runs. When the destination requires OIDC, it asks for an
owner ID and starts one recovery listener. Once the socket is ready the
adapter writes the pairing value once, directly to the terminal. No message
hook, command result, argument, environment variable, log or file receives
that value. Browser responses, provider URLs and credentials stay out of
the prompts. A password-only policy skips the owner prompt and listener.

The approval prompt identifies the return kind and destination sign-in
mode. Only the matching `RETURN POLICY` or `RETURN RETAINED` answer returns
the original frozen review to the locked operation. No approval is saved.
The five-minute terminal limit starts with the choice. The backend's review
and token deadlines still apply. Interruption, EOF, unexpected input and
timeout before approval cancel the interaction. Cleanup restores terminal
mode and waits for listener shutdown. After approval the adapter waits for
the transaction to finish so cancellation cannot detach a running cutover.

### Browser handoff

The locked return client adds `recovery.` to a full 32-byte random state.
Ordinary sign-in keeps its 43-character state. The handoff is in memory only.
Admin accepts pairing on `POST /auth/oidc/start` and dispatches recovery
responses on `GET /auth/oidc/callback`. The GET start path still starts
ordinary sign-in. Only an OIDC return review starts the listener.

Web serves `GET /login/recovery/` dynamically, even during lockdown or when
the current provider is unavailable. Opening it grants no access and makes
no request for a session, provider configuration or review status. The
page uses `no-store` and `noindex`. It loads no scripts. Language links
carry only the selected locale. The operator enters the single-use code
from the private server terminal in a masked field and explicitly submits
the form. Only the `pairing` field goes in the same-origin POST body.
Keep it out of URLs, storage, logs and analytics. The form requests
autocomplete off. Use a private browser with credential saving disabled.

The [Fetch standard](https://fetch.spec.whatwg.org/#append-a-request-origin-header)
specifies that a native POST under `no-referrer` can send `Origin: null`.
Only the pairing page uses `strict-origin` so the HTTPS POST carries the
public origin without sending the page path or query in the referrer.
Keep the exact Origin check and Admin's `no-referrer` response policy.

The page keeps `form-action 'self'`. [Browsers differ on whether this
restriction follows redirects](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/form-action).
Admin ends a successful HTML form navigation on the same origin with
`200 OK`. The confirmation shows the destination provider's origin.
Check it before following the single link to verify your identity. If it
is unexpected, close the page and cancel the review. The link starts a
separate navigation. There is no automatic redirect, script or external
resource. Pairing has already spent the code. Reloading cannot renew it.

The confirmation requires an explicit `text/html` entry with positive
quality in `Accept`. When present, `Sec-Fetch-Mode` must be `navigate` and
`Sec-Fetch-Dest` must be `document` for this response. Wildcards alone and
other clients retain the empty `303` to the provider. These headers select
the response only. They grant no authority. The page uses the saved display
language, then `Accept-Language`, then English. It sets no language cookie.
Admin keeps `default-src 'none'`, permits only the fixed stylesheet by hash
and blocks forms, framing and base URLs. Verify the full handoff in each
supported browser through the actual ingress before operational use.

Pairing requires the exact public Origin. If supplied, `Sec-Fetch-Site`
must be `same-origin`. The POST accepts no query and only an uncompressed
`application/x-www-form-urlencoded` body with optional UTF-8 charset.
Admin checks the declared length and limits the original stream to 256 bytes.
It uses the OIDC start limit of 20 attempts per client address per 15 minutes
with separate in-memory counters, including when ordinary OIDC is disabled.
The idle shutdown timer respects the window. Only the pairing value reaches
the socket.

Admin checks the HTTPS authorization URL, single recovery state and corresponding
cookie name, attributes and lifetime before either success response. Admin
rejects replies that repeat the pairing code in the URL or cookie. The
confirmation escapes the validated URL in the link and sends no `Location`.
Pairing failures redirect to `/` without setting any cookie. The app's existing
origin allowlist can reject a request with `403` before dispatch. Responses
use `no-store` and `Referrer-Policy: no-referrer`. Pairing never reads or
changes a login session.

1. The locked review gives `createOidcRecoveryInteraction` its authorization
   request, exact state, destination issuer, abort signal and remaining time. The operator gets
   a random 32-byte pairing value. Pairing accepts one `pairing` form field
   (256 bytes maximum for the form). A successful match spends the value and
   releases the authorization redirect and a separate random 32-byte cookie.
   The per-flow `__Host-` cookie is Secure, HttpOnly and SameSite=Lax with
   path `/`. Its lifetime rounds down to whole seconds left in the review.
2. Before handling login or provider errors, Admin calls
   `classifyOidcCallback` on the complete query, preserving duplicates.
   Only `login` may continue to sign-in. Any recovery state, including one
   mixed with a login state, stays reserved after cancellation, expiry,
   restart or replay. An unavailable operation cannot turn it into a login.
3. Recovery accepts exactly one matching `state`, one nonempty `code` of
   at most 4096 visible ASCII characters and one matching per-flow cookie.
   The only optional response field is a single `iss` of 1 to 2048 visible
   ASCII characters. Providers may omit it. If present, the locked operation
   compares its form-decoded value exactly with `target.authentication.oidc.issuer`
   before exchanging the code. Case, explicit ports, percent escapes and
   trailing slashes matter. Neither the live sign-in configuration nor the
   authorization endpoint determines the expected identifier.
   The query and Cookie header limits are 16 KiB and 8 KiB. There is no
   legacy cookie fallback. An unrelated state cannot spend the flow.
   A parsed response containing the expected state consumes the attempt,
   including empty, malformed or mismatched issuers, provider errors,
   duplicate or unknown fields and cookie failures.
4. Only the locked operation receives the code. It rechecks the review before
   exchanging it with its own verifier and secret. Pairing grants no session,
   access or approval. Completion, cancellation and the original five-minute
   review timeout drop the pending handoff. Pairing never renews that window.

### Local recovery socket and trust boundary

Only the root process holding the host mutation lock should start the
listener for one review. It resolves the existing `latex-renderer` group and
uses the Linux AF_UNIX stream socket
`/run/latex-renderer-oidc-return/review.sock`. The directory is
`root:latex-renderer` mode `0710` and the socket is `root:latex-renderer`
mode `0660`. The service can traverse the directory and connect. It cannot
list, create or replace entries. Both ends check the root-owned path through
`/run`, reject symlinks and writable parents and check the exact directory
and socket permissions. Admin pins the socket identity across connect before
sending a proof. The listener checks it before dispatch and removal.

The server binds privately and publishes a hard link without replacing any
entry. The private name is removed before pairing. Cancellation and completion
close the listener and remove only the verified socket. The empty directory
can remain. An occupied path, including a stale socket after a crash, blocks
the next review. A root operator must verify that the old operation has ended
and inspect the entry before cleanup.

Admin runs as `latex-renderer:latex-renderer`. Other processes sharing that
identity or group can connect too. The socket cannot identify Admin among
them. Only trusted services should share this identity. Treat the host,
root and these services as part of the recovery trust boundary. Group
membership alone cannot pair a browser or submit a successful callback.
No service credential is reused. Only the local operator receives the
pairing value once the socket is ready.

Each connection carries one request and one response. Each direction uses
printable ASCII fields terminated by LF and ends with a write half-close.
Both ends wait for EOF before accepting a frame. Limits are eight concurrent
connections per side, two seconds per connection, 6400 request bytes and
17 KiB per response. The original review deadline still applies.

- `pair` accepts only the pairing value. Success returns the authorization
  redirect and the new per-flow Set-Cookie value.
- `callback` carries the exact recovery state, its single cookie value and
  the code. When supplied, the decoded issuer follows in a fifth field
  beginning with `iss=`. An absent issuer keeps the four-field frame.
  Admin rejects ambiguous states and missing or duplicate matching
  cookies locally. It never forwards a Cookie header or another flow's cookie.
  For a provider error or malformed response it sends an empty code to fail
  the matching attempt. The reply acknowledges delivery only. The socket
  offers no settings, approval, exchange, session or access operations.

The existing origin policy still applies. Only a callback GET with one valid
recovery state and a single well-formed matching cookie can forward a callback.
Admin expires only that flow's cookie, even if the listener is unavailable.
HEAD requests cannot forward a proof or clear a recovery cookie.

Recovery and ambiguous callbacks receive the same empty `303` redirect to
the public home page (`/`) with `no-store` and `Referrer-Policy: no-referrer`.
The redirect conveys no result. Admin skips sign-in, logout, access request
offers and session creation. It does not log the query, headers or transport
exceptions.

### Ingress checks before enabling browser recovery

The Cloudflare Tunnel routes and standalone Nginx, Caddy and Apache rules
send `/auth/` directly to Admin. The renderer API gateways do not handle
these requests. Nginx's login rate zone covers password login only. Confirm
edge rate controls and timeouts, preservation of Origin and the trusted
client address header (`CF-Connecting-IP` on Cloudflare or an overwritten
`X-Latex-Renderer-Client-IP` on standalone).

The current versioned standalone Nginx template protects exactly
`/auth/oidc/start` and `/auth/oidc/callback` on custom HTTPS, the automatic
LAN backend and private candidates. Both locations keep access logging off
and discard local error diagnostics. They stream requests and responses
without temporary files, including chunked requests, and reject bodies over
256 bytes with `413`. Admin still checks the original form. A 32 KiB upstream
header buffer fits the 16 KiB authorization URL, cookies and other headers.
GET sign-in and the original callback query still go directly to Admin.
Application updates leave installed configurations in place. Check the
serving generation before relying on these protections.

Nginx still logs warnings and errors to stderr outside these locations.
TLS, request-line and header parsing, and server-level denials precede
location handling. Early errors can include the request target. Request-line
and header limits are unchanged, so a callback within Admin's query and
cookie limits can still exceed a parser limit before reaching the route.
The LAN bridge discards its HTTP server and reverse proxy error logs, but
terminates TLS and parses requests independently. The backend checks do
not cover bridge diagnostics or tracing.

Check both paths at each edge, proxy and diagnostic service, including
operator-managed templates, error handling and Cloudflare logging.
Prevent request bodies, callback queries, cookies, confirmation HTML and
response headers such as Location and Set-Cookie from being logged, traced
or written to disk. Disable analytics and link rewriting on the confirmation.
Verify the proxy preserves the navigation headers, page policies and the
bounded authorization URL in both the HTML and redirect responses.
Keep pairing and cookie values private.
Never pass callback URLs, codes, tokens, verifiers or provider secrets through
logs, the terminal, process arguments or files.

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

Before operational use, verify the handoff in private Chromium, Firefox
and WebKit windows on an isolated deployment with a test owner. Exercise
each intended HTTPS route, including the actual proxy and logging settings.

- Verify the masked form submits the exact Origin, stays on site under CSP,
  displays the expected provider address and requires a separate click.
  Check the recovery cookie on the callback and its removal without capturing
  the values. Check for leaks in early error handling as well as normal traffic.
- Test rejection, cancellation, expiry, replay, a wrong owner and an unavailable
  provider. No recovery callback should log anyone in or approve a return.
  Verify ordinary sign-in separately, including when OIDC was initially disabled.
- With both kinds of return, verify that only terminal approval changes the
  host. Check fresh owner sign-in and continued rejection of retired sessions.
  At the unchanged public address check TLS, callbacks, Admin API, Remote MCP
  and a representative render.

Normal tests use temporary private files, actual SQLite and bounded injected
service adapters. They include failure before/after publication, ENOSPC, broken
recovery, stale config, corrupt state, unsafe links, durable commit cleanup and a
real SIGKILL followed by reopened-store recovery. Native Password/signed OIDC
login passes through the shared public environment factory and real Admin/Remote
MCP routes. Existing browser tests check method visibility and escaping.
No test certifies production root/systemd, a real external IdP, Cloudflare
policy, or production TLS.
