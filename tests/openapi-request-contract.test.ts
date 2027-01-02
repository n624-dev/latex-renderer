import {
  fontTransferSchema,
  fontChoiceSchema,
} from "../apps/admin-api/src/routes/font-transfers.js";
import { brandingInput } from "../apps/admin-api/src/services/server-brand.js";
import {
  fontPreferencesSchema,
  saveFontFetchPolicySchema,
} from "../packages/contracts/src/font-supply.js";
import {
  fontsourcePreviewSchema,
  fontsourceConfirmSchema,
} from "../apps/admin-api/src/routes/fontsource.js";
import { jobDownloadSchema } from "../apps/admin-api/src/routes/jobs.js";
import { sourceDownloadSchema } from "../apps/admin-api/src/routes/sources.js";
import { contentAccessSchema } from "../apps/admin-api/src/routes/index.js";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";
import {
  appConditionsRequestSchema,
  appDraftReplaceRequestSchema,
  appProtectionSchema,
  appCleanupPlanSchema,
  appCleanupApplySchema,
  appDraftSaveRequestSchema,
  appDraftTextRequestSchema,
  appDraftVersionRequestSchema,
  appEnvironmentNamesRequestSchema,
  appEnvironmentSearchQuerySchema,
  appLocaleRequestSchema,
  appProjectNameRequestSchema,
  appRenderTicketRequestSchema,
  appRevisionRenderRequestSchema,
} from "../apps/admin-api/src/routes/app.js";
import { backupRetentionRequestSchema } from "../apps/admin-api/src/routes/backups.js";
import { updateServiceAccountRequestSchema } from "../apps/admin-api/src/routes/service-accounts.js";
import {
  enableMaintenanceRequestSchema,
  resetSystemConfigRequestSchema,
  revokeTicketKeyRequestSchema,
  updateSystemConfigRequestSchema,
} from "../apps/admin-api/src/routes/system.js";
import {
  texApplyRequestSchema,
  texCountryRequestSchema,
  texRollbackRequestSchema,
  texUpdatePolicyRequestSchema,
} from "../apps/admin-api/src/routes/tex-environment.js";
import {
  updateApplyRequestSchema,
  updateCheckRequestSchema,
  updatePolicyRequestSchema,
} from "../apps/admin-api/src/routes/updates.js";
import {
  approveRequestSchema,
  resetPasswordRequestSchema,
  updateUserRequestSchema,
} from "../apps/admin-api/src/routes/users.js";
import {
  attachProjectRevisionRequestSchema,
  projectNameRequestSchema,
  renderProjectRevisionRequestSchema,
} from "../apps/internal-api/src/routes.js";
import { localFontExchange } from "../apps/internal-api/src/local-font-transport.js";
import {
  adminMutationReasonRequestSchema,
  adminRetentionCleanupSchema,
  apiKeyScopeSchema,
  createApiKeySchema,
  createLegacyRenderTicketRequestSchema,
  createProjectDraftUpdateRequestSchema,
  createServiceAccountSchema,
  createUserSchema,
  pdfInspectionInputSchema,
  pdfInspectionDetails,
  projectFinalVersionUpdateSchema,
  projectRetentionUpdateSchema,
  projectDraftOpenRequestSchema,
  fontIdSchema,
  fontCheckRequestSchema,
  fontExportSchema,
  fontDiagnosisSchema,
  projectIdSchema,
  projectRevisionIdSchema,
  renderTicketRequestSchema,
  sourceTicketRequestSchema,
  sourceTicketResponseSchema,
} from "../packages/contracts/src/index.js";
import { DEFAULT_RESOURCE_LIMITS } from "@latex-renderer/shared";
import { displayLocales } from "../packages/shared/src/locale.js";
import { rendererApiAuthoringTools } from "../packages/contracts/src/renderer-mcp-definitions.js";
import {
  localMcpCapabilitiesPreference,
  localMcpOperationAvailabilityPreference,
  localMcpPreviewLimitsPreference,
} from "../packages/contracts/src/renderer-mcp.js";
import { gatewayRoute } from "../packages/gateway-core/src/index.js";
import { previewSettingDefinitions } from "../packages/server-setup-core/src/runtime-settings.mjs";
import {
  openApiOperations,
  readOpenApi,
} from "./helpers/http-route-contract.js";

type Parameter = {
  $ref?: string;
  in: string;
  name: string;
  required?: boolean;
  description?: string;
  schema?: object;
  content?: { "application/json"?: { schema: object } };
};
type Operation = {
  description?: string;
  parameters?: Parameter[];
  requestBody?: {
    required?: boolean;
    content: Record<string, { schema: object }>;
  };
};
type Input = Record<string, unknown>;
type Schema = { safeParse: (value: Input) => { success: boolean } };
type ContractCase = readonly [
  operation: string,
  schema: Schema,
  accepted: readonly Input[],
  rejected?: readonly Input[],
];

const gatewayFile = "openapi/gateway.openapi.yaml";
const adminFile = "openapi/admin.openapi.yaml";
const rendererFile = "openapi/renderer.openapi.yaml";
const appFile = "openapi/app.openapi.yaml";
const projectPath = "/api/v1/projects/{projectId}";
const revisionPath = projectPath + "/revisions/{revisionId}";
const jobPath = "/api/v1/job-tickets/{jobId}";
const projectId = `project_${"a".repeat(32)}`;
const revisionId = `revision_${"b".repeat(32)}`;
const jobId = `job_${"c".repeat(32)}`;
const fontId = `font_${"f".repeat(32)}`;
const sourceId = `source_${"d".repeat(32)}`;
const sha256 = "a".repeat(64);
const target = { jobId, pdfSha256: sha256 };
const tools = rendererApiAuthoringTools();

function openApi(file: string) {
  const doc = readOpenApi(file) as {
    paths: Record<
      string,
      Partial<Record<string, Operation>> & { parameters?: Parameter[] }
    >;
    components: {
      parameters?: Record<string, Parameter>;
      schemas?: Record<string, object>;
    };
  };
  const ajv = new Ajv2020({ strict: false });
  addFormats.default(ajv);
  if (file !== gatewayFile) {
    ajv.addSchema(readOpenApi(gatewayFile) as object, "gateway.openapi.yaml");
  }

  function get(path: string, method: string) {
    const item = doc.paths[path];
    const operation = item?.[method.toLowerCase()];
    if (!operation)
      throw new Error(`Missing OpenAPI operation ${method} ${path}`);
    return {
      ...operation,
      parameters: [
        ...(item.parameters ?? []),
        ...(operation.parameters ?? []),
      ].map((parameter) => {
        if (!parameter.$ref) return parameter;
        const resolved =
          doc.components.parameters?.[parameter.$ref.split("/").pop() ?? ""];
        if (!resolved)
          throw new Error(`Unresolved parameter ${parameter.$ref}`);
        return resolved;
      }),
    };
  }

  return {
    operations: openApiOperations(file, file === gatewayFile).map(
      ({ method, path }) => ({
        method,
        path,
        ...get(path, method),
      }),
    ),
    get,
    compile(schema: object | undefined) {
      if (!schema) throw new Error("Missing OpenAPI request schema");
      return ajv.compile({ components: doc.components, allOf: [schema] });
    },
  };
}

