import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { Command } from "commander";
import { expect, it, vi } from "vitest";
import { AdminHttpError, reportAdminError } from "./diagnostics.js";
import { program, runAdminCli } from "./index.js";

it("keeps Job metadata in Admin CLI quota diagnostics", () => {
  const details = {
    storageQuota: {
      requestedBytes: 1,
      used: 12,
      maximum: 12,
      visible: {
        sourceBytes: 0,
        outputBytes: 0,
        legacyJobSourceBytes: 0,
        jobMetadataBytes: 12,
        reservedOutputBytes: 0,
        previewReservationBytes: 0,
        draftCacheBytes: 0,
      },
    },
    storageUsage: "Visible usage in bytes: Job input metadata 12.",
    storageGuidance: "Review completed Jobs in History.",
  };
  const error = new AdminHttpError(429, {
    error: {
      code: "USER_STORAGE_QUOTA",
      message: "User storage quota is exhausted",
      details,
    },
  });
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    expect(reportAdminError(error, false)).toBe(1);
    expect(stderr.mock.lastCall?.[0]).toContain(details.storageUsage);
    expect(reportAdminError(error, true)).toBe(1);
    expect(JSON.parse(String(stderr.mock.lastCall?.[0]))).toMatchObject({
      error: { details },
    });
  } finally {
    stderr.mockRestore();
  }
});

const job = `job_${"a".repeat(32)}`;
const source = `source_${"b".repeat(32)}`;
const tex = "imgop_123_example";
const update = "updop_123_example";
const loginKey = `lra_${"a".repeat(32)}_${"b".repeat(43)}`;
const reason = "--reason Maintenance --yes";
const limits = "--max-age-days 7 --max-generations 3 --max-total-bytes 0";
const input = "__PROJECT__";
const output = "__OUTPUT__";
const password = "Fixture password only";
const response = {
  items: [{ fixture: true }],
  nextCursor: "opaque cursor",
  maintenance: { mode: "normal" },
  worker: { status: "idle" },
  rendering: { queued: 0 },
  reverseProxyWarning: {
    code: "REVERSE_PROXY_OUTDATED",
    message: "reverse proxy configuration is outdated",
    guidance:
      "Re-run server setup --web --ingress or merge the documented routes.",
  },
};
const updateResult = {
  id: update,
  status: "succeeded",
  outcome: {
    application: "succeeded",
    updater: "not-required",
    complete: true,
  },
};
const texResult = { id: tex, status: "succeeded" };
const oneTime = { id: "key_fixture", apiKey: "one-time-fixture" };
const config = {
  items: [],
  effective: [
    { key: "max_queue_length", value: 40, fallback: 60, source: "database" },
  ],
};
const fontUpdates = {
  sources: "unconfigured",
  fontsourcePaused: false,
  effective: {
    acquisition: "disabled",
    normalUpdates: "disabled",
    securityUpdates: "disabled",
    automaticRepair: "disabled",
    activation: "disabled",
  },
  readiness: "unknown",
  updateAvailability: "unknown",
  capacity: { usedBytes: 7, limitBytes: 10, remainingBytes: 3 },
  truncated: false,
  targets: [],
};
const savedPreferences = {
  id: 1,
  revision: 1,
  configured: {
    enabled: true,
    normalUpdates: false,
    securityUpdates: true,
    pinned: false,
  },
  effective: fontUpdates.effective,
  sources: fontUpdates.sources,
  fontsourcePaused: false,
};
const fontsourcePreview = { previewToken: "b".repeat(64) };
const retentionPreview = {
  key: "source_retention_hours",
  currentValue: 168,
  proposedValue: 336,
  unit: "hours",
  existingItemsChanged: 0,
  sharedSourceDeadlineMayExtend: true,
};
const retentionPreviewRequest =
  "GET /system/config/preview?key=source_retention_hours&value=336";

interface Case {
  args?: string;
  requests: string[];
  result?: unknown;
  stdin?: string;
}

function api(
  request: string,
  args = "",
  result: unknown = response,
  stdin?: string,
): Case {
  return {
    args,
    requests: [request],
    result,
    ...(stdin === undefined ? {} : { stdin }),
  };
}

function operation(
  post: string,
  statePath: string,
  state: { id: string },
  args = reason,
): Case {
  return {
    args,
    requests: [`POST ${post}`, `GET ${statePath}/${state.id}`],
    result: state,
  };
}

