# Internal font contract for v1.13

The schemas in [@latex-renderer/contracts/font-supply](../packages/contracts/src/font-supply.ts)
define the handoffs below. Local diagnosis, the [restricted reader and store handoff](font-inspection.md)
and pack verification use them internally. Production cutover is pending validation.
The HTTP font check projects a bounded subset of the local findings.

## Ownership and migration order

| Worktree | Reservation after 063 | Writes and handoff |
| --- | --- | --- |
| F1 (B1–9) | 064 | Reviewed sources and catalogue snapshots, acquisition records, isolated inspection, original and output blob references, per-registration evidence and rights. Owns intake through the existing font store, including manual uploads and legacy imports. |
| F2 (B12–19) | 065 | Pack versions, proofs and dependencies, update targets and operations, active and retained registration IDs, health, cache and Worker load evidence. Owns backup, restore and collection changes. Uses F1 intake for every file. |
| F3 (B10–11, B20–22) | 067 | Reads visible registrations, the local catalogue and readiness. Owns preparation claims and quota holds, guidance and later interface integration. |

These are integration reservations only. Each branch uses the next free number
on its base. Renumber at merge in the order above, skipping unused reservations.
Startup rejects gaps, duplicates and a mismatched `latestDatabaseMigration`.
Follow [migration policy](../deploy/migrations/README.md), including checks on
a database copy, WAL-consistent backup and restore rehearsal. Keep
`rollbackCompatible: false` and recover release, database and storage together.

The published v1.12.0 schema ends at 063. The [migration tests](../tests/font-evidence-migration.test.ts)
preserve published registrations and saved selections from that release.
Fault injection between later SQL files exercises rollback of an interrupted
transaction and retry on the same release.

## Local records and decisions

