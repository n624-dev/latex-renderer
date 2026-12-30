# B21 personal font preparation in MCP

[bindPersonalFontPreparation](../packages/renderer-core/src/personal-font-preparation.ts)
is an offline check for a proposed personal registration. Only injected tests can reach it from MCP. Keep ordinary [diagnosis and rendering](font-supply-contract.md)
on their existing paths, including shared access, retries and saved pins.

## Offline MCP contract

The [shared definition](../packages/contracts/src/offline-font-tool.ts) stays
outside the production catalogue. No startup setting selects it. Tests supply
the authenticated API, an independent review surface and fixed offline evidence.
The Local adapter belongs to one stdio connection. Direct Remote receives the
current OAuth identity. The public gateway uses one history per authorization
and a live HTTPS or Agent route. It opens document references with the existing
gateway key. The Renderer resolves the original operation under its own grant.

| Action | Arguments besides `action` | Effect |
| --- | --- | --- |
| `preview` | `input` in the existing font check format | Checks ownership and policy, displays the private view and returns the same view. |
| `confirm` | `reference`, `digest` | Consumes an independent approval for that exact view and attempts the operation once. |
| `cancel` | `reference`, `digest` | Requests cancellation of that operation alone. |
| `result` | `reference`, `digest` | Reads the owner's receipt. Only this action can return `committed`. |

The authenticated review surface retains its own copy. Its `take` callback
returns the exact displayed view once only after a separate explicit choice.
The [test surface](../tests/helpers/font-mcp.ts) simulates this choice outside
MCP. Sending a reference, digest, modified view or approval flag cannot grant
consent. A lost reply leaves registration unknown. Lookup can outlive the plan
within the receipt window and never repeats registration.

Use all five Local permissions or the Remote read, render and personal font
permissions for listing, capabilities and each call. Public tests also require
`fontTool: 1` on the authenticated availability reply and the existing
[correlation checks](public-mcp-font-relay-correlation.md). A peer reporting
only `fontRpc` cannot receive tool calls. Only confirmation enters the
registration history. Keep the original route through confirmation and
cancellation. Pass the history's `revoked` observer to the existing disconnect
handler. Missing evidence stays unknown.

## Call order

