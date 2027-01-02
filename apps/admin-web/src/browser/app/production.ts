import type { FontEvidence, FontDiff } from "@latex-renderer/contracts";
import type { rendererMcpToolDefinitions } from "@latex-renderer/contracts/renderer-mcp-definitions";
import type { AppMessage } from "../../app-messages.js";
import { required } from "../admin/view.js";
import { dateHtml, formatBytes, formatDate, formatEngine } from "../format.js";
import { type Fetcher, json } from "./api.js";
import type { pinnedNames } from "./pinned-fonts.js";
import { showError } from "./errors.js";
import { escape, messageHtml as m } from "./html.js";
import { appLanguage, appMessage } from "./messages.js";

type Tools = ReturnType<typeof rendererMcpToolDefinitions>;
export type ProductionResult<
  K extends "get_render_manifest" | "compare_render_quality",
> = NonNullable<Tools[K]["outputSchema"]["_output"]["result"]>;
type Manifest = ProductionResult<"get_render_manifest">;
type Stage = Manifest["workerObservations"][number];

export async function readManifest(
  fetcher: Fetcher,
  id: string,
  offset = 0,
  limit = 25,
) {
  const value = (await json(
    fetcher,
    `/app/api/v1/jobs/${encodeURIComponent(id)}/manifest?offset=${offset}&limit=${limit}`,
  )) as Manifest;
  if (value.jobId !== id || (value.page && value.page.offset !== offset))
    throw new Error(appMessage("theServerReturnedAnInvalidResponse"));
  return value;
}

function field(label: string, value?: string | number | null) {
  if (value == null || value === "") return "";
  return `<dt>${escape(label)}</dt><dd>${escape(value)}</dd>`;
}
function hashDetails(value: string | null | undefined, label = "SHA-256") {
  return value
    ? `<details><summary>${escape(label)}</summary><code>${escape(value)}</code></details>`
    : "";
}
const dateField = (label: string, value?: string | null) =>
  value
    ? `<dt>${escape(label)}</dt><dd>${dateHtml(formatDate(value, appLanguage()))}</dd>`
    : "";
function profile(label: AppMessage, value?: Manifest["reproducibility"]) {
  if (!value) return "";
  const time = new Date(value.epochSeconds * 1000);
  if (!Number.isFinite(time.getTime())) return "";
  return `<dt>${m(label)}</dt><dd>${m(value.mode === "latest" ? "latestDate" : "fixedDate")}<p class="small muted"><time>${escape(formatDate(time, appLanguage()))}</time></p></dd>`;
}

function languageAndZone(locale?: string | null, zone?: string | null) {
  const lang = appLanguage();
  const code = locale?.split(/[_.@-]/)[0];
  const name =
    code && /^[a-z]{2,3}$/i.test(code)
      ? new Intl.DisplayNames(lang, { type: "language", fallback: "none" }).of(
          code,
        )
      : undefined;
  return [name ?? locale, zone]
    .filter(Boolean)
    .join(lang === "ja" || lang === "zh-CN" ? "、" : ", ");
}
function timings(stage: Stage) {
  const sample = stage.containerSample;
  const measure = (
    value: number | null | undefined,
    unit: "ms" | "s" | "µs" | "B",
  ) => {
    if (!value) return null;
    if (unit === "B") return formatBytes(value);
    const language = appLanguage();
    const duration = new Intl.NumberFormat(language, {
      style: "unit",
      unit: unit === "s" ? "second" : "millisecond",
      unitDisplay: "long",
      maximumSignificantDigits: 12,
    }).format(unit === "µs" ? value / 1000 : value);
    return language === "ja" ? duration.replace(/\s/g, "") : duration;
  };
  const phases: Record<string, string> = {
    setup: appMessage("preparing"),
    compile: appMessage("compile"),
    pdfinfo: appMessage("pdfMetadata"),
    preview: appMessage("preview"),
    svg_capture: appMessage("svgCapture"),
    svg_export: appMessage("svgExport"),
  };
  const rows = `
    ${profile("appliedDate", stage.appliedReproducibility)}
    ${field(appMessage("languageTimeZone"), languageAndZone(stage.evidence?.conditions?.locale, stage.evidence?.conditions?.timeZone))}
    ${field(appMessage("queueTime"), measure(stage.queueWaitMs, "ms"))}
    ${field(appMessage("inputs"), measure(stage.sourcePrepareMs, "ms"))}
    ${field(appMessage("validating"), measure(stage.validationMs, "ms"))}
    ${field(appMessage("converting"), measure(stage.rendererMs, "ms"))}
    ${field(appMessage("publicationTime"), measure(stage.publicationMs, "ms"))}
    ${Object.entries(stage.runtimePhaseSeconds ?? {})
      .map(([name, value]) => {
        const label = phases[name];
        return label ? field(label, measure(value, "s")) : "";
      })
      .join("")}
    ${field("CPU", measure(sample?.cpuUsageUs, "µs"))}
    ${field(appMessage("peakMemory"), measure(sample?.memoryPeakBytes, "B"))}
    ${field(appMessage("dataRead"), measure(sample?.ioReadBytes, "B"))}
    ${field(appMessage("dataWritten"), measure(sample?.ioWriteBytes, "B"))}
    `.trim();
  const digest = hashDetails(
    stage.evidence?.conditions?.runtimeDigest,
    "TeX SHA-256",
  );
  if (!rows && !digest && !stage.evidence?.telemetryTruncated) return "";
  return `<section><h3>${escape(stage.stage.toUpperCase())} <span class="small muted">#${escape(stage.generation)}</span></h3>
    ${rows ? `<dl class="details num">${rows}</dl>` : ""}${digest}${stage.evidence?.telemetryTruncated ? `<p class="muted small">${m("recordTruncated")}</p>` : ""}</section>`;
}