function compareRequests(
  api: ReturnType<typeof openApi>,
  cases: readonly ContractCase[],
  location: "body" | "query",
) {
  for (const [operation, schema, accepted, rejected = []] of cases) {
    it(`${operation} matches runtime ${location} validation`, () => {
      const [method = "", path = ""] = operation.split(" ");
      const documented = api.get(path, method);
      const query = documented.parameters.filter(
        (parameter) => parameter.in === "query",
      );
      const validate = api.compile(
        location === "body"
          ? documented.requestBody?.content["application/json"]?.schema
          : {
              type: "object",
              additionalProperties: false,
              required: query
                .filter((parameter) => parameter.required)
                .map((parameter) => parameter.name),
              properties: Object.fromEntries(
                query.map((parameter) => [
                  parameter.name,
                  parameter.schema ??
                    parameter.content?.["application/json"]?.schema,
                ]),
              ),
            },
      );

      function check(value: Input, expected: boolean, label: string) {
        expect(schema.safeParse(value).success, `Zod: ${label}`).toBe(expected);
        expect(
          validate(value),
          `OpenAPI: ${label}\n${JSON.stringify(validate.errors)}`,
        ).toBe(expected);
      }

      for (const [index, value] of accepted.entries()) {
        check(value, true, `accepted example ${index + 1}`);
        for (const key of Object.keys(value)) {
          const omitted = Object.fromEntries(
            Object.entries(value).filter(([name]) => name !== key),
          );
          check(
            omitted,
            schema.safeParse(omitted).success,
            `omit ${key} from example ${index + 1}`,
          );
          const mistyped = { ...value, [key]: { unexpected: true } };
          check(
            mistyped,
            schema.safeParse(mistyped).success,
            `mistype ${key} in example ${index + 1}`,
          );
        }
        const unknown = { ...value, unexpected: true };
        check(
          unknown,
          schema.safeParse(unknown).success,
          `unknown field in example ${index + 1}`,
        );
      }
      for (const [index, value] of rejected.entries()) {
        check(value, false, `rejected example ${index + 1}`);
      }
    });
  }
}

const attach = {
  sourceId,
  entrypoint: "main.tex",
  displayName: "Paper",
  originalFilename: "paper.zip",
};
const change = { version: 1, idempotencyKey: "draft-change-0001" };
const requirement = { kind: "package", name: "amsmath" };
const requirements = { engine: "lualatex", requirements: [requirement] };
const probe = {
  engine: "lualatex",
  packages: ["amsmath"],
  fontFaces: [{ postScriptName: "LatinModernRoman" }],
};
const openDraft = { replaceVersion: 2, revisionId };
const source = { size: 1, sha256 };
const render = {
  sourceId,
  entrypoint: "main.tex",
  engine: "pdflatex",
  outputs: ["pdf", "svg"],
};
const comparison = { before: target, after: target };
const review = {
  revisionId,
  jobId,
  pdfSha256: sha256,
  guideVersion: null,
  conditionsVersion: null,
  checks: [{ type: "visual", status: "not_checked" }],
};
const conditions = {
  expectedVersion: 0,
  entries: [
    { kind: "purpose", basis: "user_specified", text: "Review the draft" },
  ],
};
const selection = renderProjectRevisionRequestSchema;
const inspection = tools.request_render_quality_report.inputSchema
  .omit({ jobId: true })
  .extend({
    ...pdfInspectionDetails,
    params: pdfInspectionInputSchema.optional(),
  });