- Resolve `(source, itemId, version, artifact.sha256)` through reviewed records for Google Fonts commits, signed Debian main metadata, vetted official GitHub release assets or Fontsource versions with known subsets. No user URLs or external name searches.
- For ZIP and Debian packages, assign a separate opaque `itemId` to each font member. The reviewed server record binds the full pin to one exact internal member name and its expected `original` hash and size. Verify the outer artifact first. Require exactly one matching regular member and verify its bytes before unpacking WOFF. Reject missing, duplicate or ambiguous matches. Neither caller paths nor the display filename select a member.
- Catalogue and signed faces carry only index, family, style, PostScript name and weight. Keep the complete `inspectFont` face list for registration and run `fontEngines` over the entire list. Any colour face excludes both engines, and variable fonts require LuaLaTeX. Validate zero `fsType` on every face.
- Keep the structural parser and legacy handoff limited to TTF, OTF and TTC. The separate [B4 Worker path](font-inspection.md#web-fonts-and-otc) accepts unchanged OTC under a TTC name and lossless WOFF or WOFF2 unpacking with explicit unpack rights. Transformed WOFF2 retains its own decoder recipe and still requires the exact reviewed output when supplied. Bind both hashes, tool, options and the original review or declaration to the result.
- Deduplicate bytes only. Charge the owner and bind declarations, evidence, rights and scope to each registration. Review terms, exceptions, reserved names and notices per version. Unknown rights grant no new use. Require backup and restore for new persistent registrations. Sharing also requires server use, third-party rendering, shared use and original distribution. Apply restrictions to outputs too. Preserve legacy selections and declarations.
- F2 stages new IDs. Registered `ready` becomes `usable` per Runtime digest, engine and face after access, integrity, cache and Worker load checks. Switch new selections atomically. Protect the last good set, `font_versions`, `job_fonts` and `revision_fonts` pins. Repair only identical hashes.
- F3 keeps `fontReportSchema` unchanged. `select.candidate` indexes visible candidates, `acquire` names one catalogue face and `tex_environment` gives local guidance. Conflicts require a choice. Dynamic or log-only evidence cannot trigger acquisition. External access starts disabled, then defaults to confirmation. No substitution. Pin only new Jobs or revisions. Keep PDF observations separate.

## B10 local diagnosis

[`localFontDiagnosis`](../packages/renderer-core/src/local-font-diagnosis.ts)
accepts the unmodified actor-scoped `checkFonts` result and observations for
that same check. Keep the result beside the report in memory. Item positions
index requests. Only candidate positions listed on that item can be selected.
Never reuse either map across actors, revisions, reports or Runtime changes.
An incomplete scan, unavailable pin or uncertain indexed request cannot
justify replacing a registration. At most 64 requests and 64 candidates are
considered. `logFontDiagnosis` references up to 16 existing `missingFonts`
observations by position only. Log text and dynamic names authorize no action.

- **F1** supplies a complete local match set per literal request, up to 64
  validated `FontCatalogueEntry` records of at most 32 faces each. Mark
  incomplete results explicitly, including overflow. Preserve all pins and
  conflicts. Include engine eligibility for the whole file. A unique
  `acquire` suggestion identifies a face only. B11 still needs a fresh check
  of the pin, rights, permissions, policy, capacity and confirmation before
  any external access. A missing licence grants no rights.
- **F2** supplies current `FontAvailability` by visible report candidate
  position after access, integrity, cache and Worker checks. Only `usable`
  with matching ID, scope, output hash, face, engine and Runtime digest
  supports selection. Invalidate stale observations on any change.
- **F3** supplies only evidenced literal face constraints and matching
  `DocumentRequirementInventory.check` observations. A missing metric or
  definition points to the TeX environment without guessing a provider.
  Name a package only for an explicit related requirement observed absent
  in the matching inventory. Family coverage counts isolated code points
  and retains missing and unchecked points separately. Availability alone
  establishes neither MATH support nor shaping, load or PDF embedding.
  For primary `\setmathfont` requests, keep Runtime MATH support unchecked
  and retain missing glyphs. A unique catalogue name cannot justify acquisition.
  Selection requires a usable registered face with a verified MATH table.

For B21 keep full entries, licence evidence and source material server-side.
Use compact indexes or connection-scoped references and paged details.
Measure the complete serialized UTF-8 tool catalogue in every locale against
the [existing headroom check](../tests/remote-mcp-catalog.test.ts) and bound
individual replies separately. Do not inline these internal types into MCP.

## B21 personal font permission

Direct Remote and public MCP accept the optional OAuth scope
`mcp:fonts:prepare`. The Renderer offers one unchecked box on its existing
approval form. Only an offered, single `allow_fonts_prepare=1` on the bound
approval counts. Neither the OAuth request nor the gateway review can make
this choice for the user. Keep the four original permissions of legacy
`mcp` fixed. Never infer preparation from read, render, cancellation,
deletion, API keys, saved consent or a previous connection.

For public MCP require the exact scope on the access token, the active
authorization, the local grant and the current authenticated user's
permissions. HTTPS must advertise both independent choices and this
scope. Pairing requires support on the Renderer, agent and gateway and a
verified local approval for the same instance and profile. Missing or
unavailable scope reports give no preparation access. Refresh, sign-in
renewal and transport changes cannot add access.

The public gateway uses `RendererDispatch.toolScopes` for both `tools/list`
and `get_renderer_capabilities` (`connection.operations`). Preparation
requires a current report for the same transport and local grant. A changed
binding, missing report or reduced grant cannot restore the permission from
the token. Operations without a required scope remain visible.

The [offline MCP tool](personal-font-preparation.md#offline-mcp-contract) uses the dedicated scope for listing, capability reporting
and calls, including cached calls. On denial return `INSUFFICIENT_SCOPE`
(`insufficient_scope` at the gateway) with `mcp:fonts:prepare` in the
challenge and message. Tell the user to reconnect, select the personal font
option on the Renderer approval page, approve and refresh the tool list.
Use `requirePersonalFontPreparation` on the current identity and
server-resolved owner and visibility at both preview and commit. Reject
another owner's target and every shared target, including the user's own
shared fonts and requests from administrators. Require independent document
access and recheck all source, licence, policy and confirmation conditions.
Never take an owner, visibility override or source URL from tool input.

Production records consent only. The offline tool requires explicit test
injection on each participating endpoint. Local also requires the existing
[five render key permissions](local-font-permissions.md). Existing checks and renders have no new side effects.
When adding tools, describe only their function, include `annotations.title`
and typed arguments, and rerun the complete catalogue checks.

## B21 read-only HTTP and MCP checks

Web, internal and public `POST /fonts/check` accept an optional `diagnosis`
object on either existing input. Omit it for the original report. The API
client accepts both forms of response. Browser session and CSRF checks,
both API read scopes, Source and revision ownership, and registration
visibility still apply.

- `diagnosis: {}` requests findings in the same order as `items`. The
  extension contains no paths, requested font names, licence records,
  pins or catalogue entries. Original report locations remain visible to
  authorized callers. Missing metrics and encoded definitions can indicate
  `tex_environment`. Only earlier explicit entrypoint preamble imports of
  `fontspec`, `unicode-math`, `xeCJK` or `luatexja-fontspec` for related commands
  can name a missing Runtime package. A matching local package file or
  generated files suppress that hint.
- `diagnosis.characters` supplies one optional sample of at most 32 UTF-16
  code units. The gateway's 1 KiB request limit still applies. Only a unique
  Runtime face can supply sample coverage. `checked` counts distinct isolated
  code points including misses. Sequences may remain unchecked even when
  their components also occur alone. Omitting the sample makes no glyph
  claim. The sample does not establish which text TeX assigns to each font.
- `DocumentRequirementInventory` checks the configured Runtime identity.
  Keep evidence maps local to the authorized report. F1 catalogue and F2
  readiness maps are absent. Registration alone gives no load assurance.
  The read-only projection excludes acquisition and selection actions.
  Preparation, confirmation and any network access remain disabled here.

Local, direct Remote and public MCP use the same extension under
`search_fonts.check` and return `report.diagnosis`. Omission keeps the old
result. `check_fonts` still looks up installed names only. Local uses the
existing API key and both read scopes. Direct and relayed checks run as the
authorized OAuth user with `mcp:read`. The gateway opens Source, Project,
revision and font references on the selected connection and seals report IDs
before producing public text. A TeX `packageId` is a package name.
Repeat calls recheck access and current local observations. They never
consume a confirmation or start preparation.

## B11 offline preparation

[`prepareFonts`](../packages/renderer-core/src/font-preparation.ts) runs only
against injected local observations. No source is enabled initially. Manual
policy leaves individual additions to existing tools. Enabling a reviewed
source defaults to confirmation. Automatic policy skips only the prompt.
Both paths rerun B10 and require every unresolved request to have one exact
approved match. An incomplete or ambiguous result blocks the whole batch.
Repeated faces of one pinned file count once. Existing selections and new
outputs together must fit 16 files and 64 MiB.

- **F3** owns the preparation ID, immutable input digest, current authenticated
  actor (including service account), document access, existing render and
  font permissions, selection, requested uses and Runtime observations.
  Keep the preview and single-use confirmation function server-side. Show
  the file, version, faces, licence, scope and cost before accepting the
  digest. Reject changes and consume even a rejected confirmation. B20–21
  still need transport integration. Never accept a client snapshot, policy,
  URL or log request.
- **F1 B1 and B6** supply a complete validated catalogue and resolve each full
  pin to one active approved record. Supply reviewed rights covering original
  and output, archive status, expected output hash and size, and the full
  owner charge. Missing estimates block preparation. Require PDF embedding
  and subsetting, plus SVG and third-party use when requested. Sharing
  requires third-party rendering rights even for a first-party Job, along
  with administrator status, share permission, shared use and original
  distribution rights.
  Archive extraction and lossless WOFF/WOFF2 unpacking require unpack
  rights. Format conversion is out of scope. For WOFF/WOFF2 the expected
  output hash must differ from the original. B11 checks that the owner
  charge covers both blobs, while only the output counts toward Job bytes.
  F1 accounts for evidence, options and metadata in the full charge.

### Process-local confirmation references (B11, B20–21)

[createFontPreparationReferences](../packages/renderer-core/src/font-preparation-references.ts)
is internal. The [Web and render tests](personal-font-http.md) and the
[Local MCP test](personal-font-preparation.md#offline-local-mcp-connection-lifetime)
connect it to in-process HTTP handlers. The server supplies a
positive safe integer capacity and an absolute future expiry in integer
milliseconds per issue. Use the same clock for both expiry and current time.
At equality the reference expires. A clock error or observed regression
closes the registry. Dispose it on shutdown and start empty after restart.
Issuing, waiting and confirming each occupy a slot until cancellation of a
waiting reference or settlement of the operation. A full registry refuses
new work without evicting live entries.

1. Supply the stable server preparation ID and a trusted preview adapter.
   Exclude automatic policy before calling the planner. Pass the registry's
   signal through to the existing preparation and return only a confirmation
   preview or undefined. Keep the plan, reviews and function in process.
   The receipt contains only a random reference, the plan digest and expiry.
2. Authenticate from live server state on issue and confirmation. Bind the
   user, actor type and ID, credential identifier (never the secret) and
   connection instance. Do not reuse connection IDs. Consume the reference
   before checking acceptance or authentication, including on rejection.
   The original single-use confirmation still rechecks the plan through
   `current()`. Keep the same durable claim and charge across competing
   references. Reference expiry does not reset the staging window or claim.
3. The preview request signal applies only while issuing. Normal response
   completion leaves the reference waiting. On failed delivery or actual
   connection loss call `disconnect`, including while a confirmation runs.
   Supply the new request signal for confirmation. Authenticated `cancel`
   targets one reference. Honour abort and finish cleanup before settling.
   A lost reply or cancellation after admission gives no assurance that
   work was undone. Never reconstruct a confirmation or retry acquisition.

### Personal confirmation details and outcomes (B11, B20–21)

[createFontPreparationViews](../packages/renderer-core/src/font-preparation-view.ts)
uses the [internal contract](../packages/contracts/src/font-preparation.ts)
for the offline HTTP exchanges. Supply a trusted local boundary with live observations,
one stable preparation ID and an expiry no later than the observation
deadline. Only private confirmation plans can receive a reference. Do not
connect this adapter to production transport, download, registration or publication.

- Show the reviewed filenames, source and file versions, all faces with
  requested indexes marked, licence names, required uses, output formats,
  scope, byte counts and expiry. Use plain text. Unrepresentable labels
  stop the preview. Keep document names, paths, IDs, raw reviews, credentials,
  errors and the confirmation function out of the view.
- Return the entire unchanged view for confirmation. The registry checks
  the reference, current identity and plan digest plus a separate digest of
  the strict display fields and expiry. It consumes a known reference even
  on a malformed reply. The planner independently rechecks live inputs.
  Cancel or disconnect through the same instance. Never log the view.
- The owner charge includes evidence and can exceed the output size. The
  64 MiB Job ceiling still applies. This view also requires one load batch
  of at most 16 files, 32 MiB of outputs and 32 faces across existing and
  added files. Count every face from the selected registrations, including
  faces absent from the document report. Missing counts stop confirmation.
- A stopped preview or rejected confirmation conveys no prior outcome.
  Treat failure or cancellation during confirmation as unknown. An `attempted`
  reply proves neither registration nor usability. Only an authenticated
  result can confirm a committed registration.
  Do not infer rollback or retry after a lost reply.

### Document observations for offline preparation

[buildPreparationObservations](../packages/renderer-core/src/font-preparation-observations.ts)
is an internal adapter with no production caller. Run it outside a transaction
with one authenticated operation and a local review register. It verifies the
source archive and shares the document scan, Runtime inventory and selected
file verification with `checkFonts`. The public projection is never an input.
Direct inputs retain selection order. Saved inputs use the recorded revision
selection in database order. A missing record cannot establish an empty list.

Pass the returned synchronous `current` to B11. The owner must reauthenticate
the actor, document input, uses, budget, policy and deadline on each read.
Keep the Runtime and storage roots immutable. File identity and timestamps
invalidate earlier verification on change. They cannot verify new contents.
Start a new scan after a change. Each refresh reopens document access,
checks the ordered candidates and selected outputs, and requests fresh usable
evidence for selected candidates. The review connection must be idle and
separate from the admission connection to the same database.

Only an explicitly enabled GitHub Releases view is supported here.
`releaseCatalogue` checks all names and approved pins together, including
reviews through the operation deadline. An incomplete page, ambiguity,
expired approval or unresolved finding without an approved match blocks the
snapshot. Keep each snapshot within that B11 read. B11 still decides rights,
permissions, quota and confirmation. No log, Fontsource grant, public
diagnosis or registration alone can authorize acquisition.

### Durable B11 handoff

Use [prepareDurableFonts](../packages/renderer-core/src/durable-font-preparation.ts)
with a writable file database. Keep the same opaque server preparation ID
through confirmation, competing handles, retries and lost replies. Ordinary
request replay records expire and are actor-scoped. The preparation key is
global. No digest or stored row can reconstruct a confirmation or resume work.

1. Supply synchronous local observations in `current`. Reauthenticate the
   credential, document access, exact input, selected files and live reviews
   on each call, including under the write lock. Supply the authenticated
   user or service account. The adapter checks active ownership, security
   versions, role, selection eligibility, hashes and sizes. It binds these
   observations, scopes, enabled sources, stop generation and limits to the
   plan. Omit `remainingBytes` unless enforcing a separate budget. Database
   headroom is computed here. Document preparation excludes Fontsource even
   with confirmation or automatic policy. Rendering never initiates intake.
2. A successful insert commits the preparation and plan hashes, owner and
   temporary charge together before the injected attempt. The full reviewed
   charge counts once in owner quota and pending font storage. Existing
   selected outputs count toward Job limits only. Admission failure rolls
   back. Once committed, another attempt is blocked regardless of outcome,
   actor or changed inputs. Treat a lost reply as indeterminate.
3. Honour the signal and call `stillValid` before every restricted action.
   Discard partial work before settling. The original `attempt` callback
   remains disposable. Settlement releases any unexchanged hold even on
   failure or cancellation. After process loss the hold counts for at most the
   remaining ten-minute staging window. A new lockdown generation fences
   earlier holds immediately. Neither event removes the claim.
4. For private staging supply the internal `inspect` adapter in place of
   `attempt`. Extend each live review with the independently approved full
   `inspection` and, for archives, `memberSha256` from B6
   `repairBinding(pin).member`. These enter the confirmation digest. Return
   [restricted evidence](../packages/renderer-core/src/font-preparation-staging.ts)
   in plan order with the actual B3 output frame, verified B4 inspection,
   B5 member name or null, and only the registration blobs keyed by digest.
   The adapter owns authenticated Worker replies, original and archive
   verification and cancellation. Never synthesize frames from catalogue data.
5. FontStore checks a private copy of the bytes before taking the write lock.
   Under that lock it rechecks the live plan, combined selection and claim,
   exchanges the hold for B1 reservations, matches every required role and
   checks quota and free space. Each reviewed charge caps that registration
   alone. Surplus is released at commit. A rollback leaves the original
   claim spent. After commit the store writes and verifies distinct files.
   Failure marks rows for deletion. Interrupted and successful staging
   remain hidden and charged until ordinary collection. `attempted` grants
   no publication, selection or readiness.

#### Passing a private batch to a load check

For an offline check, supply a trusted
[`loadCheck`](../packages/renderer-core/src/font-preparation-load.ts) alongside
`inspect` in `prepareDurableFonts`. Omitting it leaves the batch in staging.

1. Keep an independent, expiring approval for this preparation ID, actor,
   ordered original selection (IDs and outputs) and confirmed plan digest.
   In `loadCheck.current()`, reauthenticate it synchronously on every call,
   including under the write lock. Return its fixed expiry in Unix
   milliseconds or return nothing on withdrawal. Never derive this approval
   from staged rows, inspection replies or the incoming batch.
2. Only the store that exchanged the hold can pass on its generated IDs.
   It captures the ordered registrations and evidence at reservation and
   compares them again after the entire batch has synced. The continuation
   is spent before checking approval. It expires at the earliest of the
   approval, original claim and registration deadlines. Keep the claim
   live throughout the callback. Never recover a continuation after a stop,
   restart, failure or lost reply.
3. In `check(batch, signal, recheck)`, preserve `selected` followed by
   `added` in plan order. Honour cancellation and await `recheck()` before
   each restricted action. The store verifies all referenced files outside
   the write lock and rechecks the live plan, authorization and registration
   digest under the lock before and after file reads. Throw on any failure.
   The signal and recheck expire when the callback settles.
4. Discard the batch after the check. Never edit prior pins or use upload
   completion or B16 activation here. Private rows remain charged until
   normal collection.

#### Offline Worker load for a private batch

Use [fontPreparationLoadUnderLease](../apps/renderer-worker/src/font-preparation-load.ts)
only in a trusted offline harness. Its `check` method shares the store
database handle, storage root and process. The exchanging claim binds the
original batch, signal and recheck function for one use. A copied batch,
saved row or replacement callback cannot open this load. The SQLite path
below uses `inspect` on a separate connection to the same database.

1. Independently approve the preparation, actor, ordered selection, plan
   digest and expiry above. Also pin the Worker, Runtime digest, engine and
   every output filename, hash, size and full ordered face list. Use the
   approved selection followed by the reviewed plan. For converted files
   approve the render output. B11 still verifies the source and conversion.
   Missing full face data prevents the check.
2. Keep the synchronous approval lookup live throughout the handoff. After
   resource and Runtime admission, bind the Worker with the live journal
   and its lease ID inside `withFontLease`. If B3 uses the same slot, wait
   for that inspection to release it first, await `recheck()` and take the
   load lease inside `check`. Forward the original three arguments unchanged.
   Reauthenticate the claim and Worker health in `current()` and signal
   revocation or shutdown immediately. Hold the lease through cleanup.
3. The Worker compares the registration digest, order and faces, reads the
   verified files and checks the store again before starting B16, before
   sending the challenge and after cleanup. B14 and B11 share the limits of
   16 files, 32 MiB and 32 faces combined, with the existing engine restrictions.
   Each B11 challenge binds fresh randomness, the approval, the exact batch
   and the measured cache hash and size. A partial reload, stale receipt or
   unconfirmed cleanup fails the entire check.
4. Discard the cache and load results. No Job or revision admission, switch,
   publication or production acquisition follows. There is no authenticated
   cross-process transport or production approval provider for this callback.
   The [handoff tests](../tests/font-preparation-load.test.ts) and
   [direct inspection test](../tests/font-preparation-inspector.test.ts)
   simulate the isolated reader and exercise the host exchange.

#### Offline SQLite approval for a private load

The [database adapter](../packages/database/src/font-preparation-approvals.ts)
is an alternative consumer of the same one-use store callback. Only an
exchange sets both `released` and `exchanged`. A simple release ends the
charge and leaves `exchanged` clear. Both keep the preparation spent.

1. Call `startPreparationApi` once at startup with a stable, distinct ID
   for each concurrent API. It replaces that API's epoch and revokes its
   outstanding approvals. The same write transaction purges expired
   dispatches and those with a stale epoch or database generation, while
   preserving live work from other APIs. See
   [recovery after restore](font-preparation-session.md#expiry-and-recovery).
   Keep the returned function local. Pass it the original store arguments, synchronous live
   grant lookup and an injected dispatch. No service starts this adapter.
2. Each side independently reauthenticates the operation, connection
   generation, plan, permissions, reviews, Worker lease and Runtime.
   Use a fresh connection ID on reconnect. The binding covers the API
   epoch, request nonce, complete ordered batch, registration and evidence
   digest, grant, credential identity, role and database generation.
   SQLite stores hashes instead of session credentials and document inputs.
   The issuer renews a 15-second window every five seconds during the
   call. A missed window closes the operation. The original minimum of
   credential, operation, review, load approval, claim and staging deadlines
   caps every renewal.
3. Inside the Worker lease, bind the independently approved selection and
   live lookup as above. Call `inspect(request, signal, currentGrant)` with
   the Worker cancellation signal and its own synchronous grant lookup.
   Resolve neither approval from the request. The Worker checks the
   committed Runtime and matches the grant to the actual Worker and lease
   before `acquirePreparationLoad` claims the pending approval once.
4. The Worker rechecks authorization, epoch, deadlines, Runtime generation,
   lease and ordered registrations around file reads, before the reader
   starts, before the challenge and after cleanup. Both sides verify the
   selected and staged files and their evidence outside SQLite transactions.
   The shared reader challenge also binds the request nonce and API epoch.
   Only a complete face match, verified receipt and confirmed cleanup
   allow submission. The Worker discards the cache and face data, rechecks
   under the submission lock and changes `running` to `inspected`. Return
   only the fresh receipt. A lost reply, expired approval or restarted
   Worker gives no right to retry.
5. The waiting API verifies the files outside the transaction. It rechecks
   the store, identity, epoch, registration rows, deadlines and receipt and
   consumes the approval under one `BEGIN IMMEDIATE`. The direct check and
   `dispatch` leave all additions in staging until collection.

#### Offline private registration

Only the original offline API can call `registerOffline(currentBinding,
...dispatchArgs)` in the store callback. Use this solely for a private plan
with third-party use disabled. The Worker performs exactly the same inspection
and receives no registration option. No product endpoint calls this method.

1. Supply an independent synchronous lookup of the authorized operation.
   Reauthenticate the document, consent, permissions, connection and cancellation
   on each call, including under the write lock. Return nothing on loss. Pin
   the issuer's `epoch`, original operation and request IDs, plan digest, owner,
   security version and deadlines before waiting for a lease. For Remote use
   the [offline Remote checks](remote-font-preparation-grants.md) for direct,
   HTTPS and Agent connections. A dedicated short-lived proof binds the
   dispatch to the authorized plan on separate connections in one process.
   Only the API checks the live credential. Agent holds the grant writer
   through the Renderer commit. For Local include the confirmation
   reference hash, original service account, security version and API key ID.
   The API also checks the live render key and all Local preparation scopes.
   The [Local integration fixture](../tests/helpers/local-font-registration.ts)
   passes a `LocalRegistration` with the preparation ID, binding lookup and
   single-use `requireInTransaction` from the confirmed connection.
   [Web and ordinary render keys](personal-font-http.md) use separate
   `PersonalRegistration` bindings. Both paths run a final check after the
   last provisional write inside the consumption transaction. Inspection-only
   dispatch stays unchanged.
2. After file verification, the API rechecks the store continuation, original
   grant, plan and Worker result in the consumption transaction. It promotes
   only the ordered additions, clears their staging deadlines and compares
   all registrations and evidence with the expected result. Existing selected
   fonts, shared fonts and saved selections stay unchanged. The same write
   inserts one `font_preparation_commits` row and removes the dispatch.
   Duplicate operations, requests or confirmation references, partial updates,
   cancellation and expired approvals roll back the entire transaction.
3. After commit, skip staging validation and hold cleanup on the original
   stack. Late cancellation or a lost reply cannot undo registration.
   Neither `attempted`, `inspected` nor `consumed` establishes registration.
   Pass `readLocalPreparationCommit` to the authenticated Local result reader,
   or use `readRemotePreparationCommit` with the exact original binding for
   Remote replies. The Remote reader compares the binding hash and the reply
   issuer still enforces its epoch. A missing authenticated reply leaves the
   caller uncertain. Never rerun preparation to reconstruct it.
   Receipt visibility uses the supplied expiry. This fixture sets no
   production retention or recovery policy.

The [process cases](../tests/font-preparation-load.test.ts) kill the issuer
before inspection, after submission or inside the destination write. A
Worker can still inspect and submit within the window after API loss.
It cannot resume the API call. Killing the issuer before SQLite commits
rolls back an in-progress destination write. A commit already durable at
the time of a lost reply remains spent. A socket could signal disconnect
sooner, but a final reply could also precede a crash. Neither can retract
a completed commit. This assumes trusted service code with the existing
database permissions. SQLite does not isolate arbitrary writers by role.

The [SQLite dispatch path](font-preparation-session.md) uses the same
approval after a Worker presents its actual lease. The original UUID and
epoch stay bound through consumption. Browser dispatch uses a fixed
session proof lasting at most 15 seconds, including the wait for the lease.
The direct fixture uses disposable request and reply tables. Dispatch
stores the single-use result UUID on the request in the same transaction
as the inspection digest bound to that approval. Only the original API
call can verify both before and after file checks and consume them together.
The dispatch fixture simulates the isolated reader. Production still needs
trusted per-instance identities, live connection cancellation and independent
plan and review providers on both sides. Never use a wake hint, slot or
stored receipt as authorization. Production dispatch, acquisition and
registration stay off.

#### Direct supplied fonts

For offline validation set `inspect` to
[`directPreparationInspector(workerUid, supply)`](../packages/renderer-core/src/font-preparation-inspector.ts).
Use the configured Worker UID. Supply the server preparation ID, authenticated
actor, ordered `files` pairs of independently approved B6 `record` and full
`inspection`, and a `blobs` map keyed by SHA-256. Include exactly the original
fonts, licence texts, review evidence and referenced documents. Share identical
bytes by digest. Keep these inputs separate from the document and preview.
The live `current` lookup must still withdraw expired or revoked reviews on
every read, through the store transaction.

Only direct Google Fonts and GitHub Releases TTF and OTF files with identical
artifact, original and output are supported. The adapter refuses collections,
web fonts, archives, Debian packages and Fontsource. One buffered intake slot
covers up to 16 files, 32 MiB of font input and 64 MiB of distinct supplied
content. No splitting or partial staging is allowed. The owner checks temporary
disk space in addition to the existing destination hold.

The [B3 handoff](font-inspection.md#store-and-worker-handoff) hashes an LF
header containing `font-preparation-v1`, a space and the plan digest, followed
by the ordered font bytes. The Worker needs no new operation or authority.
The adapter checks the live claim during the 120-second dispatch, verifies
the Worker-owned reply against the exact request and private input copies,
rechecks the upload and passes the original frame bytes to staging.

No production caller supplies this adapter. Keep the direct batch separate
from the single-file inspection approvals below.

#### Supplied GitHub Releases

Use [prepareReleaseFonts and releasePreparationAdmission](../packages/renderer-core/src/font-preparation-supply.ts)
for offline checks only. Enable GitHub Releases alone in the trusted test
observations. Accept direct WOFF and WOFF2 or one exact reviewed TTF, OTF,
TTC, OTC, WOFF or WOFF2 member per ZIP inspection. Other sources, mixed
source policies, direct collections and plans mixing this path with the
direct batch are refused. A document catalogue page containing Fontsource
cannot suggest acquisition. Never obtain a Fontsource grant from a document.

1. On **each service** provide a separately authenticated `ReleasePreparation`.
   Use the same persistent database and storage limits, an idle second
   connection for [durable reviews](#durable-offline-reviews), and the
   installed [application ledger](#application-review-ledger). Keep
   `current` and `authorize` live through settlement. Recheck the credential,
   document, literal requests, policy, intended uses and lease. Withdraw on
   cancellation. Capture the preparation ID, security version, credential,
   `fontSupplyGeneration` and one fixed deadline within 120 seconds and every
   review window. Confirmation, all inspections and staging share this deadline.
2. Migration 070 stores the source review, including the output pin and exact
   member. Its record lacks the full inspection, decoder recipe and raw frame.
   Each service uses its local ledger lookup `expected(pin, reviewSha256)`
   for the full inspection and SHA-256 of the exact B3 output frame without
   LF. Confirmation binds both. Never derive them from the
   slot, catalogue faces or the reply under test. Keep the literal member in
   the trusted review. The plan carries its B6 digest.
3. On the API pass the configured Worker UID and exactly the opaque outer
   artifacts, licence texts, evidence and supporting documents by SHA-256.
   The 64 MiB distinct-content limit here includes the outer files, originals,
   outputs, unpack options and documents together. Each dispatch budgets its
   upload, request, journal and worst-case reply in addition to pending storage.
   Job bytes include only selected and new outputs. Each registration pays
   separately for its own stored roles and metadata. ZIP bytes stay transient.
4. Follow the normal B11 confirmation procedure. After the hold commits,
   `issueFontSupply` binds each inspection to the plan digest and file index.
   Deliver only the fresh UUID through the authenticated operation channel.
   Return true from `deliverClaim` only on successful handoff. Worker admission
   uses its own operation and file index to recompute the plan and check the
   outstanding hold. Pass the resulting admission to `processFontRequest`
   on that same Worker connection after resource and Runtime admission.
   Propagate stop and disconnect to both services. The wake hint and slot
   convey no authority. See [one inspection approval](font-inspection.md#one-inspection-approval).
5. `dispatchApprovedFontSupply` verifies the [B4](font-inspection.md#reviewed-direct-web-font-handoff)
   or [B5](font-inspection.md#reviewed-archive-handoff) reply. Only the
   restricted reader extracts members or parses fonts. A failed inspection
   discards all earlier results. Exchange the hold once for the complete
   verified batch. Never resend a spent preparation or reconstruct a receipt.

The [offline tests](../tests/font-preparation-supply.test.ts) simulate the
authenticated channel and restricted reader. The [application ledger](#application-review-ledger)
ships empty. Keep external acquisition and production intake disabled.
Before publication define the handoff from expiring staging and require F2
load evidence and fresh selection checks for a new Job or revision.

Claims travel in SQLite and add no backup files. Guided restore changes the
stop generation. A snapshot lacks later claims and an earlier schema starts
empty. Invalidate outstanding handles and never reconstruct work from an
older recovery point. Keep acquisition disabled pending recovery policy,
claim retention review and the authenticated operation owner.

## Official pack wire format

1. `manifest.json` is exactly `officialFontPackManifestBytes` for `official-font-pack-v1`. Encode the strict schema output with ECMAScript `JSON.stringify` in declaration order recursively, arrays in supplied order, UTF-8 without BOM, normalization, extra whitespace or final LF. Cap input at 1 MiB before decoding. Require fatal UTF-8 decoding and byte equality after re-encoding, rejecting duplicate keys and alternate spellings. [Fixture](../tests/font-supply-contract.test.ts) fixes the bytes.
2. Pin each immutable pack by ID, stable X.Y.Z version and lowercase SHA-256 of those bytes. Reject conflicting pins, cycles and missing dependencies. Require an exact allowed Runtime digest. `sourceCommit` and `tools` describe the pack build. Each file records its own version and upstream pin. Only reviewed files explicitly cleared for pack redistribution qualify.
3. Attest the single subject `manifest.json` and its SHA-256 with GitHub Artifact Attestations (SLSA provenance v1). Keep one detached Sigstore bundle in `PROVENANCE.jsonl`. Store its raw hash and size beside the subject as `FontPackAttestation`. Verify against independent release pins and trust roots from the verified application release. Never accept pack-supplied roots. Offline checks cannot establish current revocation status.
4. Proposed pins for owner approval are `n624-dev/latex-renderer`, `.github/workflows/font-pack-release.yml`, `refs/tags/font-pack/<id>/v<version>` and the expected 40-hex source commit. Deny self-hosted runners. The [internal policy](../packages/renderer-core/src/font-pack-provenance.ts) derives publisher, predicate, source digest and runner requirements from the frozen [release verifier](../deploy/scripts/release-attestation.mjs). Only the font workflow and tag differ. No command runs.
5. Supply raw blobs at `blobs/sha256/<lowercase hex>` for the SPDX 2.3 JSON inventory, each original, UTF-8 licence text, evidence and accompanying documents. `source.artifact` is provenance only. No paths come from labels. Require one size per digest, verify every size and digest including cached bytes, and fetch only missing or damaged blobs. The detached proof and manifest sit outside this set. The unsigned [font-pack-v1](font-manager.md) LF-framed transfer remains a separate administrator operation with no official fallback.

## Offline assembly and verification (B12–13)

The [internal entry points](../packages/renderer-core/src/official-font-pack.ts)
have no product caller. The publisher supplies the reviewed file records, a
UTC creation time to whole seconds, and bytes keyed by SHA-256.
`assembleOfficialFontPack` checks redistribution and content, generates the
[SPDX inventory](../packages/renderer-core/src/font-pack-inventory.ts) and
returns its bytes, the canonical manifest and the subject pin for signing.
The inventory describes each distinct original, licence, review and document
once in first-use order. SHA-1 is included for SPDX file metadata only.
The verifier regenerates the inventory from the signed records, creation time
and checked bytes. Per-file terms remain on each manifest entry.

`verifyOfficialFontPack` takes the expected Runtime and independent release
pins, root first. Each pin includes the subject, source commit and raw proof
digest and length. A separate map by pack ID supplies only the two byte
strings for manifest and provenance. A trusted offline adapter must verify
the exact pair against application trust roots, reject ambiguous or malformed
bundles, and return authenticated identity and statement claims. The
[signature fixtures](../tests/official-font-pack.test.ts) use synthetic
claims and test keys. They do not exercise GitHub or establish Sigstore trust.
No production adapter, signing, retrieval or installation is enabled.

Provisional limits are 17 packs including the root, 1 MiB per detached
single-record proof, 256 KiB per inventory and 64 MiB of distinct required
blobs across the dependency graph. No result is returned until all release
pins, proofs, dependencies, Runtime conditions and required bytes agree.
The result is metadata in dependency order. Before activation, approve the
publisher pins, independent release record and offline root refresh process,
confirm limits with representative packs, and pass originals through F1
intake before registration.

## Differential preparation (B14)

[FontPackCache](../packages/renderer-core/src/font-pack-cache.ts) holds one
disposable candidate per admitted update target. It has no product caller.
Supply the B13 pins and offline verifier, trusted storage root, pinned Runtime,
engine, SHA-256 of the approved cache tools and settings, cancellation signal
and a synchronous `isCurrent` check covering the operation, authorization,
target revision and Worker lease. Keep the same slot through retries.

1. [Retrieval](../packages/renderer-core/src/font-pack-retrieval.ts) verifies
   every release and the complete dependency graph before reading blobs.
   It checks the prior snapshot and then `fonts/<sha256>` using the storage
   verifier. Only absence and stable size or digest mismatches qualify for
   replacement. Unsafe links, concurrent changes detected during a read and
   other I/O errors stop preparation. A verified copy survives later collection.
2. The injected offline reader gets only a digest, expected size and signal.
   Read each missing or damaged digest once, sequentially, in nonempty chunks.
   Reject overflow, truncation and substitution. Recheck the full B13 inventory
   and licence content. The returned plan counts each digest once across all
   roles. Keep every signed review separate.
3. Require server use and pack redistribution for every entry. Prepare at
   most 16 distinct TTF, OTF or TTC originals within the 64 MiB graph budget.
   Repeated originals must agree on filename and faces. Use the internal
   Worker handoff below to inspect the complete verified selection. Recheck
   unchanged bytes, all signed faces, engine eligibility and selection conflicts.
4. The restricted Worker adapter must generate a fresh private cache and
   actually load each face in order. Bind its reply to the Runtime, engine and
   input hash covering the recipe and ordered inspections. Check the loaded
   hashes and indexes and the opaque cache length and SHA-256 (32 MiB maximum).
   Adapters must honour the five-minute attempt deadline, cap their own I/O
   and finish cleanup before settling, including on cancellation.

Only a complete, still-current attempt replaces the in-memory candidate.
Overlapping attempts on the slot fail. Handed-out snapshots keep their own
generation alive, so release them promptly. Process loss drops disposable
state. Retry from verified storage. No registration, active selection, retained
file or backup changes. The [offline pipeline tests](../tests/font-pack-cache.test.ts)
use signed fixtures, the B3 handoff and the Worker load exchange with
simulated isolated readers.

### Pre-registration load inside one Worker

1. After resource and Runtime admission, stay inside `withFontLease` through
   cleanup. Bind [fontPackLoadUnderLease](../apps/renderer-worker/src/font-pack-load.ts)
   once to the live journal and an independent approval. Pin the operation,
   target ID, revision, Worker and lease IDs, expiry, Runtime digest, engine,
   approved probe recipe digest and ordered F1 inspections. The trusted
   owner must check the recipe against the installed tools and settings,
   recheck authorization and Worker health in `current()`, and signal
   revocation or shutdown immediately. Return no claim on loss of approval.
2. Use the returned function as `FontPackPreparation.generateAndLoad`.
   Supply the B14 target fields in Runtime, engine, recipe order to
   `generateVerifiedCache`. If supplying its optional challenge, pin it in
   the approval too. The Worker checks the input digest, private copies of
   each output and all face metadata. One attempt covers 1–16 unchanged
   TTF, OTF or TTC files, 32 MiB and 32 faces total. The
   [B16 reader](font-inspection.md#single-worker-readiness-b16) enforces
   engine restrictions, including the XeLaTeX single-face Regular subset.
3. After warmup the Worker binds fresh randomness, the claim identifiers,
   input digest and actual cache digest and size into the second frame.
   Wait for the challenged reload of every face, receipt verification and
   cleanup. Recheck the lease, approval, Runtime generation and deadlines.
   Only the in-memory cache copy, its digest and size, input identity and
   ordered load results return. Retry with a new callback after any failure.
   Keep the recovery journal if removal cannot be confirmed.

The [offline tests](../tests/font-pack-load.test.ts) simulate the reader
transport. Production admission, the service handoff and deployment checks
remain open. A signed inventory, inspection, `FONT_SWITCHED` acknowledgment
or prepared cache cannot establish readiness. B16 requires a fresh probe
for the actual registration IDs after publication to the hidden set.
Confirm memory limits with both generations and Worker copies present. See
[single-Worker repair](font-repair.md) for B17. See [pack evidence](#durable-official-pack-evidence) for B19 storage and restore.

### Official pack inspection

Call `FontPackCache.prepareWithWorker` with the usual preparation inputs
except `inspect` and `generateAndLoad`. Supply the trusted Worker UID,
minimum free storage, admitted operation and a fresh
[officialPackLoader](../apps/renderer-worker/src/font-pack-load.ts)
separately. The offline owner binds the loader to the same storage root,
an independent approval and a revocation signal. Pin the font operation ID,
owner ID, target ID and revision, root manifest SHA-256, ordered file digest
(`filesSha256` as in B19), Runtime, engine, recipe, Worker ID, absolute
expiry and a nonempty attempt challenge. The owner's synchronous
`current()` must independently return that exact grant while authorized
and withdraw it on revocation or lease loss. Keep `isCurrent()` live through
generation and handoff. Neither the upload nor the wake hint grants access.

After B13 and content verification, submit one [B3 request](font-inspection.md#store-and-worker-handoff)
under the owner's buffered intake limit. Include reused originals in the
same order. Only the signed direct files enter the transfer. Upstream
artifacts, archives, web fonts and renaming are excluded. Limit the batch
to 16 files, 32 MiB and 32 faces. Reject TTC for XeLaTeX. The LF header
contains `font-pack-inspection-v1`, a space and the SHA-256 of the JSON
array of the operation snapshot and dependency-first attestations. The
request covers that header and the ordered bytes. The shared
[handoff](../packages/renderer-core/src/font-preparation-inspector.ts)
checks the locked request, Worker-owned frames and unchanged upload. The
120-second budget runs inside the five-minute attempt. On interruption
release the slot and discard the batch. Never retry with a host parser.

After B3 releases its workspace, take a fresh exclusive `withFontLease`
for the load. A busy lock fails the attempt. Bind the live journal ID and
the private, checked inspections in signed order to `fontPackLoadUnderLease`.
Include the approved challenge in the B14 input digest even on full reuse.
Recheck the operation, Runtime generation and original deadline through
cleanup and candidate replacement. A failed removal preserves the recovery
journal. Retry with a fresh loader and challenge.

### Cache format and service handoff

`generateAndLoad` needs the actual opaque cache bytes, their length and
SHA-256, the pinned Runtime and engine, the B14 `inputSha256` and the
observed output hash and face index for every load in order. Inspection
alone proves no load. Production preparation remains disabled.

The [B16 probe](../packages/renderer-core/src/font-load-probe.ts) sends a
four-byte big-endian length followed by up to 32 MiB of cache payload.
For LuaLaTeX, each entry is a JSON `[name,size]` line followed by the raw
luaotfload file. Multiple fonts add a binary 32-byte output hash and a
four-byte big-endian group length before each font's entries. XeLaTeX
uses `xelatex-fc-v1`, LF, the ordered binary output hashes and one private
Fontconfig directory cache. Keep the outer length, receipt and frames
outside the cache digest.

[B16](font-inspection.md#single-worker-readiness-b16) challenges an already
registered selection under a live lease. Its receipt binds the request and
fresh challenge, cache and frames. The [Worker](../apps/renderer-worker/src/font-update.ts)
discards the payload after the attempt and acknowledges a committed switch
with `FONT_SWITCHED`. It supplies no B14 recipe or input binding. Do not
invoke a switch for preparation or construct evidence from that acknowledgment,
inspection frames or the signed list. The offline path returns the verified
cache and ordered load observations in process. Production admission and
authenticated cross-service return remain open. Require a fresh B16 load
for the actual hidden IDs.

## Registration evidence and recovery

B1 adds an optional second argument to `db.fonts.reserve(row, evidence)`.
Only a trusted intake process can supply this record. The existing upload
and unsigned transfer routes still reserve without it. No public interface
records rights yet. A new share through either API fails with `403 FORBIDDEN`
until the registration has the necessary evidence. Existing shares, including
pins on disabled versions, keep their previous behaviour. Administrator
transfer of an owned original in `font-pack-v1` carries no rights to the new ID.

- The reservation and its immutable `font_registration_evidence` row commit
  together. Read `db.fonts.rights(ownerUserId, fontId)` for the owner's ready
  or disabled registration. Never expose the record through listing or search.
  The declaration, original scope at reservation (private), current scope,
  faces and rendered file identity come from `font_versions`. The record
  binds the same ID, owner, origin, version and output to the source pin,
  original, optional unpack details and complete licence evidence. Keep
  per-use decisions with the reviewed version, including exceptions and notices.
  Changing evidence requires a new registration.
- Absent records yield `unknown` for every use. No backfill or hash lookup
  grants rights. Evidence requires explicit backup and restore permission.
  A changed output requires authorized lossless unpacking. New sharing also
  requires server use, third-party rendering, shared use and distribution of
  the original. The same limits apply to the unpacked file. Only an explicit
  review can clear redistribution in an official pack. These checks do not
  establish legal validity, permission to act as a user or Worker readiness.
- B3 binds each declaration to the exact transfer and checks every file
  before publication. Keep reservation, total quota checks and failure
  handling under the existing store lock. The reservation adds the encoded
  record and distinct additional local blobs to the usual charge per owner
  and registration. Recheck quota including that increment before commit.
  Production writes remain off pending B3 publication and recovery checks.

### F2 backup and retention handoff

The [backup boundary](../deploy/scripts/backup-boundary.mjs) uses the same
inventory for capacity, snapshot leases, copying and restore verification.
For ready, disabled and fully prepared B16 IDs it checks saved selections, the stored declaration
and each `font_storage_blobs` role against registration and pack evidence.
Original, output, unpack options, licence text, supporting documents and evidence use
`fonts/<sha256>`. The upstream artifact pin alone requires no local bytes.
Keep each registration and its rights in SQLite. Only files with matching
hashes and sizes share a manifest entry. Verification rejects missing or
changed files. Published schemas before 055 have no font store. Schemas
055 through 063 use only the registered outputs. A partially applied upgrade
must resume on the same release before a new backup. A snapshot requiring
no font files leaves live font storage untouched.

B3 must reserve all references before publishing the first file and keep the
registration in staging until all files are durable and verified. Unfinished
and deleting rows can have missing files and do not add files to a backup.
[Collection](../packages/database/src/font-cleanup.ts) defers the whole ID
for a lease on any role or a Job or revision pin. Under the snapshot guard
and SQLite write lock it captures the references before the cascade, checks
all remaining registrations in every state and syncs the directory before
commit. A retry reads the references again, tolerating files already removed.

After interruption, retry startup on the same release. Earlier binaries reject
the new schema. Return only by stopping writers and restoring the verified
pre-upgrade release, database and storage together. Keep the migration ledger
intact and repeat the normal integrity, foreign key and storage checks.

### Font update records

[FontUpdates](../packages/database/src/font-updates.ts) accepts preference writes only in production. The migration creates empty tables. A target belongs to one owner
and one reviewed provider item or official pack. External intake, normal
updates and security updates each start disabled. No source-wide wildcard,
manual registration or unsigned transfer qualifies. An optional hold fixes
the entire source or pack pin, including the digest. Security requests
always fail until a verifier can authenticate a signed link between a
specific issue, affected version and fix. Pack provenance alone cannot do so.

- Keep the existing `updop_` ID format and `apply` or `automatic-apply` type.
  SQLite serializes preference changes and admission by target revision and
  permits one running font operation. History shows the latest 50 per target.
- Pin the exact version at admission. For a pack supply B14’s ordered file
  plan. A conflicting version, changed membership or reuse of a successful
  version fails. See the [operation fixtures](../tests/font-updates.test.ts).

### B15 scheduled admission (offline only)

Application updates and controller switches always take priority. The
[internal check](../packages/renderer-core/src/font-update-admission.ts)
uses the Admin API’s existing [state reader](../apps/admin-api/src/services/update-manager.ts).
No route, timer, external retrieval or production activation is connected.

1. Take the shared lock on the storage `fonts` directory through
   `withFontUpdateOwner`, then read application state before the SQLite write.
   Require a clear v1 state with no active or unresolved operation, error,
   nomination, pending activation or bootstrap. The verified running slot
   must match the selected slot and report `ready`. Missing, unreadable or
   contradictory state stops admission. The read cannot prevent an update
   from starting immediately afterwards. Cutover never waits for fonts.
2. Match the latest successful scheduled check, less than 24 hours old.
   Use `updop_font_<refresh id>` as the grant ID. In one write transaction,
   require an empty running slot and reject any operation with this prefix
   across targets and restarts. Only the owner issues the full storage ID,
   binding the review, request and directory. A check alone grants no authority.
3. Resolve the independent current grant under the SQLite writer lock.
   Match the active owner or administrator, security version, owned target,
   revision, operation ID, full pin and review digest. Check cancellation,
   withdrawal and the review window through admission. Use the enabled B6
   actor view and `repairBinding` for Google Fonts and Debian. For GitHub
   Releases and Fontsource, use the [review store](../packages/renderer-core/src/font-review-store.ts)
   on a separate idle connection to the same database to recheck the exact
   approval, expiry and revocation. For packs bind the verified B14 evidence
   and ordered file plan. A digest alone cannot authenticate a review.
4. Call `FontUpdates.start` in that transaction with the full ID, owner
   timestamp and locked `directoryId`. Rollback leaves the revision, check and weekly allowance
   unchanged. Commit spends the check and the week even after interruption.
   Await work and cleanup under the same shared lock. See the
   [admission tests](../tests/font-update-admission.test.ts).

Treat a stop during an application update like a crash. Keep the B11
capacity hold separate from the font operation. B16 keeps registrations
private until the final atomic switch. The previous selection remains
usable up to that commit. Font records stay in SQLite, outside application
operation history, so an older controller can ignore them. Existing database
schema compatibility checks still apply.

For an offline official pack, [applyScheduledFontPack](../packages/renderer-core/src/font-pack-update.ts)
keeps that share from admission through the Worker reply. Supply a local
reader, detached packs, the trusted verifier and an independent synchronous
grant including the current release pins, expected active ID, Worker, engine
and recipe. Keep returning the original grant while authorized. Use the
full storage ID and the incremented target revision for a new
`officialPackLoader`. Its approval and cancellation signal must remain
live through the switch. The owner rechecks the same successful application
refresh before staging and before dispatch. Application cutover never waits.

The operation owns a fresh B14 slot. Compare its dependency-first index
and file order with the grant before passing its inspections and local
blob reader to `stageUpdate`. For B16, `withSwitch` supplies the independent
selection and verifier to `processFontRequest` while dispatching the ordered
outputs through a new B3 workspace. Join the Worker on failure too. Require
a fresh lease and challenge bound to the new private IDs. Rollback uses
the exact last good IDs, fresh authorization, current pins and another
challenge. The [offline tests](../tests/font-pack-cache.test.ts) simulate
distribution and the isolated reader. No scheduler or service transport
is installed.

Admin and Worker each call [`reconcileFontUpdateOnStartup`](font-update-restart.md)
after database migration. For a lost acknowledgement, supply the exact
storage ID to `reconcileScheduledFontUpdate`. A live share
on the current directory blocks takeover. Retry requires fresh admission, review and IDs. The
[Worker](../apps/renderer-worker/src/font-intake.ts) holds an independent
share through handoff validation, the final write, reply and cleanup even
if its caller exits.

### B22 administration snapshot

Use `GET /admin/api/v1/system/font-updates` and `fontUpdateViewSchema`
for Admin Web and a future authenticated setup client. Require an active
administrator session or an administrator key with `admin:system:read`.
A setup session or host privilege alone supplies no account identity. Until
authenticated, omit this view. Never choose a default owner or read SQLite
from a setup page. Reuse the conditional GET and discard data on actor change.

The existing server overview and terminal menu show only the fixed policy
in `fontUpdateViewSchema` (sources, effective policy, readiness and update
availability). This describes the release, without polling the host or Admin.
Neither the setup bootstrap nor the terminal identifies an Admin actor.
Leave the restore pause, targets, capacity and history to the authenticated
Admin System page or CLI. Revisit this text if the fixed policy changes.

Admin Web sends `X-Expected-Admin-Actor` on this GET, including conditional
reads. Use the same guard on preference writes. The value is the page role followed by a colon and the user ID encoded
with `encodeURIComponent`. After authentication the server rejects a mismatch
with 403 before reading the snapshot or checking its ETag. The authenticated
actor always selects the account. The header is optional for existing clients.

- The snapshot includes only the caller's 10 highest target IDs and the
  latest 10 operations per target by revision. Show both truncation flags.
  Use numeric target IDs and provider codes. Item and version strings, pins,
  operation IDs and registration details stay private. Active and last-good
  operation revisions are independent of the history window.
- Only a finished operation with `status` of `failed`, `failure` of `cancelled`
  and a null role can include `cancellationReason`. Its only allowed value is
  `storage_changed`. Omit it when absent. Accept older responses without it.
  Never infer a cause from the restore pause or disclose directory identities.
- Read optional target `retirement` in the same snapshot with the caller's ID.
  Show `collection: "disabled"` independently of `lastDeferral`. Only a
  [recorded deferral](font-retirement-deferral.md#固定分類) supplies a reason
  and UTC check time. Keep these outside history even when it is truncated.
  A null record or omitted status establishes neither safety nor deferral.
  Never use a historical check to infer live backup activity.
- Include `retired: true` only for a recorded retirement with `status` set to
  `succeeded`, `role` set to `retained`, a non-null `finishedAt`, null `failure`
  and no `cancellationReason`. Reject conflicting entries and any other flag
  value. Omit the field otherwise. Older responses remain valid. Never infer
  retirement from the role alone. Keep the success and explain why rollback
  is unavailable without offering an action.
- Separate saved preferences from effective policy. Targets cover individual
  reviewed items and official packs. There is no source-wide setting, live
  catalogue, production scheduler or signed issue-to-fix binding. The design's
  daily checks, weekly updates and confirmation default are conditional.
  Keep execution controls absent. Display the existing Fontsource restore pause once.
- Readiness and update availability are unknown even after success. Never
  infer either from a selection, stored proof or absent notice. Keep using
  `GET /notifications` with its existing audience and resolution rules.
  Display account usage including active holds against the effective user
  limit. This estimate neither reserves space nor verifies disk capacity.
- On a failed read show status unavailable. Do not substitute an empty
  history, zero usage or enabled defaults. Proof storage and retention stay
  independent of this read.

### B15/B22 target preferences

Use `PATCH /admin/api/v1/system/font-updates` with an active administrator
session and mutation CSRF token or an admin key with `admin:system:write`.
Admin Web uses the System target editor with the session and actor guard.
Keep drafts separate from refreshed data. Block stale submissions and clear
account data and drafts on identity loss. Setup must keep the shared
policy until independently authenticated as an administrator. Never pass a
setup token or infer the account from host privileges.

- Read the selected target from GET. Send exactly `id`, `expectedRevision`
  (its current `revision`), `enabled`, `normalUpdates` (weekly),
  `securityUpdates` and a nonblank audit `reason` of up to 500 characters.
  Use `fontPreferencesSchema`. The three booleans default to false in storage.
  Preserve each choice independently even when the target is disabled.
  Do not submit the whole row, an account, a manual font or a pin.
- Parse `savedFontPreferencesSchema`. Match the ID, revision plus one and
  the three saved values in `configured`. Display `configured.pinned` as
  read-only. Show `sources`, `effective` and `fontsourcePaused` separately.
  Nothing is scheduled, downloaded, repaired, switched or unpaused.
- A save, including unchanged values, advances the revision and records
  `font_update.preferences_saved` atomically. Missing, foreign, running
  and stale targets all return 409 `FONT_PREFERENCES_CONFLICT`. After
  success, conflict or a lost reply, reload GET for the same actor.
  Discard stale edits and never replay automatically. If a target leaves
  the ten-row window, make no assumptions about its state.

### Hidden registration and selection (B16)

1. Pass 1–16 restricted inspection results, reviewed sources and licences,
   a local blob reader, cancellation and a current authorization check to
   [RendererFontStore.stageUpdate](../packages/renderer-core/src/font-store.ts).
   Only internal callers can supply these inputs. The store generates private
   IDs. `FontUpdates.stage` reserves them with their evidence and binds the
   ordered set to the running operation in one transaction. Existing IDs
   cannot be adopted. Quota includes the additional evidence and files.
2. Keep every member private and `staging`. Save the earliest ten-minute
   reservation deadline in `font_update_operations.stage_expires_at`.
   The non-null `font_versions.expires_at` value `9999-12-31T23:59:59.999Z`
   keeps an older upload collector from attempting a restricted delete.
   The store enforces the actual deadline during writes. After syncing and
   verifying every distinct blob, `finishStage` sets only `stage_prepared=1`.
   The files now count toward backup and still count toward user quota.
   Release the pending disk reservation. Incomplete sets may lack files.
   Earlier owner and Job queries exclude both states.
   Ordinary uploads and B11 keep their own expiries.
3. Only an active success is available for new selections. Ordinary list,
   lookup, diagnosis, sharing and export enforce the same rule. Registrations
   outside updates keep their existing behaviour. Saved Job and revision
   pins, retries and inherited selections may refer to earlier successes.
   The existing disabled checks still apply. Switching never copies a scope,
   re-enables a font or rewrites a pin.
4. `switchSelection` requires the operation, target revision, expected active
   operation and a trusted [Worker adapter](../packages/database/src/font-update-readiness.ts).
   Its synchronous `current` check must cover authorization, live lease and
   verified cache for the requested Runtime and engine. The adapter must
   authenticate a fresh challenge and load each exact registration and face
   in order. Check the nonce, lease, cache digest, ID, scope, output hash and
   size, face, Runtime digest and engine. The earlier of lease expiry and five
   minutes ends the attempt. Recheck every durable blob outside the write
   lock. Revalidate the operation, owner, rights, active set and lease inside
   the same write transaction that rotates visibility. Activation requires
   an unexpired prepared set. Rotate the roles, clear the preparation fields
   and publish all members as `ready` with null expiry. A short update or
   interruption rolls back the entire transaction. No load result is
   persisted or reconstructed from a backup.
5. Rollback requires the exact last good operation and another verified load.
   The replaced success remains retained for pins. Its registration digest
   becomes SHA-256 of `rolled-back:` followed by the original lowercase digest.
   Validation recomputes both values and skips that generation and any
   [retired success](#retired-generation-history) when restoring the previous
   good order. Rollback advances the target revision. The
   [switch fixtures](../tests/font-update-switch.test.ts) simulate Worker
   replies and interleave separate SQLite connections.

#### Startup reconciliation handoff

Application replacement can stop the writer at any point. It never waits for
font work. The [startup check](font-update-restart.md) skips history and storage
when no operation is running. Otherwise it delegates to the existing reconciler
with independent approval unknown. A busy lock or inconclusive check leaves
the operation in place and allows startup to continue. Check the exact operation,
target revision, pin, ordered binding and active history in SQLite before
deciding the outcome. The `font_update_staging` view exposes each pending ID,
operation, deadline and preparation flag.

- **Complete** means a committed success with the matching generation.
  A lost reply can follow commit. Preserve later rotations and saved pins.
- **Retry** requires fresh authorization. A running operation with no role
  has no registrations. A staged operation with `stage_prepared=0` may have
  partial bytes. Even a prepared set needs current trust, fresh Worker
  evidence and revalidation. Never renew its deadline on restart or restore.
  To start over, retire the interrupted operation with
  `FontUpdates.fail(id, "interrupted")` and use fresh IDs and revision.
- **Cancel** through `fail(id, "cancelled")` only for a matching running
  operation. Recompute the full ID using the immutable original `directory_id`.
  Only after verification may an exclusive writer on a different directory
  cancel with the internal reason `storage_changed`, without a retry or file I/O.
  Failure unbinds and marks the set for backup-aware collection
  in one commit. Leave terminal operations alone. Block a new switch on
  inconsistent evidence. Never infer completion from files or a heartbeat.

The [interruption tests](../tests/font-handoff.test.ts) exercise earlier SQL
predicates against snapshots. This does not authorize a binary downgrade.
Keep `rollbackCompatible: false` and restore the matching release, database
and storage together.

The [single-Worker probe](font-inspection.md#single-worker-readiness-b16)
connects the verifier to a fresh private cache for the selected engine.
LuaLaTeX checks all faces. [XeLaTeX](font-inspection.md#restricted-xelatex-selection)
requires a matching Fontconfig selection and XDV evidence for each supported
single-face Regular file. The restricted attempt caps aggregate input at 32 MiB and faces
at 32. The Worker performs one switch before releasing the lease. The API receives
only an acknowledgment. There is no production caller or reusable proof.

### Durable official pack evidence

The internal [store handoff](../packages/renderer-core/src/font-pack-evidence.ts)
accepts the B14 blob reader, detached files, Runtime digest, independent
release pins and trusted offline verifier for an official update. It repeats
B13 before reservation. The dependency-first B14 selection must match both
the admitted plan and the ordered F1 registrations. Repeated originals keep
all signed reviews, including supporting documents outside the selected
registration. Every review must allow backup and restore.

- One immutable `font_pack_evidence` row binds the operation and first
  reservation to the checked Runtime, ordered pins, exact dependency
  references, inventories and distinct local files. The generation digest
  includes this index. The same pack ID and version must agree across
  retained releases. Reject a bound official generation without this index.
  An operation that has yet to reserve registrations or failed before
  reservation needs no index. Ordinary registrations keep their own rights.
- Charge the index and additional distinct bytes to the first registration.
  Reserve before publication and use the ordinary durable `fonts/<sha256>`
  writer. The combined `font_storage_blobs` view keeps every reference under
  the existing backup and collection locks. Failure retains those references
  until the existing cleanup of the failed reservation, including any lease
  on a detached file. Unfinished sets can lack files. Reconcile interrupted
  operations through B16 before retrying.
- The snapshot inventory covers ready and disabled sets, older successes
  and verified private preparations, even after expiry. Backup and extraction
  check the copied bytes, rebuild
  the canonical graph and file plan, and regenerate each SPDX inventory.
  Verify proof framing, size and digest against the historical pins. An
  archive cannot establish current authenticity, revocation status, cache
  validity or Worker readiness. No trust roots, cache or load results are
  saved. Guided restore checks the installed database and file hashes again.
- For activation and rollback, bind `packSwitchVerifier` to current
  independent application pins and the trusted verifier. Pass the resulting
  function through Worker admission as `verifyPack`. Repeat B13 and the
  fresh B16 Worker challenge on the recorded Runtime. Missing files prevent
  promotion. The active pointer still describes selection only.
  [Offline fixtures](../tests/font-pack-evidence.test.ts) exercise this path
  with test keys.

### B19 saved font selections

After checking read access and the project/revision pair, use
`database.fonts.recordedRevisionSelection(revisionId, userId)` for display.
Pass the authenticated owner's ID. The read checks ownership again, excludes
deleted projects and compares ordered `revision_fonts` IDs with
`project_revisions.font_selection`. It uses the same visibility rules as
`recordedSelection(jobId, userId)` for Jobs.

- Each item contains only `{ name, id, version }` in font ID order. An empty
  array confirms an empty selection. A pre-055 empty selection, inaccessible
  revision, inconsistent selection or any hidden or missing registration
  returns `null`. Show no partial list. Never substitute current versions.
- These records identify saved choices. They do not attest to file integrity,
  Worker readiness or permission to select the version again. Use the saved
  revision font check for diagnostics. It reports inaccessible pins by ID,
  rejects selection mismatches and verifies accessible files. A successful
  previous update can supply a pin. Unpublished updates cannot.
- Keep explicit Source IDs and font IDs on the ordinary lookup path. For
  Jobs use the existing `fontEvidence.pinned`. Preserve the original PDF
  and show the fixed selection before rendering again. The owner App requests
  `includeFonts=true` on the first page of revision Jobs only when the
  revision menu opens. Match both returned IDs and the ordered revision
  `fontIds` before displaying `fontEvidence.pinned`. Exclude disabled shared
  registrations even for managers. Only expanded details look up faces,
  under the same conditions as Job details. Keep pins on a 404.

### User CLI rerenders

Both `projects render` and `jobs retry` accept `render:create` without
`render:read:own`. The user CLI requests the receipt only for interactive
terminal output or the menu. Keep the original submission, replay key,
stdout and JSON. Show versions and IDs on stderr in a terminal and in the
menu result before the existing Job status read. Make no extra request.
If the field is missing, invalid or unavailable, show that the selection
cannot be verified. Keep the same-connection `jobs manifest` hint for the
returned Job and the explicit menu read. Neither can change admission or
cause another submission.

Use only the matching Job’s complete `fontEvidence.pinned` for the selection.
A recorded empty list means no additional selection. Preserve
`not_recorded` separately from unavailable, incomplete or mismatched data.
Never infer a version from PDF observations, another Job or catalog search.

### B19 rerender receipts

Send `Prefer: render-font-receipt-v1` on either Gateway POST to request
the optional top-level `fontReceipt`.

| Path under `/api/v1` | Job whose pins are reported |
| --- | --- |
| `/projects/{projectId}/revisions/{revisionId}/render` | Response `jobId` (201 or 200) |
| `/job-tickets/{jobId}/retry` | Response `job.id` (200), including on replay |

The existing creation checks still apply. After admission, check
`render:read:own` and `requireOwnedJob` for that Job. Omit the field if
either check fails or the preference is absent. Absence says nothing about
selection. The preference does not enter the idempotency key or request
hash. Replays read visibility again, so a shared registration that becomes
hidden cannot be recovered from a cached receipt.

- `recorded` lists only `{ id, version }` pairs from the unpaged manifest
  `fontEvidence.pinned`. Empty `items` confirms no extra fonts.
- `not_recorded` with empty `items` means no historical selection evidence.
- `unavailable` with empty `items` covers a hidden or inconsistent selection,
  partial evidence or a failed read. Never fill gaps from current fonts or PDF
  observations. The receipt cannot attest to which fonts a renderer used.

Validate the admission first. Only on explicit opt-in to these two client
methods, validate the optional receipt separately. Discard the whole list
on duplicate or invalid IDs or unusable versions. Older clients ignore
the extra field. Local MCP passes the retry reply to a strict tool contract.
Keep the preference out of generic authoring calls and both MCP surfaces.

### B19 final reference accounting

The [owner Job detail](../openapi/app.openapi.yaml) can include
`fontEvidence.pinned` for reruns. Use only the complete visible selection
from `recordedSelection`, including previous successful versions. Omit
details for disabled shared registrations. Keep existing IDs when the
selection cannot be verified. The Job page may add family and style from an
authorized ordinary font read matching the pinned ID, filename and version.
A failed lookup leaves the pin intact. History menus skip these reads.
Never infer PDF usage, substitute the active
version or modify an existing PDF. See the [Web handoff](font-manager.md#版の継承と受付).

The internal [observer](../packages/database/src/font-generation-retention.ts)
checks one successful retained generation under the backup snapshot guard
and an independent SQLite write transaction. It has no production caller.
Migration 069 starts with an empty `font_generation_retention` table.
The first complete check after the last reference disappears sets
`unreferenced_since`. This can delay eligibility. Never backdate it to a
switch, upload, expiry, last use or missing historical event.

- Check the ordered generation binding, saved selections, all members,
  Job and revision pins, exact target hold and every leased digest including
  supporting files and detached proofs. Preserve active, staged and last-good
  sets. Rollback can make an older success last-good again. Protect dependencies
  of any stored pack closure through failed reservation cleanup. Missing pack
  evidence for a bound generation fails validation.
  Registrations sharing bytes keep independent selections and rights.
- SQLite triggers invalidate the observation at reacquisition, even across
  connections between checks. A backup lease blocks retirement only while
  held. It never starts the 30-day wait over or pauses it. Daily backups can
  continue throughout the grace period.
- The backup process holds `snapshot.lock` from before the snapshot until
  it has locked the lease listing Source IDs, Job IDs and font hashes.
  It keeps the lease descriptor open through the last copy. The short-lived
  `flock` helper can exit without releasing the parent's lock.
  The [lease scan](../deploy/scripts/backup-source-protection.mjs) holds the
  same guard through completion of the caller's work, including async work.
  Read-only checks never create the guard or remove leases.
- For a final decision, use `withBackupLeaseState(directory, use)`. One scan
  passes `{ protectedIds, hasActiveLease }` to `use`. A locked JSON array
  counts even when empty or unrelated to the candidate. Stopped owners
  contribute neither IDs nor activity. An unset directory, unavailable
  guard or failed scan skips `use` and returns `undefined`. Defer on any
  error. Require `hasActiveLease === false` and finish all further checks
  and work inside that callback. Never reuse its result as permission later.
  Ordinary cleanup and grace observations keep using `withBackupProtection`
  and the actual IDs. Older writers that omitted empty leases cannot report
  those backups to the new reader.
- Under the guard, the backup account creates an empty `.pending-lease-<uuid>`
  with mode `0600`. It sets `0640` before linking the public `lease-<uuid>`
  name without overwriting an existing file. It removes the pending name
  before writing IDs. If interrupted, the next backup or cleanup can remove
  the empty pending file without reading it. For two links, both names must
  identify the same inode. Read-only checks defer while both links remain.
- After a crash, retry the scan. Cleanup can remove a leftover lease only
  after locking the pinned file exclusively and checking that the name still
  identifies it. Never remove a lease by age or infer ownership from a name.
  If a file changes identity or a live lease cannot be read, defer collection.
  Check [ownership and crash handling](../tests/backup-source-protection.test.ts)
  and [cleanup during copying](../tests/backup-project-sources.test.ts) offline.
- The separate [backup run lock](backup-run-lock.md) covers managed creation
  through upload. Review writer rollout, directory continuity and surviving
  children before supplying evidence outside the offline fixture. Retirement stays disabled.
- Require 30 continuous days (720 hours) on both UTC and the same observer's
  monotonic clock. A missing or changed witness, restart, restore, incomplete
  reference evidence or clock regression breaks continuity. An
  archived observation alone proves no elapsed time. Retry from a complete
  observation. An unavailable snapshot guard or unknown lease ownership
  blocks the check. The result expires with the check. No cleanup is enabled.

Full backups include the actual files of retained successes, even after the
grace period. The [guided restore test](../tests/server-restore.test.ts)
backs up three generations with distinct bytes, rejects substitution of the
active proof for an older one and reinstalls the exact retained font, proof
and supporting files. Restore checks the saved bindings, sizes and hashes.
Never substitute another generation, fetch missing bytes or credit time
from the archive. Start a fresh grace period after restore.

#### Backup coverage before enabling retirement

See the [internal deferral contract](font-retirement-deferral.md) for the
required checks, fixed reasons and owner-only historical status. Collection
remains disabled independently of any recorded reason.

In [backup creation](../deploy/scripts/backup.mjs), the scheduled wait ends
before the running record. Staging recovery, the initial size and capacity
checks and work directory creation precede `snapshot.lock`. The guard covers
the second capacity check, SQLite snapshot and lease registration. The lease
covers validation of the copied database, file copies and pack checks. It
ends before the manifest, tar validation, encryption, publication, optional
upload and work directory cleanup. The managed service runs retention in
a separate `--retention-only` invocation. A clear scan therefore cannot
establish that the entire backup operation has finished.

Managed creation takes the shared [directory lock](backup-run-lock.md)
after the scheduled wait and before recording the start. It retains that
lock through upload and completion recording. The separate retention step
does not read live files. Old versions, unmanaged starts and surviving
children can escape this protection. Keep retirement disabled pending proof
of coverage and owner approval.

#### Retired generation history

Migration 069 also creates two empty history tables. Only the offline
transaction exercised by the [test fixture](../tests/fixtures/font-retirement.ts)
writes them.
Keep the original operation as `succeeded` and `retained`, including its
revision, request, pin, file plan and original or rolled-back binding.
`font_generation_retirements` records the retirement time, original binding,
canonical pack index when applicable and a checksum over the operation,
retirement fields and ordered declarations. Each `font_retired_registrations`
row permanently reserves a registration ID and retains its declaration,
scope, inspection and rights evidence. Neither table contributes to the
storage inventory, leases or dependency holds.

- Recompute the binding using the same registration, rights, file plan and
  pack checks as for live members. Compare all historical release pins,
  including dependencies, on reservation and validation. A remaining
  cleanup row must match the declaration and be unavailable. Its pack
  index must match until the first registration disappears. Missing live
  members alone never establish retirement. The checksum detects inconsistent
  records. It cannot authenticate a rewritten database or replace a signature.
- Reconstruct the good order across the entire history. With A, B, C and D
  successful in that order and B retired, rolling D back to C makes A the
  last good version. A rollback to A then leaves that slot empty.
  `FontUpdates.history()` exposes `retired` independently of role and status.
  Future history readers must explain why a retired version cannot be
  restored and omit its rollback action. Preserve earlier PDFs and identify
  the version for a new render before proceeding. Never substitute silently.
- A snapshot taken before retirement restores its own verified registrations
  and bytes with a fresh observer. A later snapshot preserves the history
  alone for that generation, even when shared bytes remain available.
  [Database tests](../tests/font-retirement.test.ts) cover both snapshots,
  interruption, partial cleanup, tampering and further updates.

The [encrypted restore cases](../tests/server-restore.test.ts) use four
[fixture generations](../tests/fixtures/font-retirement-restore.ts). A kept
PDF and a queued Draft Job pin different members of A. B shares one file
with A. D is active and C is last good. Only B can retire.

1. After collecting B, restore the archive made before retirement. Check
   the exact files, declarations, proofs and saved choices. The first new
   observation replaces the archived witness and starts the full 720 hours.
   Rolling D back to C and then C to B works again.
2. Restore a later archive over that active B. At commit, after collecting
   one member, and after collecting both, the archive carries the same
   successful history. Any remaining B rows are pending cleanup. They do
   not require B's exclusive files. Retry cleanup and the original operation
   without losing shared files or reviving either ID. Rolling D back to C
   now leaves A as last good and a rollback to B fails.
3. Reject a missing required file or altered retirement checksum before
   stopping writers. Interruption during installation returns to the
   collected state. Recovery after commit keeps the archived state.

#### Offline retirement procedure

Use an isolated fixture database, storage root and coordination directory.
Never run this procedure against live storage. There is no production
caller or scheduled task. Only the [test session](../tests/fixtures/font-retirement.ts)
connects the decision to physical cleanup.

1. Keep one `FontGenerationRetention` per operation for the lifetime of the
   observer. Sample with `observe()`. Its boolean expires at return. After a
   restart or restore, create a new observer and start both clocks again for
   any generation still present.
2. Call `retireOffline(activity)` for just that operation. Supply live,
   synchronous, read-only observations. `applicationState()` uses the same
   idle and slot checks as font update admission. An active update, candidate,
   slot mismatch or unknown state blocks admission. Repeat under the writer
   and before commit. Never reserve a slot, delay cutover or wait for a
   Manager operation. A switch can stop the writer at any point.
3. Require [rollout and directory evidence](backup-run-lock.md#offline-transaction).
   Try `withExclusiveBackupRun` once, then take `snapshot.lock` inside it
   through `withBackupLeaseState`. Keep both through an independent
   `BEGIN IMMEDIATE` and commit or rollback. Set the connection's busy timeout
   to zero only for the synchronous decision and restore it on exit. Revalidate
   the schema, operation order, registration evidence, exact target pin,
   dependencies and every storage role. Check all Jobs, all projects' saved
   selections and Draft base revisions regardless of ownership. Recheck the
   witness and both clocks. Refuse running renders, unfinished output stages,
   Worker leases, previews, PDF inspections and document probes.
4. Require the latest independently confirmed completion, no active lease
   and no protected IDs. Verify the same record and both lock identities,
   rollout evidence, update slot, font operations and rendering before
   sealing and before commit. The optional `activeBackups` count can only
   veto. A busy or missing reader defers without renewing the grace period.
   Only the [fixed reason](backup-run-lock.md#deferral-handoff) can be
   reported after release. The [offline recorder](font-retirement-deferral.md)
   starts before both locks and rechecks the binding on delivery. Ordinary
   observations still use the ID scan and never start a report.
5. Rebuild the original binding even for a rolled-back success. Copy every
   declaration in order, detach and mark each member `deleting`, then seal
   the history and pack index. Require exact counts. The unbind trigger
   discards the witness. Recheck all histories, selections, holds and pending
   rows before committing. Keep all file and collector operations outside
   this procedure.
6. On `blocked`, leave the generation intact. On interruption, reopen and
   validate the database. Retry the same operation ID after a lost reply.
   A verified seal gives `already-retired` without a second transition.
   A new commit gives `retired`. Investigate validation errors before retry.
   Never repair partial history by guessing from missing registrations.
7. In the fixture, create one `retirementSession` per open database lifetime.
   Call `observe(id)` for ordinary samples and `run(id)` for an explicit
   attempt on the same observer. The latter calls `retireOffline` even on
   retry because a sealed generation no longer has a witness. Only after
   `retired` or `already-retired` and release of both locks, take a fresh
   snapshot guard with `withBackupFontProtection` and pass its IDs to
   `collectFonts`. This runs one ordinary batch across the isolated store.
   The returned decision describes the seal. A new lease, skipped scan or
   interruption can leave pending rows for the next retry.

The [session tests](../tests/font-retirement-session.test.ts) exercise both
clock boundaries, independent operations and interruption across commit and cleanup.
The [transaction tests](../tests/font-retirement.test.ts) interrupt each
member change and the final checks. The [switch tests](../tests/font-update-switch.test.ts)
cover competing writers, protection and clock boundaries. The
[pack tests](../tests/font-pack-evidence.test.ts) cover dependencies and
detached proofs. These tests do not establish live backup coverage.

### Before enabling writes

1. Prove startup reconciliation across interruption and rollback before
   connecting scheduled admission to an authorized unprivileged writer.
   Recheck the source allowlist, actor, quota, rights and target revision.
   Keep confirmation as the default for enabled sources.
2. Prove the restricted adapter on the hosted Runtime and connect the
   independent font authorization. Validate memory, lease expiry and
   restart handling. Keep other engines and larger sets disabled until
   they have equivalent evidence for the entire selection. Recheck
   each combination before reporting usable faces. The active pointer alone
   cannot establish current availability after a restart or Runtime change.
3. Connect the approved independent release record and offline trust refresh
   to the font service and Worker. Rebuild disposable caches after restore and
   repeat access, trust, integrity and Worker checks before use. Measure
   peak memory and verification time with retained generations and shared
   dependencies. Recheck the recorded evidence before moving a generation
   to another compatible Runtime.
4. Connect the [B19 observer](#b19-final-reference-accounting) and notify
   the supervisor before enabling any deletion. Verify backup ownership
   through lock-holder failure and choose a long-lived observer.
   Recheck the entire set under both locks at retirement,
   keep every active, staged, last-good, Job, revision and backup pin, then
   prove interrupted collection and restore with shared blobs, proofs and
   dependencies. Keep the existing collector's all-state reference check,
   directory sync and retry guarantees.

## B6 local catalogue and source boundary

[Local catalogue](../packages/renderer-core/src/font-catalogue.ts) is an
internal in-memory snapshot. The [offline review store](#durable-offline-reviews)
can rebuild the B9 portion locally. There is no production registry, scheduler
or network route. Missing enablement disables every source.
Only trusted adapter code may supply a complete snapshot of
`ReviewedFontRecord` values. The schema validates shape. It cannot establish
who published an asset, who reviewed it or whether its licence permits a use.

- B7–9 must independently approve publishers, paths, versions, evidence and
  expected results. Keep immutable reviews across refreshes. Never repoint
  an existing item and version, including its archive member. Reject a
  conflicting refresh and keep the last verified snapshot. Bound input
  before decoding. The index accepts up to 4096 rows and 8 MiB of encoded
  records. A duplicate pin, inconsistent size, conflicting destination,
  ambiguous archive path or invalid row invalidates the snapshot.
- Reviewed relative paths use Google Fonts under the pinned commit in
  `google/fonts`, Debian under `deb.debian.org/debian/pool/main/`, or the
  exact vetted GitHub owner, repository, release tag and asset. GitHub
  also requires the reviewed relative asset path at
  `release-assets.githubusercontent.com`. Only a single 302 or 307 there
  may carry a transient query. Fontsource uses versioned
  `@fontsource` or `@fontsource-variable` files under `cdn.jsdelivr.net/npm/`.
  Confirm the GitHub path format before enabling.
  Official metadata, signed Debian indexes and expiry, publisher checks,
  licence documents and subset verification remain adapter responsibilities.
- F3 constructs a fresh actor view with `localFontCatalogue(snapshot)(authorize)`.
  Bind authorization to the authenticated principal, scopes, live source
  policy, intended uses and operation. Return `hidden`, `read`, `acquire`
  or undefined for an unresolved decision. Pass `matches(item.name)` as
  request catalogue evidence and `reviewed` as the preparation lookup.
  Matching uses the same filename, family and PostScript aliases as diagnosis.
  Keep all visible versions, faces and engine conflicts. Uncertain reads or
  over 64 visible entries return an empty incomplete page. Never serialize
  internal reviews or share views between actors. Recheck the full charge
  under the store lock, including options, metadata and evidence.
- Only a claimed, authorized operation may call `acquire(pin, signal)`.
  Bind its authorizer to the current plan and cancellation. This returns
  verified outer bytes, exact member or null, entry and expected output
  for isolated intake. B5 must enforce one regular member, exact spelling,
  original size and digest, then verify the inspection output. Never expose
  a shared archive to the requester. No host parsing or extraction occurs.
- F2 keeps independent retention and operation records. Use the same full
  pin for repair. A verified download establishes neither registration nor
  Worker readiness. The process allows one active transfer, 24 starts per
  rolling minute including redirects and retries, 30 seconds total and
  32 MiB per artifact. A 502, 503 or 504 permits one retry after one second.
  Retry-After on those responses or a 429 imposes an origin cooldown instead.
  Only the last verified direct response with a strong ETag can satisfy a
  matching conditional request. Recheck cached bytes. Do not rely on this
  volatile cache for recovery, retention or proof.

## B7 Google Fonts

[Family review](../packages/renderer-core/src/google-font-review.ts) accepts
one complete trusted local projection of a family directory in `google/fonts`.
Supply the SHA-256 of the UTF-8 `JSON.stringify(review)` bytes independently
from the approval record. Bound input before decoding and preserve key and
style order. The digest binds the exact `METADATA.pb` hash and size to the
directory, commit, full style list, B6 records and expected restricted
inspections. Reviewers must verify that projection against the official
tree, including all styles and associated terms. The adapter treats metadata
as pinned text and does not interpret protobuf or infer rights from paths.
Supply the local evidence bytes by digest for each style. The licence file
and supporting document names are exact sibling basenames shared across
styles. Decisions, notices and evidence stay with each reviewed version.

[Preparation](../packages/renderer-core/src/google-fonts.ts) accepts up to
64 distinct direct TTF or OTF styles with B6-safe names. The review and
distinct local proofs each have an 8 MiB budget. One preparation covers a
single exact item and at most 64 MiB including companions and evidence.
Missing or conflicting reviews reject the entire snapshot. Keep incomplete
coverage explicit when combining families. Bind the disabled-by-default
actor view to B6 authorization and a claimed operation. After B11 checks
all requested uses, pass the operation signal and restricted inspection
adapter. Preparation verifies metadata, licence text, supporting text files
and the selected original through B6 at the same commit. It returns staging
input and verified blobs. Retain metadata with the source review. Only the
registration's own evidence and file roles belong in the store.

Use `update` with another independently approved commit to prepare a
separate snapshot. Existing item IDs must retain their catalogue faces.
Keep the previous snapshot and saved pins. Commit order and security fixes
cannot be inferred from hashes. Before enabling, approve real family
records, review authority, commit history and per-use decisions. Persist
immutable reviews across restarts and reject conflicting refreshes across
branches. Connect the complete catalogue, live policy, quota and claims,
restricted Worker, store and admission checks described above.
The offline fixtures use synthetic files and simulated Worker replies.

### Google Fonts to private B11 staging

[prepareGoogleFonts](../packages/renderer-core/src/google-font-preparation.ts)
is an offline, confirmation-only connection for one independently approved
family. The operation owner reauthenticates the credential and supplies
document observations, complete matching catalogue pages and B6 access
on every read. The separate authority supplies a live grant for that
preparation, actor and credential, its expiry in Unix milliseconds and
revocation state. Load the immutable review and local evidence once by
the approved digest. Withdraw the grant if any part ceases to be approved.
Never derive the approval from a page, plan, transfer or Worker reply.
The confirmation binds the credential digest, expiry, family digest and
each requested inspection. Saved pins and other family versions stay separate.

Only the winning durable hold can invoke the deferred B3 blob supplier.
Batch and workspace checks precede DNS. B7 reads the pinned metadata and
common terms once, then the requested originals in plan order. The 64 MiB
content budget includes metadata. Only registration roles enter the store.
The same 120-second budget covers acquisition and one B3 dispatch. Each
transport authorization repeats the live plan check. Failure or cancellation
leaves no visible selection or registration.

The production Google review authority, credential binding and durable
expiry and revocation lookup are still missing. Keep this adapter disconnected
from production. The [connection tests](../tests/google-font-preparation.test.ts)
use recorded responses and a simulated B3 reply.

## B9 offline source reviews

The [GitHub Releases](../packages/renderer-core/src/font-github-releases.ts)
and [Fontsource](../packages/renderer-core/src/font-fontsource.ts) adapters
each return one B6 record or `undefined`. Treat any failure as an incomplete
refresh. Never drop a failed match to make a different candidate unique.
Keep the previous snapshot only while its approvals remain current. Neither
adapter calls a provider, enables a source or chooses a licence.

Supply a trusted clock in Unix milliseconds and an independent, active
SHA-256 approval for the exact UTF-8 review bytes. Use compact
`JSON.stringify` encoding without duplicate keys, BOM or trailing newline,
up to 256 KiB. The approval covers `observedAt` (inclusive), `expiresAt`
(exclusive), the entire B6 `record` and source-specific
[`metadata`](../packages/contracts/src/font-source-metadata.ts). Pin the
digest in a protected review register keyed by source, item and version.
Never derive approval from incoming bytes. Reject repointed pins and
recheck expiry and revocation before any later use.

Before accepting real reviews, retain the authenticated raw evidence and
verify the projection against it. Preserve all matches including duplicates.
The [synthetic examples](../tests/font-offline-adapters.test.ts) exercise
normalized observations only. A hash cannot authenticate the publisher or
prove that a projection was complete.

- For GitHub, independently approve the official owner/repository and numeric
  repository ID. Verify the release response digest, release ID, immutable
  published numeric tag (optional v prefix), resolved commit and exactly one
  uploaded asset ID, name, size and SHA-256. Review the exact repository-bound
  redirect path separately. Never record signed queries. Confirm the path
  convention with real evidence before use. For ZIPs, verify the exact member
  and original digest and size through B5. Direct font assets use no member.
- For Fontsource, retain the official API response and authenticated package
  bytes by digest. Establish the exact package version separately from the
  upstream font version. Verify the family, subset and language association,
  style and weight against the actual variant and file, including the default
  and range for a variable weight axis. Do not infer combinations from
  independent lists, guess language coverage or fall back to another subset.
  Require one matching relative file in both projections. Verify its original
  bytes against the package. Only static WOFF/WOFF2 and variable wght WOFF2
  paths are modeled. Delivery via jsDelivr is approved under the controls
  below. Keep production disabled.
- Retain human review, licence text, notices and rights for original and
  output. Verify the inspected faces, style, axes, engine eligibility,
  unpack recipe, output hash and full cost through restricted intake.
  Use B6 for the combined snapshot, permissions and any future bounded
  transport. Keep both sources disabled pending review of the first entries,
  refresh lifetime and evidence collection process.

### Application review ledger

The [empty ledger](../packages/renderer-core/font-review-ledger.json) travels
inside the server source archive from the tagged commit. The existing
[release check](../deploy/scripts/ci-release-artifact.mjs) verifies the
archive digest and GitHub attestation, checks archive paths, compares the
member byte for byte with that checkout and rechecks the archive digest.
The [assembly](../deploy/scripts/release-assembly.mjs) preserves the verified
source outside the build overlay. Its existing tree receipt covers the ledger.
See the [distribution tests](../tests/ci-release-artifact.test.ts). There is
no separate signature, key, update channel or network lookup. The reader
assumes a verified, read-only installation. A local manifest alone cannot
establish trust.

For offline GitHub Releases checks, the API `prepareReleaseFonts` and Worker
`releasePreparationAdmission` each call
[`bundledFontReviews(deadline)`](../packages/renderer-core/src/font-review-ledger.ts)
with their independently authenticated grant and the same fixed deadline.
Each keeps its own register and expected inspection lookup for that operation.
Caller-supplied `register` or `expected` fields block these entry points.
An unavailable ledger blocks API preparation and prevents the Worker from
claiming the inspection. The direct fixtures use `prepareDirectReleaseFonts`
and `directReleasePreparationAdmission` separately. Neither service falls
back to those functions. Never copy approval data from the API, request,
slot or inspection response. Each refresh checks the installed release
identity, exact ledger bytes and clock. The B11 plan
binds the application version, commit and ledger digest through
`sourceAuthorizationDigest`. The reader never writes migration 070 or
enables a source.

Version 1 uses compact UTF-8 JSON with one final LF, at most 8 MiB.
Only a complete nonempty list for the installed application version is
eligible. The host clock and operation deadline must fall within the
declared interval from `issuedAt` through exclusive `expiresAt` in Unix
milliseconds. Every review must cover that interval. Reject duplicate
keys, ambiguous snapshots and any incomplete entry. Each entry binds the
full pin, repository and ID, compact B9 review text and independent hash,
UTF-8 licence text, evidence and supporting documents in review order,
full inspection in B3 face field order and exact frame hash without LF.
The [fixed fixture](../tests/fixtures/font-review-ledger.ts) uses synthetic
evidence. The owner must choose the reviewer and initial font, version and
style before any real entry. Verify publisher evidence and rights to
distribute supporting materials before inclusion.

**Withdrawal and recovery.** Remove the entry in a new application version.
No DB edit is required. An intact 070 row for an omitted GitHub key stays
in history and cannot authorize that key. Other listed keys remain eligible
when their rows match. Missing, revoked or changed **listed** rows, corrupt
history or conflicting destinations and members block the whole view.
Removing the last entry disables the view. Existing registrations and
saved selections remain unchanged. See the [withdrawal tests](../tests/font-review-ledger.test.ts).

Freshness is local to the installed release and its validity window.
Servers learn of a withdrawal only on update. Restoring an old DB alone
cannot override the installed ledger. **Rolling back both application and
DB follows the old ledger**. A font withdrawn in a newer release can qualify
again until expiry. There is no persistent rollback counter or online
revocation check.

### Durable offline reviews

Use [fontReviewStore](../packages/renderer-core/src/font-review-store.ts)
only with a trusted clock and a separate, current register of approvals.
The register must authenticate
the publisher and approve the exact review, including the human licence
decision. Its synchronous `current()` supplies the complete active list of
`{ pin, sha256 }` and, for GitHub, `repository` and `repositoryId`. Each pin
includes source, item, version, artifact SHA-256 and size. The separate
`sha256` covers the original compact review bytes. Never construct the list
from requests, stored rows, a backup or the bytes being checked.

- `add(pin, bytes)` rechecks the approval and B9 adapter under the SQLite
  write lock. An exact active retry is safe. A different digest, destination,
  member or artifact cannot replace that version. Existing permanent local
  denials from `revoke(pin, sha256)` remain effective. Application ledger
  withdrawal uses omission alone.
  Keep the full history within 4096 rows and 8 MiB including revoked reviews.
  No renewal, pruning or acquisition is enabled.
- Bind `forActor(authorize, enabledSources)` to one current actor and operation
  with the existing B6 decisions. Use an idle connection to the same file,
  separate from the B11 transaction. Supply fresh `matches(name)` pages and
  the live `reviewed` lookup on every B11 check. Except for the historical
  omissions described above, enabled B9 sources must have exactly the
  approved active rows. A gap, expired review, unknown decision,
  overflow or concurrent change fails closed. Combine with other sources
  only when all required pages are complete. B11 binds the exact review and
  member digests to confirmation. Inspection and every other permission
  remain separate. Fontsource still requires continuity and matching known
  hashes. Reviews never establish first-inspection pins or lift a pause.
- SQLite contains historical bytes and denial flags only. Guided restore
  keeps both histories and any revocation. Before stopping services, it
  applies the [same catalogue checks](../packages/database/src/font-catalogue-snapshot.ts)
  as registration to the combined history, including revoked and expired
  rows. Different item IDs cannot bind one destination to different artifacts
  or claim the same archive member. Distinct members can share an artifact.
  An unpaired copy can lack later denials. After recovery discard all handles
  and withhold the independent list until its owner has reconciled withdrawals
  and missing records. A pre-migration database upgrades empty. No installed
  font, selection, permission or backup file changes. See the
  [offline fixtures](../tests/font-review-store.test.ts).

### Fontsource operation and first inspected download

Use the second argument to the B6 actor view only in a trusted operation
owner. [FontsourceOperation](../packages/renderer-core/src/font-fontsource-operation.ts)
requires an independent live grant, clock, review bytes, writable persistent
renderer database and a restricted B4 inspection adapter. Never deserialize
a grant from a request. The operation owner authenticates an explicit
administrator choice, an enabled update for that exact font, or a pack build.
Bind the operation ID and immutable review digest to that choice. Return no
grant during rendering, for any document-derived action, on cancellation,
on lease loss or for a revoked choice. Ordinary catalogue access, repair,
diagnosis and confirmation alone cannot authorize either request.

B6 rechecks the grant and actor throughout both transfers. Administrator
selection also checks the active role and security version. An update must
have a matching running operation, target owner, current revision, enabled
normal updates and full pin. A pack builder needs redistribution approval.
The build grant can collect reviewed inputs only. Installation and updates
of official packs still require the attested manifest, file list, dependency
graph and verified blobs. Never fall back to an unsigned source on failure.

1. Request only the validated ID at `https://api.fontsource.org/v1/fonts/<id>`.
   Cap the exact reviewed response at 256 KiB and 8192 JSON values. Require
   compact UTF-8 JSON and reject duplicate keys. Check the upstream version
   and exact npm version separately. Match the family, subset, weight, style
   and variable flag against the selected entry. The reviewed language
   association and weight range also require matching distribution evidence.
   Provider URLs never select a destination. The representative detail
   response is a restricted profile. Verify it against authenticated recorded
   responses for both package types before enabling any real operation.
2. Construct the file request from validated components under
   `https://cdn.jsdelivr.net/npm/`. Both requests share B6 admission, rate,
   retry and time limits. Reject all redirects and disable conditional
   caching for both hosts. No credentials, telemetry or installation headers.
3. Supply the exact reviewed bytes to `inspectFontSupplyIsolated`. Verify the
   original, decoded output, options, faces, engines, slant and variable weight
   axis. The first successful inspection commits the unsigned origin, review
   digest, SHA-256 and size in `fontsource_pins` before returning the transfer.
   The key is the full package namespace, ID, exact version and relative file.
   Renaming an item or changing owners or reviews cannot replace that pin.
   Each first writer rechecks authorization and any competing binding under
   the SQLite write lock. Retain pins across registration cleanup and restart.
   See [snapshot limits](#fontsource-snapshots-and-recovery).

Production still needs the authenticated operation owner, protected review
register, restricted Worker wiring, real inspection and isolation results,
and human licence evidence. Keep CI on offline responses and mock transport.
See [administrator outbound access](../ADMIN_GUIDE.md#outbound-font-requests).

### Fontsource snapshots and recovery

The SQLite snapshot carries the exact versioned file path, unsigned publisher
status, original SHA-256 and size, and first review digest for each committed
pin. A restored pin still rejects changed bytes under a new review. Pins
add no files to the backup inventory. Registrations independently retain
their originals, outputs, unpack options, licence text and supporting
documents through the existing [backup boundary](#f2-backup-and-retention-handoff).

A pre-migration snapshot has no pin table. Upgrading it creates an empty one.
Even a later snapshot omits pins first committed after its recovery point.
An absent row cannot establish that a file was never inspected. Neither a
registration ID nor a matching blob proves the original versioned package
path. Startup cannot reconstruct missing pins or detect drift against them.
Restoring a snapshot grants no acquisition authority. Production remains
disabled.

Guided restore compares the live and archived pin sets before switching.
Only matching generations and identical sets with neither side paused prove
continuity. It keeps the union, including pins whose files have been collected.
Conflicting hashes or sizes for one path stop restore. A gap creates a fresh
paused generation in the staged database. Undo restores the original state.
Committed recovery returns the same single result notice. On upgrade from
v1.12.0, migration 066 creates the empty pin table and the generation together.
A `lockdown_generation` setting written by `host-restore` starts it paused.
A missing continuity row after migration fails validation.
An unmarked copy outside guided restore cannot establish whether
another database held later pins. Keep acquisition disabled on such recoveries.

#### Admin and CLI handoff

Use one Admin status notice while `fontsourceContinuity` reports a pause.
Do not repeat it per font, request or Job. Both clients should use the
[same internal operation](../packages/renderer-core/src/fontsource-continuity.ts)
with an authenticated active administrator or owner. Revalidate the session
or scoped administrator key in `current`. Supply the trusted storage root
and cancellation signal. Never take the actor or file paths from the client.

1. Call `previewFontsourceConfirmation` before offering confirmation. It
   rehashes remaining pinned files and checks Fontsource registration blobs.
   An absent collected file keeps its pin. Missing required files or changed
   bytes prevent confirmation. Never infer a package path from a registration.
2. Explain that records made after the backup may be missing. For a versioned
   file with no surviving record, its next successfully inspected download
   will count as the first. Every known hash remains binding.
3. On explicit approval, pass the returned token to
   `confirmFontsourceContinuity`. It repeats verification, checks the actor,
   generation and file identities under the write lock, and commits one
   `fontsource.continuity.confirmed` audit event with the change. Refresh
   status after a lost response. A stale token needs a new preview.

No individual override, automatic retry of approval or new download grant.
Local use, saved selections, signed sources and attested packs are independent.
[System and the Admin CLI](../ADMIN_GUIDE.md#fontsource-after-restore) use
the same two POST operations with `admin:system:write` or an administrator
session with CSRF protection. Previews are bound to the session or key.

The [migration fixtures](../tests/font-evidence-migration.test.ts) cover
retry on the same release and recovery with the previous release's matching
database and storage. The existing [rollback policy](../MIGRATIONS.md#migration-066-fontsource-file-pins)
still applies.

## B8 Debian main

The [offline adapter](../packages/renderer-core/src/font-debian-source.ts)
connects one confirmed member to private B11 staging. Follow the
[Debian review and refresh rules](font-debian-source.md#offline-b11-preparation)
on both services. Migration 070 covers GitHub Releases and Fontsource only.
Debian requires an independent live approval and a locally verified B8 view.
The confirmation binds the snapshot, review window, full record, member
digest, inspection, raw frame digest and authenticated operation. Keep
all matches in B10, even for other members of the same package.

Use [prepareDebianFonts](../packages/renderer-core/src/font-preparation-supply.ts)
with the same credential, storage, deadline and single-use claim checks as
[supplied GitHub Releases](#supplied-github-releases). Supply only licence
text, evidence and supporting documents in `blobs`. The deferred offline
package counts toward the same 64 MiB content limit. Pass the UUID to
`debianPreparationAdmission` on the independently authorized Worker and
use its admission with `processFontRequest`. No package, member path,
selection or acquisition authority is published.

The [Linux CI cases](../tests/font-preparation-supply.test.ts) use disposable
keys and simulated restricted reader responses. No production keys, trusted
review service, persistent Release history, authenticated delivery channel
or live retrieval are connected. Refuse preparation without those trusted
inputs and keep production disabled.