function pdfInspection(value: Manifest) {
  const quality = value.production?.qualityReport;
  const check = quality?.structure;
  if (!check) return { badge: "", section: "" };
  const failed = check.status === "failed";
  const review = check.status === "requires_review";
  const label = m(
    check.status === "not_checked"
      ? "pdfCheckUnavailable"
      : check.status === "passed"
        ? "pdfCheckPassed"
        : failed
          ? "pdfCheckFailed"
          : "pdfCheckReview",
  );
  const badge =
    failed || review
      ? ` <span class="state big" data-icon="${failed ? "failure" : "warning"}">${label}</span>`
      : "";
  const notice = failed
    ? ' class="notice bad"'
    : review
      ? ' class="notice warn"'
      : "";
  const section = `<section${notice}><h3>${m("pdfStructureCheck")}</h3><p><strong>${label}</strong></p>
  ${check.reasons.map((line) => `<p><bdi>${escape(line)}</bdi></p>`).join("")}
  ${check.truncated ? `<p class="muted small">${m("recordTruncated")}</p>` : ""}
  ${review ? `<p>${m("pdfReviewNotice")}</p>` : ""}
  ${failed ? `<p>${m(quality.inspectorVersion < 8 ? "pdfCheckLegacy" : "pdfStructureNotice")}</p>` : ""}</section>`;
  return { badge, section };
}

function overview(value: Manifest) {
  const timing = value.recordedTiming;
  const technical = [
    dateField(appMessage("queuedTime"), timing.queuedAt),
    dateField(appMessage("startedTime"), timing.startedAt),
  ].join("");
  return `<div class="grid">
  <section><h3>${m("inputs")}</h3><dl class="details">
  ${field(appMessage("document"), value.entrypoint)}
  ${field(appMessage("kind"), value.inputKind === "source_zip" ? "ZIP" : value.inputKind === "draft_manifest" ? appMessage("draftInput") : null)}
  ${field(appMessage("outputFormat"), value.outputs.join(" + ").toUpperCase())}
  </dl>${hashDetails(value.inputSha256)}</section>
  <section><h3>${m("renderingEnvironment")}</h3><dl class="details">
  ${field(appMessage("engine"), formatEngine(value.engine))}
  ${field(appMessage("currentEnvironment"), value.production?.runtimeSelection === "configured" ? appMessage("pdfSame") : value.production?.runtimeSelection === "different_runtime" ? appMessage("pdfChanged") : null)}
  ${field(appMessage("rendererVersion"), value.production?.rendererVersion)}
  </dl>${hashDetails(value.runtimeDigest, "TeX SHA-256")}${hashDetails(value.canonicalPdf?.sha256 ?? value.pdfSha256, "PDF SHA-256")}</section>
  <section data-dated><h3>${m("date")}</h3><dl class="details">
  ${dateField(appMessage("createdTime"), timing.createdAt)}
  ${dateField(appMessage("finishedTime"), timing.finishedAt)}
  ${profile("requestedDate", value.reproducibility)}
  </dl></section></div>
  <div class="grid">${value.workerObservations.map(timings).join("")}
  </div>${technical ? `<details><summary>${m("technicalInfo")}</summary><dl class="details">${technical}</dl></details>` : ""}`;
}

