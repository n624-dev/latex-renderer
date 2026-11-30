import { z } from "zod";

export const documentProbeFontFaceSchema = z.strictObject({
  postScriptName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.+-]{0,62}$/),
  characters: z.string().max(32).optional(),
  math: z
    .boolean()
    .optional()
    .describe("Check this exact face for OpenType MATH data in LuaLaTeX."),
});

export const documentProbeFontResultSchema = z.strictObject({
  postScriptName: documentProbeFontFaceSchema.shape.postScriptName,
  load: z.enum(["loaded", "load_failed", "not_checked"]),
  mathSupport: z
    .enum(["present", "missing", "not_checked"])
    .optional()
    .describe(
      "OpenType MATH data for the exact face, reported when math is true. Presence alone does not verify equation layout.",
    ),
  glyphs: z
    .array(
      z.strictObject({
        codePoint: z.string().regex(/^U\+[0-9A-F]{4,6}$/),
        outcome: z.enum(["rendered", "missing_glyph", "not_checked"]),
        sequenceCoverage: z.literal("not_checked").optional(),
      }),
    )
    .max(32),
});
export type DocumentProbeFontResult = z.infer<
  typeof documentProbeFontResultSchema
>;

// The existing result_code column stores a bounded report for a compiled probe.
// Each face has F (failed), U (unchecked), or L followed by per-glyph G/M/U.
// For requested math checks, a loaded face can append :P, :M or :U.
export const documentProbeFontReportPrefix =
  "DOCUMENT_PROBE_COMPILED:fonts-v1:";
export const documentProbeFontMarker = "LR-FONT-PROBE-1";

let graphemes: Intl.Segmenter | undefined;

export function documentProbeCharacters(characters = "") {
  graphemes ??= new Intl.Segmenter("und", { granularity: "grapheme" });
  const standalone = new Set<string>();
  const inSequences = new Set<string>();
  for (const { segment } of graphemes.segment(characters)) {
    const codePoints = Array.from(segment);
    if (codePoints.length === 1) standalone.add(segment);
    else for (const character of codePoints) inSequences.add(character);
  }
  return [...new Set(characters)].map((character) => ({
    point: character.codePointAt(0) ?? 0,
    isolated:
      standalone.has(character) &&
      /^[\p{L}\p{N}\p{P}\p{S}]$/u.test(character) &&
      !/[\p{Default_Ignorable_Code_Point}\p{Emoji_Modifier}]/u.test(character),
    inSequence: inSequences.has(character),
  }));
}