// The independently maintained fixtures intentionally cover every registered
// command, including grouping commands, commands with children that also
// execute an action, and commands generated in loops.
const cases: Record<string, Case | null> = {
  "": null,
  auth: null,
  "auth login": {
    args: "--api-key-stdin",
    requests: [],
    result: { stored: true },
    stdin: loginKey,
  },
  "auth logout": {
    args: "",
    requests: [],
    result: { removed: true, environmentKey: true },
  },
  users: null,
  "users requests": null,
  "users requests list": api("GET /users/requests", ""),
  "users requests approve": api(
    "POST /users/requests/request_fixture/approve",
    "request_fixture --role user --yes",
  ),
  "users requests decline": api(
    "POST /users/requests/request_fixture/decline",
    "request_fixture --yes",
  ),
  "users list": api(
    "GET /users?pageSize=20&cursor=opaque",
    "--page-size 20 --cursor opaque",
  ),
  "users get": api("GET /users/user_fixture", "user_fixture"),
  "users create": api(
    "POST /users",
    "--display-name Example --role user --authentication external --subject example",
  ),
  "users disable": api(
    "POST /users/user_fixture/disable",
    "user_fixture --yes",
  ),
  "users enable": api("POST /users/user_fixture/enable", "user_fixture --yes"),
  "users update": api(
    "PATCH /users/user_fixture",
    "user_fixture --display-name Example --yes",
  ),
  "users set-password": api(
    "POST /users/user_fixture/password",
    `user_fixture --login-name example --password-stdin ${reason}`,
    response,
    password,
  ),
  "users unlink-identity": api(
    "POST /users/user_fixture/identities/identity_fixture/unlink",
    `user_fixture identity_fixture ${reason}`,
  ),
  "service-accounts": null,
  "service-accounts list": api("GET /service-accounts"),
  "service-accounts get": api(
    "GET /service-accounts/account_fixture",
    "account_fixture",
  ),
  "service-accounts create": api(
    "POST /service-accounts",
    "--user user_fixture --name Example --client-type generic",
  ),
  "service-accounts disable": api(
    "POST /service-accounts/account_fixture/disable",
    "account_fixture --yes",
  ),
  "service-accounts enable": api(
    "POST /service-accounts/account_fixture/enable",
    "account_fixture --yes",
  ),
  "service-accounts update": api(
    "PATCH /service-accounts/account_fixture",
    "account_fixture --name Example --yes",
  ),
  "service-accounts delete": api(
    "DELETE /service-accounts/account_fixture",
    "account_fixture --yes",
    { id: "account_fixture", disabled: true },
  ),
  "api-keys": null,
  "api-keys list": api(
    "GET /api-keys?serviceAccountId=account_fixture",
    "--service-account-id account_fixture",
  ),
  "api-keys get": api("GET /api-keys/key_fixture", "key_fixture"),
  "api-keys create": api(
    "POST /service-accounts/account_fixture/api-keys",
    "--service-account account_fixture --name Example --scope render:create --expires-at 2030-01-01T00:00:00Z",
    oneTime,
  ),
  "api-keys revoke": api(
    "POST /api-keys/key_fixture/revoke",
    "key_fixture --yes",
  ),
  "api-keys rotate": api(
    "POST /api-keys/key_fixture/rotate",
    "key_fixture --yes",
    oneTime,
  ),
  jobs: null,
  "jobs list": api(
    "GET /jobs?status=failed&pageSize=20",
    "--status failed --page-size 20",
  ),
  "jobs get": api(`GET /jobs/${job}`, job),
  "jobs download": api(
    `GET /jobs/${job}/artifacts/result.pdf`,
    `${job} --artifact result.pdf --output ${output}`,
    { id: job, output, artifact: "result.pdf" },
  ),
  "jobs render-targets": api("GET /jobs/render-targets"),
  "jobs render-capabilities": api("GET /jobs/render-capabilities"),
  "jobs bulk-delete": api("POST /jobs/bulk-delete", `${job} job_other --yes`),
  "jobs cancel": api(`POST /jobs/${job}/cancel`, `${job} --yes`),
  "jobs delete": api(`DELETE /jobs/${job}`, `${job} --yes`, {
    id: job,
    accepted: true,
  }),
  "jobs retry-svg": api(`POST /jobs/${job}/retry-svg`, `${job} --yes`),
  "jobs retry": api(`POST /jobs/${job}/retry`, `${job} --yes`),
  sources: null,
  "sources list": api("GET /sources?status=ready", "--status ready"),
  "sources get": api(
    `GET /sources/${source}?pageSize=20&cursor=opaque`,
    `${source} --page-size 20 --cursor opaque`,
  ),
  "sources download": api(
    `POST /sources/${source}/download`,
    `${source} --file main.tex --reason Support --output ${output}`,
    { id: source, output, file: "main.tex" },
  ),
  "sources create": {
    args: `${input} --key key_fixture --yes`,
    requests: ["GET /jobs/render-targets", "POST /jobs/source-tickets"],
    result: { sourceId: source },
  },
  "sources render": api(
    `POST /sources/${source}/render`,
    `${source} --api-key-id key_fixture --yes`,
  ),
  "sources reference": api(
    `POST /sources/${source}/source-ref`,
    `${source} --api-key-id key_fixture --yes`,
  ),
  "sources delete": api(`DELETE /sources/${source}`, `${source} --yes`, {
    id: source,
    accepted: true,
  }),
  maintenance: null,
  "maintenance status": api("GET /system/status", "", {
    maintenance: response.maintenance,
  }),
  "maintenance enable": api(
    "POST /system/maintenance/enable",
    `--mode reject-new-jobs ${reason}`,
  ),
  "maintenance disable": api("POST /system/maintenance/disable", "--yes"),
  "ticket-keys": null,
  "ticket-keys list": api("GET /system/ticket-keys"),
  "ticket-keys revoke": api(
    "POST /system/ticket-keys/key_fixture/revoke",
    `key_fixture --expires-at 2030-01-01T00:00:00Z ${reason}`,
  ),
  worker: null,
  "worker status": api("GET /system/status", "", {
    worker: response.worker,
    rendering: response.rendering,
  }),
  "worker pause": api("POST /worker/pause", "--yes"),
  "worker resume": api("POST /worker/resume", "--yes"),
  "worker drain": api("POST /worker/drain", "--yes"),
  system: null,
  "system status": api("GET /system/status"),
  "system font-updates": api("GET /system/font-updates", "", fontUpdates),
  "system set-font-updates": api(
    "PATCH /system/font-updates",
    "1 --expected-revision 0 --enabled on --normal-updates off --security-updates on --reason Review --yes",
    savedPreferences,
  ),
  "system preview-fontsource": api("POST /system/fontsource/preview", "", {
    ...fontsourcePreview,
    message:
      "Records made after the backup may be missing. If a versioned file has no remaining record, its next successfully inspected download counts as its first. All remaining hashes still apply.",
  }),
  "system confirm-fontsource": api(
    "POST /system/fontsource/confirm",
    `--preview-token ${fontsourcePreview.previewToken} --yes`,
    { fontsourcePaused: false },
  ),
  "system config": api("GET /system/config", "", {
    ...config,
    effective: [{ ...config.effective[0], hostDefault: 60, adminOverride: 40 }],
  }),
  "system plan-retention": api("POST /system/retention", "outputs"),
  "system apply-retention": api(
    "POST /system/retention",
    `sources --user user_1 --plan-hash ${"a".repeat(64)} ${reason}`,
  ),
  "system config preview": api(
    retentionPreviewRequest,
    "source_retention_hours 336",
    retentionPreview,
  ),
  "system config set": api(
    "PATCH /system/config",
    `max_queue_length 40 ${reason}`,
  ),
  "system config reset": api(
    "POST /system/config/reset",
    `max_queue_length ${reason}`,
  ),
  backup: null,
  notifications: null,
  "notifications list": api("GET /notifications?all=true", "--all"),
  "notifications get": api("GET /notifications/fixture", "fixture"),
  "notifications seen": api(
    "POST /notifications/fixture/seen",
    "fixture --yes",
  ),
  "backup status": api("GET /backups/status"),
  "backup create": api("POST /backups/create"),
  "backup verify": api("POST /backups/verify"),
  "backup retention": api(
    "GET /backups/retention?maxAgeDays=7&maxGenerations=3&maxTotalBytes=0",
    limits,
  ),
  "backup retention set": {
    args: reason,
    requests: ["POST /backups/retention"],
    result: response,
  },
  audit: null,
  "audit list": api(
    "GET /audit-logs?result=success&page=1&pageSize=20",
    "--result success --page 1 --page-size 20",
  ),
  tex: null,
  "tex status": api("GET /tex-environment/state"),
  "tex images": api("GET /tex-environment/images"),
  "tex languages": api("GET /tex-environment/languages", "", response),
  "tex country": null,
  "tex country set": api("POST /tex-environment/country", "JP"),
  "tex country clear": api("POST /tex-environment/country"),
  "tex policy": api(
    "POST /tex-environment/update-policy",
    `--normal monthly --security off ${reason}`,
  ),
  "tex history": api("GET /tex-environment/operations"),
  "tex operation": api(
    `GET /tex-environment/operations/${tex}`,
    tex,
    texResult,
  ),
  "tex apply": operation(
    "/tex-environment/apply",
    "/tex-environment/operations",
    texResult,
    `--image latest --clear-languages --auto-update off --override-security-update ${reason}`,
  ),
  "tex rollback": operation(
    "/tex-environment/rollback",
    "/tex-environment/operations",
    texResult,
    `--override-security-update ${reason}`,
  ),
  "tex revalidate": operation(
    "/tex-environment/revalidate",
    "/tex-environment/operations",
    texResult,
  ),
  "tex cleanup": operation(
    "/tex-environment/cleanup",
    "/tex-environment/operations",
    texResult,
  ),
  "tex refresh": operation(
    "/tex-environment/refresh",
    "/tex-environment/operations",
    texResult,
  ),
  "tex packages": api(
    "GET /tex-environment/inventory/packages?q=latex",
    "latex",
  ),
  "tex fonts": api("GET /tex-environment/inventory/fonts?q=serif", "serif"),
  update: null,
  "update status": api("GET /updates/state"),
  "update check": api("POST /updates/check", "1.7.2"),
  "update policy": api("POST /updates/policy", `--mode notify ${reason}`),
  "update refresh": api("POST /updates/refresh", reason),
  "update apply": operation(
    "/updates/apply",
    "/updates/operations",
    updateResult,
  ),
  "update rollback": operation(
    "/updates/rollback",
    "/updates/operations",
    updateResult,
  ),
  "update operation": api(
    `GET /updates/operations/${update}`,
    update,
    updateResult,
  ),
};

function words(text = "") {
  return text.split(" ").filter(Boolean);
}

const entry = fileURLToPath(new URL("../dist/index.js", import.meta.url));
function run(
  args: string[],
  env: NodeJS.ProcessEnv,
  stdin?: string,
  nodeArgs: string[] = [],
) {
  const child = spawn(process.execPath, [...nodeArgs, entry, ...args], {
    env,
    stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    timeout: 10_000,
  });
  let stdout = "",
    stderr = "";
  child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  if (stdin !== "") child.stdin?.end(stdin);
  return once(child, "close").then(([code]: unknown[]) => ({
    code,
    stdout,
    stderr,
  }));
}

function send(res: ServerResponse, value: unknown, status = 200) {
  res
    .writeHead(status, { "Content-Type": "application/json" })
    .end(JSON.stringify(value));
}

