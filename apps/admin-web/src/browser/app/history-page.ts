import { record } from "../admin/response-fields.js";
import { type Fetcher, json } from "./api.js";
import { showError } from "./errors.js";
import { type AppBrowserConfig, appMessage } from "./messages.js";
import { followJob } from "./job-result.js";
import type { Conversion } from "./job-actions.js";

export function installJob(
  fetcher: Fetcher,
  labels: NonNullable<AppBrowserConfig["jobActions"]>,
) {
  const container = document.querySelector<HTMLElement>("#app-job-detail"),
    id = /^\/app\/jobs\/(job_[a-f0-9]{32})\/$/.exec(location.pathname)?.[1];
  if (!container || !id) return;
  void json(fetcher, "/app/api/v1/jobs/" + id)
    .then((raw) => {
      if (!record(raw) || (raw.id !== undefined && raw.id !== id))
        throw new Error(appMessage("theServerReturnedAnInvalidResponse"));
      const meta = { ...raw, id } as Conversion;
      return followJob(
        fetcher,
        id,
        container,
        meta.documentName ?? meta.entrypoint,
        undefined,
        meta,
        labels.retriedFrom,
      );
    })
    .catch((error: unknown) => {
      showError(error);
      container.textContent = appMessage("couldNotLoadConversionResult");
    });
}
