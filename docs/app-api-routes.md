# App API route inventory

The user-scoped App API is mounted under `/app/api/v1`. Every mutation requires
an active browser session, an exact `Origin` match, and an `X-CSRF-Token` header
that matches the CSRF cookie and the token bound to that session.

During an emergency stop, all App API routes return HTTP 503 with `error.code` set to `LOCKDOWN`. The web server shows the stop notice only when the access check explicitly reports a stop. A failed check or a missing header leaves the app shell available. Administrative sign-in and maintenance controls remain available.

The [Browser App OpenAPI](../openapi/app.openapi.yaml) describes request bodies,
path and query parameters, request headers, response bodies, download media
types, and browser authentication. This contract is maintained with the source
for the same-origin browser application.

For authenticated JSON reads, send the last `ETag` for the same URL in
`If-None-Match`. A matching response is `304` without a body. Authorization
still runs. Use `X-Background-Refresh: 1` for polling to preserve the session's
idle deadline. Draft, download, preview and artifact paths do not issue read tags.

Project and Job listings default to 50 items per page, accept up to 100, and
use the cursor returned by the preceding page of the same listing. Source
ticket sizes and streamed Draft file sizes are measured in bytes. The signed-in
account response (`GET /app/api/v1/me`) reports the deployment's Source limits.
The Draft file stream accepts `application/octet-stream` or
`text/plain; charset=utf-8` with the exact byte count in the `size` query
parameter. When sent, `Content-Length` must match that count.

Paths use Hono notation. A `:name` segment is a named parameter, and `*` matches
an artifact path suffix. Update this inventory when a registered operation changes.

Project storage usage requires ownership and a browser session. It returns the
same logical totals and owner-visible Source references as the render API's
Project storage endpoint. Use `Prefer: storage-diagnostics-v2` for the enforced quota.
Account storage, Jobs with `sort` and Project detail with `cleanup=true`
accept up to 50 rows per page. Without `sort`, Jobs returns history.
Use `sort=size` for largest first or `sort=newest` or `sort=oldest` for
creation time. Each order has its own cursor. These lists ignore history
filters and include only completed results with nonempty output.
Storage results expose `isFinal` and an optional `keptReason` (`latest`,
`all` or `individual`). Either a final selection or a separate hold blocks deletion.
Account totals include reservations and metadata. An archive shared across
projects counts once toward the account limit.

Use `GET /app/api/v1/projects/:id/output-retention` to check separate holds.
Preview a change with PATCH, then repeat it with the returned `plan.planHash`
as `planHash`. A Project with a final version or separate holds cannot be
deleted. Clearing the final version leaves separate holds in place.
Use `hours` or `inherit` to set or reset the duration for new Jobs. For a
single eligible Job, include `target` and review the new deadline and
immediate expiry in `plan.job` before applying.

Plan cleanup with 1 to 50 distinct owned revision IDs. Review the exact selection,
protection reasons and shared bytes, then apply with the returned `planHash`.
A changed or protected plan returns 409 without deleting any revisions.
Read status with that hash after a lost reply. The receipt lasts 24 hours.
Source cleanup remains subject to references, expiry and backup protection.

