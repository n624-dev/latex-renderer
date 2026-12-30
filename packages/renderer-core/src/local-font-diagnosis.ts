import {
  documentProbeCharacters,
  type fontReportSchema,
} from "@latex-renderer/contracts";
import {
  fontGuidanceSchema,
  type FontAvailability,
  type FontCatalogueEntry,
  type FontGuidance,
} from "@latex-renderer/contracts/font-supply";
import {
  fontFaceAliases,
  fontFamilyKey as key,
  type DocumentRequirementInventory,
} from "./document-requirements.js";
import { metricCommand, specCommand, unsupported } from "./font-requests.js";
import type { RemoteRenderDiagnostics } from "./render-diagnostics.js";

type Report = ReturnType<typeof fontReportSchema.parse>;
type Item = Report["items"][number];
type Face = FontCatalogueEntry["faces"][number];
type InventoryItem = Awaited<
  ReturnType<DocumentRequirementInventory["check"]>
>["items"][number];

export interface RequestEvidence {
  // Only literal constraints, never guesses from a family name.
  face?: Partial<Pick<Face, "weight" | "style" | "postScriptName">>;
  catalogue?: { entries: readonly FontCatalogueEntry[]; complete: boolean };
  packageRequirement?: InventoryItem;
  coverage?: InventoryItem;
}

export interface LocalFontEvidence {
  runtimeDigest: string | null;
  // Both maps are scoped to this one authorized check.
  requests?: ReadonlyMap<number, RequestEvidence>;
  readiness?: ReadonlyMap<number, FontAvailability>;
}

interface Finding {
  state:
    | Item["status"]
    | "unselected"
    | "tex_environment"
    | "missing_glyphs"
    | "missing_style";
  guidance?: FontGuidance;
  coverage?: {
    checked: number;
    missingCodePoints: string[];
    uncheckedCodePoints: string[];
  };
}

const unchecked = (): Finding => ({
  state: "not_checked",
  guidance: { action: "not_checked" },
});
const conflict = (): Finding => ({
  state: "ambiguous",
  guidance: { action: "choose" },
});

// Only the primary request requires a MATH table. Neither catalogue
// metadata nor Runtime character coverage verifies that table.
function requiresMath(item: Item) {
  return item.command === "\\setmathfont";
}

function matches(
  item: Item,
  filename: string,
  face: Face & { legacyFamily?: string | undefined },
  constraint: RequestEvidence["face"],
) {
  const name = key(item.name ?? "");
  return (
    (item.faceIndex === undefined || item.faceIndex === face.index) &&
    fontFaceAliases(filename, face).has(name) &&
    (constraint?.weight === undefined || constraint.weight === face.weight) &&
    (constraint?.style === undefined ||
      key(constraint.style) === key(face.style)) &&
    (constraint?.postScriptName === undefined ||
      constraint.postScriptName === face.postScriptName)
  );
}

function catalogueFinding(
  item: Item,
  engine: "lualatex" | "xelatex",
  evidence: RequestEvidence,
): Finding {
  const page = evidence.catalogue;
  if (!page?.complete || page.entries.length > 64)
    return { state: "missing", guidance: { action: "not_checked" } };
  let match: Extract<FontGuidance, { action: "acquire" }> | undefined;
  for (const entry of page.entries) {
    // A document cannot request a Fontsource operation. A mixed page
    // must not turn a conflict into a unique acquisition suggestion.
    if (entry.source.source === "fontsource") return unchecked();
    if (entry.faces.length > 32) return unchecked();
    for (const face of entry.faces) {
      if (!matches(item, entry.filename, face, evidence.face)) continue;
      if (match) return conflict();
      match = { action: "acquire", entry, faceIndex: face.index };
    }
  }
  if (!match) return { state: "missing" };
  if (!match.entry.engines.includes(engine))
    return { state: "unsupported_engine" };
  if (requiresMath(item))
    return { state: "missing", guidance: { action: "not_checked" } };
  return { state: "missing", guidance: match };
}