const previewPages = tools.get_render_preview_pages.inputSchema.omit({
  jobId: true,
});
const finalVersionUpdates = [
  [
    { expectedSelectionRevision: null, target: { revisionId, jobId } },
    { expectedSelectionRevision: `final_${"a".repeat(32)}`, target: null },
  ],
  [{ target: null }, { expectedSelectionRevision: null, target: { jobId } }],
] as const;
function fontBodies(prefix: string): ContractCase[] {
  return [
    [
      `POST ${prefix}/fonts/check`,
      fontCheckRequestSchema,
      [
        {
          sourceId,
          entrypoint: "main.tex",
          engine: "xelatex",
          fontIds: [fontId],
        },
        { projectId, revisionId },
        { projectId, revisionId, diagnosis: {} },
        {
          sourceId,
          entrypoint: "main.tex",
          engine: "xelatex",
          diagnosis: { characters: "A字" },
        },
      ],
      [
        { projectId, revisionId, diagnosis: { characters: "a".repeat(33) } },
        { projectId, revisionId, diagnosis: { readiness: [] } },
        { projectId },
        { projectId, revisionId, fontIds: [] },
        { sourceId, engine: "unknown" },
      ],
    ],
    [
      `POST ${prefix}/fonts/export`,
      fontExportSchema,
      [{ fontIds: [fontId] }],
      [{ fontIds: [] }, { fontIds: [sourceId] }, { fontIds: [fontId, fontId] }],
    ],
    [
      `POST ${prefix}/fonts/diagnose`,
      fontDiagnosisSchema,
      [{}, { repair: sha256 }],
      [{ repair: true }],
    ],
  ];
}
const connectionId = "a".repeat(43);
const fontLookup = { reference: "b".repeat(43), digest: sha256 };
const fontCall = (input: object) => ({ action: "call", connectionId, input });
const gatewayBodies: readonly ContractCase[] = [
  ...fontBodies("/api/v1"),
  [
    "POST /api/v1/fonts/preparation",
    localFontExchange,
    [
      { action: "available" },
      { action: "connect" },
      { action: "disconnect", connectionId },
      { action: "renew", connectionId, sequence: 1 },
      fontCall({
        action: "search",
        source: "github-releases",
        query: "Example/Demo",
      }),
      fontCall({
        action: "search",
        source: "google-fonts",
        query: "Noto Sans",
      }),
      fontCall({ action: "preview", input: { projectId, revisionId } }),
      fontCall({ action: "select", ...fontLookup, index: 0, subset: "latin" }),
      ...["confirm", "cancel", "result"].map((action) =>
        fontCall({ action, ...fontLookup }),
      ),
    ],
    [
      { action: "connect", connectionId },
      { action: "renew", connectionId, sequence: 0 },
      fontCall({
        action: "search",
        source: "fontsource",
        query: "https://example.test",
      }),
      fontCall({ action: "search", source: "debian-main", query: "Test" }),
      fontCall({ action: "confirm", ...fontLookup, scope: "shared" }),
      fontCall({ action: "confirm", ...fontLookup, ownerUserId: "other" }),
      fontCall({ action: "select", ...fontLookup, index: 64 }),
    ],
  ],
  [
    "POST /api/v1/projects",
    projectNameRequestSchema,
    [{ displayName: " Paper " }],
    [
      { displayName: " " },
      { displayName: "x".repeat(201) },
      { displayName: "\u0000Paper" },
      { displayName: "Pa\u0000per" },
    ],
  ],
  [
    `PATCH ${projectPath}`,
    projectNameRequestSchema,
    [{ displayName: "Draft" }],
    [{ displayName: "" }, { displayName: "\u0000" }],
  ],
  [
    `PATCH ${projectPath}/output-retention`,
    projectRetentionUpdateSchema,
    [
      { change: "latest", immediate: true },
      { change: "cleanup", cursor: "job_1" },
      { change: "release-all" },
      { change: "hours", hours: 42 },
      { change: "inherit" },
    ],
    [{ change: "other" }, { change: "all", planHash: "bad" }],
  ],
  [
    `PATCH ${projectPath}/final-version`,
    projectFinalVersionUpdateSchema,
    ...finalVersionUpdates,
  ],
  [
    `PATCH ${projectPath}/document-state/conditions`,
    tools.update_project_document_conditions.inputSchema.omit({
      projectId: true,
    }),
    [conditions],
    [{ ...conditions, entries: [{ ...conditions.entries[0], text: "  " }] }],
  ],
  [
    `POST ${projectPath}/document-state/adoption`,
    tools.adopt_project_revision.inputSchema.omit({ projectId: true }),
    [
      { revisionId, expectedRevisionId: null },
      { revisionId: null, expectedRevisionId: revisionId },
    ],
  ],
  [
    `POST ${projectPath}/pdf-reviews`,
    tools.record_project_pdf_review.inputSchema.omit({ projectId: true }),
    [review],
    [{ ...review, checks: [] }],
  ],
  [
    `POST ${projectPath}/revision-protection`,
    tools.protect_project_revision.inputSchema.omit({ projectId: true }),
    [{ revisionId, protected: false }],
  ],
  [
    `POST ${projectPath}/revision-cleanup/plan`,
    tools.plan_project_revision_cleanup.inputSchema.omit({ projectId: true }),
    [{ revisionIds: [revisionId] }],
    [{ revisionIds: [] }],
  ],
  [
    `POST ${projectPath}/revision-cleanup/apply`,
    tools.apply_project_revision_cleanup.inputSchema.omit({ projectId: true }),
    [{ revisionIds: [revisionId], planHash: sha256 }],
    [{ revisionIds: [revisionId], planHash: "bad" }],
  ],
  [
    `POST ${projectPath}/revision-diff`,
    tools.get_project_revision_diff.inputSchema.omit({ projectId: true }),
    [{ before: { revisionId }, after: { revisionId }, path: "main.tex" }],
    [{ before: { revisionId }, after: { revisionId }, path: "" }],
  ],
  [
    `POST ${projectPath}/draft/open`,
    {
      // The URL supplies projectId and the shared schema validates the replacement dependency.
      safeParse: (value) =>
        Object.hasOwn(value, "projectId")
          ? { success: false }
          : tools.open_project_draft.inputSchema.safeParse({
              ...value,
              projectId,
            }),
    },
    [{}, openDraft, { revisionId }],
    [{ replaceVersion: 2 }, { ...openDraft, replaceVersion: 0 }, { projectId }],
  ],
  [
    `POST ${projectPath}/draft/changes`,
    tools.apply_project_changes.inputSchema.omit({ projectId: true }),
    [
      {
        ...change,
        entrypoint: "main.tex",
        engine: "lualatex",
        outputs: ["pdf"],
        files: [
          { path: "old.tex", remove: true },
          { path: "new.tex", text: "" },
          { path: "image.png", base64: "AA==" },
          {
            path: "main.tex",
            patch: {
              expectedSha256: sha256,
              original: "old",
              replacement: "new",
              expectedMatches: 1,
            },
          },
        ],
      },
    ],
    [
      { ...change, files: [{ path: "main.tex" }] },
      { ...change, files: [{ path: "main.tex", text: "", base64: "" }] },
      { ...change, files: [{ path: "main.tex", remove: true, text: "" }] },
      {
        ...change,
        files: [
          {
            path: "main.tex",
            patch: { expectedSha256: sha256, original: "", replacement: "x" },
          },
        ],
      },
      { ...change, files: [], outputs: ["svg"] },
      { ...change, files: [], outputs: ["pdf", "pdf"] },
      { ...change, files: [], engine: "unknown" },
    ],
  ],
  [
    `POST ${projectPath}/draft/preview`,
    tools.render_project_draft.inputSchema.omit({ projectId: true }),
    [{ version: 1 }],
    [{ version: 0 }],
  ],
  [
    `POST ${projectPath}/draft/save`,
    tools.save_project_draft.inputSchema.omit({ projectId: true }),
    [
      {
        version: 1,
        displayName: " Revision ",
        conditionsVersion: null,
        description: "Change",
      },
    ],
  ],
  [
    `POST ${projectPath}/revisions`,
    attachProjectRevisionRequestSchema,
    [
      attach,
      {
        ...attach,
        outputs: ["pdf", "svg"],
        engine: "xelatex",
        fontIds: [fontId],
      },
    ],
    [
      { ...attach, originalFilename: "a/b.zip" },
      { ...attach, originalFilename: " .. " },
      { ...attach, originalFilename: "\u0000paper.zip" },
      { ...attach, originalFilename: "pa\u0000per.zip" },
      { ...attach, outputs: ["svg"] },
    ],
  ],
  [
    `POST ${revisionPath}/render`,
    selection,
    [{}, { outputs: ["pdf"] }],
    [{ outputs: ["svg"] }],
  ],
  [
    "POST /api/v1/source-tickets",
    sourceTicketRequestSchema,
    [source, { ...source, forRender: true }],
    [
      { ...source, size: 0 },
      { ...source, size: 20 * 1024 * 1024 + 1 },
    ],
  ],
  [
    "POST /api/v1/render-tickets",
    renderTicketRequestSchema,
    [
      { ...source, outputs: ["pdf"], engine: "xelatex" },
      render,
      { ...render, fontIds: [fontId] },
      { retrySvgJobId: jobId },
    ],
    [
      { ...render, fontIds: [sourceId] },
      { ...render, fontIds: Array<string>(17).fill(fontId) },
      { ...render, entrypoint: "" },
      { ...render, outputs: ["svg"] },
      { ...render, ...source },
    ],
  ],
  [
    "POST /api/v1/environment/packages/check",
    tools.check_packages.inputSchema,
    [{ names: ["amsmath"] }],
    [{ names: [""] }, { names: Array<string>(51).fill("pkg") }],
  ],
  [
    "POST /api/v1/environment/fonts/check",
    tools.check_fonts.inputSchema,
    [{ names: ["Latin Modern Roman"] }],
    [{ names: ["x".repeat(201)] }],
  ],
  [
    "POST /api/v1/environment/requirements/check",
    tools.check_document_requirements.inputSchema,
    [
      requirements,
      {
        engine: "xelatex",
        revision: { projectId, revisionId, inspectEntrypoint: true },
      },
      {
        ...requirements,
        requirements: [
          { kind: "font", name: "Fixture", postScriptName: "Fixture-Bold" },
        ],
        renderedPdf: {
          jobId: `job_${"1".repeat(32)}`,
          pdfSha256: "a".repeat(64),
        },
      },
    ],
    [
      { engine: "lualatex", requirements: [] },
      { requirements: [requirement] },
      { ...requirements, renderedPdf: { jobId: "job_1", pdfSha256: "a" } },
      {
        ...requirements,
        requirements: [
          { kind: "font", name: "Fixture", postScriptName: "Fixture Bold" },
        ],
      },
      { ...requirements, requirements: [{ kind: "font", name: "" }] },
    ],
  ],
  [
    "POST /api/v1/environment/requirements/probe",
    tools.probe_document_requirements.inputSchema,
    [probe, { engine: "xelatex", font: "明朝" }],
    [
      { ...probe, fontFaces: [] },
      { ...probe, font: " Latin Modern" },
      { engine: "pdflatex", japanese: true },
    ],
  ],
  [
    `POST ${jobPath}/retry`,
    tools.retry_render.inputSchema.omit({ jobId: true }),
    [{}, { idempotencyKey: "repeatable-job-0001" }],
    [{ idempotencyKey: "short" }],
  ],
  [
    "POST /api/v1/pdf-inspections/compare",
    tools.compare_render_quality.inputSchema,
    [comparison],
    [{ ...comparison, after: { ...target, pdfSha256: "" } }],
  ],
  [
    `POST ${jobPath}/pdf-inspection`,
    {
      safeParse: (value) =>
        (Object.hasOwn(value, "pages") ? previewPages : inspection).safeParse(
          value,
        ),
    },
    [
      { pdfSha256: sha256 },
      { pdfSha256: sha256, pages: [1, 2] },
      {
        pdfSha256: sha256,
        params: { page: 1, x: 0, y: 0, width: 0.5, height: 0.5 },
      },
      {
        pdfSha256: sha256,
        params: { direction: "source_to_pdf", path: "main.tex", line: 1 },
      },
      { pdfSha256: sha256, params: { pages: [1, 3] } },
      {
        pdfSha256: sha256,
        details: "v2",
        params: { pages: [2, 1], longEdgePx: 512 },
      },
    ],
    [
      { pdfSha256: sha256, pages: [101] },
      { pdfSha256: sha256, params: {} },
      { pdfSha256: sha256, params: { pages: [1], longEdgePx: 513 } },
      { pdfSha256: sha256, pages: [1], params: { pages: [1] } },
    ],
  ],
];

