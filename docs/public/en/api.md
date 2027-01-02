---
slug: api
category: API
title: Public API
description: Upload a ZIP over HTTP, monitor conversion, and retrieve the PDF.
navOrder: 70
updated: "2027-01-02"
since: "v1.0.0"
revision: "77f0cb682a65"
translatedFrom: "ce91cc588729"
---

## Workflow {#利用の流れ}

Get a rendering API key (`lrk_...`) and [prepare a supported ZIP](/en/docs/projects/#構成). For a complete example, see the [curl example](#curlの例).

1. **Reserve a source.** Calculate the ZIP’s size in bytes and SHA-256 locally, then call `POST /api/v1/source-tickets` to reserve the input bundle.
2. **Upload the ZIP.** Only if the response has `uploadRequired` set to `true`, send the ZIP with `PUT` to the returned URL using the short-lived `uploadTicket`. An identical valid ZIP belonging to the same user can be reused.
3. **Create a job.** Send the ready `sourceId` and the main document’s relative path (`entrypoint`) to `POST /api/v1/render-tickets`. For a one-off conversion, the [legacy flow](#ジョブ作成) combines steps 1–3.
4. **Monitor and download.** Use the returned short-lived `jobTicket` to poll `GET /api/v1/jobs/{jobId}`. Download the PDF and other artifacts when complete.

OpenAPI definitions cover [reservation and job creation (gateway.openapi.yaml)](/openapi/gateway.openapi.yaml) and [uploads and results (renderer.openapi.yaml)](/openapi/renderer.openapi.yaml).

## Authentication and scopes {#認証とスコープ}

Send all credentials in the HTTP header `Authorization: Bearer <TOKEN>`.

- **API key (`lrk_...`).** Use it for source reservation, job creation, saved projects, reissuing job tokens (`job-tickets`), and retrying SVG extraction.
  - `render:create` permits job creation, creating, renaming, or deleting projects, saving revisions, and setting revision protection.
  - `render:read:own` permits refreshing short-lived tokens for your jobs and viewing projects and history.
  - `render:project:read` — Read saved-revision files, diffs, and Source ZIPs, check project storage usage, and plan revision cleanup. Select it explicitly when issuing a key.
  - `render:project:state:read` — Read document conditions, the adopted revision, and PDF review records.
  - `render:project:state:write` — Change document conditions, adopt a revision, and record a PDF review.
  - `render:project:delete` — Apply saved-revision cleanup.
  - `render:draft:read` — Read the shared draft metadata and files.
  - `render:draft:write` — Open, edit, and save shared drafts.
  - `render:pdf:inspect` — Request and read PDF inspections for jobs owned by that key.
  - `render:fonts:prepare` — Local MCP will fetch and register only the key owner's private fonts. Without this permission the tool stays off the list. The tool also requires `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`. Existing keys never gain this permission through rotation, updates or reconnection. [Permission changes since v1.12.2 Stable](/en/docs/updates/#permission-changes)
- **Short-lived tokens (`uploadTicket` and `jobTicket`).** Use these to upload a ZIP, read job status, cancel a job, retrieve artifacts, or delete a job. To cancel or delete a Job with a renewed ticket, the key also needs `render:create`.

Select the scopes for reading or changing document state and applying revision cleanup explicitly when issuing a key.

> [!WARNING]
> Keep API keys, `uploadTicket`, and `jobTicket` out of logs, URL query strings, and source ZIPs.

In the admin interface, rotating an API key lets its replacement renew tickets, recover a creation response with the same `Idempotency-Key`, and retry SVG extraction for existing jobs. The old key and its tickets expire immediately. Queued jobs can continue if the replacement has rendering permission. This applies to rotations performed after upgrading.

Independently issued keys receive `404` for these operations, even when they belong to the same service account. Revoke a key if it is compromised. Users share sources and saved projects across their keys and can create a new job from a shared source. If a history entry has `detailAccess: "different_connection"`, use the connection that owns the job to open its details.

## API endpoints {#apiエンドポイント}

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/v1/job-tickets/list` | Job history (`render:read:own`) |
| `GET` / `HEAD` | `/api/v1/health` | Check whether the gateway responds. No authentication required. HEAD returns no body. |
| `GET` | `/api/v1/source-tickets` | Read current ZIP limits with a rendering API key |
| `POST` | `/api/v1/source-tickets` | Reserve a source or reuse an existing ZIP owned by the same user |
| `PUT` | `/api/v1/sources/{sourceId}/content` | Upload and validate a source ZIP |
| `GET` | `/api/v1/sources/downloads/list` | List one-off Sources, newest first (`cursor`, `pageSize`) |
| `GET` | `/api/v1/sources/downloads/{sourceId}` | Get the state, expiry, and file list of a one-off Source |
| `GET` | `/api/v1/sources/downloads/{sourceId}/archive` | Download the original one-off Source ZIP |
| `GET` | `/api/v1/sources/downloads/{sourceId}/file` | Download one file as its original bytes using `path` |
| `POST` | `/api/v1/render-tickets` | Create a job from a source, retry SVG extraction, or reserve a legacy single-job upload |
| `POST` | `/api/v1/job-tickets/{jobId}` | Reissue a `jobTicket` for an owned job |
| `GET` | `/api/v1/job-tickets/{jobId}/archive` | Get the outputs of a finished job as one ZIP (add its Source with `includeSource=true`) |
| `PUT` | `/api/v1/jobs/{jobId}/source` | Upload a ZIP directly in the legacy single-job flow |
| `GET` | `/api/v1/jobs/{jobId}` | Get job status and error details |
| `POST` | `/api/v1/jobs/{jobId}/cancel` | Cancel a queued or active job |
| `GET` | `/api/v1/jobs/{jobId}/artifacts/{path}` | Get PDFs, logs, structured errors, or SVGs |
| `GET` | `/api/v1/jobs/{jobId}/previews/{page}` | Get a `page-N.png` preview (`page-2.png?dpi=300`) |
| `DELETE` | `/api/v1/jobs/{jobId}` | Mark a finished job for deletion |
| `GET` / `POST` | `/api/v1/projects` | List or create saved projects |
| `GET` / `PATCH` / `DELETE` | `/api/v1/projects/{projectId}` | View details and revisions, rename a project, or delete it (hide its record) |
| `GET` | `/api/v1/projects/{projectId}/draft` | Get shared draft metadata and the file list |
| `GET` | `/api/v1/projects/{projectId}/draft/file` | Read text from the specified draft version |
| `POST` | `/api/v1/projects/{projectId}/draft/open` | Open a shared draft |
| `POST` | `/api/v1/projects/{projectId}/draft/changes` | Apply a batch of changes to the exact draft version |
| `POST` | `/api/v1/projects/{projectId}/draft/preview` | Render or reuse a PDF preview of the specified version |
| `POST` | `/api/v1/projects/{projectId}/draft/save` | Save a draft as an immutable revision |

### Environment, fonts and diagnostics {#api-environment}

Results marked `not_checked` are unverified. Package searches may also match distribution names and helper files.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/v1/environment` | Read the rendering environment and limits |
| `GET` | `/api/v1/environment/profiles` | Read authoring profiles and their verification status |
| `POST` | `/api/v1/environment/packages/check` | Check whether the specified packages are installed |
| `GET` | `/api/v1/environment/packages/search` | Search package names |
| `GET` | `/api/v1/fonts` | List fonts (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/check` | Check font dependencies (`render:fonts:read` + `render:project:read`) |
| `POST` | `/api/v1/fonts/preparation` | Local MCP `prepare_personal_fonts` (`render:fonts:prepare` + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/import` | Import a font pack (Administrators only, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/export` | Export a font pack (Administrators only, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/diagnose` | Check font storage (Administrators only, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts` | Upload a font (`render:fonts:write`) |
| `GET` | `/api/v1/fonts/{fontId}` | Show font details (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/{fontId}/share` | Share with everyone (administrators only) (`render:fonts:share`) |
| `POST` | `/api/v1/fonts/{fontId}/disable` | Disable a font (`render:fonts:write`) |
| `DELETE` | `/api/v1/fonts/{fontId}` | Delete a font (`render:fonts:write`) |
| `POST` | `/api/v1/environment/fonts/check` | Check whether the specified fonts are installed |
| `GET` | `/api/v1/environment/fonts/search` | Search font names |
| `POST` | `/api/v1/environment/requirements/check` | Compare document requirements with the Runtime |
| `POST` | `/api/v1/environment/requirements/probe` | Queue a small probe document or read its result |
| `POST` | `/api/v1/job-tickets/{jobId}/retry` | Queue a new Job using a finished Job’s retained Source and settings |
| `GET` | `/api/v1/job-tickets/{jobId}/diagnostics` | Read a range of the diagnostics |
| `GET` | `/api/v1/job-tickets/{jobId}/log` | Read the log by byte offset or line number |
| `GET` | `/api/v1/job-tickets/{jobId}/manifest` | Read the identifiers of the Job’s inputs, Runtime, and artifacts |
| `POST` | `/api/v1/pdf-inspections/compare` | Compare the inspection results of two PDFs |
| `GET` / `POST` | `/api/v1/job-tickets/{jobId}/pdf-inspection` | Read or request an inspection for the specified PDF |

Use `Prefer: render-production-v1` for execution details or `Prefer: render-production-v2` to include font information as well. Older servers can ignore an unsupported preference and return HTTP 200. If a v2 manifest lacks `production` or a v2 PDF comparison lacks `executionComparison`, repeat that request with v1.

`fontEvidence` / `fontDiff` — Compare PDF font names, embedding and subsets separately from the registered versions pinned to each Job. No new inspection starts. Missing or partial records are skipped.

- `GET /api/v1/job-tickets/{jobId}/manifest` — Read inputs, conditions and stage measurements. Use `limit` and pass `page.nextOffset` as `offset` for the next page. (`Prefer: render-production-v5`) With `render:pdf:inspect`, you can also read saved qpdf messages. The PDF may still open even if the structure check fails.
  - **PDF structure check**
    - `passed` — Passed
    - `failed` — Failed
    - `requires_review` — Needs review
    - `not_checked` — Could not check the PDF structure. Before version 8, a read error could appear as a failed check. Request a new report.
- `/api/v1/job-tickets/{jobId}/pdf-inspection` (GET `details=v2`, POST `"details":"v2"`) — The report shows up to six qpdf messages. A partial list is marked. `report.checks.structure.reasons`, `truncated`. `params.longEdgePx` (384, 512, 768 px) → `pixelWidth` × `pixelHeight`.
- `POST /api/v1/pdf-inspections/compare` — Request an inspection for each PDF first and wait for both reports. Compare both inspection reports by Job ID and PDF SHA-256. Check metadata, text and page images separately. A digest alone cannot guarantee reproduction. PDF and SVG may differ.

### Revisions and storage {#api-revisions}

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/v1/projects/{projectId}/revisions` | Save a ready source as an immutable revision |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/jobs` | Get the job history for a revision |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/files` | List saved revision files or read text by supplying `path` |
| `POST` | `/api/v1/projects/{projectId}/revision-diff` | Compare one file across two saved revisions of the same Project. Continue with `nextOffset` |
| `POST` | `/api/v1/projects/{projectId}/revisions/{revisionId}/render` | Render a revision again |
| `GET` | `/api/v1/projects/{projectId}/document-state` | Read conditions, adoption, and optional revision change history |
| `PATCH` | `/api/v1/projects/{projectId}/document-state/conditions` | Replace conditions at the expected version |
| `POST` | `/api/v1/projects/{projectId}/document-state/adoption` | Set or clear the adopted revision |
| `GET` | `/api/v1/projects/{projectId}/output-retention` | [Show Project output retention](/en/docs/projects/#project-output-retention) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/output-retention` | `cleanup` — Delete unprotected results (`plan.cleanup`). Preview first. Explain the effect and repeat with `planHash` only after confirmation. Release can expire outputs immediately. `release-all` removes all separate holds. The final version stays protected. (`render:project:state:write`) |
| `GET` | `/api/v1/projects/{projectId}/final-version` | [Project final version](/en/docs/projects/#project-final-version) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/final-version` | [Project final version](/en/docs/projects/#project-final-version) (`render:project:state:write`) |
| `GET` / `POST` | `/api/v1/projects/{projectId}/pdf-reviews` | List or record PDF reviews for the project |
| `GET` | `/api/v1/projects/{projectId}/storage-usage` | Read project storage, owner-visible Source references, and account quota |
| `POST` | `/api/v1/projects/{projectId}/revision-protection` | Set or clear explicit saved-revision protection |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/plan` | Plan cleanup of selected saved revisions |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/apply` | Apply cleanup using the current plan hash. Replay the same selection and hash within 24 hours to recover the original result. |
| `GET` | `/api/v1/projects/{projectId}/revision-cleanup/status` | Pass `planHash` as a query parameter to read which revisions were removed within 24 hours of cleanup. A missing or expired result returns `{"cleanup":null}`. |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/source.zip` | Download the exact saved Source ZIP |

> [!DETAILS] Saved project API and maintenance modes
>
> - **Shared draft preview.** With an API key that has `render:create` and `render:draft:write`, send `version`. Fetching the ticket for the returned `jobId` lets the same user read the preview’s status and artifacts. Tickets for shared previews have no cancel or delete permission.
> - Use `cursor` and `pageSize` for lists. To save a revision, send `sourceId`, `entrypoint`, `displayName` and `originalFilename` to `POST .../revisions`. This operation reuses a revision in the same project if it has no authoring profile and matches `sourceId`, `entrypoint`, `engine`, `outputs` and `fontIds`. Rendering a revision (`POST .../render`) requires an `Idempotency-Key` of 16–200 characters. Omitting `outputs` uses the revision’s initial settings.
> - **Maintenance restrictions**
>   - `reject-new-jobs` permits viewing, renaming, and deleting projects, saving revisions, and preparing sources. New jobs are rejected.
>   - `read-only` — Allows reads. Project changes and Source writes are blocked, including uploads reserved earlier.
>   - `lockdown` (`503 LOCKDOWN`) — New requests, views and downloads are blocked. Transfers stop. Running renders return to the queue until an administrator lifts the stop. Even a brief stop returns previews, PDF inspections and document probes to the queue.

`GET /api/v1/projects/{projectId}/draft?pageSize=20` — To list Draft files in pages, set `pageSize` (1–50). Pass `nextCursor` as `cursor` until `nextCursor` is `null`. On `DRAFT_VERSION_CONFLICT`, discard earlier pages and restart without `cursor`.

`GET /api/v1/job-tickets/list?status=failed&pageSize=20` — Filter account Jobs by status, including one-off renders. Draft previews are excluded. Next page — `status=failed&cursor=<nextCursor>`.

After automatic cleanup, Jobs stay in history until the record expires. When `status` and `detailAccess` are `expired`, details are unavailable.

**`POST /api/v1/projects`** The `Idempotency-Key` header is optional. Repeat the same name and key within 24 hours to recover the project ID. Changing `displayName` returns `409 IDEMPOTENCY_CONFLICT`. If the project was deleted, the server returns `410 IDEMPOTENT_RESOURCE_GONE`.

## Download a one-off Source {#単発sourceのダウンロード}

`GET /api/v1/sources/downloads/list?fileName=main.tex&project=Paper&date=2026-12-20` — Search by part of a file path, project name or ID, or UTC creation date. You can combine filters. Keep the same filters and follow `nextCursor` even on an empty page. `nextCursor` → `cursor`.

Instead of `date`, use both UTC timestamps. `createdFrom` is inclusive and `createdBefore` is exclusive.

`skippedFileNameCount` — Each page shows how many sources the file name search skipped because they had no file list.

`retentionReason=project` — Kept while a project uses it. `retentionReason=job` — Kept while a job uses it.

`retention.state=none`, `retention.reasons=["revision"]` — Kept while a project uses it. `retention.reasons=["job"]` — Kept while a job uses it.

Use a render API key with `render:read:own` and the Source ID from a Source reservation, Job status, or the `create_source` result (`source.id`) from a direct Remote MCP connection. An owned ready Source eligible for one-off download can be retrieved without a Job or after its Job fails, as long as the Source is still retained. Eligibility is recorded at creation. Sources created by Project edits or saves use the Project APIs.

`create_source` reuses a downloadable match first. If the only match is a legacy Source of unknown origin, it stores a new downloadable copy when quota permits. If the copy would exceed the owner's storage quota, the tool returns the legacy Source and sets the optional `source.downloadUnavailableReason` field to `"legacy_origin"`. The returned ID still works for rendering. Both one-off download routes return `404 SOURCE_NOT_FOUND` for that ID.

For a single file, URL-encode its full relative ZIP path as the `path` query value, including the original case and spelling. Both routes return attachments with a SHA-256 `Content-Digest`, a quoted hexadecimal SHA-256 `ETag`, and `X-Source-Download-Size` in bytes. The ZIP response is suitable for re-upload.

`404` covers unknown or inaccessible Sources and missing files. `409 SOURCE_NOT_READY` means the upload has yet to complete. `410` distinguishes `SOURCE_EXPIRED`, `SOURCE_DELETED`, and `SOURCE_ARCHIVE_UNAVAILABLE` (storage missing or failed integrity verification). `429 SOURCE_DOWNLOAD_LIMIT` means the owner or service has reached its active download limit. Retry once a transfer finishes.

`GET /api/v1/job-tickets/{jobId}/archive?includeSource=true` returns the outputs of a finished job and its original Source (`source.zip`) in one ZIP. It needs the render API key that owns the job, with `render:read:own`. No `jobTicket` is required. Without `includeSource`, the ZIP contains the outputs only. It covers outputs that are still retained, and previews and logs can expire before the PDF. Every file is checked before the transfer starts, and the whole request fails if any of them is unavailable. A running job returns `409 JOB_NOT_FINISHED`, and unavailable outputs return `410 ARTIFACT_NOT_AVAILABLE`. If the connection closes early, the ZIP is incomplete. Discard it and try again.

`manifest.json` lists the Job, engine, times, production details, file sizes, SHA-256 hashes and reasons for missing files. `source.zip` stays unchanged.

For saved projects, the ZIP contains `source.zip` from the exact revision used by the job. Downloading that revision also requires `render:project:read`. For drafts, `omitted` records `unsaved_draft` and recovery steps. If that version is still current, save it as a revision and download it.

## Create a job {#ジョブ作成}

### Prepare a reusable source, then create a job (recommended) {#方法-1-source-を準備してからジョブを作る-推奨-再利用対応}

1. Reserve a source.

```http
POST /api/v1/source-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters"}
```

**Repeating `POST` for the same operation with the same unexpired `Idempotency-Key`**

Different size or SHA-256 → `409 IDEMPOTENCY_CONFLICT`. For an identical request, the response depends on the Source state.

- Active reservation with a usable nonce → `200` (`uploadRequired: true`, `uploadTicket`)
- Upload in progress → `409 IDEMPOTENCY_IN_PROGRESS`
- `ready` — Stored ZIP present at the recorded size → `200` (`uploadRequired: false`)
- `ready` — Stored ZIP missing or its size differs from the record → `409 SOURCE_NOT_READY`. Reserve again with a new key.

2. Upload the ZIP only when `uploadRequired: true`. The size and SHA-256 must exactly match the reservation. A successful `PUT` returns HTTP `204`.

```http
PUT /api/v1/sources/{sourceId}/content
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

3. Create a job from the ready `sourceId`. The default `entrypoint` is `main.tex` and the default `outputs` is `["pdf"]`. Requesting `["svg"]` alone is invalid. If free storage falls below the configured minimum, a new job request returns `503 STORAGE_PRESSURE`. This also applies to saved revision renders, new draft previews, and SVG-only retries. Legacy size-and-hash reservations check free storage at upload. If an administrator turned on the automatic limit, new job requests return `503 RESOURCE_SHORTAGE` during a long resource shortage. Accepted jobs and repeated requests with the same `Idempotency-Key` are not affected.

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"sourceId":"source_...","entrypoint":"chapters/report.tex","outputs":["pdf","svg"]}
```

The response omits `uploadTicket` and `uploadUrl` because the ZIP is already available.

```json
{
  "jobId": "job_...",
  "jobTicket": "<JOB_TICKET>",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

### Legacy single-job flow (reserve, then upload) {#方法-2-1-ジョブ用の従来フロー-予約とアップロードを直結}

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters","outputs":["pdf","svg"]}
```

Send the ZIP with `PUT` to the returned `uploadUrl` (`/api/v1/jobs/{jobId}/source`) using the `uploadTicket`. Success returns HTTP `204`.

```json
{
  "jobId": "job_...",
  "uploadTicket": "<UPLOAD_TICKET>",
  "jobTicket": "<JOB_TICKET>",
  "uploadUrl": "https://latex-render.n624.jp/api/v1/jobs/job_.../source",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

> [!DETAILS] Source retention and Idempotency-Key behavior
>
> - **Source retention.** The effective deadline is the later of the original expiry (1 hour by default, configurable from 5 minutes to 24 hours via `source_orphan_retention_minutes`) and any render-retention deadline. Each one-off Job records a Source retention period at admission (7 days by default). A later one-off Job can extend the deadline for a shared Source. Saved Project revisions, Draft inputs, and legacy Jobs without a Source retention policy can keep a Source reusable beyond that deadline. Active Jobs also block cleanup. A finished one-off Job with its own Source retention policy can outlive its input.
> - **`expiresAt`.** Source tickets report the 10-minute upload reservation deadline when `uploadRequired` is true and the effective Source deadline when the Source is ready. Download metadata for the [Web Source page](/en/docs/web/#source-downloads) uses the same effective deadline and returns `null` when references keep the Source reusable or it is unavailable for download. An MCP `sourceRef` lasts at most 15 minutes and does not extend Source retention.
> - One-off download eligibility depends on how the Source was created. Older Sources whose one-off origin could be established also qualify. A legacy Source of unknown origin may still work for rendering. Project revision inputs use the Project download routes.
> - **`Idempotency-Key`.** When an identical ZIP is reused, its key is recorded for 24 hours from acceptance. Retransmission does not extend this window. Within the window, using the key for different content returns `409`. An expired original source returns `410`, a deleted one `404`, and an upload in progress `409`. After 24 hours the key can be reused without waiting for scheduled cleanup. Reusing it does not revive the original source.

### Early PDF availability and SVG retries {#pdfの先行公開とsvgの再試行}

For web and CLI instructions, see [Get PDF, PNG, and SVG output](/en/docs/outputs/).

- **Early PDF access and `stages`.** For PDF and SVG jobs, the verified PDF and previews are available before SVG extraction finishes. Overall `status` covers all requested outputs. `stages.pdf` (including `sha256`) and `stages.svg` (including `attempt`) report each stage’s status, completion time, and errors. Stage data is not inferred for older jobs.
- **Retry SVG only.** Using API key authentication, send `{"retrySvgJobId":"job_..."}` and an `Idempotency-Key` to `POST /api/v1/render-tickets`. This endpoint does not accept a `jobTicket` as authentication. It returns the original `jobTicket` and repeats only SVG extraction, preserving the PDF and retention deadline. Up to 8 attempts, including the first, are permitted when the original source, PDF, and runtime match. SVG diagnostics are in `svg/compile.log`, `svg/errors.json`, and `svg/dependencies.json`.

> [!DETAILS] Coordinates and schema for svg/manifest.json (schemaVersion 2)
>
> Extracted SVGs are saved as `svg/objects/math-NNNNNN.svg` or `tikz-NNNNNN.svg` with `Content-Type: image/svg+xml` and `Content-Disposition: attachment`. An object count mismatch or active content, such as external references, scripts, or event attributes, fails the entire job. `svg/manifest.json` maps the SVGs. New output always uses `schemaVersion: 2`, and version `1` remains readable. If nothing is extracted, `objects` is an empty array.
>
> - **Coordinates (`coordinateSystem`).** `id` and `page` start at 1. Units are PDF points (1/72 inch). The origin is the top-left corner of the page, with x increasing to the right and y downward.
> - **Known position (`placementStatus: "known"`)**
>   ```json
>   {
>     "id": 1,
>     "kind": "math",
>     "artifact": "svg/objects/math-000001.svg",
>     "sourceFile": "chapters/formula.tex",
>     "sourceLine": 18,
>     "placementStatus": "known",
>     "page": 2,
>     "x": 123.4,
>     "y": 85.2,
>     "width": 210.6,
>     "height": 32.8
>   }
>   ```
> - **Unknown position (`placementStatus: "unknown"`).** If SyncTeX cannot establish separate positions, for example for multiple expressions on one line, the manifest omits `page`, `x`, and `y`. In this case `width` and `height` are the extracted SVG’s dimensions. Always check `schemaVersion` and `placementStatus` before overlaying it on the PDF.
>   ```json
>   {"id":2,"kind":"math","artifact":"svg/objects/math-000002.svg","sourceFile":"main.tex","sourceLine":20,"placementStatus":"unknown","width":10,"height":5}
>   ```

## Upload a ZIP {#zipアップロード}

This endpoint uploads a ZIP to a job reserved using the legacy single-job flow. For a separate source, use `PUT /api/v1/sources/{sourceId}/content`.

```http
PUT /api/v1/jobs/{jobId}/source
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

## Job status {#ジョブ状態}

| Status | Meaning | Client action |
| --- | --- | --- |
| `reserved` / `uploading` | Reserved or uploading | Upload the ZIP before the deadline |
| `queued` / `validating` / `running` | Waiting, validating, or compiling | Wait between status checks |
| `succeeded` | Successful | Retrieve the PDF and required artifacts |
| `failed` / `timeout` / `rejected` | Failed, timed out, or rejected | Check the error details |
| `canceled` | Canceled | Create a new job if needed |
| `deleting` / `deleted` / `expired` | Being deleted, deleted, or expired | Create a new job if needed |

### Retention and active downloads {#render-retention}

`retention.deadline`, `retention.reasons` — Storage deadline and reasons for a Source or result. Link expiry is separate. `none` = No deadline, `unknown` = Unknown.

After automatic cleanup of one-off outputs, retry is possible while the Source and Job history remain available.

For new Jobs, artifacts expire by default after 7 days for one-off renders and 30 days for Project revision renders. Retention starts at PDF publication, falling back to completion or the last update for older Jobs. After expiry, no new download can start even if files await cleanup. This applies to the web app, API, renderer, and Remote MCP. Downloads, ZIP retrievals, and MCP reads started before expiry automatically renew a deletion-prevention reservation only during transfer and release it on completion or disconnect. After abnormal termination the reservation expires 5 minutes after its last renewal. Failure to renew aborts the transfer. Expired artifacts cannot be revived.

Each new Job records its retention settings at admission. Changes to render retention settings apply to new Jobs. A [Project final version](/en/docs/projects/#project-final-version) keeps its selected PDF and any published SVG outputs without expiry. See the [Admin retention controls](/en/docs/server-setup/#render-retention-controls). Separate holds survive a change of final version. Clear both protections before deleting a Job or Project or retrying SVG.

## Common errors {#共通エラー}

The HTTP APIs return `X-Request-Id` on success and failure. Standard JSON errors include the same value in `error.requestId`. Include this ID when reporting a failure. The APIs accept an upstream ID of 1–128 ASCII letters, digits, underscores, hyphens or equals signs and generate a UUID if it is missing, invalid or matches a recognized credential format. Never put credentials or document content in this header because it is logged. The public MCP gateway always assigns a fresh UUID and passes it to the Renderer on authenticated HTTPS calls. For MCP and OAuth responses, use the response header.

```json
{ "error": { "code": "ERROR_CODE", "message": "Description", "requestId": "5d719926-0d5e-41f0-8454-79204c64ce34" } }
```

| HTTP status | Meaning | When to retry |
| --- | --- | --- |
| `400` | Invalid input, headers, or ZIP contents | Correct the input first |
| `401` / `403` | Invalid or expired token, or insufficient scope | Check credentials and permissions |
| `404` / `410` | Job or artifact unavailable (including jobs owned by another key), or source data expired | Create a new job if needed |
| `408` | `UPLOAD_TIMEOUT` | Retry the upload |
| `409` | Incompatible job state or `Idempotency-Key` conflict | Inspect current state first |
| `429` / `503` | Rate limit, insufficient capacity, full queue, or maintenance | Wait before retrying |

## curl example {#curlの例}

This complete Linux Bash example reserves a job, uploads `source.zip`, polls every 2 seconds up to 60 times, and saves the PDF. Run it from the directory containing the ZIP. It requires `curl`, `jq`, `sha256sum`, and `uuidgen`. Change `base` for a self-hosted server.

> [!DETAILS] Upload a ZIP and download a PDF
>
> ```bash
> (
>   set -euo pipefail
>   base=https://latex-render.n624.jp
>   zip=source.zip
>   read -rs -p 'Rendering API key: ' api_key
>   printf '\n'
>   size=$(wc -c < "$zip")
>   digest=$(sha256sum "$zip")
>   idempotency_key=$(uuidgen)
>   request=$(jq -n --argjson size "$size" --arg sha "${digest%% *}" \
>     '{size: $size, sha256: $sha}')
>
>   reservation=$(curl -fsS "$base/api/v1/render-tickets" \
>     --header @- \
>     -H "Idempotency-Key: $idempotency_key" \
>     -H 'Content-Type: application/json' --data "$request" <<< "Authorization: Bearer $api_key")
>   job_id=$(jq -er '.jobId' <<< "$reservation")
>   token=$(jq -er '.jobTicket' <<< "$reservation")
>   upload_token=$(jq -er '.uploadTicket' <<< "$reservation")
>   printf 'Job ID: %s\n' "$job_id"
>
>   curl -fsS --upload-file "$zip" "$base/api/v1/jobs/$job_id/source" \
>     --header @- \
>     -H 'Content-Type: application/zip' <<< "Authorization: Bearer $upload_token"
>
>   for attempt in {1..60}; do
>     status=$(curl -fsS "$base/api/v1/jobs/$job_id" \
>       --header @- <<< "Authorization: Bearer $token" | jq -er '.status')
>     case "$status" in
>       succeeded)
>         curl -fsS "$base/api/v1/jobs/$job_id/artifacts/result.pdf" \
>           --header @- --output result.pdf <<< "Authorization: Bearer $token"
>         printf 'Saved result.pdf\n'
>         exit 0
>         ;;
>       reserved|uploading|queued|validating|running) sleep 2 ;;
>       *) printf 'Job %s: %s\n' "$job_id" "$status" >&2; exit 1 ;;
>     esac
>   done
>   printf 'Job %s is still pending; check the same job later.\n' "$job_id" >&2
>   exit 1
> )
> ```

If the job is still pending after 60 checks, use the displayed `jobId` to check the same job later. If `jobTicket` expires, call `POST /api/v1/job-tickets/{jobId}` with the API key that created it to obtain a fresh ticket. The following examples cover job reservation and ZIP upload.

## PowerShell {#powershell}

> [!DETAILS] PowerShell example
>
> ```powershell
> $zip = Resolve-Path .\source.zip
> $bytes = [IO.File]::ReadAllBytes($zip)
> $sha = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant()
> $headers = @{
>   Authorization = "Bearer $env:LATEX_RENDER_API_KEY"
>   "Idempotency-Key" = [guid]::NewGuid().ToString()
> }
> $ticket = Invoke-RestMethod -Method Post `
>   -Uri https://latex-render.n624.jp/api/v1/render-tickets `
>   -Headers $headers -ContentType application/json `
>   -Body (@{size=$bytes.Length;sha256=$sha} | ConvertTo-Json)
> Invoke-WebRequest -Method Put -Uri $ticket.uploadUrl `
>   -Headers @{Authorization="Bearer $($ticket.uploadTicket)"} `
>   -ContentType application/zip -InFile $zip
> ```

## JavaScript / TypeScript {#javascript-typescript}

> [!DETAILS] JavaScript / TypeScript example
>
> ```typescript
> import { readFile } from "node:fs/promises";
> import { createHash, randomUUID } from "node:crypto";
>
> const zip = await readFile("source.zip");
> const sha256 = createHash("sha256").update(zip).digest("hex");
> const response = await fetch(
>   "https://latex-render.n624.jp/api/v1/render-tickets",
>   {
>     method: "POST",
>     headers: {
>       Authorization: "Bearer " + process.env.LATEX_RENDER_API_KEY,
>       "Content-Type": "application/json",
>       "Idempotency-Key": randomUUID(),
>     },
>     body: JSON.stringify({ size: zip.length, sha256 }),
>   },
> );
> if (!response.ok) throw new Error(`Reservation failed: ${response.status}`);
> const ticket = await response.json();
> const upload = await fetch(ticket.uploadUrl, {
>   method: "PUT",
>   headers: {
>     Authorization: "Bearer " + ticket.uploadTicket,
>     "Content-Type": "application/zip",
>   },
>   body: zip,
> });
> if (!upload.ok) throw new Error(`Upload failed: ${upload.status}`);
> ```

## Python {#python}

> [!DETAILS] Python example
>
> ```python
> import hashlib
> import os
> import pathlib
> import uuid
>
> import requests
>
> data = pathlib.Path("source.zip").read_bytes()
> headers = {
>     "Authorization": "Bearer " + os.environ["LATEX_RENDER_API_KEY"],
>     "Idempotency-Key": str(uuid.uuid4()),
> }
> response = requests.post(
>     "https://latex-render.n624.jp/api/v1/render-tickets",
>     headers=headers,
>     json={"size": len(data), "sha256": hashlib.sha256(data).hexdigest()},
> )
> response.raise_for_status()
> ticket = response.json()
> requests.put(
>     ticket["uploadUrl"],
>     headers={
>         "Authorization": "Bearer " + ticket["uploadTicket"],
>         "Content-Type": "application/zip",
>     },
>     data=data,
> ).raise_for_status()
> ```

## Additional fonts {#追加フォント}

Uploads are private. Only administrators can share their own fonts. Share only if redistribution is allowed, because other users can read the original through TeX.

`GET /api/v1/fonts?pageSize=20` → `nextCursor` → `GET /api/v1/fonts?cursor=…`

Send a TTF, OTF, TTC or OTC file of up to 32 MiB to `POST /api/v1/fonts` as `application/octet-stream`. Limit `licenseText` to 64 KiB. The server records the original `.otc` name and saves the file as `.ttc`. A name conflict stops the entire import. The server compares final filenames without regard to case for all formats.

Use an ASCII filename of up to 128 bytes including the extension.
Send a single UTF-8 JSON line, LF, then the font bytes. Use the full body length for Content-Length.

```json
{"filename":"Example.ttf","version":"1.0","licenseName":"OFL","licenseText":"…"}
```

Use `fontIds` on Source renders and revision saves. Edits and Draft previews inherit the saved selection. MCP cannot upload fonts. Additional fonts require LuaLaTeX or XeLaTeX. Select at most 16 fonts (64 MiB). `"fontIds": ["font_…"]`

When retrying a Draft save, `fontIds` can be in any order. Omit the field to inherit fonts or send `[]` to clear them.

One family can use separate Regular and Bold files. Use unique filenames and style names. Weight, slant or width must differ. Choose a variable font alone within its family.

To check fonts, send `{"sourceId":"source_…","entrypoint":"main.tex","engine":"xelatex"}` or `{"projectId":"project_…","revisionId":"revision_…"}` to `POST /api/v1/fonts/check`. The response includes `items`, `candidates`, `unavailable`, `truncated`.

Add `"diagnosis":{"characters":"A字"}` for local findings in `diagnosis.items` in the same order. The sample can contain up to 32 UTF-16 code units. `not_checked` means unverified. No fonts are fetched or selected.

Send `GET /api/v1/job-tickets/{jobId}/diagnostics` with `Prefer: diagnostics-fonts` to get `diagnostics.missingFonts`.

Administrators can export `{"fontIds":["font_…"]}` with `/fonts/export` and send the resulting `application/octet-stream` file to `/fonts/import` (≤ 16 fonts, 32 MiB). To clean up expired uploads, send `{}` to `/fonts/diagnose` and use the returned `plan` in `{"repair":"…"}`.

Saving also checks inherited fonts against the selected engine. Each process can export two packs at a time. `503 FONT_EXPORT_BUSY` means you should wait the number of seconds in `Retry-After` before retrying.

Check the licence for server use, embedding and sharing. Upload one file at a time without an archive.

Use LuaLaTeX for variable fonts. Colour fonts are unsupported. `GET /api/v1/fonts/{fontId}` → `engines`, `faces[].axes`, `faces[].colorTables`.

In `faces[]`, `version` is the embedded version or an empty string if unknown. `licenseName` and `licenseText` appear only when readable. You can register a font with nonzero `fsType`. If embedding is denied during conversion, diagnostics may report `font-embedding-restricted`.
