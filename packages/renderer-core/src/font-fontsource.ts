import { fontsourceMetadataSchema } from "@latex-renderer/contracts/font-supply";
import { offlineFontReview } from "./font-offline-review.js";

export function fontsourceReview(
  bytes: Uint8Array,
  approvedSha256: string,
  now: number,
) {
  const review = offlineFontReview(bytes, approvedSha256, now);
  if (!review) return;
  const parsed = fontsourceMetadataSchema.safeParse(review.metadata);
  if (!parsed.success) return;
  const { selection, api, distribution } = parsed.data;
  const [variant] = api.variants;
  const [file] = distribution.files;
  const { record } = review;
  const { source, original, faces, engines, filename } = record.entry;
  const [face] = faces;
  const { variable, weight, weightRange, style, subset, language } = selection;
  const pkg = `@fontsource${variable ? "-variable" : ""}/${api.id}`;
  const format = filename.toLowerCase().endsWith(".woff2") ? "woff2" : "woff";
  const path = `files/${api.id}-${subset}-${variable ? "wght" : weight}-${style}.${format}`;
  if (
    !variant ||
    !file ||
    source.source !== "fontsource" ||
    api.version !== source.version ||
    distribution.version !== source.version ||
    distribution.package !== pkg ||
    variant.path !== path ||
    file.path !== path ||
    record.path !== `${pkg}@${source.version}/${path}` ||
    file.sha256 !== original.sha256 ||
    file.size !== original.size ||
    faces.length !== 1 ||
    face?.family !== api.family ||
    face.weight !== weight ||
    (variable && (format !== "woff2" || engines.includes("xelatex")))
  )
    return;
  if (
    variable !== (weightRange !== null) ||
    (weightRange &&
      (weightRange[0] >= weightRange[1] ||
        weight < weightRange[0] ||
        weight > weightRange[1]))
  )
    return;
  for (const match of [variant, file]) {
    if (
      match.subset !== subset ||
      match.language !== language ||
      match.style !== style ||
      match.weight !== weight ||
      match.weightRange?.[0] !== weightRange?.[0] ||
      match.weightRange?.[1] !== weightRange?.[1] ||
      match.variable !== variable
    )
      return;
  }
  return { ...review, metadata: parsed.data };
}

export function fontsourceRecord(
  bytes: Uint8Array,
  approvedSha256: string,
  now: number,
) {
  return fontsourceReview(bytes, approvedSha256, now)?.record;
}
