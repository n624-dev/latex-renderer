import { retentionLabel } from "@latex-renderer/shared/retention-labels";
import {
  splitWarnings,
  publicRenderMessage,
} from "@latex-renderer/contracts/render-messages";
import { jobFailure } from "../job-failure.js";
import { required } from "../admin/view.js";
import { texErrorHtml, texErrorKey } from "../errors.js";
import { sha256Hex } from "../render/bytes.js";
import { fetchWithIdleLimit, artifactButton } from "./artifact-download.js";
import type { Fetcher } from "./api.js";
import { type Job, jobTracker } from "./job-access.js";
import { appLanguage, appMessage } from "./messages.js";
import { escape, messageHtml as m } from "./html.js";
import { type Conversion, editorUrl } from "./job-actions.js";
import { dateHtml, formatDate } from "../format.js";
import { showError } from "./errors.js";

const explanations = new Map<
  string,
  readonly [
    import("../../app-messages.js").AppMessage,
    import("../../app-messages.js").AppMessage,
  ]
>([
  ["Undefined control sequence.", ["commandTitle", "commandHelp"]],
  ["Missing $ inserted.", ["mathTitle", "mathHelp"]],
  ["Missing } inserted.", ["braceTitle", "braceHelp"]],
  ["Extra }, or forgotten $.", ["extraTitle", "extraHelp"]],
  ["LaTeX Error: Missing \\begin{document}.", ["beginTitle", "beginHelp"]],
] as const);

interface Diagnostic {
  file?: string | null;
  line?: number | null;
  logLine?: number;
  texPass?: { isFinal: boolean };
  message: string;
}
function diagnostics(raw: unknown): Diagnostic[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (d: unknown): d is Diagnostic =>
      typeof d === "object" &&
      d !== null &&
      "message" in d &&
      typeof d.message === "string",
  );
}

export function issueHtml(
  row: Conversion,
  error: Diagnostic,
  log: string,
  lead: boolean,
) {
  const { file, line, logLine } = error;
  const message = publicRenderMessage(error.message, null) ?? "";
  const match = explanations.get(texErrorKey(message));
  const stop =
    logLine && Number.isSafeInteger(logLine) ? texErrorHtml(log, logLine) : "";
  const place =
    file && line
      ? m("missingFileLocation", { file, line })
      : file
        ? escape(file)
        : line
          ? m("lineNumber", { line })
          : "";
  const href = file && line ? editorUrl(row, file, line) : "";
  const tag = lead ? "h2" : "h3";
  return `<div class="issue err ${lead ? "lead" : ""}"><${tag} data-icon="failure"><span>${match ? m(match[0]) : escape(message)}</span></${tag}><div>
 <p class="where">${href ? `<a href="${escape(href)}">${place}</a>` : place}</p>
 ${stop ? stop + `<p class="small muted">${m("texStopped")}</p>` : ""}
 ${match ? `<p class="help">${m(match[1])}</p><p class="orig">${m("originalMessage")} <code>${escape(message)}</code></p>` : ""}</div></div>`;
}

export function copyControl(target: HTMLElement, label: string, text: string) {
  const b = document.createElement("button"),
    status = document.createElement("span");
  b.type = "button";
  b.className = "btn quiet icon";
  b.dataset.icon = "copy";
  b.setAttribute("aria-label", label);
  status.className = "said";
  status.setAttribute("role", "status");
  b.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      status.textContent = appMessage("copied");
      b.dataset.icon = "success";
    } catch {
      target.textContent = text;
      document.getSelection()?.selectAllChildren(target);
      status.className = "small";
      status.textContent = appMessage("copyFailed");
    }
  };
  return [b, status];
}

export async function readArtifact(
  fetcher: Fetcher,
  job: Job,
  item: Job["artifacts"][number],
) {
  const url =
    "/app/api/v1/jobs/" +
    encodeURIComponent(job.id) +
    "/" +
    (item.type === "preview" ? "" : "artifacts/") +
    item.relativePath;
  const response = await fetchWithIdleLimit(fetcher, url, {
    cache: "no-store",
    redirect: "error",
    headers: { "X-Background-Refresh": "1", "Accept-Language": appLanguage() },
  });
  if (!response.ok)
    throw new Error(
      appMessage("couldNotDownloadArtifactHttpStatus", {
        status: response.status,
      }),
    );
  const blob = await response.blob();
  if (
    blob.size !== item.size ||
    (await sha256Hex(new Uint8Array(await blob.arrayBuffer()))) !== item.sha256
  )
    throw new Error(appMessage("downloadedFileDoesNotMatch"));
  return blob;
}

