import { faceNames, fontsPath, type FontDetail } from "../font-choice.js";
import { json, type Fetcher } from "./api.js";
import { appMessage } from "./messages.js";

export function showPinnedFonts(
  fetcher: Fetcher,
  before: Element,
  ids?: string[],
) {
  if (!ids?.length) return;
  const box = document.createElement("details"),
    summary = document.createElement("summary"),
    list = document.createElement("ul");
  summary.textContent = `${appMessage("extraFonts")} (${ids.length})`;
  box.className = "pinned-fonts";
  list.className = "attributes small";
  box.append(summary, list);
  before.before(box);
  box.addEventListener(
    "toggle",
    () => {
      for (const id of ids) {
        const entry = document.createElement("li"),
          name = document.createElement("span"),
          file = document.createElement("span"),
          version = document.createElement("span"),
          code = document.createElement("code");
        code.textContent = id;
        entry.append(name, file, version, code);
        list.append(entry);
        void json(fetcher, fontsPath + "/" + encodeURIComponent(id))
          .then((raw) => {
            const item = raw as FontDetail;
            name.textContent = faceNames({
              faces: item.faces,
              family: item.filename,
            });
            file.textContent = item.filename;
            version.textContent = item.version;
          })
          .catch(() => {
            name.textContent = appMessage("fontUnavailable");
          });
      }
    },
    { once: true },
  );
}