async function fixture(
  body: (
    env: NodeJS.ProcessEnv,
    path: string,
    requests: string[],
    texBodies: unknown[],
  ) => Promise<void>,
  reply?: (call: string, res: ServerResponse) => void,
) {
  const directory = await mkdtemp(join(tmpdir(), "admin-contract-"));
  const requests: string[] = [];
  const texBodies: unknown[] = [];
  const server = createServer((req, res) => {
    req.resume();
    const path = req.url?.replace(/^\/admin\/api\/v1/, "") ?? "";
    const key = req.headers["idempotency-key"];
    const call = `${req.method ?? ""} ${path}${typeof key === "string" && key.endsWith("-fixture") ? ` ${key}` : ""}`;
    requests.push(call);
    if (
      [
        "POST /tex-environment/update-policy",
        "POST /tex-environment/apply",
        "POST /tex-environment/rollback",
        "PATCH /system/font-updates",
        "PATCH /system/config",
        "POST /system/fontsource/preview",
        "POST /system/fontsource/confirm",
        "POST /system/retention",
        `POST /sources/${source}/download`,
        `POST /jobs/${job}/download`,
        "POST /system/config/reset",
      ].includes(call)
    ) {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (chunk: string) => {
        body += chunk;
      });
      req.on("end", () => {
        texBodies.push(JSON.parse(body) as unknown);
      });
    }
    if (reply) return reply(call, res);
    if (req.headers.authorization !== "Bearer fixture-admin")
      return send(res, { error: { code: "UNAUTHENTICATED" } }, 401);
    if (call === "PATCH /system/font-updates")
      return send(res, savedPreferences);
    if (call === "GET /system/font-updates") return send(res, fontUpdates);
    if (call === "POST /system/fontsource/preview")
      return send(res, fontsourcePreview);
    if (call === "POST /system/fontsource/confirm")
      return send(res, { fontsourcePaused: false });
    if (call === "GET /system/config") return send(res, config);
    if (call === retentionPreviewRequest) return send(res, retentionPreview);
    if (
      (path.endsWith("/api-keys") && req.method === "POST") ||
      path.endsWith("/rotate")
    )
      return send(res, oneTime);
    if (path.endsWith("/download")) return res.end("fixture source");
    if (path.endsWith("/artifacts/result.pdf")) return res.end("fixture PDF");
    if (call === "POST /jobs/source-tickets")
      return send(res, {
        sourceId: source,
        uploadRequired: false,
        expiresAt: "2030-01-01T00:00:00Z",
      });
    if (path === `/tex-environment/operations/${tex}`)
      return send(res, texResult);
    if (path === `/updates/operations/${update}`)
      return send(res, updateResult);
    if (
      /^POST \/tex-environment\/(apply|rollback|revalidate|cleanup|refresh)$/.test(
        call,
      )
    )
      return send(res, { id: tex, status: "running" }, 202);
    if (/^POST \/updates\/(apply|rollback)$/.test(call))
      return send(res, { id: update, status: "running" }, 202);
    return send(res, response);
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing fixture port");
    const origin = `http://127.0.0.1:${address.port}`;
    await body(
      {
        ...process.env,
        LC_ALL: "C.UTF-8",
        LANGUAGE: "",
        LATEX_RENDER_BASE_URL: origin,
        LATEX_RENDER_TRUSTED_ADMIN_ORIGINS: origin,
        LATEX_RENDER_ADMIN_API_KEY: "fixture-admin",
        CF_ACCESS_CLIENT_ID: "",
        CF_ACCESS_CLIENT_SECRET: "",
        XDG_CONFIG_HOME: directory,
        APPDATA: directory,
      },
      directory,
      requests,
      texBodies,
    );
  } finally {
    server.close();
    server.closeAllConnections();
    await rm(directory, { recursive: true, force: true });
  }
}

it("describes automatic checks and off-host keys without changing JSON", async ({
  annotate,
}) => {
  const state = {
    automaticVerification: "after_backup",
    verification: { active: "failed", result: "exit-code" },
    nextRuns: { verification: null },
  };
  await fixture(
    async (env) => {
      for (const [mode, expected, japanese] of [
        [
          "after_backup",
          "Automatically after each backup",
          "作成後に自動で検証",
        ],
        [
          "no_key",
          "decryption key is not on this server",
          "サーバーに復号鍵がないため",
        ],
        ["waiting", "Waiting for a backup check", "バックアップの確認待ち"],
        ["unknown", "Last verification: Unknown", "最終検証: 不明"],
        [
          "disabled",
          "Automatically after each backup: Disabled",
          "作成後に自動で検証: 無効",
        ],
      ] as const) {
        state.automaticVerification = mode;
        const text = await run(["backup", "status", "--format", "text"], env);
        if (process.env.CI)
          await annotate("backup-status-" + mode, {
            body: text.stdout,
            contentType: "text/plain",
          });
        expect(text.stdout).toContain(expected);
        expect(text.stdout).not.toContain("Not scheduled");
        expect(text.stdout).not.toContain("exit-code");
        expect(text.stdout).not.toContain("Backup verification failed");
        const ja = await run(["backup", "status", "--format", "text"], {
          ...env,
          LC_ALL: "ja_JP.UTF-8",
          LANGUAGE: "ja",
        });
        if (process.env.CI)
          await annotate("backup-status-ja-" + mode, {
            body: ja.stdout,
            contentType: "text/plain",
          });
        expect(ja.stdout).toContain(japanese);
        expect(ja.stdout).not.toMatch(/exit-code|検証済み/);
        expect(
          JSON.parse((await run(["backup", "status", "--json"], env)).stdout),
        ).toEqual(state);
      }
    },
    (_call, res) => send(res, state),
  );
});

it("shows backup timers in text and preserves the wire values in JSON", async () => {
  const state = {
    backup: { active: "inactive", result: "success" },
    verification: { active: "inactive", result: "success" },
    latestVerification: null,
    nextRuns: {
      backup: "2030-01-01T02:27:43.000Z",
      verification: null,
      cleanup: "waiting",
    },
  };
  await fixture(
    async (env) => {
      const text = await run(["backup", "status", "--format", "text"], env);
      expect(text.stdout).toContain("Next backup: 2030-01-01T02:27:43.000Z");
      expect(text.stdout).toContain("Next backup verification: Not scheduled");
      expect(text.stdout).toContain(
        "Next system cleanup: Waiting for other work to finish",
      );
      const json = await run(["backup", "status", "--json"], env);
      expect(JSON.parse(json.stdout)).toEqual(state);
    },
    (_call, res) => send(res, state),
  );
});