export async function showDiagnostics(
  fetcher: Fetcher,
  tracker: ReturnType<typeof jobTracker>,
  job: Job,
  row: Conversion,
  root: HTMLElement,
  failed: boolean,
) {
  const logItem = job.artifacts.find((i) => i.relativePath === "compile.log");
  const errorsItem = job.artifacts.find(
    (i) => i.relativePath === "errors.json",
  );
  const issues = required(
      root.querySelector<HTMLElement>(".issues"),
      ".issues",
    ),
    logs = required(root.querySelector<HTMLElement>(".logs"), ".logs");
  const read = async (item: typeof logItem) => {
    if (!item) return "";
    try {
      return await (await readArtifact(fetcher, job, item)).text();
    } catch (error) {
      if (root.isConnected) showError(error);
      return "";
    }
  };
  const [data, log] = await Promise.all([read(errorsItem), read(logItem)]);
  if (!root.isConnected || root.dataset.run !== job.status) return;
  let parsed: { errors?: unknown; warnings?: unknown } | null = null;
  if (data)
    try {
      parsed = JSON.parse(data) as { errors?: unknown; warnings?: unknown };
    } catch {
      showError(new Error(appMessage("theServerReturnedAnInvalidResponse")));
    }
  const errors = diagnostics(parsed?.errors),
    { current: warnings, earlier } = splitWarnings(
      diagnostics(parsed?.warnings),
    );
  if (errors.length) {
    const first = required(errors[0], "errors[0]"),
      link = root.querySelector<HTMLAnchorElement>("[data-edit]");
    if (first.file && first.line && link)
      link.href = editorUrl(row, first.file, first.line);
    issues.innerHTML =
      `<p class="count">${m("errors")} ${errors.length}</p>` +
      errors
        .map((error, index) => issueHtml(row, error, log, index === 0))
        .join("");
  } else if (failed) {
    const title = jobFailure(job.errorCode, job.status);
    issues.innerHTML = `<div class="issue lead"><h2 data-icon="failure"><span>${m(title)}</span></h2>${title === "conversionFailed" ? `<p>${m("renderFailureHelp")}</p>` : ""}</div>`;
  }
  for (const [label, group] of [
    ["warnings", warnings],
    ["earlierWarnings", earlier],
  ] as const) {
    if (!group.length) continue;
    logs.insertAdjacentHTML(
      "beforeend",
      `<details><summary>${m(label)} ${group.length}</summary>${group.map((w) => `<div class="warnrow"><span>${w.line ? m("lineNumber", { line: w.line }) : ""}</span><code>${escape(w.message)}</code></div>`).join("")}</details>`,
    );
  }
  if (!logItem && !errorsItem) return;
  const details = document.createElement("details");
  details.open = failed;
  details.innerHTML = `<summary>${m("log")}</summary><div class="actions after-block"></div>`;
  const tools = required(details.querySelector("div"), "div");
  if (log) {
    const pre = document.createElement("pre");
    pre.className = "log";
    pre.tabIndex = 0;
    pre.setAttribute("aria-label", appMessage("log"));
    const lines = log.split("\n");
    const hits = new Set(
      errors
        .map((e) => e.logLine)
        .filter((n): n is number => !!n && Number.isSafeInteger(n)),
    );
    const marked = lines.map((line, i) =>
      hits.has(i + 1) || hits.has(i) || hits.has(i - 1)
        ? `<span class="hit">${escape(line)}</span>`
        : escape(line),
    );
    pre.innerHTML = marked.join("\n");
    tools.before(pre);
    tools.append(...copyControl(pre, appMessage("copyLog"), log));
  }
  for (const [file, key] of [
    ["compile.log", "saveLog"],
    ["errors.json", "errorDetails"],
  ] as const) {
    const button = artifactButton(fetcher, tracker, job, file, appMessage(key));
    if (button) {
      if (file === "compile.log") button.dataset.saveLog = "";
      tools.append(button);
    }
  }
  if (row.logExpiresAt && logItem)
    tools.insertAdjacentHTML(
      "beforeend",
      `<span class="small muted" data-dated>${dateHtml(formatDate(row.logExpiresAt, appLanguage()), (stamp) => appMessage("keptUntil", { date: [stamp, retentionLabel(row.logRetention, appLanguage())].filter(Boolean).join(": ") }))}</span>`,
    );
  logs.append(details);
  const hit = details.querySelector<HTMLElement>(".hit"),
    pre = details.querySelector("pre");
  if (hit && pre && failed)
    pre.scrollTop = hit.offsetTop - pre.offsetTop - pre.clientHeight / 2;
}
