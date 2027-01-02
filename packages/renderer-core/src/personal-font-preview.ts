import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fontEngines, type FontCheckRequest } from "@latex-renderer/contracts";
import {
  assertDistinctFontFaces,
  verifyStorageFile,
} from "@latex-renderer/database";
import { DEFAULT_RESOURCE_LIMITS } from "@latex-renderer/shared";
import { fontDocument, inspectDocumentFonts } from "./font-check.js";
import {
  preparationSelection,
  stamp,
} from "./font-preparation-observations.js";
import { bindPersonalFontPreparation } from "./personal-font-preparation.js";
import { RendererSourceStore } from "./source-store.js";
import { specCommand } from "./font-requests.js";
import { fetchFailure } from "./font-https.js";
import type { PersonalFontToolDependencies } from "./personal-font-tool.js";
import type { InspectedFamily } from "./font-transfer.js";

const denied = () => fetchFailure("FONT_FETCH_DENIED");

// The legacy preview identifies a document. Look up a single literal family
// against the local Google catalogue. No document text is sent to a provider.
export async function personalFontPreview(
  deps: PersonalFontToolDependencies,
  actor: { userId: string; type: string; id: string },
  input: FontCheckRequest,
  authorize: () => void,
) {
  const { database: db, storageRoot, rendererVersion } = deps;
  if (!rendererVersion) throw denied();
  const limits = deps.sourceLimits ?? DEFAULT_RESOURCE_LIMITS;
  const sources = new RendererSourceStore(
    db,
    storageRoot,
    { ...limits, maxUploadBytes: deps.maxUploadBytes ?? limits.maxUploadBytes },
    deps.maxUserStorageBytes,
  );
  const document = fontDocument(db, sources, actor, input);
  const { engine, source } = document;
  if (
    source.owner_user_id !== actor.userId ||
    (engine !== "xelatex" && engine !== "lualatex")
  )
    throw denied();
  const selection = db.readSnapshot(() =>
    preparationSelection(db, actor, input, engine),
  );
  if (!selection || selection.selected.length >= 16) throw denied();
  const { selected } = selection;
  const files = () => [
    stamp(sources.sourcePath(source)),
    ...selected.map(({ output }) =>
      stamp(join(storageRoot, "fonts", output.sha256)),
    ),
  ];
  const initial = files();
  const binding = bindPersonalFontPreparation(
    db,
    sources,
    () => ({
      actor,
      ownerUserId: actor.userId,
      scope: "private",
      thirdParty: false,
      engine,
      selected,
      policy: "confirm",
      input,
    }),
    () => {
      authorize();
      return actor;
    },
    (live) =>
      isDeepStrictEqual(document, live) && isDeepStrictEqual(initial, files()),
  );
  await verifyStorageFile(
    storageRoot,
    source.storage_key,
    source,
    "Source",
    authorize,
  );
  const { report, registrationsCurrent } = await inspectDocumentFonts(
    { database: db, rendererVersion, environmentRoot: deps.environmentRoot },
    sources,
    actor.userId,
    input,
    document,
  );
  binding.requireCurrent();
  if (
    report.truncated ||
    report.selectionIssues.length ||
    !registrationsCurrent()
  )
    throw denied();
  const names = new Set(
    report.items.flatMap((item) =>
      item.name &&
      item.faceIndex === undefined &&
      !item.candidates.length &&
      (item.status === "missing" || item.status === "not_checked") &&
      specCommand(item.command.split(".")[0] ?? "")
        ? [item.name]
        : [],
    ),
  );
  const [query] = names;
  if (names.size !== 1 || !query) throw denied();
  return {
    query,
    check: binding.requireCurrent,
    validate(family: InspectedFamily) {
      const existing = selected.flatMap(({ id }) =>
        db.fonts.selectionFiles(
          actor.userId,
          db.fonts.inspect(actor.userId, id),
          false,
        ),
      );
      const incoming = family.selected.inputs.map((file) => file.inspection);
      const size =
        existing.reduce((n, f) => n + f.size, 0) +
        incoming.reduce((n, f) => n + f.output.size, 0);
      if (
        existing.length + incoming.length > 64 ||
        size > 64 * 1024 ** 2 ||
        incoming.some((file) => {
          const engines = fontEngines(file.faces);
          return engines && !engines.includes(engine);
        })
      )
        throw denied();
      assertDistinctFontFaces([...existing, ...incoming]);
    },
  };
}
