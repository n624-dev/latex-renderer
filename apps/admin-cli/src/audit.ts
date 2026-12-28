import { retentionAudit } from "../../../packages/server-setup-core/src/retention-options.mjs";
import { rendererMcpToolPolicies } from "@latex-renderer/contracts";
import { terminalDisplayLocale } from "@latex-renderer/shared/locale";
import { auditLabels } from "@latex-renderer/shared/audit-messages";
import {
  describeAudit,
  auditActionOptions,
  auditChoices,
  type AuditEntry,
} from "@latex-renderer/shared/audit";
import { textView } from "../../../packages/server-setup-core/src/text-view.mjs";

function labels(locale = terminalDisplayLocale(process.env)) {
  return auditLabels(locale, Object.keys(rendererMcpToolPolicies));
}

export function auditMenuOptions(flag: string) {
  const locale = terminalDisplayLocale(process.env);
  const catalog = labels(locale);
  if (flag === "--action") return auditActionOptions(catalog, locale);
  if (flag === "--outcome")
    return auditChoices.map((key) => [key, catalog.text[key] ?? key] as const);
  return [];
}

export function auditText(
  page: { items: AuditEntry[]; page: number; pageSize: number; total: number },
  locale = terminalDisplayLocale(process.env),
) {
  const catalog = labels(locale);
  const t = (key: string) => catalog.text[key] ?? key;
  const rows = page.items.map((entry) => {
    const { action, result, actor, target } = describeAudit(entry, catalog);
    const changes = retentionAudit(entry)?.transitions.map(
      ({ name, before, after }) =>
        [
          name === target ? "" : name,
          [before, after].filter(Boolean).join(" → "),
        ]
          .filter(Boolean)
          .join(" "),
    );
    return {
      [t("date")]: entry.created_at,
      [t("action")]: action,
      [t("result")]: result,
      [t("actor")]: actor,
      [t("target")]: [target, ...(changes ?? [])].join(" "),
    };
  });
  const first = page.total ? (page.page - 1) * page.pageSize + 1 : 0;
  const range = t("page")
    .replace("{first}", String(first))
    .replace("{last}", String(Math.min(page.page * page.pageSize, page.total)))
    .replace("{total}", String(page.total));
  return textView(rows) + range + "\n";
}
