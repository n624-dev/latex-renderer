import { readFile, writeFile } from "node:fs/promises";

export function githubFailure(status, remaining) {
  if ((status === 403 || status === 429) && remaining === "0") return "allowance";
  return status >= 500 && status < 600 ? "github" : null;
}

// Only call at an external transport boundary. A local socket failure, a
// failed certificate check or a test deadline isn't proof of a runner outage.
export function networkFailure(error) {
  for (let depth = 0; error && depth < 4; depth++, error = error.cause) {
    if (["EAI_AGAIN", "ENOTFOUND", "ENETUNREACH", "EHOSTUNREACH", "ECONNRESET", "ECONNREFUSED",
      "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT",
      "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET"].includes(error.code)) return "network";
  }
  return null;
}

export async function recordFailure(reason) {
  if (reason) await writeFile("/run/ci-release-failure", reason, { mode: 0o644 }).catch(() => {});
}

// Match the terminal product error to the most recent upstream response.
// An earlier failed GET (e.g. before a successful product retry) isn't enough.
export function matchingFailure(message, response, now = Date.now()) {
  const match = /(?:Advisory catalog unavailable \(HTTP |(?:GitHub release lookup failed|GitHub metadata request (?:failed|deferred)|Period pin (?:object )?lookup failed|Release request failed): HTTP )(\d{3})\b/.exec(message);
  if (!match || !Number.isFinite(response?.time) || Number(match[1]) !== response.status ||
      now < response.time || now - response.time > 60_000) return null;
  return response.reason;
}

export async function recordUpdateFailure(error, deploymentOutput) {
  const response = await readFile("/run/ci-github-response", "utf8")
    .then(JSON.parse).catch(() => null);
  const message = deploymentOutput ?? error.message;
  await recordFailure(error.releaseFailure ?? matchingFailure(message, response));
}