describe("Gateway OpenAPI request contracts", () => {
  const api = openApi(gatewayFile);
  compareRequests(api, gatewayBodies, "body");
  compareRequests(
    api,
    [
      [
        `GET ${projectPath}/draft`,
        tools.get_project_draft.inputSchema.omit({ projectId: true }),
        [
          {},
          { pageSize: 1 },
          { cursor: "page" },
          { pageSize: 50, cursor: "page" },
        ],
        [
          { pageSize: 0 },
          { pageSize: 51 },
          { pageSize: 1.5 },
          { cursor: "" },
          { cursor: "x".repeat(1025) },
        ],
      ],
      [
        `GET ${projectPath}/draft/file`,
        tools.get_project_draft_file.inputSchema.omit({ projectId: true }),
        [{ version: 1, path: "main.tex", offset: 0 }],
        [{ version: 1, path: "" }],
      ],
      [
        `GET ${projectPath}/document-state`,
        tools.get_project_document_state.inputSchema.omit({ projectId: true }),
        [
          {},
          {
            conditionsVersion: 1,
            history: { revisionId, offset: 0, includeDirectEdits: true },
          },
        ],
      ],
      [
        `GET ${projectPath}/pdf-reviews`,
        tools.list_project_pdf_reviews.inputSchema.omit({ projectId: true }),
        [{}, { offset: 1 }],
        [{ offset: -1 }],
      ],
      [
        "GET /api/v1/environment/packages/search",
        tools.search_packages.inputSchema,
        [{ query: "ams", cursor: "0" }],
        [{ query: "" }, { query: "ams", cursor: "x" }],
      ],
      [
        "GET /api/v1/environment/fonts/search",
        tools.search_fonts.inputSchema,
        [{ query: "Latin" }],
        [{ query: "x".repeat(101) }],
      ],
      [
        "GET /api/v1/environment",
        tools.get_renderer_capabilities.inputSchema,
        [{}],
      ],
      [
        "GET /api/v1/environment/profiles",
        tools.list_authoring_profiles.inputSchema,
        [{}],
      ],
      [
        `GET ${jobPath}/diagnostics`,
        tools.get_render_diagnostics.inputSchema.omit({
          jobId: true,
          compact: true,
        }),
        [{ stage: "pdf", offset: 0, limit: 25, includeEarlierPasses: true }],
        [{ limit: 26 }],
      ],
      [
        `GET ${jobPath}/log`,
        {
          safeParse: (value) =>
            tools.read_render_log.inputSchema.safeParse({ ...value, jobId }),
        },
        [
          { stage: "pdf", startByte: 0, sha256 },
          { stage: "svg", startLine: 1 },
          { stage: "svg", startLine: 2, endLine: 4 },
          { stage: "svg", cursor: "opaque-log-range-cursor" },
        ],
        [{ startLine: 0 }, { cursor: "" }, { cursor: "x".repeat(193) }],
      ],
      [
        `GET ${jobPath}/pdf-inspection`,
        tools.get_render_quality_report.inputSchema
          .omit({ jobId: true })
          .extend(pdfInspectionDetails),
        [
          { pdfSha256: sha256, cursor: "next" },
          { pdfSha256: sha256, details: "v2" },
        ],
        [{ pdfSha256: sha256, cursor: "" }],
      ],
      [
        `GET ${jobPath}/manifest`,
        tools.get_render_manifest.inputSchema.omit({ jobId: true }),
        [{}, { offset: 0, limit: 50 }],
        [{ offset: -1 }, { limit: 0 }, { limit: 51 }],
      ],
    ],
    "query",
  );

  it("requires JSON and idempotency headers where Gateway dispatch requires them", () => {
    const fixtures = { projectId, revisionId, jobId, sourceId, fontId };
    const pathSchemas = {
      fontId: fontIdSchema,
      projectId: projectIdSchema,
      revisionId: projectRevisionIdSchema,
      jobId: tools.get_render_manifest.inputSchema.shape.jobId,
      sourceId: sourceTicketResponseSchema.shape.sourceId,
    };
    const covered = [];
    for (const { method, path, parameters, requestBody } of api.operations) {
      const concrete = path.replace(
        /\{(projectId|revisionId|jobId|sourceId|fontId)\}/g,
        (_, key: keyof typeof fixtures) => fixtures[key],
      );
      const route = gatewayRoute(concrete, method);
      if (route === "health") continue;
      if (typeof route !== "object")
        throw new Error(`Missing Gateway operation ${method} ${path}`);
      const label = `${method} ${path}`;
      expect(requestBody?.required ?? false, label).toBe(route.bodyRequired);
      const binary =
        label === "POST /api/v1/fonts" || label === "POST /api/v1/fonts/import";
      expect(
        Boolean(
          requestBody?.content[
            binary ? "application/octet-stream" : "application/json"
          ],
        ),
        label,
      ).toBe(route.bodyRequired);
      if (route.bodyRequired && !binary) covered.push(label);
      const idempotency = parameters.find(
        ({ name, in: location }) =>
          location === "header" && name === "Idempotency-Key",
      );
      expect(idempotency?.required ?? false, label).toBe(
        route.idempotencyRequired,
      );
      if (idempotency) {
        const validate = api.compile(idempotency.schema);
        expect(validate("repeatable:job-0001"), label).toBe(true);
        expect(validate("repeatable job-0001"), label).toBe(false);
      }
      const pathParameters = parameters.filter(
        ({ in: location }) => location === "path",
      );
      expect(pathParameters.map(({ name }) => name).sort(), label).toEqual(
        Array.from(path.matchAll(/\{(\w+)\}/g), ([, name]) => name).sort(),
      );
      for (const parameter of pathParameters) {
        const name = parameter.name as keyof typeof fixtures;
        const validate = api.compile(parameter.schema);
        expect(parameter.required, label).toBe(true);
        for (const value of [
          fixtures[name],
          "invalid",
          fixtures[name].toUpperCase(),
        ]) {
          expect(validate(value), label).toBe(
            pathSchemas[name].safeParse(value).success,
          );
        }
      }
    }
    expect(covered.sort()).toEqual(
      gatewayBodies.map(([operation]) => operation).sort(),
    );
    const prefer = api
      .get("/api/v1/environment", "GET")
      .parameters.find(({ name }) => name === "Prefer");
    const validate = api.compile(prefer?.schema);
    expect(validate(localMcpCapabilitiesPreference)).toBe(true);
    expect(validate(localMcpOperationAvailabilityPreference)).toBe(true);
    expect(validate(localMcpPreviewLimitsPreference)).toBe(true);
  });
});