```text
GET /app/api/v1/environment
POST /app/api/v1/environment/fonts/check
GET /app/api/v1/environment/fonts/search
POST /app/api/v1/environment/packages/check
GET /app/api/v1/environment/packages/search
GET /app/api/v1/storage-usage
GET /app/api/v1/fonts
POST /app/api/v1/fonts
POST /app/api/v1/fonts/check
POST /app/api/v1/fonts/import
POST /app/api/v1/fonts/export
POST /app/api/v1/fonts/diagnose
GET /app/api/v1/fonts/families
POST /app/api/v1/fonts/transfers
GET /app/api/v1/fonts/transfers/:transferId
DELETE /app/api/v1/fonts/transfers/:transferId
POST /app/api/v1/fonts/transfers/:transferId/selection
POST /app/api/v1/fonts/transfers/:transferId/files
GET /app/api/v1/fonts/:id
DELETE /app/api/v1/fonts/:id
POST /app/api/v1/fonts/:id/share
POST /app/api/v1/fonts/:id/disable
GET /app/api/v1/jobs
DELETE /app/api/v1/jobs/:id
GET /app/api/v1/jobs/:id
POST /app/api/v1/jobs/:id/access-ticket
GET /app/api/v1/jobs/:id/manifest
POST /app/api/v1/pdf-inspections/compare
GET /app/api/v1/jobs/:id/archive
GET /app/api/v1/jobs/:id/diagnostics
GET /app/api/v1/jobs/:id/artifacts/*
POST /app/api/v1/jobs/:id/cancel
GET /app/api/v1/jobs/:id/previews/:name
POST /app/api/v1/jobs/:id/retry
POST /app/api/v1/jobs/:id/retry-svg
GET /app/api/v1/me
PATCH /app/api/v1/me/locale
GET /app/api/v1/projects
POST /app/api/v1/projects
DELETE /app/api/v1/projects/:id
GET /app/api/v1/projects/:id
PATCH /app/api/v1/projects/:id
GET /app/api/v1/projects/:id/storage-usage
POST /app/api/v1/projects/:id/revision-protection
POST /app/api/v1/projects/:id/revision-cleanup/plan
POST /app/api/v1/projects/:id/revision-cleanup/apply
GET /app/api/v1/projects/:id/revision-cleanup/status
GET /app/api/v1/projects/:id/document-state
PATCH /app/api/v1/projects/:id/document-state/conditions
GET /app/api/v1/projects/:id/draft
PATCH /app/api/v1/projects/:id/draft
POST /app/api/v1/projects/:id/draft
GET /app/api/v1/projects/:id/draft/file
PUT /app/api/v1/projects/:id/draft/file
PUT /app/api/v1/projects/:id/draft/file/content
GET /app/api/v1/projects/:id/draft/preview
POST /app/api/v1/projects/:id/draft/preview
POST /app/api/v1/projects/:id/draft/replace
POST /app/api/v1/projects/:id/draft/revisions
GET /app/api/v1/projects/:id/output-retention
PATCH /app/api/v1/projects/:id/output-retention
GET /app/api/v1/projects/:id/final-version
PATCH /app/api/v1/projects/:id/final-version
GET /app/api/v1/projects/:id/revisions/:revisionId/jobs
GET /app/api/v1/projects/:id/revisions/:revisionId/jobs/:jobId/bundle.zip
POST /app/api/v1/projects/:id/revisions/:revisionId/render
GET /app/api/v1/projects/:id/revisions/:revisionId/source.zip
POST /app/api/v1/render-tickets
POST /app/api/v1/source-tickets
GET /app/api/v1/sources/:id
GET /app/api/v1/sources/:id/archive
GET /app/api/v1/sources/:id/file
GET /app/api/v1/sources/downloads/:sourceId/:kind
```

The saved Source ZIP (`source.zip`) accepts GET only. A HEAD request returns
HTTP 405 with `Allow: GET`.

The revision bundle accepts GET and requires `pdfSha256`. A HEAD request
returns HTTP 405 with `Allow: GET`. Pass `manifestSha256` and/or
`reportSha256` from the downloads descriptor to require matching evidence
bytes. A link with `manifestSha256` alone also requires the quality report to
remain unavailable. A link with only `pdfSha256` includes any available report.
Changed, expired, or newly available evidence returns HTTP 409 with
`EXPORT_DESCRIPTOR_STALE`. Request the descriptor again to refresh the link.

Use `GET /app/api/v1/jobs?projectId=…` to page through owner history for a single
Project. Combine it with `status` to filter by Job state. The size sort ignores
both filters and returns up to 50 results across the account. Job history and detail
report `keptReason` for a separate hold and `isFinal: true` for a final version.
Either makes `retentionExpiresAt` null. Logs and previews still have deadlines.

The web comparison reads both manifests and submits the downloadable PDF
digests for the same Project. Missing observations remain unchecked. Omit
`offset` and `limit` to download all recorded manifest lists in one response.

Job detail includes `canRetry`, `hasOutputs` and `retryOfJobId`. `hasOutputs` tells
whether the archive route can return outputs of the Job. `canRetry` reflects the Job
state, Source availability and render permission at the time of the read.
`retryOfJobId` identifies the original owned Job and is `null` when there is no
visible original. `POST /app/api/v1/jobs/:id/retry` rechecks eligibility and
applies queue and storage limits before creating a new Job. Use the
`Idempotency-Key` from the original request within 24 hours to recover the
same Job after an interrupted response.

Render requests also have a 24-hour replay window. After it expires, check
the revision's job list before resubmitting, since the same key can enqueue
another Job. A new Source upload reservation can be replayed for 10 minutes.
A request that reused a ready Source can be replayed for 24 hours while the
Source remains available.

On the Job artifact route, `disposition=inline` applies to PDF files. Other
artifact types are sent as attachments. Nested paths such as
`svg/objects/math-000001.svg` accept literal slashes or slashes
percent-encoded once.

Job detail includes `sourceId` when the signed-in user owns the Source.
Source detail gives the download status and paths for eligible ready Sources.
An owned Source can be downloadable without a Job. A ready Source retained by
references has no fixed expiry in this response. Archive and file downloads
recheck ownership and availability when each transfer starts. The links on
Source detail reject browser navigation from other origins via Fetch Metadata.
Direct Remote MCP's protected fallback requires the Source owner's browser
sign-in and the SHA-256 from the delivery descriptor.
