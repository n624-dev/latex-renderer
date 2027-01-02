import { required } from "../admin/view.js";
import type {
  FontEvidence,
  ProjectFinalVersion,
} from "@latex-renderer/contracts";
import { openDialog } from "../dialogs.js";
import { dateHtml, formatDate } from "../format.js";
import { type Fetcher, json, parseRender, retryWholeJob } from "./api.js";
import { appLanguage, appMessage } from "./messages.js";
import { escape, messageHtml as m } from "./html.js";
import { showError } from "./errors.js";
import type { Job } from "./job-access.js";

export interface Conversion {
  id: string;
  status: string;
  documentName?: string;
  entrypoint: string;
  createdAt: string;
  updatedAt: string;
  projectId?: string | null;
  revisionId?: string | null;
  projectName?: string | null;
  engine?: string;
  runtimeDigest?: string | null;
  previousRuntimeDigest?: string;
  fontIds?: string[];
  fontEvidence?: Pick<FontEvidence, "pinned">;
  sourceId?: string | null;
  retryOfJobId?: string | null;
  canRetry?: boolean;
  hasOutputs?: boolean;
  stages?: Job["stages"];
  expiredAt?: string | null;
  previewRetention?: import("@latex-renderer/contracts").Retention;
  logRetention?: import("@latex-renderer/contracts").Retention;
  previewExpiresAt?: string | null;
  logExpiresAt?: string | null;
  retention?: import("@latex-renderer/contracts").Retention;
  retentionExpiresAt?: string | null;
  isFinal?: boolean;
  keptReason?: "latest" | "all" | "individual";
}
export function editorUrl(row: Conversion, file?: string, line?: number) {
  if (!row.projectId || !row.revisionId) return "";
  const query = new URLSearchParams({ revision: row.revisionId });
  if (file && line && Number.isSafeInteger(line) && line > 0) {
    query.set("file", file);
    query.set("line", String(line));
  }
  return `/app/projects/${encodeURIComponent(row.projectId)}/edit/?${query}`;
}
export function active(status: string) {
  return ["reserved", "uploading", "queued", "validating", "running"].includes(
    status,
  );
}
export function hasPdf(row: Conversion) {
  return (
    row.status !== "expired" &&
    (row.status === "succeeded" || row.stages?.pdf.status === "succeeded")
  );
}

function confirmAction(
  trigger: HTMLElement,
  title: string,
  description: string,
  action: string,
  job: string,
  stamp = "",
) {
  const dialog = document.createElement("dialog");
  dialog.dataset.job = job;
  dialog.className = "conversion-confirm";
  if (stamp) dialog.dataset.dated = "";
  const heading = "confirm-" + crypto.randomUUID();
  dialog.setAttribute("aria-labelledby", heading);
  dialog.innerHTML = `<form method="dialog"><h2 id="${heading}">${escape(title)}</h2><p>${dateHtml(stamp, () => description).replaceAll("\n", "<br>")}</p><p role="alert"></p><div class="foot"><button class="btn" value="cancel" autofocus>${m("dialogCancel")}</button><button class="btn danger solid" value="ok">${escape(action)}</button></div></form>`;
  required(document.querySelector("main"), "main").append(dialog);
  openDialog(dialog, { trigger });
  return new Promise<boolean>((resolve) => {
    dialog.onclose = () => {
      dialog.remove();
      resolve(
        dialog.returnValue === "ok" &&
          !dialog.querySelector<HTMLButtonElement>(".solid")?.disabled,
      );
    };
  });
}
export function invalidateConfirmation(id: string) {
  const dialog = document.querySelector<HTMLDialogElement>(
    `dialog[open][data-job="${CSS.escape(id)}"]`,
  );
  if (!dialog) return;
  required(
    dialog.querySelector<HTMLButtonElement>(".solid"),
    ".solid",
  ).disabled = true;
  required(
    dialog.querySelector('[role="alert"]'),
    '[role="alert"]',
  ).textContent = appMessage("changed");
}

export async function mutateConversion(
  fetcher: Fetcher,
  id: string,
  action: "retry" | "cancel" | "delete",
  key: string,
) {
  const path = "/app/api/v1/jobs/" + encodeURIComponent(id);
  if (action === "retry") return retryWholeJob(fetcher, id, key);
  if (action === "cancel")
    await json(fetcher, path + "/cancel", { method: "POST", body: "{}" });
  else await json(fetcher, path, { method: "DELETE" });
}

export function retryRefused(error: unknown) {
  const { status, code } = (error ?? {}) as { status?: number; code?: string };
  if (code === "IDEMPOTENT_RESOURCE_GONE") return true;
  // These checks reject new jobs before registration. Other server failures
  // can happen after registration, while issuing the ticket.
  if (status === 503)
    return [
      "QUEUE_FULL",
      "RESOURCE_SHORTAGE",
      "STORAGE_PRESSURE",
      "MAINTENANCE",
      "RENDER_TICKETS_UNAVAILABLE",
    ].includes(code ?? "");
  return (
    status !== undefined &&
    status >= 400 &&
    status < 500 &&
    status !== 408 &&
    code !== "IDEMPOTENCY_IN_PROGRESS" &&
    code !== "IDEMPOTENCY_INCOMPLETE"
  );
}