const reason = { reason: " Review completed " };
const fetchPolicy = {
  expectedRevision: 0,
  enabled: true,
  providers: ["google-fonts", "github-releases", "fontsource"],
  allowUsers: false,
};
const preferences = {
  id: 1,
  expectedRevision: 0,
  enabled: false,
  normalUpdates: true,
  securityUpdates: false,
  ...reason,
};
const config = { key: "max_queue_length", reason: "Capacity change" };
const tex = {
  selector: { mode: "latest" },
  languages: ["collection-langenglish"],
  autoUpdate: true,
  ...reason,
};
const update = { version: "v1.2.3-rc.1" };
const account = { ownerUserId: "user_test", name: "CI", clientType: "ci" };
const adminBodies: readonly ContractCase[] = [
  [
    "POST /content-access",
    contentAccessSchema,
    [
      {
        type: "admin_key",
        id: "key_a",
        enabled: true,
        expectedVersion: sha256,
      },
      { type: "user", id: "u", enabled: false, expectedVersion: sha256 },
      { type: "admin_key", id: "key_a" },
      { type: "user", id: "u" },
    ],
    [
      { type: "other", id: "u" },
      { type: "user", id: "u", enabled: true },
      { type: "admin_key", id: "key_a", enabled: false },
      { type: "admin_key", id: "key_a", expectedVersion: sha256 },
      { type: "user", id: "u", enabled: true, expectedVersion: "" },
    ],
  ],
  [
    "POST /jobs/{id}/download",
    jobDownloadSchema,
    [{ ...reason, includeSource: true }],
    [
      reason,
      { ...reason, includeSource: false },
      { reason: " ", includeSource: true },
      { ...reason, artifact: "a", includeSource: true },
      { ...reason, sha256 },
    ],
  ],
  [
    "POST /sources/{id}/download",
    sourceDownloadSchema,
    [
      reason,
      { ...reason, file: "main.tex", sha256 },
      { ...reason, file: "a" },
      { ...reason, file: "a".repeat(512) },
      { ...reason, file: ("d".repeat(168) + "/").repeat(3) + "ab.tex" },
      { ...reason, file: "a".repeat(2_560), sha256 },
    ],
    [
      {},
      { ...reason, file: "" },
      { ...reason, file: "a".repeat(2_561) },
      { ...reason, file: "main.tex", sha256: "invalid" },
      { file: "main.tex" },
    ],
  ],
  [
    "POST /users/requests/{id}/approve",
    approveRequestSchema,
    [{ role: "user" }, { userId: "user_existing" }],
    [
      {},
      { role: "other" },
      { role: "user", userId: "user_existing" },
      { subject: "untrusted" },
    ],
  ],
  [
    "POST /users",
    createUserSchema,
    [
      {
        displayName: "Reviewer",
        role: "user",
        email: null,
        authentication: {
          type: "external",
          subject: "external-id",
          emailAtProvider: "reviewer@example.test",
        },
      },
      {
        displayName: "Owner",
        role: "owner",
        authentication: {
          type: "password",
          loginName: "example",
          password: "sample-password",
        },
      },
    ],
    [
      {
        displayName: "Owner",
        role: "owner",
        authentication: { type: "password", loginName: "X", password: "short" },
      },
      {
        displayName: "Embedded\u0000Name",
        role: "user",
        authentication: { type: "external", subject: "external-id" },
      },
    ],
  ],
  [
    "PATCH /users/{id}",
    updateUserRequestSchema,
    [{ email: null }, { displayName: "Test", role: "owner" }],
    [{ ignored: true }, { displayName: "\u0000Test" }],
  ],
  [
    "POST /users/{id}/identities/{identityId}/unlink",
    adminMutationReasonRequestSchema,
    [reason],
    [{ reason: " " }],
  ],
  [
    "POST /users/{id}/password",
    resetPasswordRequestSchema,
    [{ loginName: "example", password: "sample-password", ...reason }],
    [{ loginName: "example", password: "short", ...reason }],
  ],
  [
    "POST /service-accounts",
    createServiceAccountSchema,
    [account],
    [
      { ...account, clientType: "unknown" },
      { ...account, name: "C\u0000I" },
    ],
  ],
  [
    "PATCH /service-accounts/{id}",
    updateServiceAccountRequestSchema,
    [{ name: "New name" }, { clientType: "generic" }],
    [{}, { ownerUserId: account.ownerUserId }, { name: "\u0000" }],
  ],
  [
    "POST /service-accounts/{id}/api-keys",
    createApiKeySchema,
    apiKeyScopeSchema.options.map((scope) => ({
      name: "Fixture",
      scopes: [scope],
      expiresAt: null,
    })),
    [
      { name: "Mixed", scopes: ["render:create", "admin:jobs:write"] },
      { name: "Duplicate", scopes: ["render:create", "render:create"] },
      { name: "Unknown", scopes: ["render:unknown"] },
      { name: "Fix\u0000ture", scopes: ["render:create"] },
    ],
  ],
  [
    "POST /tex-environment/country",
    texCountryRequestSchema,
    [{ country: "JP" }, { country: null }],
    [{ country: "JPN" }],
  ],
  [
    "POST /tex-environment/update-policy",
    texUpdatePolicyRequestSchema,
    [
      { ...reason, normalAutoUpdateMode: "weekly" },
      { ...reason, securityAutoUpdateEnabled: false },
      {
        ...reason,
        normalAutoUpdateMode: "monthly",
        securityAutoUpdateEnabled: true,
      },
    ],
    [
      reason,
      { ...reason, normalAutoUpdateMode: "latest" },
      { ...reason, securityAutoUpdateEnabled: "off" },
      { ...reason, normalAutoUpdateMode: "manual", autoUpdate: true },
      { normalAutoUpdateMode: "manual" },
    ],
  ],
  [
    "POST /tex-environment/apply",
    texApplyRequestSchema,
    [
      tex,
      {
        ...reason,
        selector: { mode: "digest", value: `sha256:${"a".repeat(64)}` },
        languages: [],
      },
      {
        ...reason,
        selector: { mode: "monthly", value: "2026-12" },
        languages: [],
      },
      {
        ...tex,
        autoUpdate: false,
        selector: { mode: "weekly", value: "2026-W53" },
        overrideSecurityUpdate: true,
        rebuildIfMissing: false,
      },
    ],
    [
      { ...tex, selector: { mode: "date", value: "2026-01-01" } },
      {
        ...reason,
        selector: { mode: "monthly", value: "2026-13" },
        languages: [],
      },
      { ...tex, languages: ["english"] },
      { ...tex, overrideSecurityUpdate: "true" },
    ],
  ],
  [
    "POST /tex-environment/rollback",
    texRollbackRequestSchema,
    [reason, { ...reason, overrideSecurityUpdate: true }],
    [{ reason: " " }, { ...reason, overrideSecurityUpdate: "true" }],
  ],
  ...["revalidate", "cleanup", "refresh"].map(
    (action) =>
      [
        `POST /tex-environment/${action}`,
        adminMutationReasonRequestSchema,
        [reason],
        [{ reason: " " }],
      ] as const,
  ),
  [
    "POST /updates/check",
    updateCheckRequestSchema,
    [{}, update],
    [{ version: "1.2.3-beta.1" }],
  ],
  [
    "POST /updates/policy",
    updatePolicyRequestSchema,
    [
      { mode: "automatic", ...reason },
      { channel: "stable", mode: "notify", ...reason },
    ],
    [{ channel: "preview", mode: "notify", ...reason }],
  ],
  [
    "POST /updates/refresh",
    adminMutationReasonRequestSchema,
    [reason],
    [{ reason: " " }],
  ],
  [
    "POST /updates/apply",
    updateApplyRequestSchema,
    [{ ...reason, ...update }],
    [{ ...reason, version: "01.2.3" }],
  ],
  [
    "POST /updates/rollback",
    adminMutationReasonRequestSchema,
    [reason],
    [{ reason: " " }],
  ],
  [
    "PATCH /system/font-fetch-policy",
    saveFontFetchPolicySchema,
    [fetchPolicy, { ...fetchPolicy, enabled: false, providers: [] }],
    [
      {},
      { ...fetchPolicy, expectedRevision: -1 },
      { ...fetchPolicy, expectedRevision: Number.MAX_SAFE_INTEGER },
      { ...fetchPolicy, enabled: 1 },
      { ...fetchPolicy, allowUsers: "true" },
      { ...fetchPolicy, providers: [] },
      { ...fetchPolicy, providers: ["debian-main"] },
      {
        ...fetchPolicy,
        enabled: false,
        providers: ["google-fonts", "debian-main"],
      },
      { ...fetchPolicy, providers: ["fontsource", "fontsource"] },
      { ...fetchPolicy, providers: ["https://example.test"] },
      { ...fetchPolicy, fontsourcePaused: false },
    ],
  ],
  [
    "PATCH /system/font-updates",
    fontPreferencesSchema,
    [preferences],
    [
      { ...preferences, id: 0 },
      { ...preferences, expectedRevision: Number.MAX_SAFE_INTEGER },
      { ...preferences, enabled: 1 },
      { ...preferences, reason: " " },
      { ...preferences, pin: null },
    ],
  ],
  [
    "POST /system/fontsource/preview",
    fontsourcePreviewSchema,
    [{}],
    [{ path: "file" }, { previewToken: sha256 }],
  ],
  [
    "POST /system/fontsource/confirm",
    fontsourceConfirmSchema,
    [{ previewToken: sha256 }],
    [{}, { previewToken: "bad" }, { previewToken: sha256, override: true }],
  ],
  [
    "POST /system/retention",
    adminRetentionCleanupSchema,
    [
      { kind: "outputs" },
      {
        kind: "sources",
        userId: "user_1",
        ...reason,
        planHash: "a".repeat(64),
      },
    ],
    [
      { kind: "projects" },
      { kind: "outputs", planHash: "a".repeat(64) },
      { kind: "sources", cursor: "" },
    ],
  ],
  [
    "POST /system/branding",
    brandingInput,
    [
      { name: "School", ...reason },
      { name: "School", icon: null, ...reason },
      { reset: true, ...reason },
    ],
    [
      { name: "", ...reason },
      { name: "School", reset: true, ...reason },
      { name: "x".repeat(49), ...reason },
    ],
  ],
  [
    "PATCH /system/config",
    updateSystemConfigRequestSchema,
    [
      { ...config, value: 10 },
      { ...config, key: "preview_max_pixels", value: 4000000 },
      { ...config, key: "allow_project_artifact_pinning", value: 0 },
      { ...config, userId: "user_1", key: "source_retention_hours", value: 28 },
      { ...config, key: "draft_preview_keep_generations", value: 0 },
      { ...config, key: "renderer_memory_psi_limit_percent", value: 12.5 },
      { ...config, key: "renderer_io_psi_limit_percent", value: "off" },
      { ...config, key: "resource_shortage_limit_minutes", value: 0 },
      { ...config, key: "resource_shortage_limit_minutes", value: 30 },
    ],
    [
      { ...config, value: 0 },
      { ...config, value: 1.5 },
      { ...config, value: "off" },
      { ...config, key: "renderer_io_psi_limit_percent", value: 0 },
      { ...config, key: "renderer_io_psi_limit_percent", value: "10" },
      { ...config, key: "resource_shortage_limit_minutes", value: "off" },
      { ...config, key: "resource_shortage_limit_minutes", value: 7.5 },
    ],
  ],
  [
    "POST /system/config/reset",
    resetSystemConfigRequestSchema,
    [config],
    [{ ...config, key: "unknown" }],
  ],
  [
    "POST /system/maintenance/enable",
    enableMaintenanceRequestSchema,
    [{ mode: "read-only", ...reason }],
    [{ mode: "normal", ...reason }],
  ],
  [
    "POST /system/ticket-keys/{kid}/revoke",
    revokeTicketKeyRequestSchema,
    [{ reason: "Rotation", expiresAt: "2027-01-01T00:00:00Z" }],
    [{ reason: "Rotation", expiresAt: "tomorrow" }],
  ],
  [
    "POST /backups/retention",
    backupRetentionRequestSchema,
    [
      {
        ...reason,
        maxAgeDays: 1,
        maxGenerations: 1,
        maxTotalBytes: 0,
        previewToken: sha256,
      },
    ],
    [{ ...reason, maxAgeDays: 0, maxGenerations: 1, maxTotalBytes: 0 }],
  ],
];

