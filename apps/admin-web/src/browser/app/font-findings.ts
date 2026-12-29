import type { fontCheckResponseSchema } from "@latex-renderer/contracts";
import { formatEngine } from "../format.js";
import { escape, messageHtml as t } from "./html.js";

type Report = ReturnType<typeof fontCheckResponseSchema.parse>;
type Finding = NonNullable<Report["diagnosis"]>["items"][number];
const states = {
  available: "fontMatch",
  missing: "fontAbsent",
  ambiguous: "fontChoose",
  unsupported_engine: "fontEngineCheck",
  no_permission: "fontUnavailable",
  not_checked: "pdfUnchecked",
  tex_environment: "fontTexAdvice",
  missing_style: "fontStyleMissing",
  missing_glyphs: "fontMissingGlyphs",
} as const;
const reasons = {
  disabled: "disabled",
  missing_or_inaccessible: "fontUnavailable",
  missing_or_damaged: "fontDamaged",
  size_limit: "fontLimit",
  unsupported_engine: "fontEngineCheck",
} as const;

function requireEvidence(valid: unknown): asserts valid {
  if (!valid) throw new Error();
}

function candidateHtml(candidate: Report["candidates"][number] | undefined) {
  requireEvidence(
    candidate &&
      /^font_[a-f0-9]{32}$/.test(candidate.id) &&
      ["ready", "disabled"].includes(candidate.state) &&
      typeof candidate.selected === "boolean" &&
      ["shared", "private"].includes(candidate.scope) &&
      Number.isSafeInteger(candidate.face.index) &&
      candidate.face.index >= 0 &&
      Number.isFinite(candidate.face.weight) &&
      [
        candidate.face.family,
        candidate.face.style,
        candidate.face.postScriptName,
        candidate.filename,
        candidate.version,
        candidate.licenseName,
      ].every((value) => typeof value === "string"),
  );
  const { face, filename, version, licenseName, scope, selected } = candidate;
  return `<li><span><bdi>${escape(face.family)} ${escape(face.style)}</bdi> (${face.weight})<br>${escape(face.postScriptName)} #${face.index}</span><span>${escape(filename)} (${escape(version)})<br><code>${escape(candidate.id)}</code></span><span>${t(scope === "private" ? "fontPrivate" : "fontShared")}<br>${escape(licenseName)}</span><span>${selected ? `<strong>${t("fontSelected")}</strong>` : ""}${candidate.state === "ready" ? "" : `<br>${t("fontUnavailable")}`}</span></li>`;
}

function coverageHtml(finding: Finding, sample: string) {
  const { coverage } = finding;
  if (coverage === undefined) {
    requireEvidence(finding.state !== "missing_glyphs");
    return sample
      ? `<p>${t("fontSampleLabel")} (${t("pdfUnchecked")})</p>`
      : "";
  }
  const points = new Set(
    Array.from(sample, (c) => {
      const point = c.codePointAt(0);
      requireEvidence(point !== undefined);
      return "U+" + point.toString(16).toUpperCase().padStart(4, "0");
    }),
  );
  const {
    checked,
    missingCodePoints: missing,
    uncheckedCodePoints: unchecked,
  } = coverage;
  requireEvidence(
    Object.keys(coverage).length === 3 &&
      sample &&
      Number.isSafeInteger(checked) &&
      checked >= 0 &&
      checked <= points.size &&
      [missing, unchecked].every(
        (list) =>
          Array.isArray(list) &&
          list.length <= points.size &&
          new Set(list).size === list.length &&
          list.every((point) => points.has(point)),
      ) &&
      missing.length <= checked &&
      missing.length > 0 === (finding.state === "missing_glyphs"),
  );
  return `<p>${t("fontChecked", { count: checked })}</p>${missing.length ? `<p>${t("fontMissingGlyphs")} <code>${missing.map((point) => `<bdi>${escape(String.fromCodePoint(Number.parseInt(point.slice(2), 16)))}</bdi> (${escape(point)})`).join(", ")}</code></p>` : ""}${unchecked.length ? `<p>${t("pdfUnchecked")} <code>${escape(unchecked.join(", "))}</code></p>` : ""}`;
}