it("audits every registered command for help and a non-TTY JSON invocation", async () => {
  const registered = new Map<string, Command>();
  function visit(command: Command, path: string) {
    registered.set(path, command);
    for (const child of command.commands)
      visit(child, [...words(path), child.name()].join(" "));
  }
  visit(program, "");
  expect([...registered.keys()].sort()).toEqual(Object.keys(cases).sort());

  await fixture(async (env, directory, requests, texBodies) => {
    async function invoke(args: string[], input?: string) {
      let stdout = "";
      let stderr = "";
      const stdin = Readable.from(input === undefined ? [] : [input]);
      const out = vi
        .spyOn(process.stdout, "write")
        .mockImplementation((chunk) => {
          stdout += String(chunk);
          return true;
        });
      const err = vi
        .spyOn(process.stderr, "write")
        .mockImplementation((chunk) => {
          stderr += String(chunk);
          return true;
        });
      try {
        for (const [key, value] of Object.entries(env))
          if (value !== process.env[key]) vi.stubEnv(key, value);
        const code = await runAdminCli(
          [process.execPath, entry, ...args],
          stdin,
        );
        return { code, stdout, stderr };
      } finally {
        vi.unstubAllEnvs();
        out.mockRestore();
        err.mockRestore();
      }
    }
    for (const args of [
      [],
      ["--yes"],
      ["--preview-token", fontsourcePreview.previewToken],
      ["--yes", "--preview-token", "stale"],
    ]) {
      expect(
        (await invoke(["system", "confirm-fontsource", ...args, "--json"]))
          .code,
      ).toBe(1);
      expect(requests.splice(0)).toEqual([]);
    }
    const project = join(directory, "project");
    const destination = join(directory, "result.pdf");
    const sourceDestination = join(directory, "main.tex");
    await mkdir(project);
    await writeFile(join(project, "main.tex"), "fixture");
    for (const [path, command] of registered) {
      const {
        stdout: help,
        stderr,
        code,
      } = await invoke([...words(path), "--help"]);
      expect(code, path).toBe(0);
      expect(stderr, path).toBe("");
      expect(command.description(), path).not.toBe("");
      expect(help, path).toContain(command.description());
      expect(help, path).toContain("Example: n624-latex admin");
      if (
        [
          "system config preview",
          "system config set",
          "system config reset",
        ].includes(path)
      )
        expect(help, path).toContain("--user <id>");
      if (path === "maintenance enable")
        expect(help, path).toContain("lockdown");
      for (const option of command.options.filter((item) => item.mandatory))
        expect(help, path).toContain(option.flags);
      if (command.options.some((item) => item.mandatory))
        expect(help, path).toContain("(required)");
      const test = cases[path];
      expect(requests.splice(0), path).toEqual([]);
      if (test === null || test === undefined) {
        const invoked = await invoke([...words(path), "--json"]);
        expect(invoked.code, path).toBe(1);
        expect(invoked.stdout, path).toBe("");
        expect(JSON.parse(invoked.stderr), path).toMatchObject({
          error: { code: "INVALID_ARGUMENTS" },
        });
        continue;
      }
      const args = words(test.args).map((arg) =>
        arg === input
          ? project
          : arg === output
            ? path === "sources download"
              ? sourceDestination
              : destination
            : arg,
      );
      const names = words(path);
      if (path === "backup retention set") names.splice(2, 0, ...words(limits));
      const invoked = await invoke([...names, ...args, "--json"], test.stdin);
      expect(invoked.code, `${path}: ${invoked.stderr}`).toBe(0);
      expect(JSON.parse(invoked.stdout), path).toEqual(
        path === "sources download"
          ? { ...(test.result as object), output: sourceDestination }
          : path === "jobs download"
            ? { ...(test.result as object), output: destination }
            : test.result,
      );
      expect(requests.splice(0), path).toEqual(test.requests);
      if (path === "sources download")
        expect(texBodies.splice(0)).toEqual([
          { reason: "Support", file: "main.tex" },
        ]);
      if (path === "system set-font-updates")
        expect(texBodies.splice(0)).toEqual([
          {
            id: 1,
            expectedRevision: 0,
            enabled: true,
            normalUpdates: false,
            securityUpdates: true,
            reason: "Review",
          },
        ]);
      if (path === "system preview-fontsource")
        expect(texBodies.splice(0)).toEqual([{}]);
      if (path === "system confirm-fontsource")
        expect(texBodies.splice(0)).toEqual([fontsourcePreview]);
      if (path === "system plan-retention")
        expect(texBodies.splice(0)).toEqual([{ kind: "outputs" }]);
      if (path === "system apply-retention")
        expect(texBodies.splice(0)).toEqual([
          {
            kind: "sources",
            userId: "user_1",
            planHash: "a".repeat(64),
            reason: "Maintenance",
          },
        ]);
      if (path === "system config set")
        expect(texBodies.splice(0)).toEqual([
          { key: "max_queue_length", value: 40, reason: "Maintenance" },
        ]);
      if (path === "system config reset")
        expect(texBodies.splice(0)).toEqual([
          { key: "max_queue_length", reason: "Maintenance" },
        ]);
      if (path === "tex policy")
        expect(texBodies.splice(0)).toEqual([
          {
            normalAutoUpdateMode: "monthly",
            securityAutoUpdateEnabled: false,
            reason: "Maintenance",
          },
        ]);
      if (path === "tex apply") {
        expect(texBodies.splice(0)).toEqual([
          {
            selector: { mode: "latest", value: null },
            languages: [],
            autoUpdate: false,
            overrideSecurityUpdate: true,
            rebuildIfMissing: true,
            reason: "Maintenance",
          },
        ]);
        for (const [image, mode, value] of [
          ["2026-12-03", "date", "2026-12-03"],
          ["2026-12-03-r2", "revision", "2026-12-03-r2"],
          ["weekly:2026-W49", "weekly", "2026-W49"],
          ["monthly:2026-12", "monthly", "2026-12"],
        ] as const) {
          const applied = await invoke([
            ...names,
            "--image",
            image,
            ...args.slice(2),
            "--json",
          ]);
          expect(applied.code, applied.stderr).toBe(0);
          expect(texBodies.splice(0)).toMatchObject([
            { selector: { mode, value } },
          ]);
        }
        for (const image of ["2026-12-03-r1", "monthly:2026-13"]) {
          const rejected = await invoke([
            ...names,
            "--image",
            image,
            ...args.slice(2),
            "--json",
          ]);
          expect(JSON.parse(rejected.stderr)).toMatchObject({
            error: { code: "INVALID_IMAGE_SELECTOR" },
          });
        }
        requests.splice(0);
      }
      if (path === "tex rollback")
        expect(texBodies.splice(0)).toEqual([
          { overrideSecurityUpdate: true, reason: "Maintenance" },
        ]);
      expect(invoked.stdout + invoked.stderr, path).not.toContain(password);
      expect(invoked.stdout + invoked.stderr, path).not.toContain(loginKey);
      if (
        test.requests.length === 2 &&
        (path.startsWith("tex ") || path.startsWith("update "))
      ) {
        const { id } = test.result as { id: string };
        expect(
          invoked.stderr
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as unknown),
          path,
        ).toEqual([
          { progress: { operation: names[0], operationId: id } },
          {
            progress: {
              operation: names[0],
              operationId: id,
              status: "succeeded",
            },
          },
        ]);
      } else expect(invoked.stderr, path).toBe("");
    }
    const stop = await invoke([
      "maintenance",
      "enable",
      "--mode",
      "lockdown",
      "--reason",
      "Maintenance",
      "--yes",
    ]);
    expect(stop.code, stop.stderr).toBe(0);
    expect(stop.stdout).toContain("lockdown");
    expect(requests.splice(0)).toEqual(["POST /system/maintenance/enable"]);
    const preview = await invoke([
      "system",
      "config",
      "preview",
      "source_retention_hours",
      "336",
    ]);
    expect(preview).toEqual({
      code: 0,
      stderr: "",
      stdout:
        "source_retention_hours 168 hours → 336 hours\n" +
        "Existing items changed: 0. Applies to newly admitted jobs.\n" +
        "A future one-off render can extend the deadline of an existing shared Source.\n",
    });
    expect(requests.splice(0)).toEqual([retentionPreviewRequest]);
    expect(await readFile(sourceDestination, "utf8")).toBe("fixture source");
    expect(await readFile(destination, "utf8")).toBe("fixture PDF");
  });
});

it("sends a reason only for a Job ZIP including the Source", async () => {
  await fixture(async (env, directory, requests, bodies) => {
    const destination = join(directory, "bundle.zip");
    const args = ["jobs", "download", job, "--output", destination];
    for (const flags of [
      ["--reason", "Support"],
      ["--include-source"],
      ["--include-source", "--reason", "Support", "--artifact", "result.pdf"],
    ]) {
      const bad = await run([...args, ...flags, "--json"], env);
      expect(bad.code).not.toBe(0);
    }
    expect(requests).toEqual([]);
    const result = await run(
      [...args, "--include-source", "--reason", "Support"],
      env,
    );
    expect(result.code, result.stderr).toBe(0);
    expect(requests).toEqual([`POST /jobs/${job}/download`]);
    expect(bodies).toEqual([{ includeSource: true, reason: "Support" }]);
    expect(await readFile(destination, "utf8")).toBe("fixture source");
  });
});

