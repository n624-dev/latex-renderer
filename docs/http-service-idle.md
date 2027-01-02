# HTTP services on demand

The managed Linux installation can release HTTP process memory between requests.
Web (3101), Remote MCP (3104), Admin API (3102), Internal API (3103), and Renderer
API (3100) use loopback-only systemd sockets. The listener remains open when its
Node process exits; the next request starts that process and waits for readiness.
Public URLs, credentials, permission boundaries, and rendering results do not
change. First access after sleep includes the cost of starting Node and opening
the database.

Worker activation and the opt-in compact manager/engine lifecycle are described
in [compact runtime](compact-runtime.md). The standalone gateway also supports
the shared HTTP activation lifecycle. Classic Worker/manager startup remains
available.

## Settings

HTTP activation defaults to enabled with a 900-second timeout. Use
`idle.httpEnabled` (`true` or `false`) and `idle.httpTimeoutSeconds`
(integer seconds from 30 to 86400) to review changes.

```sh
sudo n624-latex server config preview --set idle.httpTimeoutSeconds=600
sudo n624-latex server config apply --approval "$approval" --set idle.httpTimeoutSeconds=600
```

Set `approval` to the reviewed ID. The transaction reconciles listeners,
boot links and the standalone gateway dependency under the shared mutation lock.
Use [server setup status and recovery](server-settings-wizard.md#non-interactive-server-settings)
after an interruption. An unchanged review leaves services running as before.

Standalone reconciliation checks for pending setup, ingress reload and
authentication work under the same lock. It checks again after probing
services. A setup or reload journal, an interrupted journal write or uncertain
metadata stops reconciliation before it changes timers, listeners or unit files.

The timeout starts after the last real response and request body have finished.
An active upload, download, or stream prevents sleep. An idle keep-alive
connection does not. OAuth authorization state remains in SQLite; short-lived
refresh retry replies and anonymous registration rate-limit windows also hold
the process awake until their existing expiry. Pending OIDC login state and
the separate 15-minute limits on login starts and recovery pairing keep the
owning authentication service awake, including when a shorter HTTP timeout is
configured. Sleep does not revoke sessions or add an authentication requirement.

## Status and monitoring

The management page distinguishes running, waiting for access, starting, and
unavailable HTTP services. A listening socket with an inactive, successful
service is healthy waiting. A failed service, start-limit failure, missing
listener, or failed listener is unavailable. `Type=notify` keeps starting
separate from a process that has actually opened its endpoint.

Inspect status without waking a backend:

```bash
node /opt/latex-renderer/current/deploy/scripts/http-services.mjs status \
  latex-renderer-web.service latex-renderer-remote-mcp.service \
  latex-renderer-api.service latex-renderer-admin-api.service \
  latex-renderer-internal-api.service
```

The public status probe reads systemd and the bounded Worker heartbeat at
`/run/latex-renderer-worker-health/state.json` when backends are asleep. The
heartbeat contains only PID, timestamp, mode and stopping status; its dedicated
directory is writable only by Worker. It is volatile and removed on Worker
shutdown. Existing SQLite heartbeat and rendering health checks remain.

`GET`/`HEAD` health probes do not extend the real-request idle deadline. Repeated
HTTP probes against a sleeping endpoint still wake it, so external monitoring
should inspect socket/service state rather than poll all five HTTP endpoints.
An actively viewed page or API client can legitimately keep a service awake.

Lifecycle logs contain service identity, activation mode, configured timeout,
and `http_service.idle_exit` or `http_service.idle_cleanup_failed`. They contain
no authorization headers, cookies, request query strings, or tokens.

When settings reconciliation cannot resume a consumer, it logs
`http_service.reconcile_resume_failed` for each one, with the unit, the step
(`enable` or `start`), the activation mode, a short one-line reason, the unit
and listener states, and systemd's latest message about that unit during the
reconciliation. The final error, code `HTTP_RESUME_FAILED`, names every failed
unit with the same details. Long opaque values are withheld from these reasons.
These reads share one 15-second budget, because they run while consumers are
stopped; a unit reached after the budget is spent reports `not collected`.

In compact mode, every consumer unit depends on the image and update manager
listeners (`.socket`), not on the manager services. Before, the Admin API unit
still named the update manager service, so an administration request during a
settings change could start update management outside its socket, and the change
then failed when it reopened that listener. An application rollback that keeps
a legacy Updater controller without a listener keeps the service dependency.

## Deployment and recovery

Use the standard release updater and recovery commands. HTTP consumers are
stopped together with their listeners before database/configuration cutover,
so a new request cannot reactivate a writer during recovery. Resume starts the
listener without requiring a sleeping process to run. Boot authentication
recovery completes before listeners become available.

The running Updater can supply host-preparation tools from an older release.
The application deployment therefore installs its own verified socket units
and reconciles their service definitions before enabling consumers. Signed
update validation includes the actual 1.5.7 Updater, in addition to historical
installation and native ARM64 baselines.

RC1/RC2 did not complete this older-tools migration. If a failed update already
moved `current`, the same-version apply guard can reject a retry. Inspect the
protected recovery point, actual application/Updater identities, data and
services first; use a fixed newer candidate through the standard update path.
Do not rewrite an immutable release, force a database rollback, or discard an
unreviewed recovery journal to bypass the failure.

These listeners deliberately start after normal boot recovery. Their units
disable the default early socket ordering and explicitly retain shutdown
ordering; otherwise `sockets.target`, `basic.target`, and recovery would form an
ordering cycle. An offline boot-graph regression test verifies both the working
graph and detection of that cycle.

The historic `latex-renderer-admin-web` name remains supported. Only one of
that listener and `latex-renderer-web.socket` owns port 3101. Existing hosts
keep their selected Web name; status and reviewed configuration use the same
logical Web role.

Restoring a release that predates socket activation restores its own service
definitions and ordinary service boot links, and stops/disables the new sockets
before the older code binds the ports. Never restore only application files
while leaving mismatched unit definitions. Recovery journals and protected
recovery points retain their existing review requirements.

For deliberate HTTP maintenance, use the privileged logical control entrypoint
with explicit service names rather than `systemctl stop` on a service alone:

```bash
sudo node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop \
  latex-renderer-api.service
sudo node /opt/latex-renderer/current/deploy/scripts/http-services.mjs start \
  latex-renderer-api.service
```

Stopping only `.service` allows the still-active `.socket` to start it again.
Do not grant these privileged commands to untrusted clients.

## Validation and measurement

Unit fixtures retain a real inherited listener across child-process exits and
exercise queued first requests, unfinished bodies, streams, passive health,
invalid descriptors, disabled mode, OAuth activity leases, and the Hono/MCP
transport. The `http-idle` workflow additionally exercises actual systemd on
native AMD64 and ARM64 disposable runners, including parallel wake, readiness,
crash-loop detection, quiescence, and restoration of an older ordinary service.

Existing authentication, upload/download, rendering, and signed release update
validation remain required. A tiny transport fixture is not a full deployment
acceptance result.

Measure the same host/configuration after wake, after the full configured idle
period, on first access, and after a completed rendering job. Record process
PSS/RSS, swap PSS, actual PID disappearance, listener state, first-response and
job-start latency. Do not sum RSS as a physical-memory guarantee or treat old
measurements as promised savings. Active connections and ordinary service
activity can delay the idle period; low available memory alone is not a failed
idle test.
