import {
  fontEngines,
  type FontCheck,
  type fontReportSchema,
} from "@latex-renderer/contracts";
import {
  assertDistinctFontFaces,
  revisionFontIds,
  verifyStorageFile,
  type FontFace,
  type ProjectActor,
  type RendererDatabase,
} from "@latex-renderer/database";
import { AppError, nowIso } from "@latex-renderer/shared";
import { readValidatedSourceFile } from "@latex-renderer/zip-validation";
import { DocumentRequirementInventory } from "./document-requirements.js";
import { RendererEnvironment } from "./environment.js";
import { fontRequests, metricCommand, unsupported } from "./font-requests.js";
import { RendererSavedSources } from "./saved-sources.js";
import type { RendererSourceStore } from "./source-store.js";

type Report = ReturnType<typeof fontReportSchema.parse>;
const key = (value: string) => value.normalize("NFC").toLowerCase();

export async function checkFonts(
  deps: {
    database: RendererDatabase;
    environmentRoot?: string | undefined;
    rendererVersion: string;
  },
  sources: RendererSourceStore,
  actor: ProjectActor,
  input: FontCheck,
): Promise<Report> {
  const { database: db } = deps;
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
  const limits = sources.zipLimits();
  const scan = await fontRequests(entrypoint, paths, async (path) => {
    const data = await readValidatedSourceFile(
      sources.sourcePath(source),
      path,
      {
        ...limits,
        maxFileBytes: Math.min(limits.maxFileBytes, 1024 * 1024),
      },
    );
    return new TextDecoder("utf8", { fatal: true }).decode(data);
  });
  const root = deps.environmentRoot ?? "/var/lib/latex-renderer/environment";
  const inventory = new DocumentRequirementInventory(
    root,
    deps.rendererVersion,
  );
  const environment = new RendererEnvironment(
    root,
    deps.rendererVersion,
    sources.resourceLimits,
    0,
  );
  const capabilities = await environment.verifiedCapabilities();
  const engineMissing =
    capabilities.engineVerification === "verified" &&
    !capabilities.engines.includes(engine);
  const names = new Set(
    scan.requests.flatMap((r) => (r.name ? [key(r.name)] : [])),
  );
  const checked = await inventory.check(
    [...names].map((name) => ({ kind: "font", name })),
  );
  const runtime = new Map(
    checked.items.map((item) => [item.name, item.state] as const),
  );
  const { metrics, definitions } = await inventory.texFontFiles();
  const ids = revision
    ? revisionFontIds(db, input.revisionId)
    : (input.fontIds ?? []);
  const selectionIssues: Report["selectionIssues"] = [];
  const candidates: (Omit<Report["candidates"][number], "face"> & {
    face: FontFace;
  })[] = [];
  const byName = new Map<string, number[]>();
  const seen = new Set<string>();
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
      const aliases = new Set(
        [
          filename,
          face.family,
          face.legacyFamily ?? face.family,
          face.postScriptName,
        ].map(key),
      );
      const matches = [...aliases].filter((alias) => names.has(alias));
      if (!matches.length) continue;
      if (candidates.length >= 64) return false;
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
          face,
          selected: ids.includes(id),
        }) - 1;
      for (const alias of matches) {
        const list = byName.get(alias) ?? [];
        list.push(index);
        byName.set(alias, list);
      }
    }
    return true;
  }
  let total = 0;
  for (const id of new Set(ids)) {
    let font;
    try {
      font = db.fonts.inspect(userId, id);
    } catch (error) {
      if (!(error instanceof AppError && error.code === "FONT_NOT_FOUND"))
        throw error;
      selectionIssues.push({ id, reason: "missing_or_inaccessible" });
      continue;
    }
    if (!add(font)) incomplete = true;
    total += font.size;
    if (font.state !== "ready")
      selectionIssues.push({ id, reason: "disabled" });
    else if (total > 64 * 1024 ** 2)
      selectionIssues.push({ id, reason: "size_limit" });
    else {
      try {
        await verifyStorageFile(
          sources.storageRoot,
          "fonts/" + font.sha256,
          font,
          "Font",
        );
        if (incompatible.has(id))
          selectionIssues.push({ id, reason: "unsupported_engine" });
      } catch {
        selectionIssues.push({ id, reason: "missing_or_damaged" });
      }
    }
  }
  const unavailable = selectionIssues.map((issue) => issue.id);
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
    const state = runtime.get(name);
    const installed = state === "installed";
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
      if (selected.some((c) => unavailable.includes(c.id)))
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
  return {
    engine,
    items,
    candidates,
    unavailable,
    selectionIssues,
    truncated: scan.truncated || incomplete,
  };
}
