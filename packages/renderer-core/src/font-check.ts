import { isDeepStrictEqual } from "node:util";
import {
  fontEngines,
  type FontCheckRequest,
  type fontCheckResponseSchema,
  fontCheckDiagnosisSchema,
  type fontReportSchema,
} from "@latex-renderer/contracts";
import {
  assertDistinctFontFaces,
  verifyStorageFile,
  type FontFace,
  type ProjectActor,
  type RendererDatabase,
} from "@latex-renderer/database";
import { AppError, nowIso } from "@latex-renderer/shared";
import { readValidatedSourceFile } from "@latex-renderer/zip-validation";
import {
  fontFaceAliases,
  fontFamilyKey as key,
} from "./document-requirements.js";
import { RendererEnvironment } from "./environment.js";
import {
  fontRequests,
  metricCommand,
  specCommand,
  unsupported,
} from "./font-requests.js";
import {
  localFontDiagnosis,
  type LocalFontEvidence,
  type RequestEvidence,
} from "./local-font-diagnosis.js";
import { RendererSavedSources } from "./saved-sources.js";
import type { RendererSourceStore } from "./source-store.js";

type Report = ReturnType<typeof fontReportSchema.parse>;

export async function checkFonts(
  deps: {
    database: RendererDatabase;
    environmentRoot?: string | undefined;
    rendererVersion: string;
  },
  sources: RendererSourceStore,
  actor: ProjectActor,
  input: FontCheckRequest,
): Promise<ReturnType<typeof fontCheckResponseSchema.parse>> {
  const { report, local } = await inspectDocumentFonts(
    deps,
    sources,
    actor.userId,
    input,
    fontDocument(deps.database, sources, actor, input),
  );
  return input.diagnosis
    ? { ...report, diagnosis: readOnlyDiagnosis(report, local) }
    : report;
}

export function fontDocument(
  db: RendererDatabase,
  sources: RendererSourceStore,
  actor: ProjectActor,
  input: FontCheckRequest,
) {
  const { userId } = actor;
  const revision = "revisionId" in input;
  const { source, engine, entrypoint } = revision
    ? new RendererSavedSources(db, sources).revisionSource(
        actor,
        input.projectId,
        input.revisionId,
      )
    : {
        ...input,
        source: db.sources.getOwnedReady(
          input.sourceId,
          userId,
          nowIso(),
          actor.type === "service_account" ? actor.id : "",
        ),
      };
  if (!source)
    throw new AppError("SOURCE_NOT_FOUND", "Source does not exist", 404);
  const paths = new Set(db.sources.paths(source));
  if (!paths.has(entrypoint))
    throw new AppError(
      "SOURCE_FILE_NOT_FOUND",
      "Source file does not exist",
      404,
    );
  return { source, engine, entrypoint, paths };
}

export function fontSelection(
  db: RendererDatabase,
  userId: string,
  input: FontCheckRequest,
) {
  const pins =
    "revisionId" in input
      ? db.fonts.revisionSelection(input.revisionId, userId)
      : undefined;
  const ids = pins
    ? [...pins.fonts.keys()]
    : "fontIds" in input
      ? (input.fontIds ?? [])
      : [];
  return { pins: pins?.fonts, ids, recorded: pins?.recorded ?? true };
}

function registrations(
  db: RendererDatabase,
  userId: string,
  input: FontCheckRequest,
  engine: Report["engine"],
  names: Set<string>,
) {
  const { pins, ids } = fontSelection(db, userId, input);
  const candidates: (Omit<Report["candidates"][number], "face"> & {
    face: FontFace;
  })[] = [];
  const byName = new Map<string, number[]>();
  const seen = new Set<string>();
  const representatives = new Map<string, string>();
  const incompatible = new Set<string>();
  let incomplete = false;
  function add(font: ReturnType<typeof db.fonts.inspect>) {
    const { id, origin, filename, version, licenseName, scope, state, sha256 } =
      font;
    if (seen.has(id)) return true;
    seen.add(id);
    // Admission checks the whole file, including other faces in a collection.
    const engines = fontEngines(font.faces);
    if (
      (engine !== "lualatex" && engine !== "xelatex") ||
      (engines && !engines.includes(engine))
    )
      incompatible.add(id);
    for (const face of font.faces) {
      const aliases = fontFaceAliases(filename, face);
      const matches = [...aliases].filter((alias) => names.has(alias));
      if (!matches.length) continue;
      if (candidates.length >= 64) return false;
      // A report can list 64 candidates. Keep licence bodies in font details.
      const summary = { ...face };
      delete summary.licenseText;
      const index =
        candidates.push({
          id,
          origin,
          filename,
          version,
          licenseName,
          scope,
          state,
          sha256,
          face: summary,
          selected: representatives.has(id),
        }) - 1;
      for (const alias of matches) {
        const list = byName.get(alias) ?? [];
        list.push(index);
        byName.set(alias, list);
      }
    }
    return true;
  }
  const selected = [];
  for (const id of new Set(ids)) {
    let files;
    try {
      const first = pins ? pins.get(id) : db.fonts.inspect(userId, id);
      if (first) files = db.fonts.selectionFiles(userId, first, !!pins);
    } catch (error) {
      if (!(error instanceof AppError && error.code === "FONT_NOT_FOUND"))
        throw error;
    }
    if (!files) selected.push({ id, font: undefined });
    else
      for (const font of files) {
        representatives.set(font.id, id);
        selected.push({ id, font });
        if (!add(font)) incomplete = true;
      }
  }
  let after = "";
  while (names.size && !incomplete) {
    const page = db.fonts.list(userId, after);
    if (!page.every(add)) {
      incomplete = true;
      break;
    }
    if (page.length < 50) break;
    if (seen.size >= 1000) {
      incomplete = true;
      break;
    }
    after = page.at(-1)?.id ?? "";
  }
  return {
    selected,
    candidates,
    byName,
    incompatible,
    incomplete,
    representatives,
  };
}

