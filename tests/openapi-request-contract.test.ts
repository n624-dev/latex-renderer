import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";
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
  resetPasswordRequestSchema,
  updateUserRequestSchema,
} from "../apps/admin-api/src/routes/users.js";
import {
  attachProjectRevisionRequestSchema,
  projectNameRequestSchema,
  renderProjectRevisionRequestSchema,
} from "../apps/internal-api/src/routes.js";
import {
  adminMutationReasonRequestSchema,
  apiKeyScopeSchema,
  createApiKeySchema,
  createServiceAccountSchema,
  createUserSchema,
  pdfInspectionInputSchema,
  projectIdSchema,
  projectRevisionIdSchema,
  renderTicketRequestSchema,
  sourceTicketRequestSchema,
} from "../packages/contracts/src/index.js";
import { rendererApiAuthoringTools } from "../packages/contracts/src/renderer-mcp-definitions.js";
import {
  localMcpCapabilitiesPreference,
  localMcpOperationAvailabilityPreference,
} from "../packages/contracts/src/renderer-mcp.js";
import { gatewayRoute } from "../packages/gateway-core/src/index.js";
import {
  openApiOperations,
  readOpenApi,
} from "./helpers/http-route-contract.js";

type Parameter = {
  $ref?: string;
  in: string;
  name: string;
  required?: boolean;
  schema?: object;
  content?: { "application/json"?: { schema: object } };
};
type Operation = {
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
const projectPath = "/api/v1/projects/{projectId}";
const revisionPath = projectPath + "/revisions/{revisionId}";
const jobPath = "/api/v1/job-tickets/{jobId}";
const projectId = `project_${"a".repeat(32)}`;
const revisionId = `revision_${"b".repeat(32)}`;
const jobId = `job_${"c".repeat(32)}`;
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
  .extend({ params: pdfInspectionInputSchema.optional() });
const previewPages = tools.get_render_preview_pages.inputSchema.omit({
  jobId: true,
});
const gatewayBodies: readonly ContractCase[] = [
  [
    "POST /api/v1/projects",
    projectNameRequestSchema,
    [{ displayName: " Paper " }],
    [{ displayName: " " }, { displayName: "x".repeat(201) }],
  ],
  [
    `PATCH ${projectPath}`,
    projectNameRequestSchema,
    [{ displayName: "Draft" }],
    [{ displayName: "" }],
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
    [attach, { ...attach, outputs: ["pdf", "svg"], engine: "xelatex" }],
    [
      { ...attach, originalFilename: "a/b.zip" },
      { ...attach, originalFilename: " .. " },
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
      { retrySvgJobId: jobId },
    ],
    [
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
    ],
    [
      { engine: "lualatex", requirements: [] },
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
    ],
    [
      { pdfSha256: sha256, pages: [101] },
      { pdfSha256: sha256, params: {} },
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
        tools.get_render_diagnostics.inputSchema.omit({ jobId: true }),
        [{ stage: "pdf", offset: 0, limit: 25 }],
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
        ],
        [{ startLine: 0 }],
      ],
      [
        `GET ${jobPath}/pdf-inspection`,
        tools.get_render_quality_report.inputSchema.omit({ jobId: true }),
        [{ pdfSha256: sha256, cursor: "next" }],
        [{ pdfSha256: sha256, cursor: "" }],
      ],
      [
        `GET ${jobPath}/manifest`,
        tools.get_render_manifest.inputSchema.omit({ jobId: true }),
        [{}],
      ],
    ],
    "query",
  );

  it("requires JSON and idempotency headers where Gateway dispatch requires them", () => {
    const fixtures = { projectId, revisionId, jobId };
    const pathSchemas = {
      projectId: projectIdSchema,
      revisionId: projectRevisionIdSchema,
      jobId: tools.get_render_manifest.inputSchema.shape.jobId,
    };
    const covered = [];
    for (const { method, path, parameters, requestBody } of api.operations) {
      const concrete = path.replace(
        /\{(projectId|revisionId|jobId)\}/g,
        (_, key: keyof typeof fixtures) => fixtures[key],
      );
      const route = gatewayRoute(concrete, method);
      if (route === "health") continue;
      if (typeof route !== "object")
        throw new Error(`Missing Gateway operation ${method} ${path}`);
      const label = `${method} ${path}`;
      expect(requestBody?.required ?? false, label).toBe(route.bodyRequired);
      expect(Boolean(requestBody?.content["application/json"]), label).toBe(
        route.bodyRequired,
      );
      if (route.bodyRequired) covered.push(label);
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
  });
});

const reason = { reason: " Review completed " };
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
    ],
  ],
  [
    "PATCH /users/{id}",
    updateUserRequestSchema,
    [{ email: null }, { displayName: "Test", role: "owner" }],
    [{ ignored: true }],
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
    [{ ...account, clientType: "unknown" }],
  ],
  [
    "PATCH /service-accounts/{id}",
    updateServiceAccountRequestSchema,
    [{ name: "New name" }, { clientType: "generic" }],
    [{}, { ownerUserId: account.ownerUserId }],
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
      { ...reason, normalAutoUpdateMode: "monthly", securityAutoUpdateEnabled: true },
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
      { ...reason, selector: { mode: "digest", value: `sha256:${"a".repeat(64)}` }, languages: [] },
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
    "PATCH /system/config",
    updateSystemConfigRequestSchema,
    [{ ...config, value: 10 }],
    [{ ...config, value: 0 }],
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