describe("Admin OpenAPI request contracts", () => {
  const api = openApi(adminFile);
  compareRequests(api, adminBodies, "body");

  it("PATCH /system/config enforces the runtime PNG limits in OpenAPI", () => {
    // The service checks bounds after the route validates the request shape.
    const validate = api.compile(
      api.get("/system/config", "PATCH").requestBody?.content[
        "application/json"
      ]?.schema,
    );
    for (const [key, { minimum, maximum }] of Object.entries(
      previewSettingDefinitions,
    )) {
      for (const value of [minimum, maximum]) {
        expect(validate({ ...config, key, value }), `${key} = ${value}`).toBe(
          true,
        );
      }
      for (const value of [minimum - 1, maximum + 1, minimum + 0.5, "off"]) {
        expect(validate({ ...config, key, value }), `${key} = ${value}`).toBe(
          false,
        );
      }
    }
  });

  it("accounts for every JSON body outside the existing Admin Jobs and Sources fixtures", () => {
    const earlierSlice = [
      "POST /jobs/render-tickets",
      "POST /jobs/source-tickets",
      "POST /jobs/source-refs",
      "POST /jobs/bulk-delete",
      "POST /sources/{id}/render",
      "POST /sources/{id}/source-ref",
    ];
    const documented = api.operations.flatMap(
      ({ method, path, requestBody }) => {
        if (!requestBody) return [];
        expect(requestBody.required, `${method} ${path}`).toBe(true);
        expect(Object.keys(requestBody.content)).toEqual(["application/json"]);
        return `${method} ${path}`;
      },
    );
    expect(documented.sort()).toEqual(
      [...earlierSlice, ...adminBodies.map(([operation]) => operation)].sort(),
    );
  });
});

describe("Renderer OpenAPI request contracts", () => {
  it("documents the ZIP uploads and the path parameters for transfers", () => {
    const api = openApi(rendererFile);
    const uploads = [];
    for (const { method, path, parameters, requestBody } of api.operations) {
      if (requestBody) {
        uploads.push(`${method} ${path}`);
        expect(requestBody).toEqual({
          required: true,
          content: {
            "application/zip": { schema: { type: "string", format: "binary" } },
          },
        });
      }
      const pathParameters = parameters.filter(
        ({ in: location }) => location === "path",
      );
      const names = pathParameters.map(({ name }) => name);
      expect(names.sort(), path).toEqual(
        Array.from(path.matchAll(/\{(\w+)\}/g), ([, name]) => name).sort(),
      );
      for (const { name, schema, required } of pathParameters) {
        expect(required, path).toBe(true);
        const validate = api.compile(schema);
        const values: Record<string, string> = {
          jobId,
          sourceId,
          path: "svg/objects/math-000001.svg",
          page: "page-1.png",
        };
        expect(validate(values[name]), name).toBe(true);
        expect(validate(""), name).toBe(false);
      }
      const length = parameters.find(
        ({ name, in: location }) =>
          name === "Content-Length" && location === "header",
      );
      expect(length?.required ?? false, path).toBe(Boolean(requestBody));
      if (length) {
        const validate = api.compile(length.schema);
        expect(validate(1)).toBe(true);
        expect(validate(0)).toBe(false);
      }
    }
    expect(uploads.sort()).toEqual([
      "PUT /api/v1/jobs/{jobId}/source",
      "PUT /api/v1/sources/{sourceId}/content",
    ]);
  });
});