it("displays account usage and sends the selected user with both limit operations", async () => {
  const key = "max_user_active_jobs",
    userId = "user_1",
    reason = "review";
  const limit = { key, used: 4, value: 3, source: "user", hostValue: 20 };
  await fixture(
    async (env, _path, requests, bodies) => {
      const detail = await run(
        ["users", "get", userId, "--format", "text"],
        env,
      );
      expect(detail.code, detail.stderr).toBe(0);
      expect(detail.stdout).toMatch(/max_user_active_jobs\s+4\s+3\s+user\s+20/);
      const flags = ["--user", userId, "--reason", reason, "--yes"];
      for (const args of [
        ["set", key, "3"],
        ["reset", key],
      ]) {
        const result = await run(["system", "config", ...args, ...flags], env);
        expect(result.code, result.stderr).toBe(0);
      }
      expect(requests).toEqual([
        "GET /users/user_1",
        "PATCH /system/config",
        "POST /system/config/reset",
      ]);
      expect(bodies).toEqual([
        { key, userId, value: 3, reason },
        { key, userId, reason },
      ]);
    },
    (call, res) =>
      send(res, call === "GET /users/user_1" ? { limits: [limit] } : limit),
  );
});

it("sends the user scope for a retention preview, update and reset", async () => {
  await fixture(
    async (env, _path, requests, bodies) => {
      const args = [
        "source_retention_hours",
        "36",
        "--user",
        "user_1",
        "--json",
      ];
      expect(
        (await run(["system", "config", "preview", ...args], env)).code,
      ).toBe(0);
      expect(
        (
          await run(
            ["system", "config", "set", ...args, "--reason", "review", "--yes"],
            env,
          )
        ).code,
      ).toBe(0);
      const reset = await run(
        [
          "system",
          "config",
          "reset",
          "source_retention_hours",
          "--user",
          "user_1",
          "--reason",
          "review",
          "--yes",
          "--json",
        ],
        env,
      );
      expect(reset.code, reset.stderr).toBe(0);
      expect(requests).toEqual([
        "GET /system/config/preview?key=source_retention_hours&value=36&userId=user_1",
        "PATCH /system/config",
        "POST /system/config/reset",
      ]);
      expect(bodies).toEqual([
        {
          key: "source_retention_hours",
          value: 36,
          userId: "user_1",
          reason: "review",
        },
        { key: "source_retention_hours", userId: "user_1", reason: "review" },
      ]);
    },
    (_call, res) => send(res, { ...retentionPreview, userId: "user_1" }),
  );
});

it("shows localized configured and capped retention durations", async () => {
  await fixture(
    async (env) => {
      const result = await run(
        ["system", "config", "preview", "log_retention_hours", "48"],
        { ...env, LC_ALL: "fr_FR.UTF-8" },
      );
      expect(result).toEqual({
        code: 0,
        stderr: "",
        stdout:
          "log_retention_hours Configuré 24\u00a0heures → 48\u00a0heures\n" +
          "Durée effective des tâches ponctuelles 12\u00a0heures → 12\u00a0heures\n" +
          "Durée effective des tâches de projet 24\u00a0heures → 36\u00a0heures\n" +
          "Éléments existants affectés : 0. S’applique aux nouvelles tâches acceptées.\n",
      });
    },
    (call, res) => {
      expect(call).toBe(
        "GET /system/config/preview?key=log_retention_hours&value=48",
      );
      send(res, {
        key: "log_retention_hours",
        currentValue: 24,
        proposedValue: 48,
        unit: "hours",
        existingItemsChanged: 0,
        effectiveHours: {
          oneOff: { current: 12, proposed: 12 },
          project: { current: 24, proposed: 36 },
        },
      });
    },
  );
});

it("accepts a percentage or off only for pressure limits", async () => {
  await fixture(async (env, _path, requests, bodies) => {
    const set = (key: string, value: string) =>
      run(
        ["system", "config", "set", key, value, "--reason", "review", "--yes"],
        env,
      );
    const key = "renderer_memory_psi_limit_percent";
    expect((await set(key, "12.5")).code).toBe(0);
    expect((await set(key, "off")).code).toBe(0);
    expect(bodies).toEqual([
      { key, value: 12.5, reason: "review" },
      { key, value: "off", reason: "review" },
    ]);
    const invalid = await set(key, "1.234");
    expect(invalid.code).not.toBe(0);
    expect(invalid.stderr).toContain("Enter a percentage above 0");
    for (const value of ["off", "12.5"])
      expect((await set("max_queue_length", value)).code).not.toBe(0);
    expect(requests).toHaveLength(2);
  });
});

it("shows the affected image warning in TeX status without changing JSON output", async () => {
  const state = {
    updatePolicy: {
      securityAutoUpdateEnabled: true,
      securityAutoUpdateStatus: "affected",
      lastSecurityCheckStatus: "affected",
      securityCheckedAt: "2026-12-03T12:00:00.000Z",
    },
    runningAffectedImage: {
      message: "Running an affected image",
      advisoryIds: ["LR-CLI"],
      cves: ["CVE-2026-12345"],
      retryAt: "2026-12-03T13:00:00.000Z",
    },
  };
  await fixture(
    async (env) => {
      const human = await run(["tex", "status"], env);
      expect(human.code).toBe(0);
      expect(human.stderr).toContain(
        "WARNING: Running an affected image (LR-CLI, CVE-2026-12345).",
      );
      const json = await run(["tex", "status", "--json"], env);
      expect(json.code).toBe(0);
      expect(json.stderr).toBe("");
      expect(JSON.parse(json.stdout)).toEqual(state);
    },
    (call, res) => {
      expect(call).toBe("GET /tex-environment/state");
      send(res, state);
    },
  );
});

it("reports safe codes for parser, local, authentication and transport failures", async () => {
  const privateMarker = "private-fixture-marker";
  await fixture(
    async (env, _directory, requests) => {
      const cases = [
        {
          args: ["--json", "users", "disable", "user_fixture"],
          code: "INVALID_ARGUMENTS",
        },
        {
          args: ["users", "list", `--${privateMarker}`, "--json"],
          code: "INVALID_ARGUMENTS",
        },
        {
          args: ["auth", "login", "--api-key-stdin", "--json"],
          code: "INPUT_REQUIRED",
        },
        {
          args: ["auth", "login", "--api-key-stdin", "--json"],
          code: "INVALID_KEY",
          stdin: privateMarker,
        },
        {
          args: ["system", "status", "--json"],
          code: "CREDENTIAL_MISSING",
          env: { ...env, LATEX_RENDER_ADMIN_API_KEY: "" },
        },
        { args: ["system", "status", "--json"], code: "FORBIDDEN" },
        { args: ["users", "list", "--json"], code: "INVALID_ADMIN_RESPONSE" },
        { args: ["jobs", "list", "--json"], code: "ADMIN_CONNECTION_FAILED" },
      ];
      for (const test of cases) {
        const result = await run(test.args, test.env ?? env, test.stdin);
        expect(result.code, test.code).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).not.toContain(privateMarker);
        expect(JSON.parse(result.stderr)).toMatchObject({
          error: { code: test.code },
        });
      }
      expect(requests).toEqual([
        "GET /system/status",
        "GET /users",
        "GET /jobs",
      ]);
      const timeout = await run(
        ["auth", "login", "--api-key-stdin", "--json"],
        env,
        "",
        [
          "--import",
          "data:text/javascript,AbortSignal.timeout=AbortSignal.timeout.bind(AbortSignal%2C20)",
        ],
      );
      expect(timeout.code).toBe(1);
      expect(JSON.parse(timeout.stderr)).toMatchObject({
        error: { code: "INPUT_TIMEOUT" },
      });
    },
    (call, res) => {
      if (call === "GET /system/status")
        send(
          res,
          {
            error: { code: "FORBIDDEN", message: privateMarker },
            token: loginKey,
          },
          403,
        );
      else if (call === "GET /users") res.end(privateMarker);
      else res.destroy();
    },
  );
});