type FontItem = FontEvidence[keyof FontEvidence]["items"][number];
function fontRow(font: FontItem) {
  const info =
    "id" in font
      ? [font.version ? escape(font.version) : m("notRecorded")]
      : [
          m(font.embedded ? "fontEmbedded" : "fontExternal"),
          ...(font.subset
            ? [m("fontSubset")]
            : font.embedded
              ? [m("fontFull")]
              : []),
        ];
  return `<bdi>${escape(font.name)}</bdi> (${info.join(", ")})`;
}

export function fontComparison(diff?: FontDiff) {
  if (!diff) return "";
  function section(
    title: string,
    group: FontDiff[keyof FontDiff],
    unchanged: AppMessage,
  ) {
    const rows: string[] = [];
    for (const side of ["before", "after"] as const) {
      if (group[side] !== "recorded")
        rows.push(
          m(side === "before" ? "otherPdf" : "currentPdf") +
            ": " +
            m(group[side] === "partial" ? "recordTruncated" : "notRecorded"),
        );
    }
    for (const font of group.added)
      rows.push(m("fontAdded") + ": " + fontRow(font));
    for (const font of group.removed)
      rows.push(m("fontRemoved") + ": " + fontRow(font));
    for (const { before, after } of group.changed)
      rows.push(
        m("fontChanged") +
          " (" +
          m("otherPdf") +
          " → " +
          m("currentPdf") +
          "): " +
          fontRow(before) +
          " → " +
          fontRow(after),
      );
    if (!rows.length) rows.push(m(unchanged));
    return `<h3>${title}</h3><ul class="files">${rows.map((row) => `<li>${row}</li>`).join("")}</ul>`;
  }
  return (
    section(m("fonts") + " (PDF)", diff.pdf, "pdfFontDetailsSame") +
    section(m("pinnedFonts"), diff.pinned, "pdfSame")
  );
}

// All lists share an offset, but each can end or be truncated independently.
function collections(value: Manifest) {
  const groups: {
    title: AppMessage;
    suffix: string;
    supplied: boolean;
    truncated?: boolean | undefined;
    rows?: string[] | undefined;
  }[] = [
    {
      title: "inputs",
      suffix: "",
      supplied: false,
      truncated: value.inputFiles?.truncated,
      rows: value.inputFiles?.files.map(
        (file) => `<bdi>${escape(file.path)}</bdi>${hashDetails(file.sha256)}`,
      ),
    },
    ...value.workerObservations.map((stage) => ({
      title: "texResources" as const,
      suffix: stage.stage.toUpperCase(),
      supplied: true,
      truncated: stage.recorderResources?.truncated,
      rows: stage.recorderResources?.items.map((item) => {
        const inventory = item.inventory;
        const source =
          item.scope === "source"
            ? `<span>${m("inputs")}</span>`
            : inventory?.state === "installed"
              ? `<span>${escape(inventory.packageId)}</span><span>TeX Live r${escape(inventory.texLiveRevision)}</span>`
              : "";
        return `<bdi>${escape(item.path)}</bdi>${source}`;
      }),
    })),
    {
      title: "fonts",
      suffix: "PDF",
      supplied: true,
      ...(value.fontEvidence
        ? {
            truncated: value.fontEvidence.pdf.status === "partial",
            rows:
              value.fontEvidence.pdf.status === "not_recorded"
                ? [m("notRecorded")]
                : value.fontEvidence.pdf.items.map(fontRow),
          }
        : value.pdfFontResources?.status === "observed" && {
            truncated: value.pdfFontResources.truncated,
            rows: value.pdfFontResources.items.map(
              (font) => `<bdi>${escape(font.name)}</bdi>`,
            ),
          }),
    },
    {
      title: "pinnedFonts",
      suffix: "",
      supplied: false,
      rows:
        value.fontEvidence?.pinned.status === "recorded"
          ? value.fontEvidence.pinned.items.map(fontRow)
          : [m("notRecorded")],
    },
    {
      title: "conversionResult",
      suffix: "",
      supplied: false,
      rows: value.artifacts.map(
        (file) =>
          `<bdi>${escape(file.relativePath)}</bdi><span class="num r">${formatBytes(file.size)}</span>${hashDetails(file.sha256)}`,
      ),
    },
  ];
  return groups;
}

