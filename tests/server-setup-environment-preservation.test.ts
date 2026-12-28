import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { loadWorkerConfig } from "../apps/renderer-worker/src/config.js";
import {
  serverSetupChangeReview,
  serverSetupChangeUnits,
} from "../deploy/scripts/authentication-change.mjs";
import { maxAdvisoryBytes } from "../deploy/scripts/security-advisories.mjs";
import {
  imageUpdateStateMaxBytes,
  setupEnvironmentInventory,
  supplementalInventory,
} from "../deploy/scripts/server-settings-inventory.mjs";
import { describe, expect, it, vi } from "vitest";
import {
  importServerSetupReview,
  patchServerSetupReview,
  setupSettingsDiff,
} from "../packages/server-setup-core/src/index.mjs";
import {
  installationSettingsUnchanged,
  serverSetupEnvironmentFile,
} from "../deploy/scripts/server-setup-initial-host.mjs";
import { installationSetupUnits } from "../deploy/scripts/server-setup-units.mjs";
import { systemdEnvironment } from "./helpers/systemd-environment.js";

const before = [
  "# operator annotation",
  "DEPLOYMENT_MODE=standalone",
  "AUTH_MODE=password",
  "PUBLIC_ORIGIN=https://localhost:8443",
  "RENDERER_PUBLIC_URL=https://localhost:8443",
  "INGRESS_ACCESS_SCOPE=local",
  "INGRESS_TLS_PROVIDER=custom",
  "INGRESS_LISTEN_ADDRESS=127.0.0.1",
  "DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3",
  "STORAGE_ROOT=/var/lib/latex-renderer/storage",
  `RENDERER_IMAGE=sha256:${"a".repeat(64)}`,
  "ARTIFACT_RETENTION_HOURS=72",
  "IMAGE_CLEANUP_INTERVAL_HOURS=48",
  "TICKET_SIGNING_KID=v7",
  "API_KEY_PEPPER_ID=v3",
  "DOCKER_HOST=unix:///run/user/9912/docker.sock",
  "RENDERER_CONTAINER_UID=32001",
  "RENDERER_CONTAINER_GID=32002",
  "ADMIN_API_WRITE_ENABLED=false",
  "PRIVATE_FIXTURE_TOKEN=opaque=fixture-only",
  "OIDC_CLIENT_SECRET_FILE=/private/fixture-secret",
  "",
].join("\n");
const oidcEnvironment = before.replace(
  "AUTH_MODE=password",
  [
    "AUTH_BACKEND=native",
    "AUTH_PASSWORD_ENABLED=true",
    "AUTH_OIDC_ENABLED=true",
    "OIDC_ISSUER=https://identity.example.test/tenant",
    "OIDC_CLIENT_ID=fixture-client",
    "OIDC_DISPLAY_NAME=School Account",
  ].join("\n"),
);
describe("private HTTPS setup EnvironmentFile merge", () => {
  it("preserves unrelated settings, comments, secret references and rotated identities without changing public parser scope", () => {
    const review = importServerSetupReview(before),
      after = serverSetupEnvironmentFile("ingress", before, review, 1001);
    for (const line of before
      .split("\n")
      .filter((line) => Boolean(line) && !line.startsWith("AUTH_MODE=")))
      expect(after).toContain(line + "\n");
    expect(after).not.toContain("AUTH_MODE=");
    expect(after).toContain("AUTH_BACKEND=native\n");
    expect(after).not.toContain("STANDALONE_TRUST_LOOPBACK_PROXY=");
    expect(importServerSetupReview(after)).toEqual(review);
    expect(JSON.stringify(review)).not.toMatch(
      /PRIVATE_FIXTURE_TOKEN|opaque|fixture-secret|TICKET_SIGNING_KID|IMAGE_CLEANUP/,
    );
  });
  it("applies reviewed fields once without duplicating the original managed keys", () => {
    const untrusted = before + "STANDALONE_TRUST_LOOPBACK_PROXY=false\n";
    const review = importServerSetupReview(untrusted),
      modified = {
        ...review,
        runtime: {
          ...review.runtime,
          limits: { ...review.runtime.limits, maxLogBytes: 123456 },
        },
      };
    const after = serverSetupEnvironmentFile(
      "ingress",
      untrusted,
      modified,
      1001,
    );
    expect(after.match(/^MAX_LOG_BYTES=/gm)).toHaveLength(1);
    expect(after).toContain("MAX_LOG_BYTES=123456\n");
    expect(after).toContain("TICKET_SIGNING_KID=v7\n");
    expect(after).toContain("STANDALONE_TRUST_LOOPBACK_PROXY=false\n");
    expect(importServerSetupReview(after).operator?.trustLoopbackProxy).toBe(
      false,
    );
  });
  it.each([
    "STANDALONE_TRUST_LOOPBACK_PROXY=tr\\ue",
    "STANDALONE_TRUST_LOOPBACK_PROXY=true\\",
    'STANDALONE_TRUST_LOOPBACK_PROXY="true"',
    "STANDALONE_TRUST_LOOPBACK_PROXY='false'",
    "STANDALONE_TRUST_LOOPBACK_PROXY= true",
    "STANDALONE_TRUST_LOOPBACK_PROXY=false ",
    "STANDALONE_TRUST_LOOPBACK_PROXY=TRUE",
    "STANDALONE_TRUST_LOOPBACK_PROXY=",
    "PRIVATE_CONTINUED=prefix\\\nSTANDALONE_TRUST_LOOPBACK_PROXY=true",
    'PRIVATE_QUOTED="prefix\nSTANDALONE_TRUST_LOOPBACK_PROXY=true\nPRIVATE_END=suffix"',
    "# continued comment\\\nSTANDALONE_TRUST_LOOPBACK_PROXY=true",
  ])(
    "rejects ambiguous loopback proxy trust in preview and no-op comparison (%j)",
    (line) => {
      const environment = before + line + "\n";
      const error =
        /renderer\.env requires STANDALONE_TRUST_LOOPBACK_PROXY=true or STANDALONE_TRUST_LOOPBACK_PROXY=false/;
      expect(() => importServerSetupReview(environment)).toThrow(error);
      expect(() =>
        installationSettingsUnchanged(
          { environment },
          { environment: before + "STANDALONE_TRUST_LOOPBACK_PROXY=false\n" },
        ),
      ).toThrow(error);
    },
  );
  it("imports canonical trust after quoted and escaped operator values", () => {
    const environment =
      before +
      [
        'PRIVATE_QUOTED="prefix',
        'PRIVATE_END=suffix"',
        'PRIVATE_ESCAPED="quote: \\""',
        "PRIVATE_BACKSLASH=ends-with-escaped-backslash\\\\",
        "STANDALONE_TRUST_LOOPBACK_PROXY=true",
        "",
      ].join("\n");
    expect(
      importServerSetupReview(environment).operator?.trustLoopbackProxy,
    ).toBe(true);
  });
  it("limits fixed initialization defaults to a fresh installation", () => {
    const review = importServerSetupReview(before);
    const after = serverSetupEnvironmentFile("initial", before, review, 1001);
    expect(after).toContain("TICKET_SIGNING_KID=v1\n");
    expect(after).toContain("API_KEY_PEPPER_ID=v1\n");
    expect(after).toContain("DOCKER_HOST=unix:///run/user/1001/docker.sock\n");
    expect(after).not.toContain("STANDALONE_TRUST_LOOPBACK_PROXY=");
    expect(after).not.toContain("PRIVATE_FIXTURE_TOKEN");
    expect(parseEnv(after)).toMatchObject({
      IMAGE_MANAGER_INITIAL_NORMAL_AUTO_UPDATE_MODE: "weekly",
      IMAGE_MANAGER_INITIAL_SECURITY_AUTO_UPDATE_ENABLED: "true",
    });
    expect(installationSetupUnits("initial", review)).toContain(
      "latex-renderer-image-refresh.timer",
    );
    expect(installationSetupUnits("ingress", review)).not.toContain(
      "latex-renderer-image-refresh.timer",
    );
    expect(
      serverSetupEnvironmentFile("ingress", before, review, 1001),
    ).not.toContain("IMAGE_MANAGER_INITIAL_");
    const olderPendingEnvironment = after.replace(
      /^IMAGE_MANAGER_INITIAL_.*\n/gm,
      "",
    );
    expect(
      serverSetupEnvironmentFile(
        "initial",
        "",
        review,
        1001,
        olderPendingEnvironment,
      ),
    ).toBe(olderPendingEnvironment);
    expect(
      serverSetupEnvironmentFile("ingress", after, review, 1001),
    ).toContain("IMAGE_MANAGER_INITIAL_NORMAL_AUTO_UPDATE_MODE=weekly\n");
  });
  it.each([
    "学校アカウント – Compte de l’école",
    "Bob's SSO",
    'My "School" Account',
  ])(
    "writes the OIDC label %j so that the systemd EnvironmentFile model, Node's parseEnv and the setup parser read the same renderer.env",
    (label) => {
      const review = patchServerSetupReview(
        importServerSetupReview(oidcEnvironment),
        { "authentication.oidc.displayName": label },
        "existing",
      );
      const after = serverSetupEnvironmentFile("initial", "", review, 1001);
      expect(after).toContain(`OIDC_DISPLAY_NAME=${label}\n`);
      expect(
        importServerSetupReview(after).deployment.authentication.authentication,
      ).toMatchObject({ oidc: { displayName: label } });
      // The line-based setup parser, Node and the systemd EnvironmentFile model
      // agree on every assignment.
      const lines = after.split("\n").filter(Boolean);
      const assignments = Object.fromEntries(
        lines.map((line) => [
          line.slice(0, line.indexOf("=")),
          line.slice(line.indexOf("=") + 1),
        ]),
      );
      expect(parseEnv(after)).toEqual(assignments);
      expect(systemdEnvironment(after)).toEqual(assignments);
      expect(lines[lines.indexOf(`OIDC_DISPLAY_NAME=${label}`) + 1]).toMatch(
        /^[A-Z][A-Z0-9_]*=/,
      );
    },
  );
  it.each([
    ['"School"', "starts with a quote"],
    ["`School", "starts with a quote"],
    ["Example\\", "contains a backslash"],
    ["School #1", "contains #"],
    ["School#1", "contains #"],
  ])(
    "rejects the OIDC label %j, which %s, during review and before writing renderer.env",
    (label) => {
      const refusal =
        "OIDC display name must not start with a quote or contain a backslash or #";
      const installed = importServerSetupReview(oidcEnvironment);
      for (const scope of ["initial", "existing"] as const)
        expect(() =>
          patchServerSetupReview(
            installed,
            { "authentication.oidc.displayName": label },
            scope,
          ),
        ).toThrow(refusal);
      const candidate = structuredClone(installed) as unknown as {
        deployment: {
          authentication: { authentication: { oidc: { displayName: string } } };
        };
      };
      candidate.deployment.authentication.authentication.oidc.displayName =
        label;
      expect(() =>
        serverSetupEnvironmentFile(
          "initial",
          "",
          candidate as unknown as typeof installed,
          1001,
        ),
      ).toThrow(refusal);
      // A file that already holds this spelling can still be read for review.
      expect(
        importServerSetupReview(
          oidcEnvironment.replace("School Account", label),
        ).deployment.authentication.authentication,
      ).toMatchObject({ oidc: { displayName: label } });
    },
  );
  it("keeps other settings blocked while an installed OIDC label is one setup no longer writes, until a review changes the label", () => {
    const refusal =
      "OIDC display name must not start with a quote or contain a backslash or #";
    const installed = importServerSetupReview(
      oidcEnvironment.replace("School Account", "School #1"),
    );
    expect(() =>
      patchServerSetupReview(
        installed,
        { "operator.artifactRetentionHours": 48 },
        "existing",
      ),
    ).toThrow(refusal);
    // The same review may change the label and the other setting.
    const together = patchServerSetupReview(
      installed,
      {
        "authentication.oidc.displayName": "School 1",
        "operator.artifactRetentionHours": 48,
      },
      "existing",
    );
    expect(together.operator).toMatchObject({ artifactRetentionHours: 48 });
    expect(together.deployment.authentication.authentication).toMatchObject({
      oidc: { displayName: "School 1" },
    });
    const relabelled = patchServerSetupReview(
      installed,
      { "authentication.oidc.displayName": "School 1" },
      "existing",
    );
    expect(
      patchServerSetupReview(
        relabelled,
        { "operator.artifactRetentionHours": 48 },
        "existing",
      ).operator,
    ).toMatchObject({ artifactRetentionHours: 48 });
  });
  it.each([
    before + "ARTIFACT_RETENTION_HOURS=1\n",
    before + "PRIVATE=value\r\n",
    before + "PRIVATE=value\0\n",
  ])(
    "still validates excluded/private input lines before merging",
    (contents) => {
      expect(() =>
        serverSetupEnvironmentFile(
          "ingress",
          contents,
          importServerSetupReview(before),
          1001,
        ),
      ).toThrow();
    },
  );
});