it("keeps the TeX operation ID on reconnect and treats an unrelated snapshot as unconfirmed", async () => {
  let reconnect = 0;
  await fixture(
    async (env, _directory, requests) => {
      const result = await run(
        ["tex", "revalidate", ...words(reason), "--json"],
        env,
      );
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(
        result.stderr
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as unknown),
      ).toEqual([
        { progress: { operation: "tex", operationId: tex } },
        {
          progress: {
            operation: "tex",
            operationId: tex,
            status: "reconnecting",
          },
        },
        {
          error: {
            code: "TEX_OPERATION_UNCONFIRMED",
            operationId: tex,
            message: expect.stringContaining(`tex operation ${tex}`) as unknown,
            status: 503,
          },
        },
      ]);
      expect(requests).toEqual([
        "POST /tex-environment/revalidate",
        `GET /tex-environment/operations/${tex}`,
        `GET /tex-environment/operations/${tex}`,
      ]);
    },
    (call, res) => {
      if (call.startsWith("POST ")) send(res, { id: tex }, 202);
      else if (reconnect++ === 0) res.destroy();
      else send(res, { id: "imgop_other", status: "succeeded" });
    },
  );
});

it.each([
  ["C.UTF-8", "TeX environment: reconnecting to Admin API..."],
  ["ja_JP.UTF-8", "TeX環境：Admin APIへ再接続中…"],
])(
  "reports TeX reconnect progress in the %s locale",
  async (locale, message) => {
    let polls = 0;
    await fixture(
      async (env) => {
        const result = await run(["tex", "revalidate", ...words(reason)], {
          ...env,
          LC_ALL: locale,
        });
        expect(result.code).toBe(0);
        expect(result.stderr.trimEnd().split("\n")).toContain(message);
      },
      (call, res) => {
        if (call.startsWith("POST ")) send(res, { id: tex }, 202);
        else if (polls++ === 0) res.destroy();
        else send(res, texResult);
      },
    );
  },
);

it("does not resubmit an update when the acceptance reply is lost", async () => {
  await fixture(
    async (env, _directory, requests) => {
      const result = await run(
        ["update", "apply", ...words(reason), "--json"],
        env,
      );
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(JSON.parse(result.stderr)).toEqual({
        error: {
          code: "UPDATE_OPERATION_UNCONFIRMED",
          message: expect.stringContaining("Check update status") as unknown,
          status: 503,
        },
      });
      expect(requests).toEqual(["POST /updates/apply"]);
    },
    (_call, res) => res.destroy(),
  );
});

it("sends the retry key and the requested PNG size", async () => {
  await fixture(async (env, directory, requests) => {
    const retry = await run(
      ["jobs", "retry", job, "--idempotency-key", "retry-fixture", "--yes"],
      env,
    );
    expect(retry.code, retry.stderr).toBe(0);
    const svg = await run(
      ["jobs", "retry-svg", job, "--idempotency-key", "svg-fixture", "--yes"],
      env,
    );
    expect(svg.code, svg.stderr).toBe(0);
    const preview = ["jobs", "download", job, "--output"];
    const page = await run(
      [
        ...preview,
        join(directory, "page.png"),
        "--artifact",
        "previews/page-1.png",
        "--long-edge-px",
        "2400",
      ],
      env,
    );
    expect(page.code, page.stderr).toBe(0);
    expect(requests).toEqual([
      `POST /jobs/${job}/retry retry-fixture`,
      `POST /jobs/${job}/retry-svg svg-fixture`,
      `GET /jobs/${job}/previews/page-1.png?longEdgePx=2400`,
    ]);
    for (const extra of [
      ["--dpi", "300"],
      ["--artifact", "result.pdf", "--dpi", "300"],
      ["--artifact", "previews/custom/subdir.png", "--dpi", "300"],
      ["--artifact", "previews/page-1.png", "--dpi", "300", "--width-px", "10"],
      ["--artifact", "previews/page-1.png", "--dpi", "0"],
    ]) {
      const rejected = await run(
        [...preview, join(directory, "no.png"), ...extra, "--json"],
        env,
      );
      expect(rejected.code).toBe(1);
      expect(JSON.parse(rejected.stderr)).toMatchObject({
        error: { code: "INVALID_OPTION" },
      });
    }
    expect(requests).toHaveLength(3);
  });
});

it("forgets the stored key on this computer without a request", async () => {
  await fixture(async (env, directory, requests) => {
    const local = { ...env, LATEX_RENDER_ADMIN_API_KEY: "" };
    const stored = join(
      directory,
      "latex-renderer",
      process.platform === "win32"
        ? "admin-credential.bin"
        : "admin-credential",
    );
    expect(
      (await run(["auth", "login", "--api-key-stdin"], local, loginKey)).code,
    ).toBe(0);
    await expect(access(stored)).resolves.toBeUndefined();
    expect(await run(["auth", "logout"], local)).toEqual({
      code: 0,
      stdout: "Admin credential removed.\n",
      stderr: "",
    });
    await expect(access(stored)).rejects.toThrow();
    expect(await run(["auth", "logout", "--json"], local)).toMatchObject({
      code: 0,
      stdout:
        JSON.stringify({ removed: false, environmentKey: false }, null, 2) +
        "\n",
    });
    expect((await run(["auth", "logout"], env)).stderr).toContain(
      "LATEX_RENDER_ADMIN_API_KEY is still set",
    );
    expect(requests).toEqual([]);
  });
}, 30_000);

it("prints readable text only on request and keeps server text from controlling the terminal", async () => {
  await fixture(
    async (env) => {
      expect(
        (await run(["users", "list", "--format", "text"], env)).stdout,
      ).toBe(
        "items:\n" +
          "  id  name        roles\n" +
          '  a   日本 x      ["user"]\n' +
          "  b   Ann forged  -\n" +
          "nextCursor: -\n",
      );
      const json = await run(["users", "list"], env);
      expect(JSON.parse(json.stdout)).toHaveProperty("items");
      expect(
        (await run(["users", "list", "--format", "json"], env)).stdout,
      ).toBe(json.stdout);
      const both = await run(
        ["users", "list", "--json", "--format", "text"],
        env,
      );
      expect(both.code).toBe(1);
      expect(both.stdout).toBe("");
    },
    (_call, res) =>
      send(res, {
        items: [
          { id: "a", name: "日本\u001b[31m x", roles: ["user"] },
          { id: "b", name: "Ann\nforged\u202e" },
        ],
        nextCursor: null,
      }),
  );
});
it("shows grouped audit text in the terminal locale and keeps raw JSON", async () => {
  const data = {
    page: 1,
    pageSize: 50,
    total: 1,
    totalPages: 1,
    items: [
      {
        id: "entry",
        action: "render.queued",
        actor_type: "user",
        actor_name: "Pat",
        target_type: "job",
        target_name: "paper.tex",
        created_at: "2026-01-01",
        result: "requested",
        outcome: "succeeded",
      },
    ],
  };
  await fixture(
    async (env, _path, requests) => {
      const options = { ...env, LC_ALL: "ja_JP.UTF-8", LANGUAGE: "ja" };
      const human = await run(
        ["audit", "list", "--format", "text", "--outcome", "succeeded"],
        options,
      );
      expect(human.stdout).toContain("変換を受け付けました");
      expect(human.stdout).toContain("成功");
      expect(human.stdout).toContain("Pat");
      expect(human.stdout).toContain("paper.tex");
      expect(human.stdout).not.toContain("render.queued");
      expect(
        JSON.parse(
          (
            await run(
              ["audit", "list", "--result", "requested", "--json"],
              options,
            )
          ).stdout,
        ),
      ).toEqual(data);
      expect(requests).toEqual([
        "GET /audit-logs?outcome=succeeded&view=operations",
        "GET /audit-logs?result=requested",
      ]);
    },
    (_call, res) => send(res, data),
  );
});

it("keeps the owner's backup failure code in JSON and explains it in audit text", async () => {
  const entry = {
    id: "end",
    created_at: "2026-12-30T10:00:00Z",
    actor_type: "system",
    action: "backup.create_requested",
    target_type: "system",
    target_id: "backup_create_" + "a".repeat(32),
    outcome: "failed",
    result: "failed",
    backupFailure: "data_growth",
  };
  const data = {
    page: 1,
    pageSize: 50,
    total: 1,
    totalPages: 1,
    items: [entry],
  };
  await fixture(
    async (env, _path, requests) => {
      const options = { ...env, LC_ALL: "ja_JP.UTF-8", LANGUAGE: "ja" };
      const args = [
        "audit",
        "list",
        "--view",
        "entries",
        "--outcome",
        "failed",
      ];
      const text = await run([...args, "--format", "text"], options);
      expect(text.stdout).toContain("失敗 (実行中にデータが増えた)");
      expect(text.stdout).not.toMatch(
        /backupFailure|data_growth|backup_create_/,
      );
      expect(
        JSON.parse((await run([...args, "--json"], options)).stdout),
      ).toEqual(data);
      expect(requests).toHaveLength(2);
    },
    (_call, res) => send(res, data),
  );
});