export function productionDetails(
  fetcher: Fetcher,
  id: string,
  names?: ReturnType<typeof pinnedNames>,
) {
  const details = document.createElement("details");
  const title = m("productionDetails");
  details.className = "production";
  details.innerHTML = `<summary>${title}</summary>
    <div class="stack"><div class="actions"><a class="btn" download="${escape(id)}-manifest.json" href="/app/api/v1/jobs/${encodeURIComponent(id)}/manifest">${m("saveJson")}</a></div>
    <div class="stack" data-records></div><div class="actions"><button class="btn" hidden>${m("fontMore")}</button><span role="status"></span></div></div>`;
  const more = required(details.querySelector("button"), "button"),
    summary = required(details.querySelector("summary"), "summary"),
    status = required(details.querySelector("[role=status]"), "status"),
    content = required(
      details.querySelector<HTMLElement>("[data-records]"),
      "records",
    );
  let offset: number | null = 0,
    signature = "";
  async function load() {
    if (offset === null || more.disabled) return;
    more.disabled = true;
    status.textContent = appMessage("loading");
    try {
      const value = await readManifest(fetcher, id, offset);
      const identity = JSON.stringify([
        value.canonicalPdf,
        value.production?.qualityReport,
        value.workerObservations.map((s) => [s.stage, s.generation]),
      ]);
      if (offset && signature !== identity) {
        offset = 0;
        summary.innerHTML = title;
        content.replaceChildren();
        throw new Error(appMessage("changed"));
      }
      signature = identity;
      const groups = collections(value);
      if (!offset) {
        const inspection = pdfInspection(value);
        summary.innerHTML = title + inspection.badge;
        content.innerHTML =
          inspection.section +
          overview(value) +
          groups
            .map(
              (
                group,
              ) => `<section><h3>${m(group.title)}${group.suffix ? ` <span class="small muted">${escape(group.suffix)}</span>` : ""}</h3>
        ${group.supplied ? `<p class="muted small">${m("documentSupplied")}</p>` : ""}
        ${group.truncated ? `<p class="muted small">${m("recordTruncated")}</p>` : ""}
        <ul class="files${group.title === "fonts" || group.title === "pinnedFonts" ? "" : " attributes"}"></ul></section>`,
            )
            .join("");
      }
      const lists = content.querySelectorAll("ul");
      let firstNew: HTMLElement | null = null;
      for (const [index, group] of groups.entries()) {
        const list = required(lists[index], "list");
        const rows = group.rows ?? [];
        if (!offset || rows.length)
          required(list.parentElement, "record group").hidden =
            !rows.length && !group.truncated;
        const start = list.children.length;
        list.insertAdjacentHTML(
          "beforeend",
          rows.map((row) => `<li>${row}</li>`).join(""),
        );
        if (
          names &&
          group.title === "pinnedFonts" &&
          value.fontEvidence?.pinned.status === "recorded"
        ) {
          for (const [
            index,
            font,
          ] of value.fontEvidence.pinned.items.entries()) {
            const label = list.children[start + index]?.querySelector("bdi");
            if (label) names.bind(label, font);
          }
        }
        if (offset && !firstNew && rows.length)
          firstNew = list.querySelector<HTMLElement>(
            `li:nth-child(${start + 1})`,
          );
      }
      if (firstNew && details.open) {
        firstNew.tabIndex = -1;
        firstNew.focus();
      }
      if (offset) status.textContent = appMessage("loadedRecords");
      else status.textContent = "";
      offset = value.page?.nextOffset ?? null;
      more.hidden = offset === null;
    } catch (error) {
      status.textContent = "";
      more.hidden = false;
      showError(error);
    } finally {
      more.disabled = false;
    }
  }
  details.ontoggle = () => {
    if (details.open && !content.childElementCount) void load();
  };
  more.onclick = () => void load();
  return details;
}
