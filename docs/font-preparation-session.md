# B11 browser session checks

The [SQLite dispatch](../packages/database/src/font-preparation-dispatch.ts)
and [single-use approval](../packages/database/src/font-preparation-approvals.ts)
are connected only in the offline preparation workflow. Production browser
requests use the separate [family intake path](font-fetch.md#browser-handoff).

[Offline Remote registration](remote-font-preparation-grants.md) uses the same
two proof columns with a separate purpose and a process-local key. Only the
original API can issue that proof after authenticating the live grant and
binding the operation to its reviewed plan. A Remote digest alone cannot
authorize inspection. Web dispatch still requires a live browser session.
Service accounts retain their original key checks.

## Issuing and inspecting one request

1. Start one epoch per stable API instance with `startPreparationApi`.
   The returned function still accepts direct checks. Its `dispatch` method
   takes the original store arguments, an issuer-local grant lookup without
   lease fields and a wait for lease presentation. It polls SQLite for
   the result. An optional local inspection driver may run after approval.
   If it returns a UUID, that UUID must match the SQLite result.
   Only the API calls `takePreparationLoad` for this exchange. It retains
   the store validator and the original session validator. The lease wait
   and inspection driver receive only a cancellation signal. The API must
   keep its own connection and permission checks live throughout.
2. The API spends the exchanged claim and writes a new UUID v4, ordered
   batch and deadlines in one transaction. For browser requests it calls
   [bindPreparationSession](../packages/database/src/font-preparation-session.ts)
   with that UUID and the fixed minimum operation deadline. Only
   `session_binding` and `session_expires_at` describe the session on the
   dispatch row. Service accounts leave both null and retain the existing
   key, scope and account checks.
3. On a separate connection, read `preparationCandidate`. Inside
   `withFontLease`, bind the independently approved load using
   [fontPreparationLoadUnderLease](../apps/renderer-worker/src/font-preparation-load.ts).
   Call `present(candidate)` on that handle. The journal must still hold
   the same Worker lease. The issuing API rereads the offer, checks the
   original grant and session and inserts the pending approval under the
   same write lock. The dispatch row stays in place. The standalone
   lease-only `take()` still discards the offer and cannot start inspection.
4. Call `inspectDispatch(signal, currentGrant)` on the presenting handle.
   Resolve the operation, connection, actor, plan, review, permissions and
   lease independently. The browser credential here is just
   `{ type: "user" }`. The Worker verifies the request-bound session on
   its own connection before acquisition, before inspection, around the
   reader challenge and under the submission lock. The approval digest
   pins both session fields. Only one Worker can enter `running`. It can
   submit an opaque receipt after verified reader success and confirmed cleanup.
   It has no final write callback.
5. Under one write lock the Worker changes the approval from `running`
   to `inspected` and fills the empty `result_id` on the matching dispatch
   with a fresh UUID v4. The approval's `result_hash` covers a purpose label,
   the approval binding and that UUID. A failed write rolls back both changes.
   `inspectDispatch` returns no payload. File contents, cache, reader frames,
   credentials and document text stay out of the handoff.
6. Only the waiting API can consume the receipt. It reads the matching
   request, issuer epoch and approval, verifies the digest and keeps the
   UUID across the file check. Missing UUIDs and mismatched pairs fail.
   After checking files it rereads the original session, grant, claim,
   epoch, request, lease and approval under one `BEGIN IMMEDIATE`.
   It compares the digest again and
   deletes only the dispatch with the same UUID. Consumption and deletion
   commit together. A prior logout blocks consumption. A competing logout
   waits or retries after the write. The explicit [offline registration
   path](font-supply-contract.md#offline-private-registration) also publishes
   the private additions and records the operation in that transaction.
   Ordinary checks leave the additions in staging.

Each check joins active users to their unrevoked sessions at the expected
security version and checks both idle and absolute expiry. Exactly one
session must match. HMAC-SHA-256 uses the decoded session token hash as
its local key and binds a fixed purpose label, UUID, user ID, security
version and both deadlines. Neither the hash nor browser credentials belong
in messages, dispatch rows, logs or errors. Checks leave session activity
unchanged. Missing, ambiguous or unreadable state fails closed.

The digest binds the result to its approval. The API relies on trusted
database writers. SQLite does not identify the process that submitted
a result. Consumption also requires the original live API continuation.

## Expiry and recovery

The signed expiry is fixed at the earliest of 15 seconds, the operation
deadline and both session expiries. Five-second heartbeats can renew a live
request or approval window. They never extend the session binding or the
dispatch window after submission, including for service accounts.
Cancellation and failure discard the request. Deleting an outstanding
dispatch removes its UUID, revokes any open approval and clears the receipt
hash. The spent
claim and staging charges survive. API process loss can leave time for
inspection but no continuation for consumption.

Restore leaves dispatch rows in the snapshot. Before startup, a changed
lockdown generation or database file identity already prevents acquisition
and reuse. Guided restore keeps the database in lockdown until the owner
reopens it. A manually restored copy is fenced even with the original
lockdown generation and epoch.

On writable offline startup, `startPreparationApi` replaces the issuer's
epoch and runs `purgePreparationDispatches` in the same write transaction.
This removes expired requests and rows with a stale epoch or database
generation across all issuers. Other APIs keep their live requests.
The [restore tests](../tests/server-restore.test.ts) check the stored
receipt before and after startup for both guided and manual recovery.

The [session tests](../tests/font-preparation-session.test.ts) cover the
binding in isolation. The [dispatch tests](../tests/font-preparation-dispatch.test.ts)
use separate connections. The [load tests](../tests/font-preparation-load.test.ts)
use a disposable issuer, real Worker lease and simulated reader. The
dispatch cases exchange both request and result through SQLite. Scheduling
and production grant providers remain future work.
See the [durable handoff](font-supply-contract.md#durable-b11-handoff).