it("keeps HTTPS status JSON stable and shows localized read-only guidance in text", async () => {
  const httpsManagement = {
    policy: "managed",
    eligibility: "host-unproven",
    recovery: "none",
  };
  let status: object = { ...response, httpsManagement };
  await fixture(
    async (env, _path, requests) => {
      const command = ["system", "status"];
      const json = await run([...command, "--json"], env);
      expect(JSON.parse(json.stdout)).toEqual(status);
      const text = await run([...command, "--format", "text"], {
        ...env,
        LC_ALL: "ja_JP.UTF-8",
      });
      expect(text.stdout).toContain("eligibility: host-unproven");
      expect(text.stdout).toContain("自動更新は停止中です");
      expect(text.stdout).toContain(
        "sudo n624-latex server config ingress-policy status --format text",
      );
      expect(text.stdout).toContain("REVERSE_PROXY_OUTDATED");
      status = {
        httpsManagement: { ...httpsManagement, raw: "/private/record" },
      };
      const invalid = await run([...command, "--format", "text"], env);
      expect(invalid.stdout).toContain("policy: unavailable");
      expect(invalid.stdout).not.toContain("/private/record");
      status = response;
      const older = await run([...command, "--format", "text"], env);
      expect(older.stdout).not.toContain("ingress-policy");
      expect(requests).toEqual(Array<string>(4).fill("GET /system/status"));
    },
    (_call, res) => send(res, status),
  );
});

it("shows a single localized Fontsource pause and never retries a refused approval", async () => {
  const status = { fontsourcePaused: true };
  await fixture(
    async (env, _path, requests) => {
      const args = ["system", "status"];
      const value = await run([...args, "--json"], env);
      expect(JSON.parse(value.stdout)).toEqual(status);
      const text = await run([...args, "--format", "text"], {
        ...env,
        LC_ALL: "ja_JP.UTF-8",
      });
      expect(text.stdout.match(/Fontsource/g)).toHaveLength(1);
      expect(text.stdout).toContain("system preview-fontsource");
      const denied = await run(
        [
          "system",
          "confirm-fontsource",
          "--preview-token",
          fontsourcePreview.previewToken,
          "--yes",
          "--json",
        ],
        env,
      );
      expect(denied.code).toBe(1);
      expect(JSON.parse(denied.stderr)).toMatchObject({
        error: { code: "FONTSOURCE_REVIEW_FAILED" },
      });
      expect(requests).toEqual([
        "GET /system/status",
        "GET /system/status",
        "POST /system/fontsource/confirm",
      ]);
    },
    (call, res) =>
      call === "GET /system/status"
        ? send(res, status)
        : send(res, { error: { code: "FONTSOURCE_REVIEW_FAILED" } }, 409),
  );
});

it("localizes font status and rejects unexpected fields before printing JSON", async () => {
  let malformed = false;
  await fixture(
    async (env, _path, requests) => {
      const args = ["system", "font-updates"];
      const result = await run([...args, "--format", "text"], {
        ...env,
        LC_ALL: "ja_JP.UTF-8",
      });
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("外部からの取得は初期設定でオフです。");
      expect(result.stdout).toContain(
        "オフでも手元のファイルから追加できます。",
      );
      expect(result.stdout).toContain(
        "管理者が配布元からの取得を許可し、所有者が対象と週次の通常更新を有効にします。",
      );
      expect(result.stdout).toContain(
        "参照中の古いバージョンは保護します。最後の参照がなくなってから30日以上たつと削除の対象になります。",
      );
      expect(result.stdout).toContain("書庫の作成、検査、公開");
      expect(result.stdout).toContain("作成処理がフォントを読み終えた");
      expect(result.stdout).toContain(
        "現在の世代で同じ書庫の検証に成功した記録",
      );
      expect(result.stdout).toContain(
        "古いバージョンの削除は外部送信の完了を待ちません。",
      );
      expect(result.stdout).toContain(
        "送信に失敗した場合は引き続き通知します。",
      );
      expect(result.stdout).not.toMatch(
        /配布元は未設定|自動修復は無効|更新は実行されません|最大10件|最新10件|固定値|個別の許可|独立したバックアップ|更新対象を新しい順/,
      );
      expect(result.stdout).toContain("7 / 10 / 3 B");
      expect(result.stdout).toContain("保存済みの設定");
      expect(result.stdout).toContain("notifications list");
      malformed = true;
      const invalid = await run([...args, "--json"], env);
      expect(invalid.code).toBe(1);
      expect(invalid.stdout).toBe("");
      expect(invalid.stderr).not.toContain("private/path");
      expect(requests).toEqual([
        "GET /system/font-updates",
        "GET /system/font-updates",
      ]);
    },
    (_call, res) =>
      send(res, {
        ...fontUpdates,
        targets: [
          {
            id: 1,
            provider: "debian-main",
            revision: 2,
            configured: {
              enabled: true,
              normalUpdates: true,
              securityUpdates: false,
              pinned: true,
            },
            activeRevision: null,
            lastGoodRevision: null,
            historyTruncated: false,
            history: [
              {
                type: "automatic-apply",
                status: "failed",
                role: null,
                startedAt: "2026-02-01T00:00:00.000Z",
                finishedAt: "2026-02-01T00:00:01.000Z",
                failure: "validation",
                ...(malformed ? { error: "private/path" } : {}),
              },
            ],
          },
        ],
      }),
  );
});

it("shows each font list limit only where that list was truncated", async () => {
  const target = {
    id: 1,
    revision: 2,
    provider: "google-fonts",
    configured: savedPreferences.configured,
    activeRevision: 2,
    lastGoodRevision: 1,
    historyTruncated: false,
    history: [],
  };
  const view = {
    ...fontUpdates,
    fontsourcePaused: true,
    truncated: true,
    targets: [{ ...target, id: 2, historyTruncated: true }, target],
  };
  await fixture(
    async (env, _path, requests) => {
      const args = ["system", "font-updates", "--format", "text"];
      const en = await run(args, { ...env, LC_ALL: "en_US.UTF-8" });
      expect(en.code).toBe(0);
      expect(en.stdout).toContain(
        "External font downloads are off by default.",
      );
      expect(en.stdout).toContain(
        "The owner enables the target and weekly normal updates.",
      );
      expect(en.stdout).toContain(
        "Pinned versions and pauses after restore stay in place.",
      );
      expect(en.stdout).toContain(
        "30 days after the last reference is removed",
      );
      expect(en.stdout).toContain("finished reading fonts");
      expect(en.stdout).toContain(
        "The same archive must pass verification in the current generation.",
      );
      expect(en.stdout).toContain(
        "The server does not wait for the upload to finish before removing old versions.",
      );
      expect(en.stdout).toContain(
        "Upload failures still trigger notifications.",
      );
      expect(en.stdout).not.toMatch(
        /separate authorization|independent backup verification/,
      );
      expect(en.stdout.match(/Up to 10 update targets/g)).toHaveLength(1);
      expect(
        en.stdout.match(/Operation history \(up to 10 latest entries\)/g),
      ).toHaveLength(1);
      expect(en.stdout).toContain("Operation history: -");
      expect(en.stdout.match(/Saved settings:/g)).toHaveLength(2);
      expect(en.stdout.match(/Fontsource/g)).toHaveLength(1);
      expect(en.stdout).not.toMatch(
        /Sources are not configured|updates are off|Only the newest|\{count\}/,
      );
      view.truncated = false;
      const ja = await run(args, { ...env, LC_ALL: "ja_JP.UTF-8" });
      expect(ja.code).toBe(0);
      expect(ja.stdout.match(/操作履歴 \(最新10件まで\)/g)).toHaveLength(1);
      expect(ja.stdout).not.toMatch(
        /最大10件|最新の項目のみ|更新対象を新しい順/,
      );
      expect(requests).toEqual(Array(2).fill("GET /system/font-updates"));
    },
    (_call, res) => send(res, view),
  );
});

