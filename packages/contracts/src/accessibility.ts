import { z } from "zod";

export const taggedJapaneseProfileId = "tagged-ja-v1";
export const authoringProfileSchema = z.literal(taggedJapaneseProfileId);
export type AuthoringProfile = z.infer<typeof authoringProfileSchema>;

export const taggedJapaneseProfile = {
  id: taggedJapaneseProfileId,
  version: 1,
  purpose: "Tagged PDFs for Japanese documents",
  engine: "lualatex",
  documentClass: "article",
  packages: ["luatexja", "amsmath", "tikz"],
  runtimeCondition:
    "Requires matching evidence for the pinned Runtime image and bundled fixture.",
  target: { format: "Tagged PDF", version: "2.0" },
  authorInputs: [
    "Document language and title, logical section hierarchy and list structure",
    "Figure roles, alt text for informative figures and source comparison",
    "Data table headers and associations, including repeated headers",
    "Math representation and source comparison in context",
  ],
  checks: [
    "qpdf --check",
    "Poppler pdfinfo and pdftotext",
    "Acrobat Reader with NVDA on Windows",
    "Source comparison",
  ],
  limitations: [
    "Runtime evidence covers the bundled fixture. Source candidates do not resolve TeX expansion, package options, included files or custom macros.",
    "PDF/UA and PDF/A conformance require separate validation.",
    "Changing a class or package can affect layout, fonts, numbering, links and document behavior. Compare saved revisions before adopting the change.",
  ],
} as const;

const profileDetails = z.strictObject({
  id: authoringProfileSchema,
  version: z.literal(1),
  purpose: z.string(),
  engine: z.literal("lualatex"),
  documentClass: z.string(),
  packages: z.array(z.string()).readonly(),
  runtimeCondition: z.string(),
  target: z.strictObject({
    format: z.literal("Tagged PDF"),
    version: z.literal("2.0"),
  }),
  authorInputs: z.array(z.string()).readonly(),
  checks: z.array(z.string()).readonly(),
  limitations: z.array(z.string()).readonly(),
});

export const authoringProfileAvailabilitySchema = profileDetails.extend({
  runtimeDigest: z.string().nullable(),
  fixtureSha256: z.string(),
  state: z.enum(["verified_tagged_fixture", "not_checked"]),
  guideTopic: z.string(),
  templateTopic: z.string(),
  readingOrder: z.literal("not_checked"),
  pdfUa: z.literal("not_checked"),
});

export const authoringProfileAssessmentSchema = z.strictObject({
  id: authoringProfileSchema,
  state: z.enum(["unsupported", "not_checked", "fixture_match"]),
  reasons: z.array(z.string()),
  // General rendering is checked separately by inventory/engine/probe.
  ordinaryPdf: z.literal("not_checked"),
});

const reviewStatus = z.enum([
  "passed",
  "needs_attention",
  "not_checked",
  "unsupported",
]);
export const accessibilityReviewSchema = z.strictObject({
  readingOrder: z
    .strictObject({
      platform: z.literal("Windows"),
      viewer: z.literal("Adobe Acrobat Reader"),
      viewerVersion: z.string().trim().min(1).max(80),
      assistiveTechnology: z.literal("NVDA"),
      assistiveTechnologyVersion: z.string().trim().min(1).max(80),
      procedure: z.string().trim().min(1).max(1000),
      status: reviewStatus,
      note: z.string().trim().min(1).max(1000),
    })
    .optional(),
  content: z
    .array(
      z.strictObject({
        kind: z.enum([
          "informative_figure",
          "decorative_graphic",
          "table_headers",
          "math_structure",
          "math_content",
        ]),
        item: z.string().trim().min(1).max(200),
        status: reviewStatus,
        note: z.string().trim().min(1).max(500),
      }),
    )
    .max(20),
});
export type AccessibilityReview = z.infer<typeof accessibilityReviewSchema>;

export const pdfTagObservationSchema = z.strictObject({
  pdfVersion: z.string().nullable(),
  marked: z.boolean(),
  hasStructureTree: z.boolean(),
  roles: z.record(z.string(), z.int().nonnegative()),
  figuresWithAlt: z.int().nonnegative(),
  mathMlRoots: z.int().nonnegative(),
});

export const pdfAccessibilityReportSchema = z.strictObject({
  profile: profileDetails,
  runtimeDigest: z.string().nullable(),
  engine: z.string(),
  sourceCompatibility: z.literal("not_checked"),
  machine: z.strictObject({
    checker: z.literal("qpdf"),
    version: z.string().nullable(),
    ruleSet: z.literal("qpdf --check"),
    status: z.enum(["passed", "failed", "needs_attention", "not_checked"]),
  }),
  structure: pdfTagObservationSchema.nullable(),
  review: z
    .strictObject({
      id: z.string(),
      createdAt: z.string(),
      evidence: accessibilityReviewSchema,
    })
    .nullable(),
  unverified: z.array(z.string()),
});