// The server validates the diagnosis. Bind its positions and sample to this
// response before inserting any of the resulting markup into the page.
export function fontFindings(raw: unknown, engine: string, sample: string) {
  const report = raw as Report;
  const { diagnosis, items, candidates, selectionIssues, unavailable } = report;
  requireEvidence(
    report.engine === engine &&
      typeof report.truncated === "boolean" &&
      Array.isArray(items) &&
      items.length <= 64 &&
      Array.isArray(candidates) &&
      candidates.length <= 64 &&
      Array.isArray(unavailable) &&
      unavailable.length <= 16 &&
      Array.isArray(selectionIssues) &&
      selectionIssues.length === unavailable.length,
  );
  if (diagnosis === undefined) return `<p>${t("fontNoDiagnosis")}</p>`;
  requireEvidence(
    Object.keys(diagnosis).length === 2 &&
      diagnosis.truncated === report.truncated &&
      Array.isArray(diagnosis.items) &&
      diagnosis.items.length === items.length,
  );
  const issues = unavailable.map((id) => {
    const issue = selectionIssues.find((entry) => entry.id === id);
    requireEvidence(
      /^font_[a-f0-9]{32}$/.test(id) &&
        issue &&
        Object.hasOwn(reasons, issue.reason),
    );
    return `<p><code>${escape(id)}</code> ${t(reasons[issue.reason])}</p>`;
  });
  const rows = items.map((item, index) => {
    const finding = diagnosis.items[index];
    requireEvidence(
      finding &&
        typeof finding.state === "string" &&
        Object.hasOwn(states, finding.state) &&
        ["installed", "not_found", "not_checked"].includes(item.runtime) &&
        [
          "available",
          "missing",
          "ambiguous",
          "no_permission",
          "unsupported_engine",
          "not_checked",
        ].includes(item.status) &&
        (item.faceIndex === undefined ||
          (Number.isSafeInteger(item.faceIndex) && item.faceIndex >= 0)) &&
        typeof item.path === "string" &&
        Number.isSafeInteger(item.line) &&
        item.line > 0 &&
        typeof item.command === "string" &&
        (item.name === null || typeof item.name === "string") &&
        Array.isArray(item.candidates) &&
        item.candidates.length <= 64,
    );
    const { state, guidance } = finding;
    requireEvidence(
      Object.keys(finding).every((key) =>
        ["state", "guidance", "coverage"].includes(key),
      ),
    );
    if (guidance)
      requireEvidence(
        Object.keys(guidance).length ===
          (guidance.action === "tex_environment" ? 2 : 1),
      );
    requireEvidence(
      ((!report.truncated && item.name) || state === "not_checked") &&
        (!finding.coverage ||
          (item.runtime === "installed" &&
            !item.candidates.length &&
            ["available", "missing_glyphs", "not_checked"].includes(state))) &&
        (state !== "available" ||
          (item.status === "available" &&
            item.runtime === "installed" &&
            !item.candidates.length)),
    );
    let advice = "";
    if (guidance?.action === "tex_environment") {
      requireEvidence(
        state === "tex_environment" &&
          item.name &&
          ["fontspec", "unicode-math", "xeCJK", "luatexja-fontspec"].includes(
            guidance.packageId,
          ),
      );
      advice = `<p>${t("fileMissing", { file: guidance.packageId })}</p>`;
    } else if (guidance?.action === "not_checked") {
      if (state !== "not_checked") advice = `<p>${t("pdfUnchecked")}</p>`;
    } else
      requireEvidence(
        guidance === undefined ||
          (state === "ambiguous" && Object.is(guidance.action, "choose")),
      );
    const matches = item.candidates.map((i) => {
      requireEvidence(
        Number.isSafeInteger(i) && i >= 0 && i < candidates.length,
      );
      return candidateHtml(candidates[i]);
    });
    return `<div><strong><bdi>${escape(item.name ?? item.command)}</bdi>${item.faceIndex === undefined ? "" : " #" + escape(item.faceIndex)}</strong>
      <p class="small muted">${t("missingFileLocation", { file: item.path, line: item.line })} ${item.name ? escape(item.command) : ""}</p>
      ${state === "missing_glyphs" ? "" : `<p>${t(states[state])}</p>`}${advice}
      ${item.runtime === "installed" && state === "ambiguous" ? `<p>${t("currentEnvironment")}</p>` : ""}
      ${matches.length ? `<ul class="attributes small">${matches.join("")}</ul>` : ""}
      ${coverageHtml(finding, sample)}</div>`;
  });
  return `<p>${escape(formatEngine(engine))}</p><p class="small muted">${t("fontCheckLimits")}</p>${report.truncated ? `<p class="notice">${t("recordTruncated")}</p>` : ""}
    ${issues.join("")}${rows.join("") || (report.truncated ? "" : `<p>${t("noMatchingItems")}</p>`)}
    <div class="actions"><a class="btn" href="/app/environment/">${t("renderingEnvironment")}</a><a class="btn" href="/app/fonts/">${t("extraFonts")}</a></div>`;
}