describe("Browser App OpenAPI request contracts", () => {
  const api = openApi(appFile);
  const draft = "/projects/{id}/draft";
  const revision = "/projects/{id}/revisions/{revisionId}";
  const names = appEnvironmentNamesRequestSchema;
  const search = appEnvironmentSearchQuerySchema;
  const render = {
    sourceId,
    projectId,
    entrypoint: "main.tex",
    displayName: "Paper",
    originalFilename: "paper.zip",
  };
  const bodyCases: readonly ContractCase[] = [
    ...fontBodies(""),
    [
      "POST /fonts/transfers",
      fontTransferSchema,
      [
        {
          scope: "private",
          request: { source: "github-releases", query: "Org/Fonts" },
        },
        {
          scope: "shared",
          request: { source: "fontsource", query: "Noto", offset: 64 },
        },
        {
          scope: "private",
          request: { source: "google-fonts", query: "modern", offset: 10000 },
        },
        {
          scope: "private",
          request: { source: "google-fonts", query: "Sample" },
        },
        {
          scope: "shared",
          request: {
            source: "github-releases",
            repository: "Org/Fonts",
            repositoryId: 1,
            releaseId: 2,
            assetId: 3,
          },
        },
        {
          scope: "shared",
          request: {
            source: "fontsource",
            id: "sample",
            subset: "latin",
            version: "1.2.0",
            format: "woff2",
          },
        },
        {
          scope: "private",
          request: {
            source: "local",
            files: [{ filename: "Sample.otc", size: 12, sha256 }],
          },
        },
      ],
      [
        {
          scope: "private",
          request: {
            source: "google-fonts",
            query: "Sample",
            url: "https://example.test",
          },
        },
        {
          scope: "shared",
          request: { source: "debian-main", packageName: "../pool" },
        },
        {
          scope: "private",
          request: { source: "debian-main", packageName: "fonts-lmodern" },
        },
        {
          scope: "shared",
          request: { source: "debian-main", query: "modern", offset: 10000 },
        },
        {
          scope: "shared",
          request: {
            source: "github-releases",
            query: "https://github.com/Org/Fonts",
          },
        },
        {
          scope: "private",
          request: { source: "google-fonts", query: "modern", offset: 10001 },
        },
        {
          scope: "shared",
          request: { source: "fontsource", query: "Noto", format: "woff" },
        },
      ],
    ],
    [
      "POST /fonts/transfers/{transferId}/selection",
      fontChoiceSchema,
      [
        { index: 0 },
        { index: 63 },
        { index: 0, subset: "japanese" },
        { confirm: true },
      ],
      [
        { confirm: false },
        { index: 0, confirm: true },
        { index: -1 },
        { index: 64 },
        { index: 0, names: [] },
        { index: 0, subset: "../latin" },
      ],
    ],
    [
      "POST /pdf-inspections/compare",
      tools.compare_render_quality.inputSchema,
      [comparison],
      [{ ...comparison, after: target.jobId }],
    ],
    [
      "POST /environment/fonts/check",
      names,
      [{ names: [" Latin Modern "] }],
      [{ names: [] }, { names: [" "] }],
    ],
    [
      "POST /environment/packages/check",
      names,
      [{ names: [" amsmath "] }],
      [{ names: Array(51).fill("amsmath") }],
    ],
    [
      "PATCH /me/locale",
      appLocaleRequestSchema,
      displayLocales.map((locale) => ({ locale })),
      [{ locale: "en-US" }],
    ],
    [
      "POST /projects/{id}/revision-protection",
      appProtectionSchema,
      [{ revisionId: "revision_" + "a".repeat(32), protected: true }],
      [{ revisionId: "invalid", protected: false }],
    ],
    [
      "POST /projects/{id}/revision-cleanup/plan",
      appCleanupPlanSchema,
      [{ revisionIds: ["revision_" + "a".repeat(32)] }],
      [{ revisionIds: [] }],
    ],
    [
      "POST /projects/{id}/revision-cleanup/apply",
      appCleanupApplySchema,
      [{ revisionIds: ["revision_" + "a".repeat(32)], planHash: sha256 }],
      [{ revisionIds: [], planHash: "bad" }],
    ],
    [
      "POST /projects",
      appProjectNameRequestSchema,
      [{ displayName: " Paper " }],
      [{ displayName: " " }, { displayName: "a".repeat(201) }],
    ],
    [
      "PATCH /projects/{id}",
      appProjectNameRequestSchema,
      [{ displayName: "Renamed" }],
    ],
    [
      "PATCH /projects/{id}/output-retention",
      projectRetentionUpdateSchema,
      [
        { change: "latest", immediate: true },
        { change: "cleanup" },
        { change: "release-all" },
        { change: "hours", hours: 42 },
        { change: "inherit" },
      ],
      [{ change: "other" }, { change: "all", planHash: "bad" }],
    ],
    [
      "PATCH /projects/{id}/final-version",
      projectFinalVersionUpdateSchema,
      ...finalVersionUpdates,
    ],
    [
      "PATCH /projects/{id}/document-state/conditions",
      appConditionsRequestSchema,
      [
        {
          expectedVersion: 0,
          entries: [
            { kind: "purpose", basis: "unconfirmed", text: " Draft " },
            {
              kind: "authoring_profile",
              basis: "user_specified",
              text: "tagged-ja-v1",
            },
          ],
        },
      ],
      [
        {
          expectedVersion: 0,
          entries: [
            {
              kind: "authoring_profile",
              basis: "unconfirmed",
              text: "tagged-ja-v1",
            },
          ],
        },
      ],
    ],
    [
      `POST ${draft}`,
      projectDraftOpenRequestSchema,
      [{}, { revisionId }],
      [{ revisionId, replaceVersion: 1 }],
    ],
    [
      `PATCH ${draft}`,
      createProjectDraftUpdateRequestSchema(
        DEFAULT_RESOURCE_LIMITS.maxFileCount * 2,
      ),
      [
        {
          version: 1,
          engine: "uplatex",
          outputs: ["pdf", "svg"],
          files: [
            { path: "one.tex", remove: true },
            { path: "two.tex", sourcePath: "main.tex", sourceId },
          ],
        },
      ],
      [
        {
          version: 1,
          files: [{ path: "main.tex", text: "invalid App patch" }],
        },
        { version: 1, files: [{ path: "main.tex", sourceId }] },
        { version: 1, files: [], outputs: ["svg"] },
      ],
    ],
    [
      `PUT ${draft}/file`,
      appDraftTextRequestSchema,
      [{ version: 2, path: "main.tex", text: "" }],
      [{ version: 0, path: "main.tex", text: "" }],
    ],
    [`POST ${draft}/preview`, appDraftVersionRequestSchema, [{ version: 2 }]],
    [
      `POST ${draft}/replace`,
      appDraftReplaceRequestSchema,
      [{ version: 2, revisionId }],
    ],
    [
      `POST ${draft}/revisions`,
      appDraftSaveRequestSchema,
      [
        {
          version: 2,
          displayName: "Saved",
          description: " Review ",
          conditionsVersion: null,
          outputs: ["pdf"],
        },
      ],
      [{ version: 2, displayName: "Saved", conditionsVersion: 0 }],
    ],
    [
      `POST ${revision}/render`,
      appRevisionRenderRequestSchema,
      [{}, { outputs: ["pdf", "svg"] }],
      [{ outputs: ["svg"] }, { outputs: ["pdf", "pdf"] }],
    ],
    [
      "POST /render-tickets",
      appRenderTicketRequestSchema,
      [render, { ...render, outputs: ["pdf", "svg"], engine: "platex" }],
      [
        { ...render, originalFilename: "path/a.zip" },
        { ...render, originalFilename: " .. " },
        { ...render, originalFilename: "\u0000a.zip" },
        { ...render, originalFilename: "a.zip\u0000" },
        { ...render, engine: "unknown" },
      ],
    ],
    [
      "POST /source-tickets",
      createLegacyRenderTicketRequestSchema(
        DEFAULT_RESOURCE_LIMITS.maxUploadBytes,
      ),
      [{ size: 1, sha256 }],
      [
        { size: 0, sha256 },
        { size: 1, sha256, forRender: true },
      ],
    ],
  ];
  compareRequests(api, bodyCases, "body");
  compareRequests(
    api,
    [
      [
        "GET /jobs/{id}/manifest",
        tools.get_render_manifest.inputSchema.omit({ jobId: true }),
        [{}, { offset: 1, limit: 1 }],
        [{ limit: 51 }, { offset: 1.2 }],
      ],
      [
        "GET /environment/fonts/search",
        search,
        [{ query: " Latin ", cursor: "2" }],
        [{ query: " " }, { query: "a".repeat(101) }],
      ],
      [
        "GET /environment/packages/search",
        search,
        [{ query: "math" }],
        [{ query: "math", cursor: "-1" }],
      ],
    ],
    "query",
  );

  it("accounts for the body media types and optional bodies across all operations", () => {
    const json = api.operations.filter(
      ({ requestBody }) => requestBody?.content["application/json"],
    );
    expect(json.map(({ method, path }) => `${method} ${path}`).sort()).toEqual(
      bodyCases.map(([operation]) => operation).sort(),
    );
    expect(
      json
        .filter(({ requestBody }) => !requestBody?.required)
        .map(({ method, path }) => `${method} ${path}`)
        .sort(),
    ).toEqual([`POST ${draft}`, `POST ${revision}/render`]);
    const stream = api.operations.filter(
      ({ requestBody }) =>
        requestBody && !requestBody.content["application/json"],
    );
    expect(
      stream.map(({ method, path, requestBody }) => ({
        method,
        path,
        required: requestBody?.required ?? false,
        content: requestBody?.content,
      })),
    ).toEqual([
      {
        method: "POST",
        path: "/fonts/import",
        required: true,
        content: {
          "application/octet-stream": {
            schema: { type: "string", format: "binary" },
          },
        },
      },
      {
        method: "POST",
        path: "/fonts",
        required: true,
        content: {
          "application/octet-stream": {
            schema: { type: "string", format: "binary" },
          },
        },
      },
      {
        method: "POST",
        path: "/fonts/transfers/{transferId}/files",
        required: true,
        content: {
          "application/octet-stream": {
            schema: { type: "string", format: "binary" },
          },
        },
      },
      {
        method: "PUT",
        path: `${draft}/file/content`,
        required: false,
        content: {
          "application/octet-stream": {
            schema: { type: "string", format: "binary" },
          },
          "text/plain; charset=utf-8": { schema: { type: "string" } },
        },
      },
    ]);
  });

  it("requires matching path parameters and the origin on mutations", () => {
    for (const { method, path, parameters } of api.operations) {
      const pathParameters = parameters.filter(
        ({ in: location }) => location === "path",
      );
      expect(
        pathParameters.map(({ name }) => name).sort(),
        `${method} ${path}`,
      ).toEqual(
        Array.from(path.matchAll(/\{(\w+)\}/g), ([, name]) => name).sort(),
      );
      for (const { name, required, schema } of pathParameters) {
        const id = path.startsWith("/jobs/")
          ? jobId
          : path.startsWith("/sources/")
            ? sourceId
            : projectId;
        const examples: Record<string, string> = {
          fontId,
          transferId: "01234567-89ab-4cde-8012-3456789abcde",
          id,
          jobId,
          revisionId,
          sourceId,
          kind: "archive",
          name: "page-1.png",
          path: "svg/objects/math-000001.svg",
        };
        const validate = api.compile(schema);
        expect(required, path).toBe(true);
        expect(validate(examples[name]), `${path} ${name}`).toBe(true);
        expect(validate(""), `${path} ${name}`).toBe(false);
        if (name === "id" || name === "sourceId") {
          expect(validate(id === jobId ? projectId : jobId), path).toBe(false);
        }
      }
      expect(
        parameters.find(({ name }) => name === "Origin")?.required ?? false,
        path,
      ).toBe(!["GET", "HEAD", "OPTIONS"].includes(method));
    }
  });

  it("documents page defaults and requires version, path, size and PDF digest where used", () => {
    const query = (path: string, method = "GET") =>
      api
        .get(path, method)
        .parameters.filter(({ in: location }) => location === "query");
    for (const path of [
      "/jobs",
      "/projects",
      "/projects/{id}",
      `${revision}/jobs`,
    ]) {
      const [size, cursor] = query(path);
      expect(size).toMatchObject({
        name: "pageSize",
        schema: { type: "integer", minimum: 1, maximum: 100, default: 50 },
      });
      expect(cursor?.name).toBe("cursor");
      expect([size?.required, cursor?.required]).not.toContain(true);
    }
    const required = (parameters: Parameter[]) =>
      parameters
        .filter(({ required }) => required)
        .map(({ name }) => name)
        .sort();
    expect(required(query(`${draft}/file`))).toEqual(["path", "version"]);
    expect(required(query(`${draft}/file/content`, "PUT"))).toEqual([
      "path",
      "size",
      "version",
    ]);
    const bundle = query(`${revision}/jobs/{jobId}/bundle.zip`);
    expect(required(bundle)).toEqual(["pdfSha256"]);
    expect(bundle.map(({ name }) => name).sort()).toEqual([
      "manifestSha256",
      "pdfSha256",
      "reportSha256",
    ]);
    for (const { schema } of bundle) {
      const validate = api.compile(schema);
      expect(validate(sha256)).toBe(true);
      expect(validate("not-a-digest")).toBe(false);
    }
  });

  it("documents the key requirement and replay window for each operation", () => {
    const documented = api.operations.flatMap(
      ({ method, path, parameters }) => {
        const key = parameters.find(
          ({ in: location, name }) =>
            location === "header" && name === "Idempotency-Key",
        );
        if (!key) return [];
        const validate = api.compile(key.schema);
        expect(validate("a".repeat(16)), path).toBe(true);
        expect(validate("a".repeat(15)), path).toBe(false);
        expect(validate("a".repeat(200)), path).toBe(true);
        expect(validate("a".repeat(201)), path).toBe(false);
        const window = key.description?.match(/\b\d+ (?:minutes|hours)\b/g);
        if (!key.required && path.startsWith(draft))
          expect(key.description).toContain("seven days");
        return [[`${method} ${path}`, key.required ?? false, window]];
      },
    );
    expect(documented).toEqual([
      ["POST /jobs/{id}/retry", true, ["24 hours"]],
      ["POST /jobs/{id}/retry-svg", true, ["24 hours"]],
      ["POST /projects", false, ["24 hours"]],
      [`POST ${draft}/preview`, false, ["24 hours"]],
      [`POST ${draft}/revisions`, false, ["24 hours"]],
      [`POST ${revision}/render`, true, ["24 hours"]],
      ["POST /render-tickets", true, ["24 hours"]],
      ["POST /source-tickets", true, ["10 minutes", "24 hours"]],
    ]);
    const rerender = api.get(`${revision}/render`, "POST").description;
    expect(rerender).toContain(`GET ${revision}/jobs before resubmitting`);
    expect(rerender).toContain("can enqueue another Job");
    expect(api.get("/render-tickets", "POST").description).toContain(
      "job list before resubmitting",
    );
  });
});
