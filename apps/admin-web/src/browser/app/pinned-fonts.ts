import type { FontEvidence } from "@latex-renderer/contracts";
import { record } from "../admin/response-fields.js";
import { faceNames, fontsPath, type FontDetail } from "../font-choice.js";
import { json, type Fetcher } from "./api.js";
import { appMessage } from "./messages.js";
import type { Conversion } from "./job-actions.js";

function readFont(fetcher: Fetcher, id: string) {
  return json(fetcher, fontsPath + "/" + encodeURIComponent(id));
}

function isFace(
  value: unknown,
): value is Pick<FontDetail["faces"][number], "family" | "style"> {
  return (
    record(value) &&
    typeof value.family === "string" &&
    typeof value.style === "string"
  );
}

type Pin = FontEvidence["pinned"]["items"][number];

// One job can load its manifest before or after the optional face lookup.
// Never decorate a different registration or a different recorded version.
export function pinnedNames() {
  const key = (font: Pin) => JSON.stringify([font.id, font.name, font.version]);
  const faces = new Map<string, string>();
  const labels = new Map<HTMLElement, Pin>();
  function refresh() {
    for (const [label, font] of labels) {
      if (!label.isConnected) labels.delete(label);
      else
        label.textContent = [faces.get(key(font)), font.name]
          .filter(Boolean)
          .join(" ");
    }
  }
  return {
    reset() {
      faces.clear();
      refresh();
    },
    resolved(font: Pin, name: string) {
      faces.set(key(font), name);
      refresh();
    },
    bind(label: HTMLElement, font: Pin) {
      labels.set(label, font);
      refresh();
    },
  };
}

// Only detail views resolve faces. Keep the recorded rows independent
// of these optional reads and stop when a refresh replaces them.
async function addFaceNames(
  fetcher: Fetcher,
  rows: { row: HTMLElement; font: Pin }[],
  names?: ReturnType<typeof pinnedNames>,
) {
  for (const { row, font } of rows) {
    const connected = () =>
      row.isConnected &&
      !row.closest("dialog:not([open]), dialog[data-changed]");
    if (!connected()) return;
    try {
      const item = await readFont(fetcher, font.id);
      if (!connected()) return;
      if (
        !record(item) ||
        item.id !== font.id ||
        item.filename !== font.name ||
        item.version !== font.version ||
        (item.scope !== "private" && item.scope !== "shared") ||
        (item.state !== "ready" &&
          !(item.scope === "private" && item.state === "disabled")) ||
        !Array.isArray(item.faces) ||
        !item.faces.length ||
        !item.faces.every(isFace)
      )
        continue;
      const label = document.createElement("bdi");
      label.textContent = faceNames({
        faces: item.faces,
        family: item.filename,
      });
      row.prepend(label, " ");
      names?.resolved(font, label.textContent);
    } catch (error) {
      // Earlier successful versions can be absent from ordinary lookup.
      if (!record(error) || error.status !== 404) return;
    }
  }
}

export function showJobPins(
  box: HTMLElement,
  id: string,
  detail?: Conversion,
  fetcher?: Fetcher,
  names?: ReturnType<typeof pinnedNames>,
) {
  const pins = detail?.id === id ? detail.fontEvidence?.pinned : undefined;
  const ids = detail?.id === id ? detail.fontIds : undefined;
  const rows = showPins(box, ids, pins);
  if (fetcher && rows) void addFaceNames(fetcher, rows, names);
}

function showPins(
  box: HTMLElement,
  ids?: string[],
  pins?: FontEvidence["pinned"],
  saved = false,
) {
  const validIds =
    Array.isArray(ids) &&
    ids.length <= 16 &&
    new Set(ids).size === ids.length &&
    ids.every(
      (value) => typeof value === "string" && /^font_[a-f0-9]{32}$/.test(value),
    );
  const title = document.createElement("strong");
  title.textContent = appMessage("pinnedFonts");
  box.replaceChildren(title, " ");
  if (
    pins?.status === "not_recorded" &&
    Array.isArray(pins.items) &&
    !pins.items.length &&
    validIds &&
    !ids.length
  ) {
    box.append(appMessage("notRecorded"));
    return;
  }
  if (
    pins?.status !== "recorded" ||
    !validIds ||
    !Array.isArray(pins.items) ||
    ids.length !== pins.items.length ||
    !pins.items.every(
      (font: unknown, i) =>
        record(font) &&
        font.id === ids[i] &&
        typeof font.name === "string" &&
        font.name.trim() &&
        typeof font.version === "string" &&
        font.version.trim(),
    )
  ) {
    box.append(appMessage("fontVersionsUnknown"));
    return;
  }
  if (!pins.items.length) {
    if (saved) box.append(appMessage("noExtraFontsSaved"));
    else box.replaceChildren();
    return;
  }
  if (!saved) title.append(` (${pins.items.length})`);
  box.append(appMessage("rerunFontPins"));
  const rows = pins.items.map((font) => {
    const row = document.createElement("div"),
      name = document.createElement("bdi"),
      version = document.createElement("bdi");
    name.textContent = font.name;
    version.textContent = font.version;
    row.append(name, " (", appMessage("fontVersion"), " ", version, ")");
    box.append(row);
    return { row, font };
  });
  return rows;
}

export function readRevisionPins(
  fetcher: Fetcher,
  projectId: string,
  revision: { id: string; fontIds?: string[] },
) {
  if (!Array.isArray(revision.fontIds)) return Promise.resolve(undefined);
  const path =
    "/app/api/v1/projects/" +
    encodeURIComponent(projectId) +
    "/revisions/" +
    encodeURIComponent(revision.id) +
    "/jobs?pageSize=1&includeFonts=true";
  return json(fetcher, path)
    .then((value) => {
      if (
        record(value) &&
        value.projectId === projectId &&
        value.revisionId === revision.id &&
        record(value.fontEvidence)
      )
        return value.fontEvidence.pinned as FontEvidence["pinned"] | undefined;
      return undefined;
    })
    .catch(() => undefined);
}

export function showRevisionPins(
  box: HTMLElement,
  ids: string[] | undefined,
  pins?: FontEvidence["pinned"],
  fetcher?: Fetcher,
) {
  const rows = showPins(box, ids, pins, true);
  if (rows && fetcher) void addFaceNames(fetcher, rows);
  else if (fetcher && !pins && Array.isArray(ids) && ids.length)
    box.append(document.createElement("br"), appMessage("fontUnavailable"));
}