export function jobActions(
  fetcher: Fetcher,
  root: HTMLElement,
  refresh: (removedId?: string) => void,
  detail = false,
) {
  const keys = new Map<string, string>();
  let pending = false;
  function add(
    row: Conversion,
    menu: HTMLElement,
    kind: "retry" | "svg" | "remove" | "cancel" | "final",
    primary = false,
  ) {
    const b = document.createElement("button");
    const label = appMessage(
      (
        {
          retry: "convertAgain",
          svg: "withSvg",
          remove: "removeConversion",
          cancel: "stopConversion",
          final: "setAsFinalVersion",
        } as const
      )[kind],
    );
    b.textContent =
      kind === "remove" || kind === "cancel"
        ? appMessage(kind === "remove" ? "shortRemove" : "shortStop")
        : label;
    b.type = "button";
    b.dataset.mutation = kind;
    b.className = primary
      ? "btn primary"
      : menu.closest("details") || menu.classList.contains("options")
        ? "item" + (kind === "remove" ? " danger" : "")
        : "btn";
    b.disabled = pending || !!root.closest("[data-readonly]");
    menu.append(b);
    b.onclick = () => {
      if (pending || b.disabled || root.closest("[data-readonly]")) return;
      const id = row.id,
        keyName = id + kind,
        retry = kind === "retry" || kind === "svg";
      const key = keys.get(keyName) ?? crypto.randomUUID();
      // Only an uncertain outcome puts the key back for the next attempt.
      keys.delete(keyName);
      const project =
        "/app/api/v1/projects/" + encodeURIComponent(row.projectId ?? "");
      const run = async () => {
        if (kind === "remove" || kind === "cancel") {
          const remove = kind === "remove";
          const title = remove
            ? appMessage("removeQuestion", {
                file: row.documentName ?? row.entrypoint,
              })
            : appMessage("stopQuestion");
          const stamp = formatDate(row.createdAt, appLanguage());
          const description = [
            stamp,
            remove ? appMessage("removeOutputs") : "",
            remove ? appMessage("permanent") : "",
            remove
              ? appMessage(editorUrl(row) ? "revisionKept" : "saveInputsFirst")
              : appMessage("stopEffect"),
          ]
            .filter(Boolean)
            .join("\n");
          if (
            !(await confirmAction(b, title, description, label, id, stamp)) ||
            root.closest("[data-readonly]")
          )
            return;
          if (remove) {
            await mutateConversion(fetcher, id, "delete", key);
            if (detail) location.assign("/app/history/");
          } else {
            if (detail) {
              const title = root.querySelector("h1");
              if (title) {
                title.tabIndex = -1;
                title.focus({ preventScroll: true });
              }
            }
            await mutateConversion(fetcher, id, "cancel", key);
            const status = document.querySelector("#app-status");
            if (status) status.textContent = appMessage("stopRequested");
          }
          refresh(remove ? id : undefined);
        } else if (kind === "final") {
          const url = project + "/final-version",
            selection = (await json(fetcher, url)) as ProjectFinalVersion;
          if (selection.finalVersion?.jobId === id) return;
          if (
            selection.finalVersion &&
            !(await confirmAction(
              b,
              label,
              appMessage("confirmReplaceFinalVersion"),
              label,
              id,
            ))
          )
            return;
          if (root.closest("[data-readonly]")) return;
          await json(fetcher, url, {
            method: "PATCH",
            body: JSON.stringify({
              expectedSelectionRevision: selection.selectionRevision,
              target: { jobId: id, revisionId: row.revisionId },
            }),
          });
          required(
            document.querySelector("#app-status"),
            "#app-status",
          ).textContent = appMessage("finalVersionSet");
          refresh();
        } else if (
          kind === "svg" ||
          (row.status === "expired" && editorUrl(row))
        ) {
          const ticket = parseRender(
            await json(
              fetcher,
              project +
                "/revisions/" +
                encodeURIComponent(row.revisionId ?? "") +
                "/render",
              {
                method: "POST",
                headers: { "Idempotency-Key": key },
                body: JSON.stringify(
                  kind === "svg" ? { outputs: ["pdf", "svg"] } : {},
                ),
              },
            ),
          );
          location.assign(
            "/app/jobs/" + encodeURIComponent(ticket.jobId) + "/",
          );
        } else await mutateConversion(fetcher, id, "retry", key);
      };
      pending = true;
      const disable = (value: boolean) =>
        root
          .querySelectorAll<HTMLButtonElement>("[data-mutation]")
          .forEach((item) => {
            item.disabled = value || !!root.closest("[data-readonly]");
          });
      if (retry) disable(true);
      void run()
        .catch((error: unknown) => {
          if (retry && !retryRefused(error)) keys.set(keyName, key);
          showError(error);
        })
        .finally(() => {
          pending = false;
          disable(false);
        });
    };
    return b;
  }
  return add;
}
