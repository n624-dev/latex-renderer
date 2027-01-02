import { statusBadge } from "./status.js";
import { fontPhraseHtml } from "../font-transfer-messages.js";
import { selectableFontProviders } from "@latex-renderer/contracts/font-upload";
import type {
  FontShareTerms,
  FontProvider,
} from "@latex-renderer/contracts/font-supply";
import { escape, messageHtml as t } from "./app/html.js";
import { appMessage as msg } from "./app/messages.js";
export const providers: Record<FontProvider, string> = {
  "google-fonts": "Google Fonts",
  "debian-main": "Debian",
  "github-releases": "GitHub Releases",
  fontsource: "Fontsource",
};
export function licenseLabel(value: string | null) {
  const name = value?.trim();
  switch (name?.toUpperCase()) {
    case "OFL":
    case "OFL-1.1":
      return "SIL Open Font License 1.1";
    case "OFL-1.0":
      return "SIL Open Font License 1.0";
    case "APACHE":
    case "APACHE-2.0":
      return "Apache License 2.0";
    case "UFL":
    case "UFL-1.0":
      return "Ubuntu Font Licence 1.0";
    default:
      return name || msg("unknownValue");
  }
}

export function embeddingTerms(flags: number) {
  const messages = [];
  if (flags & 2) messages.push(msg("fontEmbedRestricted"));
  if (flags & 4) messages.push(msg("fontEmbedPreview"));
  if (flags & 8) messages.push(msg("fontEmbedEdit"));
  if (flags & 256) messages.push(msg("fontEmbedWhole"));
  if (flags & 512) messages.push(msg("fontEmbedBitmap"));
  if (flags & ~0x030e) messages.push(msg("unknownValue"));
  return messages
    .map((message) => `<p>${fontPhraseHtml(message)}</p>`)
    .join("");
}
export function shareFile(file: FontShareTerms) {
  const status =
    file.share === "deny"
      ? "fontShareDenied"
      : file.share === "allow"
        ? "fontShareAllowed"
        : "fontShareUnknown";
  const licence = (name?: string, body?: string) =>
    (name
      ? `<p><strong>${t("fontLicense")}</strong><br>${escape(licenseLabel(name))}</p>`
      : "") + (body?.trim() ? `<pre tabindex="0">${escape(body)}</pre>` : "");
  const groups = new Map<string, string[]>();
  for (const face of file.faces) {
    const embedded = licence(
      face.licenseName === file.licenseName ? undefined : face.licenseName,
      face.licenseText === file.licenseText ? undefined : face.licenseText,
    );

    const terms = embeddingTerms(face.fsType) + embedded;
    const labels = groups.get(terms) ?? [];
    labels.push(escape(face.family) + " " + escape(face.style));
    groups.set(terms, labels);
  }
  const faces = Array.from(
    groups,
    ([terms, labels]) =>
      `<div class="font-condition"><strong>${labels.join("<br>")}</strong>${terms}</div>`,
  );
  return `<section class="font-terms"><h3>${escape(file.filename)}</h3>${file.share === "deny" ? `<div class="notice warning" data-icon="warning" role="alert"><strong>${t(status)}</strong></div>` : `<p>${t(status)}</p>`}${licence(file.licenseName || msg("unknownValue"), file.licenseText)}${faces.join("")}</section>`;
}

