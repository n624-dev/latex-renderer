import { type Fetcher, json, retryWholeJob } from "./api.js";
import { showError } from "./errors.js";
import { statusLabel } from "./job-labels.js";
import { followJob } from "./job-result.js";
import { type AppBrowserConfig, appMessage } from "./messages.js";
import { loadSourceDownloads } from "./source-downloads.js";
import { checkJobStatusNow } from "../job-status-wait.js";

export function installJob(
  fetcher: Fetcher,
  jobActionLabels: NonNullable<AppBrowserConfig["jobActions"]>,
) {
  const container = document.querySelector<HTMLElement>("#app-job-detail"),
    match = /^\/app\/jobs\/(job_[a-f0-9]{32})\/$/.exec(location.pathname);
  const id = match?.[1];
  if (!container || !id) return;
  const path = `/app/api/v1/jobs/${id}`;
  const retryKey = crypto.randomUUID();
  const panel = document.createElement("div");
  const feedback = document.createElement("p");
  const controls = document.createElement("div");
  // Shown next to the Source downloads once the Job has outputs.
  const jobSet = document.createElement("a");
  jobSet.className = "button secondary";
  jobSet.href = `${path}/archive?includeSource=true`;
  jobSet.textContent = appMessage("downloadSourceAndResults");
  jobSet.hidden = true;
  const terminal = new Set([
    "succeeded",
    "failed",
    "timeout",
    "canceled",
    "rejected",
    "expired",
  ]);
  const readMeta = async () =>
    (await json(fetcher, path)) as {
      entrypoint: string;
      status: string;
      canRetry?: boolean;
      retryOfJobId?: string | null;
      sourceId?: string | null;
    };
  panel.className = "stack";
  feedback.setAttribute("role", "status");
  controls.className = "actions";
  panel.append(controls, feedback);
  container.after(panel);
  let pending = false;
  let lastStatus = "";
  const updateActions = (status: string, canRetry: boolean) => {
    lastStatus = status;
    jobSet.hidden = status !== "succeeded" && status !== "failed";
    controls.replaceChildren();
    const add = (
      label: string,
      action: () => Promise<void>,
      prompt?: string,
    ) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "secondary";
      button.textContent = label;
      button.disabled = pending;
      button.onclick = () => {
        if (pending || (prompt && !window.confirm(prompt))) return;
        pending = true;
        controls.querySelectorAll("button").forEach((item) => {
          item.disabled = true;
        });
        void action()
          .catch(showError)
          .finally(() => {
            pending = false;
            controls.querySelectorAll("button").forEach((item) => {
              item.disabled = false;
            });
          });
      };
      controls.append(button);
    };
    if (
      ["reserved", "uploading", "queued", "validating", "running"].includes(
        status,
      )
    ) {
      add(
        jobActionLabels.cancel,
        async () => {
          await json(fetcher, `${path}/cancel`, { method: "POST", body: "{}" });
          checkJobStatusNow(id);
          feedback.textContent = jobActionLabels.canceled;
        },
        jobActionLabels.cancelConfirmation,
      );
    }
    if (canRetry && terminal.has(status)) {
      add(jobActionLabels.retry, () => retryWholeJob(fetcher, id, retryKey));
    }
    if (terminal.has(status)) {
      add(
        jobActionLabels.delete,
        async () => {
          await json(fetcher, path, { method: "DELETE" });
          location.assign("/app/history/");
        },
        jobActionLabels.deleteConfirmation,
      );
    }
  };
  void (async () => {
    try {
      const meta = await readMeta();
      const downloads = document.createElement("section");
      panel.after(downloads);
      loadSourceDownloads(
        fetcher,
        downloads,
        meta.sourceId ?? null,
        true,
        jobSet,
      );
      if (meta.retryOfJobId && /^job_[a-f0-9]{32}$/.test(meta.retryOfJobId)) {
        const provenance = document.createElement("p");
        const original = document.createElement("a");
        original.href = `/app/jobs/${meta.retryOfJobId}/`;
        original.textContent = meta.retryOfJobId;
        provenance.append(`${jobActionLabels.retriedFrom} `, original);
        panel.prepend(provenance);
      }
      updateActions(meta.status, meta.canRetry === true);
      if (["expired", "deleting", "deleted"].includes(meta.status)) {
        container.textContent = statusLabel(meta.status);
        return;
      }
      await followJob(
        fetcher,
        id,
        container,
        meta.entrypoint,
        undefined,
        async (status) => {
          if (status === lastStatus) return;
          updateActions(status, false);
          if (terminal.has(status)) {
            try {
              const current = await readMeta();
              if (current.status === status && current.canRetry === true)
                updateActions(status, true);
            } catch (error) {
              showError(error);
            }
          }
        },
      );
    } catch (error) {
      showError(error);
      container.textContent = appMessage("couldNotLoadConversionResult");
    }
  })();
}
