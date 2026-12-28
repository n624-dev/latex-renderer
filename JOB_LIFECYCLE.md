# Job lifecycle

```text
reserved -> uploading -> queued -> validating -> running -> succeeded
    |           |          |          |           +-------> failed/timeout/canceled
    +-----------+----------+----------+-------------------> rejected/expired
terminal -> deleting -> deleted
```

All transitions use compare-and-swap updates inside SQLite transactions. Upload nonces move `unused -> claimed -> consumed`; interrupted claims may be released, while a consumed nonce cannot be replayed. A worker atomically leases one queued job and renews the 30-second lease every ten seconds. During recovery it verifies container cleanup before requeuing an interrupted job or a stale job with no container. A stale job with a remaining container normally fails after cleanup. Overall job timeout is independent of compile and preview subprocess limits.

A Job stays `queued` with `HOST_RESOURCE_WAIT` while the host does not meet the [start conditions](docs/runtime-resource-and-oauth-recovery.md#ホストの資源が不足した場合) for free memory, memory and I/O pressure, or storage. Waiting alone does not fail the Job, and it can be cancelled at any time.

Cancellation prevents queued work from entering `running` and stops an active named container. Cleanup enters `deleting`, checks leases, removes job files, then records `deleted`. A whole-Job retry creates a new Job linked to the original. An `expired` Job remains eligible while its original Source is ready. An SVG-only retry requeues the existing Job and uses its retained PDF.

The first transition from validation to running sets `startedAt` for the attempt. A worker recovering a published PDF keeps that time and resumes SVG. An explicit SVG retry or recovery before PDF publication clears it until the next start. Elapsed time from start to completion includes any recovery gap. Each claim keeps its existing execution deadline. Stage observations measure rendering separately. A recovered Job keeps its original queue timestamp in the manifest. Scheduling, resource warnings and stage queue waits use the time it rejoined the queue. A queued Job with a start time is waiting to resume its published PDF attempt.

Ready-Source renders, new draft previews, and both kinds of retry check free storage at registration. Legacy reservations check free storage when the upload arrives. Each new draft preview records a `render.draft_preview.queued` audit event with the project ID, draft version, and Job ID in the registration transaction. Reusing an existing preview creates no registration event.

New one-off render artifacts default to 168 hours and Project revision render
artifacts default to 720 hours. Each Job records its duration at registration.
The clock starts when the PDF is published, or at Job completion when there is
no PDF publication timestamp. Older Jobs without either timestamp fall back to
their last update. New downloads stop at expiry even when cleanup is pending.
Ordinary previews and compile logs have a 168-hour lifetime by default, capped
at the Job artifact lifetime. Scheduled cleanup removes expired previews and
logs from finished Jobs after their download leases end, including Jobs
selected as a Project's final version. The selected PDF and SVG outputs
remain available without expiry while selected. Draft preview cleanup
applies generation and storage thresholds per Project and admission policy
revision.

One-off Source retention defaults to 168 hours from Job admission. An upload
reserved for a Job starts that clock when the upload queues the Job. Sharing a
Source across new one-off Jobs retains it through the latest recorded deadline.
Artifact cleanup leaves that deadline intact. An unused Source still has its
separate orphan deadline, and saved Project Sources remain usable through their
valid references. Active workers can finish using an input past its reuse
deadline. Downloads, reads and SVG-only retries leave both deadlines intact.
After automatic retirement, the owner can retry a one-off Job by ID while its
Source and history remain available. The old outputs stay unavailable.
Removing an expired history entry also ends retry by Job ID. The Source
deadline stays unchanged. After history cleanup, submit the retained Source
ID and render settings directly.

The server limits each per-user duration. A Project may further shorten the
output duration. Each admission freezes the effective value, including retries.
To change an existing available Project result, preview `hours` or `inherit`
with its exact revision and Job IDs. The latter copies the current Project
duration. Review the publication-based deadline and estimated bytes before
repeating the request with `planHash`. An elapsed proposed deadline stops new
downloads immediately. Extending a PDF preserves the previous upper bounds on
log and preview lifetimes. A held or reviewed Job, active transfer or running
inspection blocks the change. Physical cleanup uses the usual lease checks.

The renderer reports timeout stages separately in Job `errorCode`: `LATEX_COMPILE_TIMEOUT`
for LaTeX, `PREVIEW_TIMEOUT` for PDF inspection/PNG generation, and `SVG_TIMEOUT`
for SVG capture/conversion. Each has terminal Job status `timeout`. The outer
worker deadline takes priority and reports `JOB_TIMEOUT`; other nonzero renderer
exits remain `LATEX_COMPILE_FAILED`. Structured diagnostics and dependencies use
the actual Job entrypoint rather than assuming `main.tex`.