it("prints a past font check once per target and keeps the optional fields in JSON", async () => {
  const checkedAt = "2026-12-29T01:02:03.004Z";
  const lastDeferral = { reason: "backup_running", checkedAt };
  const target = {
    id: 1,
    provider: "debian-main",
    revision: 2,
    configured: savedPreferences.configured,
    activeRevision: null,
    lastGoodRevision: null,
    historyTruncated: false,
    history: [],
  };
  const view = {
    ...fontUpdates,
    targets: [
      {
        ...target,
        id: 3,
        retirement: { collection: "disabled", lastDeferral },
      },
      {
        ...target,
        id: 2,
        retirement: { collection: "disabled", lastDeferral: null },
      },
      target,
    ],
  };
  await fixture(
    async (env) => {
      const args = ["system", "font-updates"];
      const text = await run([...args, "--format", "text"], {
        ...env,
        LC_ALL: "ja_JP.UTF-8",
      });
      expect(text.code).toBe(0);
      expect(text.stdout.match(/debian-main/g)).toHaveLength(3);
      expect(
        text.stdout.match(
          /一般の利用者が追加したフォントは自動更新されません。/g,
        ),
      ).toHaveLength(1);
      expect(
        text.stdout.match(/古いバージョンの削除（固定値）: 無効/g),
      ).toHaveLength(2);
      expect(text.stdout).not.toContain("古いバージョンの削除: 無効");
      expect(text.stdout).not.toContain("回収");
      expect(text.stdout.match(/前回削除を見送った理由/g)).toHaveLength(1);
      expect(
        text.stdout.match(/確認時にバックアップが実行中でした/g),
      ).toHaveLength(1);
      expect(text.stdout.split(checkedAt)).toHaveLength(2);
      expect(text.stdout).not.toContain("backup_running");
      const json = await run([...args, "--json"], env);
      expect(json.code).toBe(0);
      expect(JSON.parse(json.stdout)).toEqual(view);
      lastDeferral.reason = "upload_protection_unknown";
      for (const [language, fixed, label, reason] of [
        [
          "ja_JP.UTF-8",
          "古いバージョンの削除（固定値）: 無効",
          "前回削除を見送った理由",
          "バックアップでフォントの読み取りが終わったか確認できませんでした",
        ],
        [
          "en_US.UTF-8",
          "Removing old versions (fixed value): Disabled",
          "Reason for last deferral",
          "Could not confirm that the backup had finished reading the fonts",
        ],
      ] as const) {
        const status = await run([...args, "--format", "text"], {
          ...env,
          LC_ALL: language,
        });
        expect(status.code).toBe(0);
        expect(status.stdout.split(fixed)).toHaveLength(3);
        expect(status.stdout.split(label)).toHaveLength(2);
        expect(status.stdout.split(checkedAt)).toHaveLength(2);
        expect(status.stdout.split(reason)).toHaveLength(2);
        expect(status.stdout).not.toMatch(
          /upload_protection_unknown|送信が終わるまで|through the end of the upload/,
        );
      }
      const raw = await run([...args, "--json"], env);
      expect(raw.code).toBe(0);
      expect(JSON.parse(raw.stdout)).toEqual(view);
      lastDeferral.reason = "private/path";
      for (const flags of [["--format", "text"], ["--json"]]) {
        const invalid = await run([...args, ...flags], env);
        expect(invalid.code).toBe(1);
        expect(invalid.stdout).toBe("");
        expect(invalid.stderr).not.toContain("private/path");
      }
    },
    (_call, res) => send(res, view),
  );
});

it("preserves font history in JSON and explains only recorded storage changes and retirements in text", async () => {
  const cancelled = {
    type: "apply",
    status: "failed",
    role: null,
    failure: "cancelled",
    startedAt: "2026-02-01T00:00:00.000Z",
    finishedAt: "2026-02-01T00:00:01.000Z",
  };
  const changed = { ...cancelled, cancellationReason: "storage_changed" };
  const success = {
    ...cancelled,
    status: "succeeded",
    role: "retained",
    failure: null,
  };
  const retired = { ...success, retired: true };
  const view = {
    ...fontUpdates,
    targets: [
      {
        id: 1,
        provider: "debian-main",
        revision: 8,
        configured: savedPreferences.configured,
        activeRevision: null,
        lastGoodRevision: null,
        historyTruncated: false,
        history: [changed, cancelled, success, retired],
      },
    ],
  };
  await fixture(
    async (env) => {
      const args = ["system", "font-updates"];
      const text = await run([...args, "--format", "text"], {
        ...env,
        LC_ALL: "ja_JP.UTF-8",
      });
      expect(text.code).toBe(0);
      expect(text.stdout.match(/保存先が変わったため中断/g)).toHaveLength(1);
      expect(text.stdout.match(/cancelled/g)).toHaveLength(2);
      expect(
        text.stdout.match(/削除済みのため、このバージョンには戻せません/g),
      ).toHaveLength(1);
      expect(text.stdout.match(/retained/g)).toHaveLength(1);
      expect(text.stdout).not.toContain("回収");
      expect(text.stdout).not.toContain("storage_changed");
      const json = await run([...args, "--json"], env);
      expect(json.code).toBe(0);
      expect(JSON.parse(json.stdout)).toEqual(view);
      retired.role = "active";
      const inconsistent = await run([...args, "--json"], env);
      expect(inconsistent.code).toBe(1);
      expect(inconsistent.stdout).toBe("");
      retired.role = "retained";
      changed.failure = "validation";
      const invalid = await run([...args, "--json"], env);
      expect(invalid.code).toBe(1);
      expect(invalid.stdout).toBe("");
      expect(invalid.stderr).not.toContain("storage_changed");
    },
    (_call, res) => send(res, view),
  );
});

it("validates preferences before sending and binds the receipt before printing", async () => {
  const args =
    "system set-font-updates 1 --expected-revision 0 --enabled on --normal-updates off --security-updates on --reason Review --yes".split(
      " ",
    );
  let reply: unknown = savedPreferences;
  await fixture(
    async (env, _path, requests) => {
      for (const invalid of [
        [...args, "--provider", "debian-main"],
        [...args, "--source", "debian-main"],
        args.slice(0, -1),
        args.map((x) => (x === "1" ? "1e0" : x)),
        args.map((x) => (x === "0" ? "-1" : x)),
        args.map((x) => (x === "off" ? "false" : x)),
      ]) {
        expect((await run(invalid, env)).code).not.toBe(0);
      }
      expect(requests).toEqual([]);
      const text = await run([...args, "--format", "text"], {
        ...env,
        LC_ALL: "ja_JP.UTF-8",
      });
      expect(text.code).toBe(0);
      expect(text.stdout).toContain("保存済みの設定:");
      expect(text.stdout).toContain("通常更新（週次）: 無効");
      expect(text.stdout).toContain("更新対象");
      expect(text.stdout).toContain("設定を保存しても更新は始まりません。");
      expect(text.stdout).toContain(
        "管理者が配布元からの取得を許可し、所有者が対象と週次の通常更新を有効にします。",
      );
      expect(text.stdout).not.toMatch(
        /更新は実行されません|自動修復は無効|配布元は未設定/,
      );
      expect(requests.splice(0)).toEqual(["PATCH /system/font-updates"]);
      for (const patch of [
        { revision: 2 },
        { id: 2 },
        { configured: { ...savedPreferences.configured, enabled: false } },
        { pin: "private/path" },
        { effective: { ...fontUpdates.effective, securityUpdates: "enabled" } },
      ]) {
        reply = { ...savedPreferences, ...patch };
        const result = await run([...args, "--json"], env);
        expect(result.code).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).not.toContain("private/path");
      }
      expect(requests).toEqual(Array(5).fill("PATCH /system/font-updates"));
    },
    (_call, res) => send(res, reply),
  );
});
