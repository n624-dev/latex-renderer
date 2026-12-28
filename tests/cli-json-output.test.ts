import { execFile, spawnSync } from "node:child_process";
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  clientConnections,
  credentialPath,
  saveCredential,
  type SetupStatus,
} from "@latex-renderer/setup-core";
import { PUBLIC_ORIGIN } from "@latex-renderer/shared";
import { createMcpOperations } from "../packages/mcp-core/src/index.js";
import {
  loweredSourceLimits,
  raisedSourceLimits,
  sourceLimitZip,
} from "./helpers/source-limit-files.js";
import {
  pipelineDocument,
  sourcePipelineFixture,
} from "./helpers/source-pipeline.js";

const environmentCredential = {
  configured: true,
  origin: PUBLIC_ORIGIN,
  credentialSource: "environment",
  environmentVariable: "LATEX_RENDER_API_KEY",
};

describe("CLI structured output", () => {
  it.each([false, true])(
    "surfaces localized quota recovery through the gateway (JSON mode: %s)",
    async (json) => {
      const f = await sourcePipelineFixture(
        {},
        {
          maxUserStorageBytes: 1,
          sameOriginUploads: true,
        },
      );
      try {
        const path = join(f.root, "quota.zip");
        await writeFile(path, sourceLimitZip(1));
        const command = promisify(execFile)(
          process.execPath,
          [
            "--import",
            "tsx",
            "apps/cli/src/index.ts",
            "source",
            "upload",
            path,
            ...(json ? ["--json"] : []),
          ],
          {
            cwd: new URL("..", import.meta.url),
            timeout: 15_000,
            env: {
              ...process.env,
              LC_ALL: "ja_JP.UTF-8",
              LANGUAGE: "",
              LATEX_RENDER_PROFILE: undefined,
              LATEX_RENDER_BASE_URL: f.origin,
              LATEX_RENDER_API_KEY: f.token,
            },
          },
        );
        const message = "ユーザーの保存容量を使い切りました。";
        const usage = "ジョブ入力のメタデータ 0";
        const guidance = "不要になった結果だけを削除";
        const failure = await command.catch(
          (error: unknown) =>
            error as {
              code: number;
              stdout: string;
              stderr: string;
            },
        );
        expect(failure).toMatchObject({ code: 1 });
        const { stdout, stderr } = failure;
        if (json) {
          expect(stderr).toBe("");
          expect(JSON.parse(stdout)).toMatchObject({
            success: false,
            error: {
              code: "USER_STORAGE_QUOTA",
              message,
              details: {
                storageQuota: {
                  used: 0,
                  maximum: 1,
                  visible: { sourceBytes: 0, jobMetadataBytes: 0 },
                },
                storageUsage: expect.stringContaining(usage) as unknown,
                storageGuidance: expect.stringContaining(guidance) as unknown,
              },
            },
          });
        } else {
          expect(stdout).toBe("");
          expect(stderr).toContain(message);
          expect(stderr).toContain(usage);
          expect(stderr).toContain(guidance);
        }
      } finally {
        await f.close();
      }
    },
  );

  it.each([
    [
      "lowered limits",
      loweredSourceLimits,
      undefined,
      "ARCHIVE_TOO_LARGE",
      false,
    ],
    ["raised limits", raisedSourceLimits, undefined, undefined, true],
    [
      "legacy route (404), lowered limits",
      loweredSourceLimits,
      404,
      "INVALID_REQUEST",
      true,
    ],
    [
      "legacy route (405), raised limits",
      raisedSourceLimits,
      405,
      undefined,
      true,
    ],
    [
      "discovery failure (503)",
      raisedSourceLimits,
      503,
      "LIMITS_UNAVAILABLE",
      false,
    ],
  ] as const)(
    "shares Source ZIP admission with Local MCP for %s",
    async (_scenario, limits, discoveryStatus, errorCode, postsTicket) => {
      const f = await sourcePipelineFixture(limits, {
        sameOriginUploads: true,
        ...(discoveryStatus === undefined
          ? {}
          : { sourceLimitDiscoveryStatus: discoveryStatus }),
      });
      try {
        const path = join(f.root, "project.zip");
        await writeFile(path, sourceLimitZip(raisedSourceLimits.maxFileCount));
        const local = createMcpOperations({
          allowedRoots: [f.root],
          clientFactory: () => Promise.resolve(f.client),
        });
        const cliUpload = promisify(execFile)(
          process.execPath,
          [
            "--import",
            "tsx",
            "apps/cli/src/index.ts",
            "source",
            "upload",
            path,
            "--json",
          ],
          {
            cwd: new URL("..", import.meta.url),
            timeout: 15_000,
            env: {
              ...process.env,
              LATEX_RENDER_PROFILE: undefined,
              LATEX_RENDER_BASE_URL: f.origin,
              LATEX_RENDER_API_KEY: f.token,
            },
          },
        );
        if (errorCode) {
          await expect(cliUpload).rejects.toMatchObject({
            code: 1,
            stdout: expect.stringContaining(`"code":"${errorCode}"`) as unknown,
          });
          await expect(local.uploadSource(path)).rejects.toMatchObject({
            code: errorCode,
          });
        } else {
          const { stdout } = await cliUpload;
          const source = f.database.raw
            .prepare("SELECT id, status FROM sources")
            .get();
          expect(source?.id).toMatch(/^source_/);
          expect(source?.status).toBe("ready");
          expect(JSON.parse(stdout) as unknown).toMatchObject({
            success: true,
            command: "source.upload",
            result: { sourceId: source?.id, uploadRequired: true },
          });
          await expect(local.uploadSource(path)).resolves.toMatchObject({
            success: true,
            result: { source: { sourceId: source?.id, uploadRequired: false } },
          });
        }
        expect(
          f.requests
            .filter(({ path }) => path === "/api/v1/source-tickets")
            .map(({ method }) => method),
        ).toEqual(
          postsTicket ? ["GET", "POST", "GET", "POST"] : ["GET", "GET"],
        );
        expect(
          f.database.raw.prepare("SELECT count(*) AS count FROM sources").get(),
        ).toEqual({ count: errorCode ? 0 : 1 });
        expect(
          f.database.raw.prepare("SELECT count(*) AS count FROM jobs").get(),
        ).toEqual({ count: 0 });
      } finally {
        await f.close();
      }
    },
  );

  it.each(["render", "projects.render"])(
    "recovers the original %s Job when the POST reply is lost",
    async (command) => {
      const idempotencyKey = "cli-lost-render-reply";
      const statuses: number[] = [];
      const profile = process.platform === "win32" ? undefined : "work";
      const loseHumanReplay =
        profile !== undefined && command === "projects.render";
      let lostArtifactPath: string | undefined;
      const f = await sourcePipelineFixture(
        {},
        {
          dropGatewayReply(request, status) {
            if (
              request.method === "GET" &&
              new URL(request.url).pathname === lostArtifactPath
            ) {
              lostArtifactPath = undefined;
              expect(status).toBe(200);
              return true;
            }
            if (request.headers.get("Idempotency-Key") !== idempotencyKey)
              return false;
            statuses.push(status);
            return statuses.length <= (loseHumanReplay ? 2 : 1);
          },
        },
      );
      try {
        const env = {
          ...process.env,
          XDG_CONFIG_HOME: f.root,
          LATEX_RENDER_RENDERER_URL: undefined,
          LATEX_RENDER_GATEWAY_URL: undefined,
          LATEX_RENDER_PROFILE: undefined,
          LATEX_RENDER_BASE_URL: profile ? undefined : f.origin,
          LATEX_RENDER_API_KEY: profile ? undefined : f.token,
        };
        if (profile) {
          const token = f.token;
          if (token === undefined)
            throw new Error("Fixture API key is missing");
          const connections = clientConnections({ env });
          const defaultOrigin = "https://home.example";
          await connections.save("home", defaultOrigin, token);
          await connections.save(profile, f.origin, token);
          await expect(connections.resolve()).resolves.toMatchObject({
            origin: defaultOrigin,
          });
          await expect(connections.resolve(profile)).resolves.toMatchObject({
            origin: f.origin,
          });
        }
        const source = await f.renders.createSource(
          { userId: "pipeline_user", scopes: ["mcp:render"] },
          [{ path: "main.tex", text: pipelineDocument() }],
        );
        let args: string[];
        let target: Record<string, string>;
        if (command === "render") {
          target = { sourceId: source.id };
          args = [
            "render",
            "--engine",
            "uplatex",
            "--source",
            source.id,
            "--output",
            join(f.root, "output"),
          ];
        } else {
          const project = await f.client.createProject("CLI replay");
          const revision = await f.client.attachProjectRevision({
            projectId: project.id,
            sourceId: source.id,
            entrypoint: "main.tex",
            displayName: "Replay",
            originalFilename: "replay.zip",
          });
          target = { projectId: project.id, revisionId: revision.id };
          args = ["projects", "render", project.id, revision.id];
        }
        const submit = (json: boolean, ...extra: string[]) =>
          promisify(execFile)(
            process.execPath,
            [
              "--import",
              "tsx",
              "apps/cli/src/index.ts",
              ...(profile ? ["--profile", profile] : []),
              ...args,
              ...(json ? ["--json"] : []),
              "--idempotency-key",
              idempotencyKey,
              ...extra,
            ],
            {
              cwd: new URL("..", import.meta.url),
              timeout: 15_000,
              env,
            },
          );
        const lostPost = await submit(true).catch(
          (error: unknown) => error as { code: number; stdout: string },
        );
        expect(lostPost).toMatchObject({ code: 1 });
        expect(JSON.parse(lostPost.stdout) as unknown).toMatchObject({
          success: false,
          command,
          error: {
            code: "RENDER_ADMISSION_UNCERTAIN",
            admissionUncertain: true,
            idempotencyKey,
            ...target,
          },
        });
        const jobs = f.database.raw.prepare("SELECT id,engine FROM jobs");
        const accepted = jobs.get();
        expect(accepted?.id).toMatch(/^job_/);
        expect(accepted?.engine).toBe(
          command === "render" ? "uplatex" : "lualatex",
        );
        if (command === "render") {
          await f.runNext();
          const jobId = String(accepted?.id);
          const artifactPath = `/api/v1/jobs/${jobId}/artifacts/result.pdf`;
          lostArtifactPath = artifactPath;
          const lostArtifact = await submit(true).catch(
            (error: unknown) => error as { code: number; stdout: string },
          );
          expect(lostArtifact).toMatchObject({ code: 1 });
          expect(JSON.parse(lostArtifact.stdout) as unknown).toMatchObject({
            success: false,
            error: { jobId, lastStatus: "succeeded" },
          });
          expect(lostArtifact.stdout).not.toContain(f.token);
          lostArtifactPath = artifactPath;
          await expect(submit(false)).rejects.toMatchObject({
            code: 1,
            stderr: expect.stringContaining(
              `${profile ? `--profile ${profile} ` : ""}jobs get ${jobId} (last observed status: succeeded)`,
            ) as unknown,
          });
        }
        if (loseHumanReplay) {
          const lostReplay = await submit(false).catch(
            (error: unknown) => error as { code: number; stderr: string },
          );
          expect(lostReplay).toMatchObject({ code: 1 });
          expect(lostReplay.stderr).toContain(
            `--profile ${profile} projects render ${target.projectId} ${target.revisionId} --idempotency-key ${idempotencyKey}`,
          );
        }
        const replay = await submit(true);
        expect(JSON.parse(replay.stdout) as unknown).toMatchObject({
          success: true,
          command,
          result:
            command === "render" ? { job: accepted } : { jobId: accepted?.id },
        });
        await expect(submit(true, "--svg")).rejects.toMatchObject({
          code: 1,
          stdout: expect.stringContaining(
            '"code":"IDEMPOTENCY_CONFLICT"',
          ) as unknown,
        });
        expect(statuses).toEqual(
          command === "render"
            ? [201, 200, 200, 200, 409]
            : [201, ...(loseHumanReplay ? [200] : []), 200, 409],
        );
        expect(jobs.all()).toEqual([accepted]);
      } finally {
        await f.close();
      }
    },
  );

  it.each([
    ["render", "/missing-project", "--json"],
    ["--json", "render", "--output", "/output-value", "/missing-project"],
    ["render", "/missing-project", "--output", "/output-value", "--json"],
    ["source", "upload", "/missing-project", "--json"],
    ["jobs", "get", "invalid-job", "--json"],
  ])(
    "keeps positional and option values out of operation names: %j",
    (...args) => {
      const result = run(args);
      expect(result.status).not.toBe(0);
      expect(result.stdout.trim().split("\n")).toHaveLength(1);
      expect(JSON.parse(result.stdout)).toMatchObject({
        success: false,
        command: args.includes("render")
          ? "render"
          : args.includes("upload")
            ? "source.upload"
            : "jobs.get",
      });
      expect(result.stderr).toBe("");
    },
  );
  it("identifies render consistently after a real loopback connection failure", async () => {
    const root = await mkdtemp(join(tmpdir(), "latex-cli-network-test-"));
    const listener = createServer();
    try {
      await writeFile(
        join(root, "main.tex"),
        "\\documentclass{article}\\begin{document}fixture\\end{document}",
      );
      await new Promise<void>((resolve, reject) => {
        listener.once("error", reject);
        listener.listen(0, "127.0.0.1", resolve);
      });
      const address = listener.address();
      if (!address || typeof address === "string")
        throw new Error("Missing fixture port");
      await new Promise<void>((resolve, reject) =>
        listener.close((error) => (error ? reject(error) : resolve())),
      );
      const result = run(["render", root, "--json"], undefined, {
        LATEX_RENDER_BASE_URL: `https://127.0.0.1:${address.port}`,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      expect(result.stdout.trim().split("\n")).toHaveLength(1);
      expect(JSON.parse(result.stdout)).toMatchObject({
        success: false,
        command: "render",
        error: {
          code: "RENDERER_CONNECTION_FAILED",
          message:
            "Connection to the renderer server failed. Check the server URL and network, then retry.",
          details: { cause: "ECONNREFUSED" },
        },
      });
      // Human output is translated, with the cause code kept outside the text.
      const human = run(["render", root], undefined, {
        LATEX_RENDER_BASE_URL: `https://127.0.0.1:${address.port}`,
        LC_ALL: "ja_JP.UTF-8",
        LANGUAGE: "",
      });
      expect(human.status).toBe(1);
      expect(human.stderr).toContain(
        "レンダリングサーバーに接続できませんでした。サーバーのURLとネットワークを確認してから、再実行してください。 (ECONNREFUSED)",
      );
    } finally {
      if (listener.listening)
        await new Promise<void>((resolve) => listener.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });
  it.each([false, true])(
    "reports an uncertain admission with the exact CLI replay key (SIGINT: %s)",
    (interrupt) => {
      const sourceId = `source_${"a".repeat(32)}`;
      const key = "fixture-admission-replay-key";
      const output = mkdtempSync(join(tmpdir(), "latex-cli-output-"));
      const stub = `globalThis.fetch = (url, init) => {
      if (url.pathname !== "/api/v1/render-tickets" || init.method !== "POST" ||
          new Headers(init.headers).get("Idempotency-Key") !== ${JSON.stringify(key)} ||
          JSON.parse(init.body).sourceId !== ${JSON.stringify(sourceId)}) process.exit(99);
      ${interrupt ? 'process.emit("SIGINT"); return new Promise(() => {});' : 'return Promise.reject(new TypeError("fetch failed"));'}
    };`;
      const result = run(
        // The preflight needs a private parent, whatever the checkout's umask.
        [
          "render",
          "--source",
          sourceId,
          "--idempotency-key",
          key,
          "--output",
          join(output, "out"),
          "--json",
        ],
        undefined,
        {
          NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=data:text/javascript;base64,${Buffer.from(stub).toString("base64")}`,
        },
      );
      expect(result.status).toBe(interrupt ? 130 : 1);
      expect(JSON.parse(result.stdout)).toMatchObject({
        success: false,
        command: "render",
        error: {
          code: interrupt
            ? "CLIENT_OPERATION_INTERRUPTED"
            : "RENDER_ADMISSION_UNCERTAIN",
          message: interrupt
            ? "Local operation interrupted. Check the status of any accepted Job before submitting again."
            : "The server did not return a Job admission reply.",
          admissionUncertain: true,
          idempotencyKey: key,
          sourceId,
        },
      });
      rmSync(output, { recursive: true, force: true });
    },
  );
  it.each([false, true])(
    "reports the original project key if a retry is rejected after a lost reply (JSON: %s)",
    (json) => {
      const stub = `let first;
      globalThis.fetch = async (url, init) => {
        const key = new Headers(init.headers).get("Idempotency-Key");
        if (!key || url.pathname !== "/api/v1/projects") process.exit(99);
        if (!first) {
          first = key;
          process.stderr.write("sent=" + first + "\\n");
          throw new TypeError("lost reply", { cause: { code: "ECONNRESET" } });
        }
        if (key !== first) process.exit(99);
        return Response.json({error:{code:"RATE_LIMITED", message:"Too many requests"}}, {status:429});
      };`;
      const result = run(
        ["projects", "create", "Paper", ...(json ? ["--json"] : [])],
        undefined,
        {
          NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=data:text/javascript;base64,${Buffer.from(stub).toString("base64")}`,
        },
      );
      expect(result.status).toBe(1);
      const key = /sent=([a-f0-9-]{36})/.exec(result.stderr)?.[1] ?? "";
      expect(key).toHaveLength(36);
      if (json)
        expect(JSON.parse(result.stdout)).toMatchObject({
          success: false,
          command: "projects.create",
          error: {
            code: "RATE_LIMITED",
            projectCreation: true,
            admissionUncertain: true,
            idempotencyKey: key,
          },
        });
      else
        expect(result.stderr).toContain(
          `projects create <name> --idempotency-key ${key}`,
        );
    },
  );

  it.each([false, true])(
    "keeps generated project keys out of successful output (JSON: %s)",
    (json) => {
      const stub = `globalThis.fetch = async (url, init) => {
      if (!new Headers(init.headers).has("Idempotency-Key")) process.exit(99);
      return Response.json({id: "project_" + "a".repeat(32)}, {status:201});
    };`;
      const result = run(
        ["projects", "create", "Paper", ...(json ? ["--json"] : [])],
        undefined,
        {
          NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=data:text/javascript;base64,${Buffer.from(stub).toString("base64")}`,
        },
      );
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      const id = "project_" + "a".repeat(32);
      if (json)
        expect(JSON.parse(result.stdout)).toEqual({
          success: true,
          command: "projects.create",
          result: { id },
        });
      else expect(result.stdout.trim()).toBe(id);
    },
  );

  it.each([false, true])(
    "warns before direct project deletion only in human output (JSON: %s)",
    (json) => {
      const id = "project_" + "a".repeat(32);
      const stub = `globalThis.fetch = async (url, init) => {
        if (url.pathname !== "/api/v1/projects/${id}" || init.method !== "DELETE") process.exit(99);
        if (!process.argv.includes("--json")) process.stderr.write("DELETE\\n");
        return Response.json({deleted: true});
      };`;
      const result = run(
        ["projects", "delete", id, "--yes", ...(json ? ["--json"] : [])],
        undefined,
        {
          LC_ALL: "ja_JP.UTF-8",
          LANGUAGE: "",
          NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=data:text/javascript;base64,${Buffer.from(stub).toString("base64")}`,
        },
      );
      expect(result.status).toBe(0);
      if (json) {
        expect(result.stderr).toBe("");
        expect(JSON.parse(result.stdout)).toEqual({
          success: true,
          command: "projects.delete",
          result: { id, deleted: true },
        });
      } else {
        expect(result.stderr).toBe(
          "削除後は版の原稿ZIPを取得できません。必要な版は先に保存してください。\nDELETE\n",
        );
        expect(result.stdout).toBe(`プロジェクト ${id} を削除しました。\n`);
      }
    },
  );

  it("recovers the generated projects create key and sends it on replay", () => {
    const create = (key?: string) => {
      const stub = `globalThis.fetch = async (url, init) => {
        const key = new Headers(init.headers).get("Idempotency-Key");
        if (url.pathname !== "/api/v1/projects" || init.method !== "POST" ||
          JSON.parse(init.body).displayName !== "Paper" || !key) process.exit(99);
        ${key ? `if (key !== ${JSON.stringify(key)}) process.exit(99);` : 'throw new TypeError("lost reply");'}
        return Response.json({id: "project_" + "a".repeat(32)}, {status:201});
      };`;
      return run(
        [
          "projects",
          "create",
          "Paper",
          ...(key ? ["--idempotency-key", key] : []),
          "--json",
        ],
        undefined,
        {
          NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=data:text/javascript;base64,${Buffer.from(stub).toString("base64")}`,
        },
      );
    };
    const lost = create();
    expect(lost.status).toBe(1);
    const { error } = JSON.parse(lost.stdout) as {
      error: { idempotencyKey: string };
    };
    expect(error.idempotencyKey).toMatch(/^[a-f0-9-]{36}$/);
    const replay = create(error.idempotencyKey);
    expect(replay.status).toBe(0);
    expect(JSON.parse(replay.stdout)).toEqual({
      success: true,
      command: "projects.create",
      result: { id: "project_" + "a".repeat(32) },
    });
  });

  it("returns exit 130 and the replay key when whole-Job retry is interrupted", () => {
    const retryOfJobId = `job_${"a".repeat(32)}`;
    const key = "fixture-retry-replay-key";
    const path = `/api/v1/job-tickets/${retryOfJobId}/retry`;
    const stub = `globalThis.fetch = (url, init) => {
      if (url.pathname !== ${JSON.stringify(path)} || init.method !== "POST" ||
          JSON.parse(init.body).idempotencyKey !== ${JSON.stringify(key)}) process.exit(99);
      process.emit("SIGINT");
      return new Promise(() => {});
    };`;
    const result = run(
      ["jobs", "retry", retryOfJobId, "--idempotency-key", key, "--json"],
      undefined,
      {
        NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=data:text/javascript;base64,${Buffer.from(stub).toString("base64")}`,
      },
    );
    expect(result.status).toBe(130);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({
      success: false,
      command: "jobs.retry",
      error: {
        code: "CLIENT_OPERATION_INTERRUPTED",
        admissionUncertain: true,
        idempotencyKey: key,
        retryOfJobId,
      },
    });
  });
  it("reports why a requested preview page failed and whether a retry can help", () => {
    const jobId = `job_${"a".repeat(32)}`;
    const output = mkdtempSync(join(tmpdir(), "latex-cli-output-"));
    const timestamp = new Date().toISOString();
    const job = {
      id: jobId,
      status: "succeeded",
      sourceSize: 1,
      sourceSha256: "a".repeat(64),
      createdAt: timestamp,
      updatedAt: timestamp,
      errorCode: null,
      errorMessage: null,
      artifacts: [
        {
          type: "pdf",
          relativePath: "result.pdf",
          size: 1,
          sha256: "a".repeat(64),
          createdAt: timestamp,
          downloadUrl: `/api/v1/jobs/${jobId}/artifacts/result.pdf`,
        },
      ],
      previews: [],
      previewPageCount: 1,
    };
    const failure = {
      error: {
        code: "PREVIEW_FAILED",
        message: "Preview could not be generated.",
        previewErrorCode: "PREVIEW_CONVERSION_FAILED",
        retryable: true,
      },
    };
    const stub = `globalThis.fetch = (url, init) => {
      const { pathname } = new URL(url);
      if (init?.method === "POST")
        return Promise.resolve(Response.json(${JSON.stringify({ jobTicket: "fixture", expiresAt: new Date(Date.now() + 600_000).toISOString() })}));
      return Promise.resolve(pathname.endsWith("page-1.png")
        ? Response.json(${JSON.stringify(failure)}, { status: 409 })
        : Response.json(${JSON.stringify(job)}));
    };`;
    const result = run(
      [
        "jobs",
        "download",
        jobId,
        "--preview-page",
        "1",
        "--output",
        join(output, "out"),
        "--json",
      ],
      undefined,
      {
        NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=data:text/javascript;base64,${Buffer.from(stub).toString("base64")}`,
      },
    );
    rmSync(output, { recursive: true, force: true });
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      success: false,
      command: "jobs.download",
      error: {
        code: "PREVIEW_FAILED",
        previewErrorCode: "PREVIEW_CONVERSION_FAILED",
        retryable: true,
      },
    });
  });
  it("returns one JSON success envelope without human text", () => {
    const result = run(["auth", "status", "--json"]);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout.trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(result.stdout)).toEqual({
      success: true,
      command: "auth.status",
      result: environmentCredential,
    });
  });

  it("returns one JSON error envelope and a non-zero exit code", () => {
    const result = run(
      ["--json", "auth", "login", "--api-key-stdin"],
      "not-a-key\n",
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual({
      success: false,
      command: "auth.login",
      error: {
        code: "INVALID_API_KEY",
        message: "Input is not a render API key",
        status: 400,
      },
    });
  });

  it("retains the existing human-readable mode", () => {
    const result = run(["auth", "status"]);

    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      `Credential is configured.\nConnection origin: ${PUBLIC_ORIGIN}\nCredential source: LATEX_RENDER_API_KEY\n`,
    );
  });

  it("localizes human-readable output and retains English JSON diagnostics", () => {
    const french = { LC_ALL: "fr_FR.UTF-8", LANGUAGE: "" };
    const status = run(["auth", "status"], undefined, french);
    const failure = run(
      ["auth", "login", "--api-key-stdin", "--json"],
      "not-a-key\n",
      french,
    );
    const fallback = run(["auth", "status"], undefined, {
      LC_ALL: "ar_EG.UTF-8",
      LANGUAGE: "",
    });

    expect(status.status).toBe(0);
    expect(status.stdout).toBe(
      `Identifiant d’accès : configuration effectuée.\nOrigine de la connexion : ${PUBLIC_ORIGIN}\nSource de l’identifiant : LATEX_RENDER_API_KEY\n`,
    );
    expect(JSON.parse(failure.stdout)).toMatchObject({
      error: {
        code: "INVALID_API_KEY",
        message: "Input is not a render API key",
      },
    });
    expect(fallback.stdout).toBe(
      `Credential is configured.\nConnection origin: ${PUBLIC_ORIGIN}\nCredential source: LATEX_RENDER_API_KEY\n`,
    );
  });

  it("advertises Source reuse and arbitrary entrypoints", () => {
    const renderHelp = run(["render", "--help"]),
      sourceHelp = run(["source", "upload", "--help"]);

    expect(renderHelp.status).toBe(0);
    expect(renderHelp.stdout).toContain("--source <id>");
    expect(renderHelp.stdout).toContain("--engine <engine>");
    for (const engine of [
      "lualatex",
      "pdflatex",
      "xelatex",
      "uplatex",
      "platex",
    ])
      expect(renderHelp.stdout).toContain(engine);
    expect(renderHelp.stdout).toContain("--entrypoint <path>");
    expect(sourceHelp.status).toBe(0);
    expect(sourceHelp.stdout).toContain("project directory or ZIP");
  });

  it("keeps command-line usage errors structured in JSON mode", () => {
    const result = run(["auth", "status", "--json", "--unknown"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({
      success: false,
      command: "auth.status",
      error: { code: "CLI_USAGE_ERROR", status: 400 },
    });
  });
  it.each([
    [["--pdf-only"]],
    [["--preview-page", "1"]],
    [["--dpi", "300"]],
    [["--width-px", "640"]],
    [["--height-px", "480"]],
    [["--long-edge-px", "2048"]],
  ])("rejects --bundle with %j before resolving credentials", (options) => {
    const result = run(
      [
        "jobs",
        "download",
        `job_${"a".repeat(32)}`,
        "--bundle",
        ...options,
        "--json",
      ],
      undefined,
      { LATEX_RENDER_API_KEY: undefined },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual({
      success: false,
      command: "jobs.download",
      error: {
        code: "INVALID_REQUEST",
        status: 400,
        message:
          "--bundle cannot be combined with --pdf-only, --preview-page, --dpi, --long-edge-px, --width-px or --height-px.",
      },
    });
  });

  it("explains a bundle conflict in the terminal language", () => {
    const result = run(
      [
        "jobs",
        "download",
        `job_${"a".repeat(32)}`,
        "--height-px",
        "480",
        "--bundle",
      ],
      undefined,
      { LC_ALL: "ja_JP.UTF-8", LANGUAGE: "", LATEX_RENDER_API_KEY: undefined },
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(
      "--bundle は --pdf-only、--preview-page、--dpi、--long-edge-px、--width-px、--height-px と併用できません。",
    );
  });

  it.each([
    [["--preview-page", "1", "--dpi", "1.5"]],
    [["--preview-page", "1", "--dpi", "300", "--width-px", "640"]],
    [["--long-edge-px", "2048"]],
    [["--preview-page", "1", "--pdf-only", "--height-px", "640"]],
  ])("rejects an unusable PNG size before connecting: %j", (options) => {
    const result = run([
      "jobs",
      "download",
      `job_${"a".repeat(32)}`,
      ...options,
      "--json",
    ]);
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      success: false,
      error: { code: "PREVIEW_RESOLUTION_INVALID" },
    });
  });

  it("shows the Job page range and the Draft retry window in help", () => {
    const list = run(["jobs", "list", "--help"]);
    expect(list.status).toBe(0);
    expect(list.stdout).toMatch(/--page-size <size>\s+1–100 \(50\)/);
    const draft = run(["draft", "put", "--help"], undefined, {
      LC_ALL: "ja_JP.UTF-8",
      LANGUAGE: "",
    });
    expect(draft.status).toBe(0);
    expect(draft.stdout).toContain("--idempotency-key <key>");
    expect(draft.stdout).toContain("24時間以内");
  });

  it("advertises early PDF download and both Job retry commands", () => {
    const help = run(["jobs", "download", "--help"]),
      wholeRetry = run(["jobs", "retry", "--help"], undefined, {
        LC_ALL: "ja_JP.UTF-8",
        LANGUAGE: "",
      }),
      retry = run(["jobs", "retry-svg", "--help"]);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("--pdf-only");
    expect(wholeRetry.status).toBe(0);
    expect(wholeRetry.stdout).toContain("--idempotency-key <key>");
    expect(wholeRetry.stdout).toContain("24時間以内");
    expect(wholeRetry.stdout).toContain(
      "元の入力と設定でジョブ全体を再実行します",
    );
    expect(retry.status).toBe(0);
    expect(retry.stdout).toContain("--output <directory>");
  });

  it("returns a secret-free doctor report with a diagnostic exit code", async () => {
    const root = await mkdtemp(join(tmpdir(), "latex-cli-doctor-test-"));
    try {
      const result = run([
        "doctor",
        "--install-directory",
        join(root, "missing"),
        "--bin-directory",
        join(root, "bin"),
        "--json",
      ]);
      const output = JSON.parse(result.stdout) as {
        success: boolean;
        command: string;
        result: { status: string };
      };
      expect(result.status).toBe(2);
      expect(output).toMatchObject({
        success: true,
        command: "doctor",
        result: { status: "not_installed" },
      });
      expect(result.stdout).not.toMatch(/lrk_|uploadTicket|jobTicket/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32").each([
    { command: "setup.status", args: ["setup", "status"] },
    { command: "doctor", args: ["doctor"] },
  ])(
    "reports the explicit connection in $command",
    async ({ command, args }) => {
      const home = await mkdtemp(join(tmpdir(), "latex-cli-setup-profile-"));
      const env = {
        HOME: home,
        XDG_CONFIG_HOME: home,
        LATEX_RENDER_INSTALL_DIRECTORY: join(home, "missing"),
        LATEX_RENDER_BIN_DIRECTORY: join(home, "bin"),
        LATEX_RENDER_API_KEY: undefined,
      };
      const key = `lrk_${"a".repeat(32)}_${"B".repeat(43)}`;
      const origin = "https://work.example";
      const message = `Renderer connection: work ${origin}`;
      try {
        const connections = clientConnections({ home, env });
        await connections.save("standard", PUBLIC_ORIGIN, key);
        await connections.save("work", origin, key);

        const human = run([...args, "--profile", "work"], undefined, env);
        expect(human.status).toBe(2);
        expect(human.stdout).toContain(message);
        expect(human.stdout).not.toContain(key);

        const overrides = {
          ...env,
          LATEX_RENDER_PROFILE: "standard",
          LATEX_RENDER_BASE_URL: "https://override.example",
          LATEX_RENDER_API_KEY: "environment-test-key",
        };
        const report = run(
          ["--profile", "work", ...args, "--json"],
          undefined,
          overrides,
        );
        expect(report.status).toBe(2);
        expect(report.stderr).toBe("");
        expect(report.stdout).not.toContain(key);
        expect(report.stdout).not.toContain(overrides.LATEX_RENDER_API_KEY);
        const output = JSON.parse(report.stdout) as { result: SetupStatus };
        expect(output).toMatchObject({
          success: true,
          command,
          result: { status: "not_installed" },
        });
        expect(output.result.checks).toContainEqual({
          id: "credential",
          status: "pass",
          message,
        });

        const missing = run(
          ["--profile", "missing", ...args, "--json"],
          undefined,
          overrides,
        );
        expect(missing.status).toBe(2);
        const missingOutput = JSON.parse(missing.stdout) as {
          result: SetupStatus;
        };
        expect(missingOutput.result.checks).toContainEqual({
          id: "credential",
          status: "fail",
          message: "No renderer connection named missing",
        });
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    },
  );

  it("reports retained legacy credentials and removes them only on request", async () => {
    const home = await mkdtemp(join(tmpdir(), "cli-logout-"));
    const env = {
      ...process.env,
      HOME: home,
      APPDATA: home,
      XDG_CONFIG_HOME: home,
      LATEX_RENDER_PROFILE: undefined,
      LATEX_RENDER_API_KEY: undefined,
    };
    const key = `lrk_${"a".repeat(32)}_${"A".repeat(43)}`;
    const path = credentialPath({ home, env });
    const store = clientConnections({ home, env });
    const logout = (...args: string[]) => {
      const result = run(["auth", "logout", ...args], undefined, env);
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.stdout).not.toContain(key);
      return result.stdout;
    };
    try {
      expect(logout("--help")).toContain("--remove-legacy");
      await saveCredential(key, { home, env });
      await store.migrate("work", PUBLIC_ORIGIN);
      await store.migrate("second", PUBLIC_ORIGIN);
      expect(logout()).toContain(path);
      await expect(store.resolve()).rejects.toMatchObject({
        code: "CONNECTION_CONFIRMATION_REQUIRED",
      });
      expect(JSON.parse(logout("--json"))).toMatchObject({
        result: {
          removed: true,
          profileRemoved: false,
          legacyRemoved: false,
          legacyCredentialPath: path,
        },
      });
      for (const legacyRemoved of [true, false])
        expect(JSON.parse(logout("--json", "--remove-legacy"))).toMatchObject({
          result: {
            removed: true,
            profileRemoved: false,
            legacyRemoved,
            legacyCredentialPath: null,
          },
        });
      await expect(store.resolve("second")).resolves.toMatchObject({
        apiKey: key,
      });
      await saveCredential(key, { home, env });
      await store.select("second");
      logout("--remove-legacy");
      expect(await store.list()).toEqual([]);
      expect(await store.legacyCredentialPath()).toBeNull();
      await mkdir(path);
      await store.save("work", PUBLIC_ORIGIN, key);
      const failed = run(
        ["auth", "logout", "--remove-legacy", "--json"],
        undefined,
        env,
      );
      expect(failed.status).toBe(1);
      expect(JSON.parse(failed.stdout)).toMatchObject({
        success: false,
        error: { code: "CREDENTIAL_PERMISSIONS" },
        result: {
          removed: false,
          profileRemoved: true,
          legacyRemoved: false,
          legacyCredentialPath: path,
        },
      });
      expect(await store.list()).toEqual([]);
      await store.save("work", PUBLIC_ORIGIN, key);
      const human = run(["auth", "logout", "--remove-legacy"], undefined, {
        ...env,
        LANG: "en_US.UTF-8",
        LC_ALL: "C",
      });
      expect(human.status).toBe(1);
      expect(human.stderr).toContain("Profile removed.");
      expect(human.stderr).toContain(path);
      expect(human.stderr).toContain(
        process.platform === "win32" ? "Cannot verify" : "0600",
      );
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }, 30_000);

  it.skipIf(process.platform === "win32")(
    "selects, replaces and removes a saved connection with CLI commands",
    async () => {
      const home = await mkdtemp(join(tmpdir(), "cli-profiles-"));
      const env = {
        HOME: home,
        XDG_CONFIG_HOME: home,
        LATEX_RENDER_BASE_URL: undefined,
        LATEX_RENDER_RENDERER_URL: undefined,
        LATEX_RENDER_GATEWAY_URL: undefined,
        LATEX_RENDER_PROFILE: undefined,
        LATEX_RENDER_API_KEY: undefined,
      };
      const first = `lrk_${"a".repeat(32)}_${"A".repeat(43)}`;
      const replacement = `lrk_${"b".repeat(32)}_${"B".repeat(43)}`;
      const origin = "https://work.example";
      const command = (args: string[], input?: string) => {
        const result = run(["--json", ...args], input, env);
        expect(result.stderr).toBe("");
        expect(result.stdout).not.toMatch(/lrk_/);
        return result;
      };
      try {
        expect(
          command(
            ["connection", "add", "work", origin, "--api-key-stdin"],
            first,
          ).status,
        ).toBe(0);
        expect(
          command(
            [
              "connection",
              "add",
              "home",
              "https://home.example",
              "--api-key-stdin",
            ],
            first,
          ).status,
        ).toBe(0);
        expect(command(["connection", "use", "home"]).status).toBe(0);
        expect(
          command(
            ["--profile", "work", "auth", "login", "--api-key-stdin"],
            replacement,
          ).status,
        ).toBe(0);
        expect(
          JSON.parse(command(["connection", "list"]).stdout),
        ).toMatchObject({
          result: {
            connections: [
              { name: "home", origin: "https://home.example", default: true },
              { name: "work", origin, default: false },
            ],
          },
        });
        await expect(
          clientConnections({ home, env }).resolve("work"),
        ).resolves.toMatchObject({
          origin,
          apiKey: replacement,
        });
        expect(
          JSON.parse(command(["--profile", "work", "auth", "status"]).stdout),
        ).toMatchObject({
          result: {
            configured: true,
            origin,
            credentialSource: "profile",
            profile: "work",
          },
        });
        const human = run(
          ["--profile", "work", "auth", "status"],
          undefined,
          env,
        );
        expect(human.status).toBe(0);
        expect(human.stdout).toContain(
          `Connection origin: ${origin}\nCredential source: work\n`,
        );
        expect(human.stdout).not.toContain(replacement);
        expect(command(["--profile", "work", "auth", "logout"]).status).toBe(0);
        const removed = command(["--profile", "work", "auth", "status"]);
        expect(removed.status).toBe(1);
        expect(JSON.parse(removed.stdout)).toMatchObject({
          error: { code: "CONNECTION_NOT_FOUND" },
        });
        expect(command(["auth", "status"]).status).toBe(0);
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    },
  );

  it("reports the effective origin and credential source in CLI auth status", () => {
    const origin = "https://work.example";
    const result = run(["auth", "status", "--json"], undefined, {
      LATEX_RENDER_BASE_URL: origin,
      LATEX_RENDER_PROFILE: undefined,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain("test-only-key");
    expect(JSON.parse(result.stdout)).toMatchObject({
      result: { configured: true, origin, credentialSource: "environment" },
    });
  });

  it("reports the origin and absence of a credential while preserving the failure", async () => {
    const home = await mkdtemp(join(tmpdir(), "cli-auth-unconfigured-"));
    try {
      const origin = "https://work.example";
      const env = {
        HOME: home,
        XDG_CONFIG_HOME: home,
        LATEX_RENDER_BASE_URL: origin,
        LATEX_RENDER_PROFILE: undefined,
        LATEX_RENDER_API_KEY: undefined,
      };
      const json = run(["auth", "status", "--json"], undefined, env);
      expect(json.status).toBe(1);
      expect(JSON.parse(json.stdout)).toMatchObject({
        success: false,
        command: "auth.status",
        error: { code: "CREDENTIAL_NOT_FOUND" },
        result: { configured: false, origin, credentialSource: "none" },
      });
      const human = run(["auth", "status"], undefined, env);
      expect(human.status).toBe(1);
      expect(human.stderr).toContain(
        `Connection origin: ${origin}\nCredential source: none\n`,
      );
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("inherits setup path options without leaking human removal output", () => {
    const installDirectory = join(tmpdir(), "latex-renderer-cli-json-missing");
    const result = run([
      "setup",
      "remove",
      "--yes",
      "--install-directory",
      installDirectory,
      "--bin-directory",
      join(tmpdir(), "latex-renderer-cli-json-bin"),
      "--keep-credential",
      "--keep-skills",
      "--json",
    ]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout.trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      success: true,
      command: "setup.remove",
      result: {
        removed: false,
        installDirectory,
      },
    });
  });

  it("rejects the interactive setup UI in JSON mode without starting a server", () => {
    const result = run(["setup", "--gui", "--json"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toBe("");
    expect(result.stdout.trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(result.stdout)).toEqual({
      success: false,
      command: "setup",
      error: {
        code: "INTERACTIVE_JSON_CONFLICT",
        message: "setup --gui cannot be combined with --json",
        status: 400,
      },
    });
  });
});

function run(
  args: readonly string[],
  input?: string,
  environment: NodeJS.ProcessEnv = {},
): { status: number | null; stdout: string; stderr: string } {
  const root = mkdtempSync(join(tmpdir(), "latex-cli-stdio-"));
  const stdin = join(root, "stdin"),
    stdout = join(root, "stdout"),
    stderr = join(root, "stderr");
  const descriptors: number[] = [];
  try {
    // File descriptors keep the real CLI test usable without subprocess sockets.
    writeFileSync(stdin, input ?? "", { mode: 0o600 });
    for (const [path, flags] of [
      [stdin, "r"],
      [stdout, "w"],
      [stderr, "w"],
    ] as const)
      descriptors.push(openSync(path, flags, 0o600));
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "apps/cli/src/index.ts", ...args],
      {
        cwd: new URL("..", import.meta.url),
        stdio: descriptors,
        env: {
          ...process.env,
          HOME: root,
          XDG_CONFIG_HOME: root,
          APPDATA: root,
          LATEX_RENDER_BASE_URL: undefined,
          LATEX_RENDER_RENDERER_URL: undefined,
          LATEX_RENDER_GATEWAY_URL: undefined,
          LATEX_RENDER_PROFILE: undefined,
          LATEX_RENDER_API_KEY: "test-only-key",
          ...environment,
        },
      },
    );
    if (result.error) throw result.error;
    return {
      status: result.status,
      stdout: readFileSync(stdout, "utf8"),
      stderr: readFileSync(stderr, "utf8"),
    };
  } finally {
    for (const fd of descriptors) closeSync(fd);
    rmSync(root, { recursive: true, force: true });
  }
}