// Inventory coverage describes isolated characters on a Runtime family/style.
// It cannot establish coverage for a registration, collection index or MATH.
function runtimeFinding(item: Item, evidence: RequestEvidence): Finding {
  const result = evidence.coverage;
  if (
    item.faceIndex !== undefined ||
    evidence.face?.weight !== undefined ||
    evidence.face?.postScriptName
  )
    return unchecked();
  if (!result)
    return requiresMath(item) || evidence.face?.style
      ? unchecked()
      : { state: "available" };
  if (
    result.kind !== "font" ||
    key(result.name) !== key(item.name ?? "") ||
    result.postScriptName ||
    key(result.style ?? "") !== key(evidence.face?.style ?? "")
  )
    return unchecked();
  if (
    result.state === "missing_style" &&
    result.evidence === "runtime_font_inventory"
  )
    return { state: "missing_style" };
  if (
    result.evidence !== "fontconfig_face_and_charset" ||
    !("missingCodePoints" in result)
  )
    return unchecked();
  const missingCodePoints = result.missingCodePoints;
  const uncheckedCodePoints = result.uncheckedCodePoints ?? [];
  if (
    !Array.isArray(missingCodePoints) ||
    missingCodePoints.length > 100 ||
    uncheckedCodePoints.length > 100 ||
    (result.characters?.length ?? 0) > 100
  )
    return unchecked();
  const checked = documentProbeCharacters(result.characters).filter(
    (point) => point.isolated,
  ).length;
  const coverage = { checked, missingCodePoints, uncheckedCodePoints };
  if (missingCodePoints.length)
    return {
      state: "missing_glyphs",
      coverage,
      ...(requiresMath(item) && {
        guidance: { action: "not_checked" as const },
      }),
    };
  if (
    requiresMath(item) ||
    uncheckedCodePoints.length ||
    result.state !== "installed"
  )
    return { ...unchecked(), coverage };
  return { state: "available", coverage };
}

function diagnoseItem(
  report: Report,
  item: Item,
  evidence: RequestEvidence,
  local: LocalFontEvidence,
): Finding {
  const { engine } = report;
  const command = item.command.split(".")[0] ?? "";
  if (!item.name || item.name.length > 200 || item.candidates.length > 64)
    return unchecked();
  if (item.status === "unsupported_engine" || unsupported(command, engine))
    return { state: "unsupported_engine" };
  if (item.status === "no_permission") return { state: "no_permission" };
  const requirement = evidence.packageRequirement;
  if (requirement) {
    if (
      requirement.kind !== "package" ||
      requirement.evidence !== "runtime_inventory"
    )
      return unchecked();
    if (requirement.state === "not_found") {
      const choice = fontGuidanceSchema.safeParse({
        action: "tex_environment",
        packageId: requirement.name,
      });
      return choice.success
        ? { state: "tex_environment", guidance: choice.data }
        : unchecked();
    }
    if (requirement.state !== "installed") return unchecked();
  }
  if (metricCommand(command)) {
    if (item.status === "missing") return { state: "tex_environment" };
    return item.status === "available" ? { state: "available" } : unchecked();
  }
  if (!specCommand(command) || item.status === "not_checked")
    return unchecked();
  if (engine !== "lualatex" && engine !== "xelatex")
    return { state: "unsupported_engine" };
  if (report.unavailable.length || report.selectionIssues.length)
    return unchecked();
  if (item.status === "ambiguous") return conflict();
  const exact = item.candidates.filter((index) => {
    const candidate = report.candidates[index];
    return (
      candidate &&
      matches(item, candidate.filename, candidate.face, evidence.face)
    );
  });
  if (item.runtime === "installed")
    return exact.length ? conflict() : runtimeFinding(item, evidence);
  if (item.runtime !== "not_found") return unchecked();
  if (!exact.length) {
    if (item.status !== "missing" || item.candidates.length) return unchecked();
    return catalogueFinding(item, engine, evidence);
  }
  const selected = exact.filter((i) => report.candidates[i]?.selected);
  const active = selected.length ? selected : exact;
  if (active.length !== 1) return conflict();
  const index = active[0];
  if (index === undefined) return unchecked();
  const candidate = report.candidates[index];
  if (!candidate || candidate.state !== "ready")
    return { state: "no_permission" };
  const ready = local.readiness?.get(index);
  if (
    ready?.stage !== "usable" ||
    ready.runtimeDigest !== local.runtimeDigest ||
    ready.engine !== engine ||
    ready.id !== candidate.id ||
    ready.scope !== candidate.scope ||
    ready.output.sha256 !== candidate.sha256 ||
    ready.faceIndex !== candidate.face.index
  )
    return unchecked();
  if (requiresMath(item) && candidate.face.math !== true) return unchecked();
  return candidate.selected
    ? { state: "available" }
    : { state: "unselected", guidance: { action: "select", candidate: index } };
}

// Internal only. Never serialize catalogue records into a report or MCP result.
export function localFontDiagnosis(report: Report, local: LocalFontEvidence) {
  const truncated =
    report.truncated ||
    report.items.length > 64 ||
    report.candidates.length > 64;
  return {
    truncated,
    items: report.items
      .slice(0, 64)
      .map((item, i) =>
        truncated
          ? unchecked()
          : diagnoseItem(report, item, local.requests?.get(i) ?? {}, local),
      ),
  };
}

// Log entries are untrusted observations. Keep the ordinal and omit all text.
export function logFontDiagnosis(
  diagnostics: Pick<RemoteRenderDiagnostics, "missingFonts">,
) {
  const names = diagnostics.missingFonts ?? [];
  return {
    truncated: names.length > 16,
    items: names.slice(0, 16).map((_, index) => ({ index, ...unchecked() })),
  };
}