export interface Group {
  names: string[];
  families: {
    name: string;
    count: number;
    variants: {
      weight: number;
      style: string;
      slant: string;
      range?: { min: number; max: number };
    }[];
  }[];
  fileCount: number;
  faceCount: number;
}
export interface Family extends Group {
  id: string;
  scope: "private" | "shared";
  state: "ready" | "disabled";
  source: string;
  createdAt: string;
  version: string;
  licenseName: string | null;
  size: number;
  engines?: string[];
  deleteBlocked?: "in-use";
  automaticReason?: "manual" | "denied" | "disabled" | "unavailable";
  automaticActive?: boolean | null;
  last?: {
    status: string;
    at: string;
    error: string | null;
  } | null;
}
export interface Families {
  local: boolean;
  providers: FontProvider[];
  items: Family[];
  nextCursor: string | null;
}
export function readFamilies(raw: unknown, scope: Family["scope"]) {
  const data = raw as Families;
  if (
    typeof data.local !== "boolean" ||
    !Array.isArray(data.providers) ||
    !data.providers.every((p) => Object.hasOwn(providers, p)) ||
    !Array.isArray(data.items) ||
    !data.items.every(
      (f) =>
        /^font_[a-f0-9]{32}$/.test(f.id) &&
        f.scope === scope &&
        ["ready", "disabled"].includes(f.state) &&
        [undefined, "in-use"].includes(f.deleteBlocked) &&
        (f.automaticReason === undefined ||
          ["manual", "denied", "disabled", "unavailable"].includes(
            f.automaticReason,
          )) &&
        Number.isSafeInteger(f.size) &&
        typeof f.version === "string" &&
        (f.licenseName === null || typeof f.licenseName === "string") &&
        typeof f.createdAt === "string" &&
        typeof f.source === "string" &&
        Array.isArray(f.names) &&
        f.names.length &&
        f.names.every((n) => typeof n === "string" && n.trim().length > 0) &&
        new Set(f.names).size === f.names.length &&
        Array.isArray(f.families) &&
        f.families.length === f.names.length &&
        f.families.every(
          (g) =>
            typeof g.name === "string" &&
            f.names.includes(g.name) &&
            Array.isArray(g.variants) &&
            g.count === g.variants.length,
        ) &&
        new Set(f.families.map((g) => g.name)).size === f.names.length,
    ) ||
    !(data.nextCursor === null || typeof data.nextCursor === "string")
  )
    throw new Error(msg("fontLoadError"));
  return {
    ...data,
    providers: data.providers.filter((id) => selectableFontProviders.has(id)),
  };
}
export const familyUrl = (scope: Family["scope"], cursor = "") =>
  "/app/api/v1/fonts/families?scope=" +
  scope +
  (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
export function sourceName(source: string) {
  return Object.hasOwn(providers, source)
    ? providers[source as FontProvider]
    : source === "manual" || source === "offline-pack"
      ? msg("file")
      : msg("unknownValue");
}
export function displayName(f: Group["families"][number], markup = false) {
  const count = msg("fontCount", { count: f.count });
  const japanese = document.documentElement.lang === "ja";
  const separator = japanese ? "" : " ";
  const suffix = japanese ? "（" + count + "）" : "(" + count + ")";
  return markup
    ? escape(f.name) +
        separator +
        `<span class="font-count">${escape(suffix)}</span>`
    : f.name + separator + suffix;
}
export function familyNames(group: Pick<Group, "families">) {
  return group.families.map((f) => displayName(f));
}
export function familyNamesHtml(group: Pick<Group, "families">) {
  return group.families.map((f) => displayName(f, true));
}
export function variantLabel(v: Group["families"][number]["variants"][number]) {
  return `${escape(v.style)} ${escape(v.weight)}${v.range ? " (" + escape(v.range.min) + "–" + escape(v.range.max) + ")" : ""}${v.slant === "italic" ? " " + t("fontItalic") : v.slant === "oblique" ? " " + t("fontOblique") : ""}`;
}
export function disabledFontStatus() {
  return statusBadge("disabled", msg("disabled"));
}
export function variantList(f: Group["families"][number]) {
  return `<ul class="plain-ul">${f.variants.map((v) => `<li>${variantLabel(v)}</li>`).join("")}</ul>`;
}
export function variants(group: Group) {
  return group.families
    .map(
      (f) =>
        `<details><summary>${displayName(f, true)}</summary>${variantList(f)}</details>`,
    )
    .join("");
}

export function deletionReason(id: string) {
  return `<p class="menu-head reason" id="in-use-${escape(id)}">${t("fontInUse")}</p>`;
}

export function fontQuestion(action: "delete" | "disable" | "share") {
  return msg(
    action === "delete"
      ? "fontDeleteQuestion"
      : action === "disable"
        ? "fontDisableQuestion"
        : "fontShareQuestion",
  );
}