1. Authenticate the current connection and check document access separately.
   For Local MCP, check the same render key with
   [authorizeLocalFontPreparation](../apps/internal-api/src/local-font-preparation.ts).
   For Remote and relayed MCP, authenticate at the Renderer and run
   [requirePersonalFontPreparation](../packages/remote-mcp-core/src/oauth.ts)
   with the effective grant. Public calls also require all the
   [public scope checks](font-supply-contract.md#b21-personal-font-permission).
   Do not infer grants from listing, administrator status or earlier consent.
2. Before issuing a preview, bind once on the idle admission connection.
   The server's synchronous `read` supplies the current document input, actor,
   intended owner, scope, third-party use, confirmation policy, engine and
   complete ordered selection from the same operation. A prospective registration
   has no row yet. Check its owner against the active database user and the
   document owner. Require explicit `private` and `thirdParty === false` from
   trusted server policy. Never accept these facts from tool arguments or infer
   them from licence permissions. Missing evidence blocks preparation.
3. On **every** read the `authorize` callback repeats the applicable check in
   step 1 against the resolved target and returns the authenticated preparation
   actor. Local uses the key's service account and owner. Remote uses the
   authenticated user. Keep credential and connection identity bound separately
   in the [single-use reference](../packages/renderer-core/src/font-preparation-references.ts).
   Never return an actor copied from the request.
4. The check resolves the Source or owned revision and reloads the selection
   in one database snapshot. Direct selections retain input order. Saved
   selections use recorded pins in database order. Reject an unrecorded
   selection even if empty. Each ID must occur once and match a ready, private
   registration of this user by ID, output hash and byte size. Include files
   absent from the diagnostic candidates. Never filter a shared entry out of
   the list or substitute another registration with identical bytes.
5. Use confirmation policy only. Keep the binding with the preview through
   `issue` and `confirm`. Call `requireCurrent()` on each live preparation read,
   at confirmation and before each sensitive step. Discard the binding and
   preview on failure. A new binding cannot validate an earlier confirmation.

## Offline Local MCP adapter

Call [bindLocalPersonalFontPreparation](../apps/internal-api/src/local-personal-font-preparation.ts)
on the originating API's idle admission connection before issuing the preview.
The API supplies its own key configuration and storage settings. The adapter
constructs both services on that connection. A verifier on a second handle
could miss an uncommitted revocation even with the same database file.
Reauthentication uses `recordUsage: false` to avoid updating `last_used_at`
or upgrading the preview's read transaction. Ordinary authentication is unchanged.

On each check, `current()` must synchronously supply the live bearer, a
non-reused connection ID, a digest recomputed from the live plan, its deadline and the
complete request from step 2. Return no observation on disconnect or loss of
evidence. Abort the operation signal on cancellation. The binding keeps a
fingerprint of the original credential and grant, including both security
versions and expiry. Even a rotation successor on the same account requires
a new preview. All five [Local permissions](../packages/contracts/src/index.ts)
must remain explicit. Missing permissions retain `INSUFFICIENT_SCOPE` and its
guidance. Other failed checks return `FORBIDDEN`.

After confirmation, call the returned `begin()` once immediately before
acquisition. It requires a fresh `BEGIN IMMEDIATE` and releases the lock before
returning the single-use `requireInTransaction` check for the final transaction
below. Keep this function on the originating API. The
[offline tests](../tests/local-personal-font-preparation.test.ts) write a
test-only receipt before that check so a failed check must roll it back.
The [current route actor](../apps/internal-api/src/routes.ts) carries a Job
credential owner that survives rotation and provides no Local MCP connection
lifetime. It cannot supply this observation by itself.

## Offline Local MCP connection lifetime

Use one [lifetime registry](../apps/internal-api/src/local-font-lifetime.ts)
per originating API process. It indexes live renewals only. The
[confirmation registry](font-supply-contract.md#process-local-confirmation-references-b11-b2021)
still owns capacity, confirmation and single use.

The [offline test](../tests/local-font-transport.test.ts) installs
[mountOfflineLocalFonts](../apps/internal-api/src/local-font-transport.ts)
on a fresh internal app and routes the existing client’s font POST directly
to it in memory. The production router, gateway and tool catalogue have no
entry for this exchange. The inspection fixture runs a simulated attempt
and a separate check without publication. The [registration fixture](../tests/helpers/local-font-registration.ts)
uses the same confirmation and lifetime with a disposable SQLite store.
API and Worker open independent review ledgers over fixed release bytes,
rebuild the plan and compare the digest under the Worker lease. The prior
inspection and isolated reader use fixed evidence. Only the originating
API holds the registration callback.

Attach [one Local adapter](../apps/mcp-server/src/local-font-transport.ts)
to the server and streams of each test stdio connection. The first preview
opens the connection. Deliver the strict view before acknowledging it.
Keep its reference and digest for [read-only lookup](local-font-preparation-result.md)
even if confirmation loses its reply. Lookup alone opens no preparation
connection. The API maps the connection, reference and digest back to
the original ticket. Neither the preparation ID nor the ticket crosses
HTTP. Keep connection IDs out of tool inputs, displays and logs.

1. Call `connect()` once per stdio instance. Keep its random connection ID
   private to that instance. On a new preview call `prepare` with the actual
   authorization header, preview request signal and a synchronous server
   reader. Use the issued preparation ID throughout B11. Read back the
   actual plan's ID, recomputed digest, original deadline and personal
   request on every observation. Never copy the expected ID into an
   unrelated observation. Keep the ticket out of tool arguments and logs.
2. Call `previewDelivered()` on successful delivery. This detaches only the
   preview request. On delivery failure or individual cancellation call
   `cancel()`. Couple the operation signal to cancellation of its reference.
   On EOF, a write failure or server close, disconnect that instance in both
   registries. On shutdown dispose both. Reconnect with a fresh ID and start
   empty after restart. A missing record cannot be created by renewal.
3. For each delivered, pending preparation start the
   [Local timer](../apps/mcp-server/src/local-font-renewal.ts) with its
   operation signal. Keep it running through acquisition and call `finish()`
   on settlement. Use the [shared timing](../packages/contracts/src/font-preparation.ts)
   of 5 seconds between ticks and 15 seconds of validity. Send the connection ID, reference, digest, next sequence
   starting at one and actual bearer through the authenticated path. Reject the callback on failure. Never overlap or retry requests.
4. Only the API measures time. Each update must pass the original binding's
   `requireCurrent()` before the old expiry. Expiry is exclusive and capped at
   the original plan deadline. The API counts elapsed time even if wall time
   stalls. A detected clock regression closes the registry. A stale sequence
   or foreign ticket grants no extension. Failed live checks stop the operation.
5. After independent confirmation, pass the ticket and current authorization
   to `begin` with the confirmation request signal. Pass the same proof from
   live state to the returned final check under the original write lock.
   A successful check removes the renewal record immediately.

The API can observe a disconnect or expiry, but cannot establish the instant
the Local process stopped. If the response is lost after the final check,
`responseLost()` returns `unknown` with the original user ID, preparation ID
and digest for internal read-only lookup. The same uncertainty applies if
the transaction subsequently rolls back. Reauthenticate the owner for lookup.
Never infer registration from this check or a consumed claim. A process crash
can also lose the in-memory handle. Durable result evidence belongs to the
result lookup implementation. Never resume or repeat acquisition.

## Final transaction

After asynchronous checks, the originating API must enter `db.transaction`
on the same admission connection. Call `requireInTransaction(db)` inside
that write transaction once, after the provisional writes and before commit.
A separate read, another connection and a Worker result cannot authorize
this step. Let failures escape to roll back the transaction.

In that same transaction repeat the [B11 checks](font-supply-contract.md#durable-b11-handoff)
for the live credential, cancellation, expiry, plan digest, reviews, rights,
capacity and claim. Recheck every newly staged row against the approved
inventory, owner, private scope and expected outputs. Keep approval consumption
and any eventual publication atomic. Do not await I/O under the lock.
After promotion, rebuild the plan from the pinned ledger and live authorization
without requiring the promoted rows to remain in staging. A failed final
check rolls back promotion, approval consumption and receipt together.
Only an authenticated result lookup can establish registration.
