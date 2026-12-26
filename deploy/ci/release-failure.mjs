import { writeFile } from "node:fs/promises";

export function githubFailure(status, remaining) {
  if ((status === 403 || status === 429) && remaining === "0")
    return "allowance";
  return status >= 500 && status < 600 ? "github" : null;
}

// Only call at an external transport boundary, where a TimeoutError is the
// request's own limit. A local socket failure, a failed certificate check or a
// caller's cancellation isn't proof of a runner outage.
export function networkFailure(error) {
  for (let depth = 0; error && depth < 4; depth++, error = error.cause) {
    if (
      error.name === "TimeoutError" ||
      [
        "EAI_AGAIN",
        "ENOTFOUND",
        "ENETUNREACH",
        "EHOSTUNREACH",
        "ECONNRESET",
        "ECONNREFUSED",
        "ETIMEDOUT",
        "UND_ERR_CONNECT_TIMEOUT",
        "UND_ERR_HEADERS_TIMEOUT",
        "UND_ERR_BODY_TIMEOUT",
        "UND_ERR_SOCKET",
        "EPIPE",
        "ERR_STREAM_PREMATURE_CLOSE",
        "UND_ERR_RES_CONTENT_LENGTH_MISMATCH",
      ].includes(error.code)
    )
      return "network";
  }
  return null;
}

export async function recordFailure(reason) {
  if (reason)
    await writeFile("/run/ci-release-failure", reason, { mode: 0o644 }).catch(
      () => {},
    );
}

// Only host preparation consults GitHub during deployment. Require its own
// failure trailer and the terminal error, never a warning from a prior step.
export function deploymentFailure(output, exit) {
  const lines = output.trimEnd().split(/\r?\n/);
  if (
    lines.at(-1) === "Local services restored after deployment failure." &&
    lines.at(-2) ===
      "Deployment did not finish; restoring local services on the active release."
  )
    lines.splice(-2);
  const step = "quiesce-and-prepare-host";
  if (
    lines.pop() !== `Deployment failed: step=${step} exit=${exit}` ||
    lines.findLast((line) => line.startsWith("Deployment check: ")) !==
      "Deployment check: " + step
  )
    return null;
  return terminalError(lines.join("\n"));
}

function terminalError(message) {
  const lines = message.trimEnd().split(/\r?\n/);
  if (/^Node\.js v[\d.]+$/.test(lines.at(-1))) lines.pop();
  while (lines.length && /^(?:\s+at .*)?$/.test(lines.at(-1))) lines.pop();
  return lines.at(-1)?.replace(/^Error: /, "");
}

const metadata = /^(?:releases\/|git\/ref\/tags\/v|git\/tags\/|attestations\/)/;
const lookups = new Map([
  ["GitHub release lookup failed", /^releases\//],
  ["GitHub release tag lookup failed", /^git\/ref\/tags\/v/],
  ["GitHub annotated tag lookup failed", /^git\/tags\//],
  ["GitHub attestation lookup failed", /^attestations\//],
  ["GitHub request failed", metadata],
  ["GitHub metadata request failed", metadata],
  ["GitHub metadata request deferred", metadata],
  ["Release request failed", metadata],
  ["Advisory catalog unavailable", /^branches\/renderer-security-advisories$/],
  ["Period pin lookup failed", /^git\/ref\/tags\/ghcr-period\//],
  ["Period pin object lookup failed", /^git\/tags\//],
]);

// The legacy helper emits an uncaught Node error (source, message and stack).
// Do not unwrap a failed rollback that quotes the original failure.
export function matchingFailure(
  message,
  responses,
  now = Date.now(),
  { since = 0, until = now, tag = "", path = "" } = {},
) {
  if (
    !message ||
    !Array.isArray(responses) ||
    !Number.isFinite(until) ||
    until > now
  )
    return null;
  const helper =
    /^(?:Deployment failed (?:and the previous release was restored|and this release declares its migration non-rollback-compatible; automatic code rollback was not attempted): )?Privileged Update Manager helper exited with code [1-9]\d*: /;
  const wrapped = helper.test(message);
  const detail = wrapped
    ? terminalError(message.replace(helper, ""))?.replace(
        /^Application update preparation failed: /,
        "",
      )
    : message;
  const match =
    /^([A-Za-z ]+): (?:HTTP (\d{3})|transient transport failure)(?: \(attempt (\d+)\/\d+\)|; retry later)?$/.exec(
      detail,
    ) ?? /^(Advisory catalog unavailable) \(HTTP (\d{3})\)$/.exec(detail);
  const route = lookups.get(match?.[1]);
  if (!route) return null;
  const client =
    wrapped || match[1] === "GitHub request failed"
      ? "latex-renderer-update-helper"
      : detail.startsWith("GitHub ")
        ? "latex-renderer-update-manager"
        : detail.startsWith("Release ")
          ? "latex-renderer-bootstrap"
          : "other";
  const candidates = responses.filter(
    (r) =>
      r.client === client &&
      route.test(r.route) &&
      (!path || r.route === path) &&
      (!tag ||
        !/^(?:releases|git\/ref)\//.test(r.route) ||
        r.route.endsWith("/" + tag)) &&
      r.started >= since &&
      r.started <= until &&
      (r.time == null || now - r.time <= 60_000),
  );
  const last = candidates.at(-1);
  if (
    !last ||
    !Number.isFinite(last.time) ||
    last.time > until ||
    last.time < last.started ||
    last.status !== Number(match[2] ?? 0) ||
    candidates.slice(0, -1).some((r) => !r.time || r.time >= last.started) ||
    // Repeated statuses are unambiguous only as the attempts of one request.
    candidates.filter((r) => r.status === last.status).length >
      Number(match[3] ?? 1)
  )
    return null;
  return last.reason ?? null;
}

export async function recordUpdateFailure(error) {
  if (error.releaseFailure) return recordFailure(error.releaseFailure);
  if (!error.relay?.message) return;
  try {
    const response = await globalThis.fetch(
      "https://api.github.com/ci-responses",
      {
        redirect: "error",
        signal: globalThis.AbortSignal.timeout(3000),
      },
    );
    if (response.ok)
      await recordFailure(
        matchingFailure(
          error.relay.message,
          await response.json(),
          Date.now(),
          error.relay,
        ),
      );
  } catch {
    // Missing evidence leaves the original failure classified as product/test.
  }
}
