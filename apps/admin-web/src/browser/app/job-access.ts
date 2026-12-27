import { type Fetcher, csrfToken, json, parseRender } from "./api.js";
import { appMessage } from "./messages.js";
import { parseJobStatus } from "../render/job-status.js";

export type Job = ReturnType<typeof parseJobStatus>;

export async function issueAccess(
  fetcher: Fetcher,
  id: string,
  mutationCsrf = csrfToken,
) {
  return parseRender(
    await json(
      fetcher,
      `/app/api/v1/jobs/${encodeURIComponent(id)}/access-ticket`,
      {
        method: "POST",
        body: "{}",
      },
      mutationCsrf,
    ),
  );
}

async function rendererJob(fetcher: Fetcher, id: string, ticket: string) {
  const response = await fetcher(`/api/v1/jobs/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${ticket}` },
    cache: "no-store",
    credentials: "same-origin",
  });
  if (!response.ok) {
    const error = new Error(
      appMessage("couldNotRetrieveJobStatusHttp", { status: response.status }),
    ) as Error & {
      status: number;
    };
    error.status = response.status;
    throw error;
  }
  const job = parseJobStatus(await response.json(), id);
  if (job.errorCode === "BACKUP_INPUT_UNAVAILABLE")
    job.errorMessage = appMessage("backupInputUnavailable");
  return job;
}

export function jobTracker(
  fetcher: Fetcher,
  id: string,
  initial?: { jobTicket: string; expiresAt: string },
  mutationCsrf?: string,
) {
  let credential = initial,
    refresh: Promise<{ jobTicket: string; expiresAt: string }> | undefined;
  const ticket = async (force = false) => {
    if (
      !force &&
      credential &&
      Date.parse(credential.expiresAt) - Date.now() > 60_000
    )
      return credential.jobTicket;
    refresh ??= issueAccess(fetcher, id, mutationCsrf)
      .then((next) => {
        credential = next;
        return next;
      })
      .finally(() => {
        refresh = undefined;
      });
    return (await refresh).jobTicket;
  };
  return {
    async read(url: RequestInfo | URL, init?: RequestInit) {
      const send = async (force = false) => {
        const headers = new Headers(init?.headers);
        headers.set("Authorization", "Bearer " + (await ticket(force)));
        return fetcher(url, { ...init, headers });
      };
      const response = await send();
      if (response.status !== 401) return response;
      await response.body?.cancel();
      return send(true);
    },
    async get() {
      try {
        return await rendererJob(fetcher, id, await ticket());
      } catch (error) {
        if ((error as { status?: number }).status !== 401) throw error;
        credential = undefined;
        return rendererJob(fetcher, id, await ticket(true));
      }
    },
    clear() {
      credential = undefined;
    },
  };
}