export async function inspectDocumentFonts(
  deps: Parameters<typeof checkFonts>[0],
  sources: RendererSourceStore,
  userId: string,
  input: FontCheckRequest,
  document: ReturnType<typeof fontDocument>,
) {
  const { database: db } = deps;
  const { source, engine, entrypoint, paths } = document;
  const limits = sources.zipLimits();
  const scan = await fontRequests(
    entrypoint,
    paths,
    async (path) => {
      const data = await readValidatedSourceFile(
        sources.sourcePath(source),
        path,
        {
          ...limits,
          maxFileBytes: Math.min(limits.maxFileBytes, 1024 * 1024),
        },
      );
      return new TextDecoder("utf8", { fatal: true }).decode(data);
    },
    input.diagnosis !== undefined,
  );
  const root = deps.environmentRoot ?? "/var/lib/latex-renderer/environment";
  const environment = new RendererEnvironment(
    root,
    deps.rendererVersion,
    sources.resourceLimits,
    0,
  );
  const inventory = environment.requirements;
  const capabilities = await environment.verifiedCapabilities();
  const engineMissing =
    capabilities.engineVerification === "verified" &&
    !capabilities.engines.includes(engine);
  const names = new Set(
    scan.requests.flatMap((r) => (r.name ? [key(r.name)] : [])),
  );
  const characters = input.diagnosis?.characters;
  const imports = scan.requests.map((item) =>
    relatedPackage(item, entrypoint, scan.packages),
  );
  const packages = new Set(imports.filter((name) => name !== undefined));
  const checked = await inventory.check(
    [
      ...[...names].map((name) => ({
        kind: "font" as const,
        name,
        ...(characters && { characters }),
      })),
      ...[...packages].map((name) => ({ kind: "package" as const, name })),
    ],
    { requireUniqueFace: !!characters },
  );
  const runtime = new Map(
    checked.items
      .filter((item) => item.kind === "font")
      .map((item) => [item.name, item] as const),
  );
  const requirements = new Map(
    checked.items
      .filter((item) => item.kind === "package")
      .map((item) => [item.name, item] as const),
  );
  const { metrics, definitions } = await inventory.texFontFiles();
  const readRegistrations = () =>
    db.readSnapshot(() => registrations(db, userId, input, engine, names));
  const observed = readRegistrations();
  const { candidates, byName, incompatible, incomplete } = observed;
  const selectionIssues: Report["selectionIssues"] = [];
  let total = 0,
    files = 0;
  for (const { id, font } of observed.selected) {
    if (font) {
      total += font.size;
      files++;
    }
    if (selectionIssues.some((issue) => issue.id === id)) continue;
    if (!font) {
      selectionIssues.push({ id, reason: "missing_or_inaccessible" });
      continue;
    }
    if (font.state !== "ready")
      selectionIssues.push({ id, reason: "disabled" });
    else if (files > 64 || total > 64 * 1024 ** 2)
      selectionIssues.push({ id, reason: "size_limit" });
    else {
      try {
        await verifyStorageFile(
          sources.storageRoot,
          "fonts/" + font.sha256,
          font,
          "Font",
        );
        if (incompatible.has(font.id))
          selectionIssues.push({ id, reason: "unsupported_engine" });
      } catch {
        selectionIssues.push({ id, reason: "missing_or_damaged" });
      }
    }
  }
  const unavailable = selectionIssues.map((issue) => issue.id);
  const items = scan.requests.map((request): Report["items"][number] => {
    const name = key(request.name ?? "");
    const command = request.command.split(".")[0] ?? "";
    if (metricCommand(command)) {
      const metric = /^\\(font|jfont|tfont)$/.test(command);
      const file = request.name ?? "";
      const encodings = request.encoding
        ? [key(request.encoding)]
        : /^(?:\\kanjifamily|\\[mg][ct]default)$/.test(command)
          ? engine === "uplatex"
            ? ["jy2", "jt2"]
            : ["jy1", "jt1"]
          : ["ot1", "t1", "tu", "oml", "oms"];
      const found = metric
        ? metrics.has(file.endsWith(".tfm") ? file : file + ".tfm")
        : encodings.some((prefix) => definitions.has(prefix + name + ".fd"));
      const known = metric
        ? metrics.size > 0
        : !!request.encoding && definitions.size > 0;
      const state = !name
        ? "not_checked"
        : found
          ? "installed"
          : known
            ? "not_found"
            : "not_checked";
      return {
        ...request,
        candidates: [],
        runtime: state,
        status: !name
          ? "not_checked"
          : engineMissing || unsupported(command, engine)
            ? "unsupported_engine"
            : found
              ? "available"
              : known
                ? "missing"
                : "not_checked",
      };
    }
    const indexes = (byName.get(name) ?? []).filter(
      (index) =>
        request.faceIndex === undefined ||
        candidates[index]?.face.index === request.faceIndex,
    );
    const matches = indexes.flatMap((i) => candidates[i] ?? []);
    const observation = runtime.get(name);
    const state = observation?.state;
    // A sample can fail even when the family is present in the legacy report.
    const installed =
      state === "installed" ||
      observation?.evidence === "fontconfig_face_and_charset";
    const selected = matches.filter((c) => c.selected);
    const ready = matches.filter((c) => c.state === "ready");
    const usable = ready.filter((c) => !incompatible.has(c.id));
    const active = selected.length ? selected : usable;
    function resolve(): Report["items"][number]["status"] {
      if (!name || incomplete) return "not_checked";
      if (engineMissing || unsupported(command, engine))
        return "unsupported_engine";
      if (selected.some((c) => incompatible.has(c.id)))
        return "unsupported_engine";
      if (
        selected.some((c) =>
          unavailable.includes(observed.representatives.get(c.id) ?? c.id),
        )
      )
        return "no_permission";
      if (installed && usable.length) return "ambiguous";
      if (installed) return "available";
      if (!ready.length && matches.length) return "no_permission";
      // Never suggest a new version as the resolution of a stale pin.
      if (unavailable.length && !selected.length) return "not_checked";
      if (active.length > 1) {
        if (!selected.length || active.some((c) => key(c.filename) === name))
          return "ambiguous";
        try {
          assertDistinctFontFaces(
            active.map((c) => ({ filename: c.filename, faces: [c.face] })),
          );
        } catch {
          return "ambiguous";
        }
      }
      if (usable.length) return "available";
      if (ready.length) return "unsupported_engine";
      if (request.faceIndex !== undefined) return "not_checked";
      return state === "not_found" ? "missing" : "not_checked";
    }
    const status = resolve();
    return {
      ...request,
      candidates: indexes,
      status,
      runtime: installed
        ? "installed"
        : state === "not_found"
          ? "not_found"
          : "not_checked",
    };
  });
  const report: Report = {
    engine,
    items,
    candidates,
    unavailable,
    selectionIssues,
    truncated: scan.truncated || incomplete,
  };
  const requests = new Map<number, RequestEvidence>();
  if (input.diagnosis) {
    for (const [index, item] of items.entries()) {
      const name = imports[index];
      const packageRequirement = name && requirements.get(name);
      const coverage = characters && item.name && runtime.get(key(item.name));
      requests.set(index, {
        ...(packageRequirement && { packageRequirement }),
        ...(coverage && { coverage }),
      });
    }
  }
  return {
    selected: observed.selected.flatMap(({ font }) =>
      font
        ? [{ id: font.id, output: { sha256: font.sha256, size: font.size } }]
        : [],
    ),
    report,
    local: { runtimeDigest: inventory.configuredDigest, requests },
    verifiedEngine:
      capabilities.engineVerification === "verified" && !engineMissing,
    registrationsCurrent: () =>
      isDeepStrictEqual(observed, readRegistrations()),
  };
}

