import type { Fetcher } from "./api.js";
import { showError } from "./errors.js";
import { issueAccess, type Job, jobTracker } from "./job-access.js";
import { appLanguage, appMessage } from "./messages.js";
import { storageDiagnosticMessage } from "../render/responses.js";

// Stop a stalled request, but let a transfer continue while data arrives.
export async function fetchWithIdleLimit(
  fetcher: Fetcher,
  url: string,
  init: RequestInit,
  idleMs = 15_000,
): Promise<Response> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => clearTimeout(timer);
  const restart = () => {
    stop();
    timer = setTimeout(
      () =>
        controller.abort(new DOMException("Request timed out", "TimeoutError")),
      idleMs,
    );
  };
  restart();
  try {
    const response = await fetcher(url, { ...init, signal: controller.signal });
    if (!response.body) {
      stop();
      return response;
    }
    restart();
    const body = response.body.pipeThrough(
      new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
        transform(chunk, output) {
          restart();
          output.enqueue(chunk);
        },
        flush: stop,
      }),
    );
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } catch (error) {
    stop();
    throw error;
  }
}

export function artifactButton(
  fetcher: Fetcher,
  tracker: ReturnType<typeof jobTracker>,
  job: Job,
  path: string,
  label: string,
  recovery?: { url: string; update: (current: Job) => void },
  inline?: (blob: Blob) => void,
) {
  const artifact = [...job.artifacts, ...job.previews].find(
    (item) => item.relativePath === path,
  );
  const requestedPage = Number(
      /^previews\/page-([1-9][0-9]{0,2})\.png$/.exec(path)?.[1],
    ),
    lazyPage =
      recovery !== undefined ||
      (Number.isInteger(requestedPage) &&
        requestedPage <= (job.previewPageCount ?? 0));
  if (!artifact && !lazyPage) return null;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary";
  button.textContent = label;
  button.onclick = () => {
    button.disabled = true;
    const opensInWindow =
        !inline &&
        (recovery !== undefined ||
          label === "PDF" ||
          label === appMessage("preview")),
      popup = opensInWindow ? window.open("about:blank", "_blank") : null;
    void (async () => {
      try {
        const current = await tracker.get(),
          found = [...current.artifacts, ...current.previews].find(
            (item) => item.relativePath === path,
          );
        if (!found && !lazyPage)
          throw new Error(appMessage("artifactNotFound"));
        const access = await issueAccess(fetcher, job.id),
          url =
            recovery?.url ??
            found?.downloadUrl ??
            `/api/v1/jobs/${encodeURIComponent(job.id)}/previews/page-${requestedPage}.png`;
        let response!: Response;
        for (let attempt = 0; attempt < 5; attempt++) {
          response = await fetchWithIdleLimit(fetcher, url, {
            headers: {
              Authorization: `Bearer ${access.jobTicket}`,
              "Accept-Language": appLanguage(),
            },
            cache: "no-store",
          });
          if (
            !lazyPage ||
            response.status !== 503 ||
            response.headers.get("X-Renderer-Error") === "LOCKDOWN" ||
            attempt === 4
          )
            break;
          await response.body?.cancel();
          button.textContent = appMessage("waitingForPreviewGeneration");
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }
        if (!response.ok) {
          if (recovery && response.status === 409)
            await tracker.get().then(recovery.update, () => {});
          if (lazyPage && response.status === 409) {
            const body = (await response.json().catch(() => null)) as {
              error?: {
                previewErrorCode?: string;
                message?: string;
                details?: unknown;
              };
            } | null;
            if (
              (body?.error?.previewErrorCode === "PREVIEW_RUNTIME_AFFECTED" ||
                body?.error?.previewErrorCode ===
                  "PREVIEW_RUNTIME_UNVERIFIED") &&
              typeof body.error.message === "string"
            )
              throw new Error(body.error.message);
            if (
              body?.error?.previewErrorCode === "USER_STORAGE_QUOTA_EXCEEDED" &&
              typeof body.error.message === "string"
            )
              throw Object.assign(
                new Error(
                  storageDiagnosticMessage(
                    body.error.message,
                    body.error.details,
                  ),
                ),
                { code: "USER_STORAGE_QUOTA" },
              );
          }
          throw new Error(
            appMessage("couldNotDownloadArtifactHttpStatus", {
              status: response.status,
            }),
          );
        }
        const blob = await response.blob();
        if (lazyPage) {
          const current = await tracker.get();
          const published = current.previews.find(
            (a) => a.relativePath === path,
          );
          if (!published || published.size !== blob.size)
            throw new Error(
              appMessage("previewVerificationMetadataDoesNotMatch"),
            );
          const digest = [
            ...new Uint8Array(
              await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()),
            ),
          ]
            .map((v) => v.toString(16).padStart(2, "0"))
            .join("");
          if (digest !== published.sha256)
            throw new Error(appMessage("previewSha256ChecksumDoesNot"));
          recovery?.update(current);
        }
        if (inline) {
          inline(blob);
          return;
        }
        const objectUrl = URL.createObjectURL(blob);
        if (opensInWindow && popup) {
          // The blank window was opened during the user gesture, so Safari and
          // other popup blockers do not reject the later blob navigation.
          popup.opener = null;
          popup.location.href = objectUrl;
        } else {
          const anchor = document.createElement("a");
          anchor.href = objectUrl;
          anchor.download = path.split("/").at(-1) ?? "artifact";
          document.body.append(anchor);
          anchor.click();
          anchor.remove();
        }
        setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
      } catch (error) {
        popup?.close();
        showError(error);
      } finally {
        button.disabled = false;
        button.textContent = label;
      }
    })();
  };
  return button;
}