describe("effective setup environment inventory", () => {
  it("shows the same defaults for setup while distinguishing an existing unset policy", () => {
    const review = importServerSetupReview(before);
    const rows = (initial: boolean) =>
      setupEnvironmentInventory(review, {}, { initial }).filter((row) =>
        ["normalAutoUpdateMode", "securityAutoUpdateEnabled"].includes(
          row.environment,
        ),
      );
    expect(rows(true)).toMatchObject([
      {
        environment: "normalAutoUpdateMode",
        default: "weekly",
        effective: "weekly",
        source: "initial setup",
      },
      {
        environment: "securityAutoUpdateEnabled",
        default: true,
        effective: true,
        source: "initial setup",
      },
    ]);
    expect(rows(false)).toMatchObject([
      {
        environment: "normalAutoUpdateMode",
        default: "weekly",
        effective: "manual",
        source: "unset",
      },
      {
        environment: "securityAutoUpdateEnabled",
        default: true,
        effective: null,
        source: "unset",
      },
    ]);
  });

  it("reads Image Manager state that holds a maximum-size signed advisory catalog", () => {
    expect(imageUpdateStateMaxBytes).toBeGreaterThanOrEqual(
      4 * maxAdvisoryBytes,
    );
  });

  it("reports saved policy and legacy Latest behavior independently of the fresh defaults", () => {
    const policies = (desired: Record<string, unknown>) =>
      supplementalInventory({}, { imageUpdateState: { desired } }).filter(
        (row) =>
          ["normalAutoUpdateMode", "securityAutoUpdateEnabled"].includes(
            row.environment,
          ),
      );
    expect(
      policies({ autoUpdate: true, selector: { mode: "latest" } }),
    ).toMatchObject([
      { effective: "daily", default: "weekly", source: "legacy autoUpdate" },
      { effective: null, default: true, source: "unset" },
    ]);
    expect(
      policies({
        normalAutoUpdateMode: "monthly",
        securityAutoUpdateEnabled: false,
      }),
    ).toMatchObject([
      {
        effective: "monthly",
        default: "weekly",
        source: "image-manager/state.json",
      },
      { effective: false, default: true, source: "image-manager/state.json" },
    ]);
  });

  it("covers the four managed deployment templates and never serializes credentials or unknown values", () => {
    const inventory = setupEnvironmentInventory(
      importServerSetupReview(before),
      {
        configuredEnvironment: [
          "ARTIFACT_RETENTION_HOURS",
          "ADMIN_API_WRITE_ENABLED",
        ],
        overrides: { MAX_QUEUE_LENGTH: 15 },
        inventory: supplementalInventory({
          "renderer.env": {
            OIDC_CLIENT_SECRET_FILE: "/private/fixture-secret",
            UPDATE_LOG_RETENTION_DAYS: "14",
            FIXTURE_UNKNOWN: "unexpected-value",
          },
          "update-manager.env": { UPDATE_LOG_RETENTION_DAYS: "21" },
          "deployment.env": { CLOUDFLARE_API_TOKEN: "fixture-secret" },
        }),
      },
    );
    for (const file of [
      ".env.example",
      "deploy/renderer-io.env.example",
      "deploy/update-manager.env.example",
      "deploy/deployment.env.example",
    ]) {
      const contents = readFileSync(
        new URL(`../${file}`, import.meta.url),
        "utf8",
      );
      for (const [, key] of contents.matchAll(/^(?:# )?([A-Z][A-Z0-9_]+)=/gm))
        expect(
          inventory.some((row) => row.environment === key),
          key,
        ).toBe(true);
    }
    expect(inventory).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          environment: "MAX_QUEUE_LENGTH",
          effective: 15,
          source: "SQLite",
        }),
        expect.objectContaining({
          environment: "UPDATE_LOG_RETENTION_DAYS",
          default: 7,
          effective: 14,
          source: "renderer.env",
        }),
        expect.objectContaining({
          environment: "ARTIFACT_RETENTION_HOURS",
          default: 24,
          effective: 72,
          source: "renderer.env",
        }),
        expect.objectContaining({
          environment: "DRAFT_PREVIEW_RETENTION_HOURS",
          effective: 72,
          source: "ARTIFACT_RETENTION_HOURS",
        }),
        expect.objectContaining({
          environment: "ADMIN_API_WRITE_ENABLED",
          effective: false,
          changes: {
            web: ["initial", "existing", "ingress"],
            cui: ["initial", "existing", "ingress"],
            cli: ["initial", "existing", "ingress"],
          },
        }),
        expect.objectContaining({
          environment: "ADMIN_UI_ENABLED",
          changes: { web: [], cui: [], cli: [] },
        }),
      ]),
    );
    expect(JSON.stringify(inventory)).not.toMatch(
      /fixture-secret|unexpected-value/,
    );
  });

  it("rejects invalid preview image settings instead of showing the default", () => {
    const key = "IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES";
    for (const value of [
      "0",
      "FALSE",
      "unknown",
      "",
      " true",
      "false ",
      "'0'",
      '"FALSE"',
      "'false",
      "\"true'",
      '"false "',
    ]) {
      expect(() =>
        importServerSetupReview(before + key + "=" + value + "\n"),
      ).toThrow(key);
    }
    expect(() =>
      importServerSetupReview(
        before + "OTHER=continued\\\n" + key + "=false\n",
      ),
    ).toThrow(key);
  });

  it("preserves quoted preview settings accepted by the cleanup policy", () => {
    const key = "IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES";
    for (const quote of ["", "'", '"']) {
      for (const value of [true, false]) {
        const source =
          before + key + "=" + quote + String(value) + quote + "\n";
        const review = importServerSetupReview(source);
        expect(review.operator?.keepPreviewRuntimes).toBe(value);
        expect(parseEnv(source)[key]).toBe(String(value));
        expect(
          parseEnv(serverSetupChangeReview(source, review).after)[key],
        ).toBe(String(value));
      }
    }
  });

  it("round-trips a bounded multi-setting patch through all server scopes", () => {
    const current = importServerSetupReview(before);
    for (const scope of ["initial", "existing", "ingress"] as const) {
      const candidate = patchServerSetupReview(
        current,
        {
          "operator.keepPreviewRuntimes": false,
          "operator.sourceTreeMaxBytes": 16 * 1024 ** 2,
          "operator.sourceTreeUserMaxBytes": 8 * 1024 ** 2,
          "operator.artifactRetentionHours": 48,
          "operator.adminApiWriteEnabled": false,
        },
        scope,
      );
      const result =
        scope === "existing"
          ? serverSetupChangeReview(before, candidate).after
          : serverSetupEnvironmentFile(scope, before, candidate, 1001);
      const key = "IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES";
      expect(parseEnv(result)[key]).toBe("false");
      if (scope === "ingress") {
        const units = installationSetupUnits("ingress", candidate, false, true);
        expect(units).toContain("latex-renderer-image-manager.service");
        expect(units).not.toContain("latex-renderer-update-manager.service");
      }
      expect(
        setupEnvironmentInventory(importServerSetupReview(result), {
          configuredEnvironment: [key],
        }).filter((row) => row.environment === key),
      ).toEqual([
        expect.objectContaining({
          default: true,
          effective: false,
          source: "renderer.env",
        }),
      ]);
      expect(result).toContain("ADMIN_API_WRITE_ENABLED=false\n");
      expect(result).toContain("SOURCE_TREE_MAX_BYTES=16777216\n");
      expect(importServerSetupReview(result).operator).toMatchObject(
        candidate.operator ?? {},
      );
      // Read the generated EnvironmentFile through the Worker consumer.
      try {
        vi.stubEnv("RENDERER_SECCOMP_PROFILE", "/fixture/seccomp.json");
        for (const [key, value] of Object.entries(parseEnv(result)))
          vi.stubEnv(key, value);
        expect(loadWorkerConfig()).toMatchObject({
          keepPreviewRuntimes: false,
          sourceTreeMaxBytes: 16 * 1024 ** 2,
          sourceTreeUserMaxBytes: 8 * 1024 ** 2,
          artifactRetentionHours: 48,
        });
      } finally {
        vi.unstubAllEnvs();
      }
      if (scope === "existing")
        expect(serverSetupChangeUnits(before, result)).toContain(
          "latex-renderer-worker.service",
        );
      expect(setupSettingsDiff(current, candidate)).toContainEqual(
        expect.objectContaining({
          name: "operator.draftPreviewRetentionHours",
          effective: 48,
          retentionReduced: true,
        }),
      );
    }
    expect(() =>
      patchServerSetupReview(
        current,
        { "operator.sourceTreeMaxBytes": 1024 },
        "existing",
      ),
    ).toThrow(/SOURCE_TREE_USER_MAX_BYTES/);
    expect(() =>
      patchServerSetupReview(
        current,
        { "operator.sourceTreeTtlSeconds": 59 },
        "existing",
      ),
    ).toThrow(/Invalid/);
  });

  it("keeps, changes and resets the PSI limits without touching other settings", () => {
    const current = importServerSetupReview(before);
    expect(current.operator).not.toHaveProperty("memoryPsiLimitPercent");
    const candidate = patchServerSetupReview(
      current,
      {
        "operator.memoryPsiLimitPercent": "12.5",
        "operator.ioPsiLimitPercent": "off",
      },
      "existing",
    );
    expect(setupSettingsDiff(current, candidate)).toEqual([
      expect.objectContaining({
        name: "operator.memoryPsiLimitPercent",
        before: 10,
        after: 12.5,
      }),
      expect.objectContaining({
        name: "operator.ioPsiLimitPercent",
        before: 50,
        after: "off",
      }),
    ]);
    const { after } = serverSetupChangeReview(before, candidate);
    const kept = Object.fromEntries(
      Object.entries(parseEnv(before)).filter(([key]) => key !== "AUTH_MODE"),
    );
    expect(parseEnv(after)).toMatchObject({
      ...kept,
      RENDERER_MEMORY_PSI_LIMIT_PERCENT: "12.5",
      RENDERER_IO_PSI_LIMIT_PERCENT: "off",
    });
    for (const name of [
      "operator.memoryPsiLimitPercent",
      "operator.ioPsiLimitPercent",
    ]) {
      const single = patchServerSetupReview(
        current,
        { [name]: 20 },
        "existing",
      );
      expect(
        serverSetupChangeUnits(
          before,
          serverSetupChangeReview(before, single).after,
        ),
        name,
      ).toEqual(
        expect.arrayContaining([
          "latex-renderer-worker.service",
          "latex-renderer-admin-api.service",
        ]),
      );
    }
    // An unrelated change keeps explicit values.
    const unrelated = patchServerSetupReview(
      importServerSetupReview(after),
      {
        "operator.sourceTreeTtlSeconds": 600,
      },
      "existing",
    );
    expect(
      parseEnv(serverSetupChangeReview(after, unrelated).after),
    ).toMatchObject({
      RENDERER_MEMORY_PSI_LIMIT_PERCENT: "12.5",
      RENDERER_IO_PSI_LIMIT_PERCENT: "off",
    });
    const reset = patchServerSetupReview(
      importServerSetupReview(after),
      {
        "operator.memoryPsiLimitPercent": null,
        "operator.ioPsiLimitPercent": 50,
      },
      "existing",
    );
    expect(reset.operator).toMatchObject({
      memoryPsiLimitPercent: 10,
      ioPsiLimitPercent: 50,
    });
    for (const value of [0, 100.1, "1.234", "none", "", true])
      expect(
        () =>
          patchServerSetupReview(
            current,
            {
              "operator.memoryPsiLimitPercent": value,
            },
            "existing",
          ),
        String(value),
      ).toThrow();
    expect(() =>
      importServerSetupReview(before + "RENDERER_IO_PSI_LIMIT_PERCENT=200\n"),
    ).toThrow("RENDERER_IO_PSI_LIMIT_PERCENT");
    expect(
      setupEnvironmentInventory(importServerSetupReview(after), {
        overrides: { RENDERER_IO_PSI_LIMIT_PERCENT: 60 },
        configuredEnvironment: Object.keys(parseEnv(after)),
      }),
    ).toContainEqual(
      expect.objectContaining({
        environment: "RENDERER_IO_PSI_LIMIT_PERCENT",
        default: 50,
        effective: 60,
      }),
    );
  });

  it("keeps the metrics output off until it is chosen", () => {
    const current = importServerSetupReview(before);
    expect(current.operator).not.toHaveProperty("metricsEnabled");
    const candidate = patchServerSetupReview(
      current,
      { "operator.metricsEnabled": true },
      "existing",
    );
    expect(setupSettingsDiff(current, candidate)).toEqual([
      expect.objectContaining({
        name: "operator.metricsEnabled",
        before: false,
        after: true,
      }),
    ]);
    const { after } = serverSetupChangeReview(before, candidate);
    expect(parseEnv(after)).toMatchObject({ RENDERER_METRICS_ENABLED: "true" });
    const reset = patchServerSetupReview(
      importServerSetupReview(after),
      { "operator.metricsEnabled": false },
      "existing",
    );
    expect(
      parseEnv(serverSetupChangeReview(after, reset).after)
        .RENDERER_METRICS_ENABLED,
    ).not.toBe("true");
    // Like the services, only "true" turns it on.
    expect(
      importServerSetupReview(before + "RENDERER_METRICS_ENABLED=yes\n")
        .operator,
    ).toMatchObject({ metricsEnabled: false });
  });

  it("keeps, changes and resets the automatic limit for new Jobs", () => {
    const name = "operator.resourceShortageLimitMinutes";
    const current = importServerSetupReview(before);
    expect(current.operator).not.toHaveProperty("resourceShortageLimitMinutes");
    const candidate = patchServerSetupReview(
      current,
      { [name]: 30 },
      "existing",
    );
    expect(setupSettingsDiff(current, candidate)).toEqual([
      expect.objectContaining({ name, before: 0, after: 30 }),
    ]);
    const { after } = serverSetupChangeReview(before, candidate);
    expect(parseEnv(after)).toMatchObject({
      RESOURCE_SHORTAGE_LIMIT_MINUTES: "30",
    });
    // Every process that adds Jobs reads the host value. The Worker only measures.
    const units = serverSetupChangeUnits(before, after);
    expect(units).toEqual(
      expect.arrayContaining([
        "latex-renderer-api.service",
        "latex-renderer-internal-api.service",
        "latex-renderer-admin-api.service",
        "latex-renderer-remote-mcp.service",
      ]),
    );
    expect(units).not.toContain("latex-renderer-worker.service");
    const reset = patchServerSetupReview(
      importServerSetupReview(after),
      { [name]: null },
      "existing",
    );
    expect(reset.operator).toMatchObject({ resourceShortageLimitMinutes: 0 });
    for (const value of [-1, 4, 7.5, 1441, "off", true])
      expect(
        () => patchServerSetupReview(current, { [name]: value }, "existing"),
        String(value),
      ).toThrow();
    expect(() =>
      importServerSetupReview(before + "RESOURCE_SHORTAGE_LIMIT_MINUTES=4\n"),
    ).toThrow("RESOURCE_SHORTAGE_LIMIT_MINUTES");
  });

  it("shows inherited render retention and supports independent reset", () => {
    const current = importServerSetupReview(before);
    const candidate = patchServerSetupReview(
      current,
      {
        "operator.renderArtifactRetentionHours": 168,
        "operator.projectArtifactRetentionHours": 720,
        "operator.sourceRetentionHours": 336,
        "operator.sourceOrphanRetentionMinutes": 75,
      },
      "existing",
    );
    const { after } = serverSetupChangeReview(before, candidate);
    expect(parseEnv(after)).toMatchObject({
      ARTIFACT_RETENTION_HOURS: "72",
      RENDER_ARTIFACT_RETENTION_HOURS: "168",
      PROJECT_ARTIFACT_RETENTION_HOURS: "720",
      SOURCE_RETENTION_HOURS: "336",
      SOURCE_ORPHAN_RETENTION_MINUTES: "75",
    });
    const reset = patchServerSetupReview(
      importServerSetupReview(after),
      {
        "operator.sourceRetentionHours": null,
      },
      "existing",
    );
    const resetEnv = serverSetupChangeReview(after, reset).after;
    expect(parseEnv(resetEnv)).not.toHaveProperty("SOURCE_RETENTION_HOURS");
    const inventory = setupEnvironmentInventory(
      importServerSetupReview(resetEnv),
      {
        configuredEnvironment: Object.keys(parseEnv(resetEnv)),
      },
    );
    expect(inventory).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          environment: "SOURCE_RETENTION_HOURS",
          default: 168,
          effective: 72,
          source: "ARTIFACT_RETENTION_HOURS",
        }),
        expect.objectContaining({
          environment: "SOURCE_ORPHAN_RETENTION_MINUTES",
          effective: 75,
          source: "renderer.env",
        }),
        expect.objectContaining({
          environment: "PROJECT_ARTIFACT_RETENTION_HOURS",
          effective: 720,
          source: "renderer.env",
        }),
      ]),
    );
  });

  it("restarts admission services when removing the host Draft override and preserves older reviews", () => {
    const contents = before + "DRAFT_PREVIEW_RETENTION_HOURS=12\n";
    const current = importServerSetupReview(contents);
    const { operator, ...older } = current;
    expect(operator?.draftPreviewRetentionHours).toBe(12);
    expect(serverSetupChangeReview(contents, older)).toMatchObject({
      unchanged: true,
      after: contents,
    });
    const candidate = patchServerSetupReview(
      current,
      { "operator.draftPreviewRetentionHours": null },
      "existing",
    );
    const { after, unchanged } = serverSetupChangeReview(contents, candidate);
    expect(unchanged).toBe(false);
    expect(after).not.toContain("DRAFT_PREVIEW_RETENTION_HOURS=");
    expect(after).toContain("PRIVATE_FIXTURE_TOKEN=opaque=fixture-only");
    expect(
      serverSetupEnvironmentFile("ingress", contents, candidate, 1001),
    ).not.toContain("DRAFT_PREVIEW_RETENTION_HOURS=");
    expect(serverSetupChangeUnits(contents, after)).toEqual([
      "latex-renderer-api.service",
      "latex-renderer-admin-api.service",
      "latex-renderer-remote-mcp.service",
      "latex-renderer-standalone-gateway.service",
      "latex-renderer-internal-api.service",
    ]);
    expect(serverSetupChangeReview(after, candidate).unchanged).toBe(true);
  });

  it.each([
    ["operator.adminApiWriteEnabled", true, ["admin-api"]],
    ["operator.metricsEnabled", true, ["worker"]],
    [
      "operator.keepPreviewRuntimes",
      false,
      [
        "image-manager",
        "remote-mcp",
        "standalone-gateway",
        "internal-api",
        "worker",
      ],
    ],
    ["operator.managerBuilder", true, ["worker"]],
    ["operator.relayClockSkewMs", 3500, ["remote-mcp"]],
    [
      "operator.artifactRetentionHours",
      48,
      [
        "api",
        "admin-api",
        "remote-mcp",
        "standalone-gateway",
        "internal-api",
        "worker",
      ],
    ],
  ] as const)(
    "restarts the startup consumers of %s",
    (name, value, services) => {
      const current = importServerSetupReview(before);
      const candidate = patchServerSetupReview(
        current,
        { [name]: value },
        "existing",
      );
      const { after } = serverSetupChangeReview(before, candidate);
      expect(serverSetupChangeUnits(before, after)).toEqual(
        services.map((service) => `latex-renderer-${service}.service`),
      );
    },
  );

  it("restarts the worker when an EnvironmentFile snapshot clears a cache override", () => {
    const customized = before + "SOURCE_TREE_MAX_BYTES=134217728\n";
    const worker = ["latex-renderer-worker.service"];
    expect(serverSetupChangeUnits(customized, before)).toEqual(worker);
    const candidate = patchServerSetupReview(
      importServerSetupReview(customized),
      { "operator.sourceTreeMaxBytes": null },
      "existing",
    );
    const { after } = serverSetupChangeReview(customized, candidate);
    expect(serverSetupChangeUnits(customized, after)).toEqual(worker);
    expect(
      serverSetupChangeUnits(customized, customized + "# comment\n"),
    ).toEqual([]);
  });
});
