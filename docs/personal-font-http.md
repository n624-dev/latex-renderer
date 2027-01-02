# B20 and B21 personal font confirmation over HTTP

The [offline tests](../tests/personal-font-http.test.ts) install handlers on
fresh apps before dispatching any requests. Never mount these in production.
There is no gateway entry, listener, browser page or CLI command. Existing diagnosis, manual preparation, automatic preparation and
rendering do not call this code.

## Test mounts

- [Web](../apps/admin-api/src/routes/offline-personal-fonts.ts) uses
  `/app/api/v1/fonts/personal-preparation`. Every POST requires the active
  application session, exact origin and mutation CSRF check. Live reads
  recheck that session without renewing it.
- [Internal](../apps/internal-api/src/offline-personal-fonts.ts) uses
  `/internal/v1/fonts/personal-preparation`. The [render test mount](../apps/renderer-api/src/routes/offline-personal-fonts.ts)
  installs the same handler at `/api/v1/fonts/personal-preparation` in the
  same process. Use the same database and key service. Require every
  explicit `fontPreparationScopes` grant on a render key. The extra
  `render:fonts:prepare` grant belongs to the [Local MCP exchange](personal-font-preparation.md).
  A replacement key cannot inherit an outstanding confirmation.

## Client and lifetime

Use `RendererClient.offlinePersonalFonts` with either `{ csrfToken }` or
`{ apiKey }` and an in-memory dispatch function. The Web harness supplies
the browser cookie and origin. Keep credentials, views and references out
of logs. There is no default transport.

1. Call `preview(input)` with the existing font check input. Only
   `confirmation_required` has a view. Show all [reviewed details](font-supply-contract.md#personal-confirmation-details-and-outcomes-b11-b2021)
   and the expiry. Keep the original typed view separate from translated
   labels and formatted numbers.
2. On explicit acceptance call `confirm(view)` once with the entire
   unchanged view. A malformed view consumes the addressed reference.
   Expiry is exclusive. A rejected replay says nothing about earlier work.
3. Use `cancel(reference)` for one operation. The acknowledgement only
   records the request. Cancellation during an attempt, an invalid reply
   or a lost confirmation response leaves the outcome unknown. Never retry
   automatically. Even `attempted` is unpublished and proves no registration.
4. Call `result(view)` explicitly with the original reference and plan digest.
   Only `committed` confirms private registration. A missing or expired
   receipt, changed credential, failed authorization or lost lookup returns
   `unknown` through the client. The lookup cannot start or repeat work.
5. Dispose the mount on shutdown. Waiting references occupy a bounded slot
   until consumption, cancellation or expiry. A lost preview without a
   usable reference expires on the server.

## Offline SQLite registration

The [shared handler](../packages/renderer-core/src/offline-personal-fonts.ts)
keeps the inspection-only adapter. The [registration fixture](../tests/helpers/local-font-registration.ts)
uses fixed review evidence and a simulated isolated reader. Each service
opens its own SQLite and review connections. Both independently resolve
the document revision, ordered selection, face counts, reviews and plan.
Web passes an operation-specific digest to the review projection. Only
the API uses the original session hash to issue the [dispatch proof](font-preparation-session.md).
The render key uses the four ordinary grants throughout.

Confirmation listens to the incoming HTTP request and the route's request.
Web buffers and replays the body, so the route can receive a different
request. An intermediate request can be collected before it forwards an
abort. The confirmation registry links the incoming cancellation directly
to the operation checked at commit. A cancelled response alone cannot
establish rollback.

Preview and ordinary observations stay outside transactions. After single-use
admission the registration adapter can recheck the operation under the
issuer's write lock. After provisional promotion and dispatch deletion the
API checks the original identity, Web CSRF or key permissions, owned document,
all private selections, plan, expiry and cancellation again. This last check
uses the reviewed plan with ready additions. Failure rolls back promotion,
consumption and the receipt together. The spent claim remains spent.

The [commit reader](../packages/database/src/font-preparation-registration.ts)
uses a fresh SQLite snapshot and the existing receipt columns. Web and
render receipts have separate kinds and a reference hash specific to this
HTTP exchange. The reader checks the binding, operation and request hashes,
the exact credential and security versions. The fixture allows lookup for
120 seconds from its fixed start, including after the 60-second confirmation
window. Expiry hides the result. It does not collect rows or set a production
retention policy. This offline HTTP fixture has no production route. Browser additions use
[family transfers](font-fetch.md#browser-handoff).
