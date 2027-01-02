import { withoutGeneratedFileNote } from "@latex-renderer/contracts/render-messages";
import { escape } from "./html.js";

export function displayError(
  output: HTMLElement,
  ...content: (Node | string)[]
) {
  displayNotice(output, "failure", ...content);
}

export function displayNotice(
  output: HTMLElement,
  icon: "info" | "waiting" | "failure",
  ...content: (Node | string)[]
) {
  const body = document.createElement("div");
  body.append(...content);
  const notice = document.createElement("div");
  notice.className = icon === "failure" ? "notice bad" : "notice";
  notice.dataset.icon = icon;
  notice.append(body);
  output.replaceChildren(notice);
}

export function technicalDetails(label: string, detail: string) {
  const details = document.createElement("details"),
    summary = document.createElement("summary"),
    code = document.createElement("code");
  details.className = "technical-details";
  summary.textContent = label;
  code.textContent = detail;
  details.append(summary, code);
  return details;
}

export function texErrorKey(original: string) {
  const message = withoutGeneratedFileNote(original);
  // The log parser can append the single command that TeX stopped at.
  return /^Undefined control sequence\. \\(?:[A-Za-z@:_]+|\S)$/.test(message)
    ? "Undefined control sequence."
    : message.trim().replace(/\.?$/, ".");
}

// logLine identifies the diagnostic, not a source line. TeX aligns the
// unread part on the following line, under the end of the text it read.
export function texErrorContext(log: string, logLine: number) {
  if (!Number.isSafeInteger(logLine) || logLine < 0) return;
  const lines = log.split(/\r?\n/);
  for (let n = logLine; n < Math.min(logLine + 12, lines.length - 1); n++) {
    const line = lines[n] ?? "",
      read = /^l\.\d+ (.*)$/.exec(line)?.[1];
    if (read === undefined) continue;
    const next = lines[n + 1] ?? "";
    return {
      read,
      rest: /^\s*$/.test(next.slice(0, line.length))
        ? next.slice(line.length)
        : "",
    };
  }
}

export function texErrorHtml(log: string, logLine: number) {
  const context = texErrorContext(log, logLine);
  if (!context) return "";
  const match = /^(.*?)(\\[A-Za-z@]+|\S+)\s*$/.exec(context.read.trimStart());
  if (!match) return "";
  return `<pre class="stop">${escape(match[1])}<mark>${escape(match[2])}</mark><span class="rest">${escape(context.rest)}</span></pre>`;
}
