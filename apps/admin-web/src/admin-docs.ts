import { readFileSync } from "node:fs";
import type { DisplayLocale } from "@latex-renderer/shared/locale";
import { adminLabels, type AdminMessage } from "./admin-messages.js";
import { keyPermissions } from "./key-permissions.js";
import { docUrl } from "./markdown-docs.js";
import { siteCatalog } from "./site-messages.js";
import { escapeHtml } from "./templates-shared.js";

interface Operation {
  group: string;
  purpose: AdminMessage;
  owner?: AdminMessage;
  permission: string | string[];
  request: string;
  commands: string[];
  retry: boolean;
  etag: boolean;
}

let operations: Operation[] | undefined;

function code(value: string) {
  return `<code>${escapeHtml(value)}</code>`;
}
function sample(value: string) {
  return `<pre>${code(value)}</pre>`;
}

export function adminDocsContent(
  locale: DisplayLocale,
  origin: string,
  menu: readonly (readonly [string, AdminMessage, string])[],
) {
  const t = adminLabels(locale);
  const cli = escapeHtml(siteCatalog(locale).cliName);
  const text = (
    key: AdminMessage,
    slots: Readonly<Record<string, string>> = {},
  ) =>
    escapeHtml(t(key)).replaceAll(/\{(\w+)\}/g, (match, name: string) =>
      Object.hasOwn(slots, name) ? (slots[name] ?? match) : match,
    );

  const table = (
    title: string,
    columns: string[],
    rows: string[][],
  ) => `<table class="responsive-table" aria-label="${title}" role="table">
    <thead role="rowgroup"><tr role="row">${columns.map((column) => `<th role="columnheader" scope="col">${column}</th>`).join("")}</tr></thead>
    <tbody role="rowgroup">${rows.map((row) => `<tr role="row">${row.map((cell, i) => `<td role="cell" data-label="${columns[i] === cell ? "" : (columns[i] ?? "")}">${cell}</td>`).join("")}</tr>`).join("")}</tbody>
    </table>`;

  const entries = (operations ??= JSON.parse(
    readFileSync(
      new URL("../dist/admin-operations.json", import.meta.url),
      "utf8",
    ),
  ) as Operation[]);
  const groups = menu
    .map(([id, name]) => {
      const operationsInGroup = entries.filter((op) => op.group === id);
      const headers = operationsInGroup.some((op) => op.retry || op.etag);
      const rows = operationsInGroup.map((op) => [
        text(op.purpose),
        op.commands
          .map(
            (cmd) =>
              `<span tabindex="0">${code("n624-latex admin " + cmd)}</span>`,
          )
          .join(" "),
        code(op.request),
        ...(headers
          ? [
              [op.retry && code("Idempotency-Key"), op.etag && code("ETag")]
                .filter(Boolean)
                .join(" "),
            ]
          : []),
        [op.permission].flat().map(code).join(" ") +
          (op.purpose === "contentAccess" ? " " + text("contentReview") : ""),
        op.owner ? text(op.owner) : "—",
      ]);
      if (!rows.length) return "";
      const visibility =
        id === "notifications"
          ? `<p>${text("docsVisibility", { updates: code("admin:update:read"), tex: code("admin:tex-environment:read") })}</p>`
          : "";
      return `<details><summary>${text(name)}</summary>${visibility}${table(text(name), [text("docsPurpose"), cli, "HTTP", ...(headers ? [text("httpHeaders")] : []), text("docsPermission"), text("docsOwners")], rows)}</details>`;
    })
    .join("");

  const { renderScopes, adminScopes } = keyPermissions(t);
  const permissions = table(
    text("docsPermissions"),
    [text("docsPermission"), text("docsAllows"), text("docsIssuer")],
    [...renderScopes, ...adminScopes].map(([permission, label]) => [
      code(permission),
      permission === "admin:*"
        ? `<strong>${text("docsEmergency")}</strong> ${text("contentReview")}`
        : permission === "render:read:own"
          ? text("docsOwnJobs")
          : escapeHtml(label),
      permission.startsWith("admin:") ? text("owner") : text("docsBoth"),
    ]),
  );

  // Keep credentials out of shell history and curl's argument list.
  const server = new URL(origin).origin.replaceAll("'", "'\\''");
  const prompt = `set +x; IFS= read -rs -p '${t("auditAdminKey").replaceAll("'", "")} > ' key`;
  const login = `( ${prompt} && printf '%s\\n' "$key" ) |
  n624-latex admin auth login --api-key-stdin`;
  const status = `LATEX_RENDER_ADMIN_API_KEY= \\
LATEX_RENDER_BASE_URL='${server}' \\
LATEX_RENDER_TRUSTED_ADMIN_ORIGINS='${server}' \\
n624-latex admin system status`;
  const curl = `( ${prompt} && printf 'Authorization: Bearer %s\\n' "$key" ) |
  curl --header @- '${server}/admin/api/v1/system/status'`;

  return `<h1>${text("adminApiDocumentation")}</h1>
  <p class="intro">${text("docsIntro")}</p>
  <section class="sec docs-content"><h2>${text("docsStart")}</h2>
    <ol>
      <li>${text("docsIssue", { keys: `<a href="/admin/api-keys/">${text("apiKeys")}</a>`, permission: code("admin:system:read") })}</li>
      <li>${text("docsStore")}${sample(login)}</li>
      <li>${text("docsStatus")}${sample(status)}</li>
    </ol>
    <h3>${text("docsHttp")}</h3>${sample(curl)}
  </section>
  <section class="sec" id="api-operations">
    <h2>${text("actions")}</h2><p>${text("docsBrowser")}</p>
    <div hidden class="filter"><label class="field q">${text("search")}<input type="search" autocomplete="off"></label><output data-label="${text("actions")}"></output></div>
    ${groups}
  </section>
  <section class="sec" id="api-permissions"><h2>${text("docsPermissions")}</h2>
    <p>${text("docsSeparate")}</p>${permissions}
  </section>
  <section class="sec"><h2>${text("docsNotes")}</h2>
    <p>${text("docsErrors", { code: code("error.code"), message: code("error.message") })}</p>
    <dl class="defs">${(
      [
        ["400 IDEMPOTENCY_KEY_REQUIRED", "docsMissingKey"],
        ["401 INVALID_API_KEY", "docsInvalid"],
        ["401 API_KEY_INACTIVE", "docsInvalid"],
        ["403 INSUFFICIENT_SCOPE", "docsDenied"],
        ["403 OWNER_REQUIRED", "docsOwners"],
        ["409 IDEMPOTENCY_CONFLICT", "docsConflict"],
        ["413 REQUEST_TOO_LARGE", "docsLimit"],
        ["429 USER_QUEUE_LIMIT", "docsQuota"],
        ["503 ADMIN_READ_ONLY", "docsReadOnly"],
      ] as const
    )
      .map(([value, key]) => `<dt>${code(value)}</dt><dd>${text(key)}</dd>`)
      .join("")}</dl>
    <p>${text("docsRetry", { key: code("Idempotency-Key") })} (${cli} ${code("--idempotency-key")})</p>
    <p>${text("docsEtag", { etag: code("ETag"), header: code("If-None-Match"), status: code("304") })}</p>
    <p>${text("docsDeprecated", { old: code("/admin/v1"), current: code("/admin/api/v1") })}</p>
    <p><a href="${docUrl("security", locale)}">${text("navSecurity")}</a></p>
  </section>
  <section class="sec"><h2>OpenAPI</h2><p>${text("docsDownload")}</p>
    <a class="button secondary" href="/admin/openapi/admin.openapi.yaml" download>${text("downloadAdminOpenapiSpecification")}</a>
  </section>`;
}