function relatedPackage(
  item: Pick<Report["items"][number], "path" | "command" | "line" | "name">,
  entrypoint: string,
  packages: ReadonlyMap<string, number>,
) {
  if (!item.name || item.path !== entrypoint) return;
  const command = item.command.split(".")[0] ?? "";
  if (!specCommand(command)) return;
  const name = command.startsWith("\\setmathfont")
    ? "unicode-math"
    : command.includes("CJK")
      ? "xeCJK"
      : command.includes("j")
        ? "luatexja-fontspec"
        : "fontspec";
  if ((packages.get(name) ?? Infinity) < item.line) return name;
}

// F1 catalogue and F2 readiness belong only in the server's per-check
// evidence maps. Neither is available from registration metadata.
function readOnlyDiagnosis(report: Report, evidence: LocalFontEvidence) {
  const diagnosis = localFontDiagnosis(report, evidence);
  return fontCheckDiagnosisSchema.parse({
    truncated: diagnosis.truncated,
    items: diagnosis.items.map(({ state, guidance, coverage }) => {
      if (
        state === "unselected" ||
        guidance?.action === "select" ||
        guidance?.action === "acquire"
      )
        return { state: "not_checked", guidance: { action: "not_checked" } };
      return {
        state,
        ...(guidance && { guidance }),
        ...(coverage && { coverage }),
      };
    }),
  });
}
