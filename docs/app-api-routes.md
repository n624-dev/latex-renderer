# App API route inventory

The user-scoped App API is mounted under `/app/api/v1`. Every mutation requires
an active browser session, an exact `Origin` match, and an `X-CSRF-Token` header
that matches the CSRF cookie and the token bound to that session.

The [Browser App OpenAPI](../openapi/app.openapi.yaml) describes the response
bodies, download media types, and browser authentication requirements.

Paths use Hono notation. A `:name` segment is a named parameter, and `*` matches
an artifact path suffix. Update this inventory when a registered operation changes.

Project storage usage requires ownership and a browser session. It returns the
same logical totals and owner-visible Source references as the render API's
Project storage endpoint.

```text
GET /app/api/v1/environment
POST /app/api/v1/environment/fonts/check
GET /app/api/v1/environment/fonts/search
POST /app/api/v1/environment/packages/check
GET /app/api/v1/environment/packages/search
GET /app/api/v1/jobs
DELETE /app/api/v1/jobs/:id
GET /app/api/v1/jobs/:id
POST /app/api/v1/jobs/:id/access-ticket
GET /app/api/v1/jobs/:id/archive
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
GET /app/api/v1/projects/:id/revisions/:revisionId/jobs
GET /app/api/v1/projects/:id/revisions/:revisionId/jobs/:jobId/bundle.zip
POST /app/api/v1/projects/:id/revisions/:revisionId/render
GET /app/api/v1/projects/:id/revisions/:revisionId/source.zip
POST /app/api/v1/render-tickets
POST /app/api/v1/source-tickets
GET /app/api/v1/sources/:id
GET /app/api/v1/sources/:id/archive
GET /app/api/v1/sources/:id/file
```

The revision bundle requires `pdfSha256`. Pass `manifestSha256` and/or
`reportSha256` from the downloads descriptor to require matching evidence
bytes. A link with `manifestSha256` alone also requires the quality report to
remain unavailable. A link with only `pdfSha256` includes any available report.
Changed, expired, or newly available evidence returns HTTP 409 with
`EXPORT_DESCRIPTOR_STALE`. Request the descriptor again to refresh the link.

Job detail includes `canRetry` and `retryOfJobId`. `canRetry` reflects the Job
state, Source availability and render permission at the time of the read.
`retryOfJobId` identifies the original owned Job and is `null` when there is no
visible original. `POST /app/api/v1/jobs/:id/retry` rechecks eligibility and
applies queue and storage limits before creating a new Job. Use the
`Idempotency-Key` from the original request to recover the same Job after an
interrupted response.

Job detail includes `sourceId` when the signed-in user owns the Source.
Source detail gives the download status and paths for eligible ready Sources.
An owned Source can be downloadable without a Job. A ready Source retained by
references has no fixed expiry in this response. Archive and file downloads
recheck ownership and availability when each transfer starts.
