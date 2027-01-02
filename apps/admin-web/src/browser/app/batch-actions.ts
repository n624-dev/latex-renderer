import { openDialog } from "../dialogs.js";
import { required, requireElement } from "../admin/view.js";
import { zipStoredFiles } from "../render/zip-writer.js";
import { UploadDiagnostic } from "../upload-messages.js";
import {
  finishedPdf,
  type BrowserJobArtifact,
  type BrowserJobStatus,
} from "../render/job-status.js";

import { escape } from "../html.js";
import type { AdminRenderText } from "../admin-render/workflow.js";

// Never silently resubmit the finished siblings of a selected, unresolved
// retry. Explicit deselection leaves the retry and its reserved slot intact.
export function conversionSelection<T extends { selected: boolean }>(
  tasks: readonly T[],
  retained: (task: T) => boolean,
) {
  const selected = tasks.filter((task) => task.selected);
  return selected.some(retained) ? [] : selected;
}

export function batchActions(message: AdminRenderText, prefix = "") {
  const label = (key: Parameters<AdminRenderText>[0]) => escape(message(key));
  return `<div class="sec-head"><div id="${prefix}render-batch-summary" class="counts" role="status"></div><div class="actions">
<button data-mutation id="${prefix}retry-failed-render" class="primary" type="button" disabled>${label("retryFailedJobsOnly")}</button><button id="${prefix}download-successful-render" type="button" disabled>${label("saveAllPdfs")}</button><span id="${prefix}pdf-save-scope" class="pdf-save-scope muted small" hidden>${label("pdfSaveScope")}</span><button data-mutation id="${prefix}cancel-all-render" class="danger" type="button">${label("cancelAll")}</button></div></div>
`;
}

export function updatePdfSaveScope(
  button: HTMLButtonElement,
  tasks: readonly PdfTask[],
) {
  const scope = requireElement<HTMLElement>(
    required(button.parentElement, "batch actions"),
    ".pdf-save-scope",
  );
  // A failed SVG stage can still leave a usable PDF in the archive.
  const hidden =
    button.hidden ||
    tasks.every(({ job }) => job?.status === "succeeded" && finishedPdf(job));
  if (scope.hidden === hidden) return;
  scope.hidden = hidden;
  if (scope.hidden) button.removeAttribute("aria-describedby");
  else button.setAttribute("aria-describedby", scope.id);
}

export function keyOptions(message: AdminRenderText) {
  const label = (key: Parameters<AdminRenderText>[0]) => escape(message(key));
  return `<div id="no-key" class="notice warn" data-icon="warning" hidden><div><strong>${label("noSourceOwnerKeys")}</strong><p>${label("dailyNoKey")}</p><a class="btn" href="/admin/api-keys/" rel="noopener" target="_blank">${label("dailyIssueTab")}</a></div></div>
<label for="render-target"><strong>${label("dailyApiKey")}</strong><select id="render-target" name="render-target" aria-describedby="result-owner" disabled><option value="">${label("dailySelf")}</option></select></label>
<p id="result-owner" role="status"></p>
<details id="reference-options"><summary>${label("createReferenceForRemoteMcp")}</summary><p>${label("aShortLivedReferenceForPassing")}</p><button id="create-source-ref" type="button" disabled>${label("issue")}</button><output id="source-ref-output" class="stack" aria-live="polite"></output></details>`;
}
export function keyResults(message: AdminRenderText) {
  const label = (key: Parameters<AdminRenderText>[0]) => escape(message(key));
  return `<p id="render-status" role="status"></p><section id="render-batch" hidden aria-labelledby="render-batch-title"><h2 id="render-batch-title">${label("message3Progress")}</h2>
<p class="notice warn" data-icon="warning" id="batch-warning">${label("dailyKeepOpen")}</p>
${batchActions(message)}<table role="table" class="list stack jobs"><thead role="rowgroup"><tr role="row"><th role="columnheader">${label("document")}</th><th role="columnheader">${label("status")}</th><th role="columnheader" id="batch-engine">${label("dailyEngine")}</th><th role="columnheader" id="batch-id">${label("jobId2")}</th><th role="columnheader">${label("actions")}</th></tr></thead><tbody role="rowgroup" id="render-items"></tbody></table>
<button class="quiet" data-batch-reset type="button">${label("dailyReselect")}</button></section>`;
}

export function confirmStop(
  main: HTMLElement,
  cancelAll: HTMLButtonElement,
  message: AdminRenderText,
  count: number,
  confirm: () => void,
) {
  if (!count || main.querySelector("#cancel-batch")) return;
  const dialog = document.createElement("dialog");
  dialog.id = "cancel-batch";
  dialog.dataset.remaining = String(count);
  dialog.setAttribute("aria-labelledby", "stop-title");
  dialog.innerHTML = `<h2 id="stop-title">${escape(message("dailyStop", { count }))}</h2><p role="status"></p><div class="dialog-actions"><button autofocus>${escape(message("cancel"))}</button><button class="danger solid">${escape(message("cancelAll"))}</button></div>`;
  main.append(dialog);
  requireElement<HTMLButtonElement>(dialog, "button").onclick = () =>
    dialog.close();
  requireElement<HTMLButtonElement>(dialog, ".danger").onclick = () => {
    dialog.close();
    confirm();
  };
  dialog.onclose = () => dialog.remove();
  openDialog(dialog, { trigger: cancelAll });
}
export const maxBulkDownloadBytes = 512 * 1024 * 1024;
type PdfTask = { label: string; job?: BrowserJobStatus };
function pdfArchive<T extends PdfTask>(tasks: T[]) {
  const finished = tasks.flatMap((task, index) => {
    const artifact = finishedPdf(task.job);
    if (!artifact) return [];
    const name = `${String(index + 1).padStart(2, "0")}-${task.label.replace(/[^A-Za-z0-9._-]+/g, "_")}.pdf`;
    return [{ task, name, artifact }];
  });
  // Stored ZIPs contain two copies of each ASCII filename, local and
  // central headers, and a 22-byte end record.
  const size = finished.reduce(
    (total, { artifact, name }) => total + artifact.size + 76 + 2 * name.length,
    22,
  );
  return { finished, size };
}

export function canSaveAllPdfs(tasks: PdfTask[]) {
  if (
    tasks.length < 2 ||
    !tasks.every((task) => task.job?.status === "succeeded")
  )
    return false;
  const { finished, size } = pdfArchive(tasks);
  return finished.length === tasks.length && size <= maxBulkDownloadBytes;
}

export async function downloadPdfs<T extends PdfTask>(
  tasks: T[],
  read: (task: T, artifact: BrowserJobArtifact) => Promise<Blob>,
) {
  const files: { name: string; bytes: Uint8Array }[] = [];
  const { finished, size } = pdfArchive(tasks);
  if (!finished.length) return;
  if (size > maxBulkDownloadBytes)
    throw UploadDiagnostic.create("totalSize", {
      limit: maxBulkDownloadBytes,
    });
  for (const { task, name, artifact } of finished) {
    const blob = await read(task, artifact);
    files.push({
      name,
      bytes: new Uint8Array(await blob.arrayBuffer()),
    });
  }
  const archive = zipStoredFiles(files, files.length),
    url = URL.createObjectURL(new Blob([archive], { type: "application/zip" })),
    anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "latex-renderer-pdfs.zip";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  globalThis.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
