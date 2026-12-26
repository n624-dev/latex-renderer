import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const operationId = "updop_fixture";
const token = "fixture-credential-not-for-production";

async function withManager(
  responses: readonly (Record<string, unknown> | null)[],
  exercise: (
    execute: (
      options?: Record<string, number>,
    ) => Promise<{ stdout: string; stderr: string }>,
    requests: string[],
  ) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "refresh-test-"));
  const socketPath = join(root, "manager.sock");
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401).end("{}");
      return;
    }
    const state = responses[requests.length - 1];
    if (state === null) request.socket.destroy();
    else if (state === undefined) response.writeHead(500).end("{}");
    else
      response
        .writeHead(state.error && !state.id ? 409 : 200)
        .end(JSON.stringify(state));
  });
  try {
    server.listen(socketPath);
    await once(server, "listening");
    await exercise(
      (options) =>
        run(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `import { runUpdateRefresh } from "./deploy/scripts/run-update-refresh.mjs";
       process.exitCode = await runUpdateRefresh(JSON.parse(process.argv[1]));`,
            JSON.stringify({
              socketPath,
              token,
              maximumWaitMs: 5_000,
              pollMs: 10,
              ...options,
            }),
          ],
          { encoding: "utf8", timeout: 8_000 },
        ),
      requests,
    );
  } finally {
    server.closeAllConnections();
    try {
      if (server.listening) {
        const closed = once(server, "close");
        server.close();
        await closed;
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
}

describe.skipIf(process.platform === "win32")(
  "systemd application refresh process",
  () => {
    const accepted = { status: "started", operation: { id: operationId } };
    const check = `GET /v1/operations/${operationId}?includeLog=0`;

    it("follows the accepted update through a connection loss and waits for Updater activation", async () => {
      await withManager(
        [
          accepted,
          { id: operationId, status: "running" },
          null,
          {
            id: operationId,
            status: "succeeded",
            outcome: { complete: false },
          },
          { id: operationId, status: "succeeded", outcome: { complete: true } },
        ],
        async (execute, requests) => {
          const { stdout } = await execute();
          expect(requests).toEqual([
            "POST /v1/refresh",
            check,
            check,
            check,
            check,
          ]);
          expect(
            stdout
              .trim()
              .split("\n")
              .map((line): unknown => JSON.parse(line)),
          ).toEqual([
            { event: "application_update.started", operationId },
            { event: "application_update.reconnecting", operationId },
            { event: "application_update.completed", operationId },
          ]);
        },
      );
    }, 10_000);

    it("exits nonzero when an accepted update later fails", async () => {
      await withManager(
        [
          accepted,
          { id: operationId, status: "running" },
          { id: operationId, status: "failed" },
        ],
        async (execute, requests) => {
          await expect(execute()).rejects.toMatchObject({
            code: 1,
            stderr: expect.stringContaining(
              `Automatic application update ${operationId} failed`,
            ) as unknown,
          });
          expect(requests).toEqual(["POST /v1/refresh", check, check]);
        },
      );
    }, 10_000);

    it("exits with recovery information when persistence is unconfirmed", async () => {
      await withManager(
        [
          accepted,
          {
            id: operationId,
            status: "unconfirmed",
            error: "Inspect the active release",
          },
        ],
        async (execute, requests) => {
          await expect(execute()).rejects.toMatchObject({
            code: 1,
            stderr: expect.stringContaining(
              `Automatic application update ${operationId} requires recovery. Inspect the active release`,
            ) as unknown,
          });
          expect(requests).toEqual(["POST /v1/refresh", check]);
        },
      );
    }, 10_000);

    it("reports an interrupted update with its own event and nonzero exit status", async () => {
      await withManager(
        [
          accepted,
          { id: operationId, status: "running" },
          {
            id: operationId,
            status: "failed",
            outcome: { application: "interrupted", complete: false },
          },
        ],
        async (execute, requests) => {
          await expect(execute()).rejects.toMatchObject({
            code: 10,
            stdout: [
              JSON.stringify({
                event: "application_update.started",
                operationId,
              }),
              JSON.stringify({
                event: "application_update.interrupted",
                operationId,
              }),
              "",
            ].join("\n"),
          });
          expect(requests).toEqual(["POST /v1/refresh", check, check]);
        },
      );
    }, 10_000);

    it("identifies a check with no pending update and exits without polling", async () => {
      await withManager(
        [{ status: "up-to-date" }],
        async (execute, requests) => {
          const { stdout } = await execute();
          expect(JSON.parse(stdout)).toEqual({
            event: "application_update.refresh",
            status: "up-to-date",
          });
          expect(requests).toEqual(["POST /v1/refresh"]);
        },
      );
    }, 10_000);

    const busy = {
      error: { code: "MUTATION_LOCK_BUSY", message: "Host operation active" },
    };

    it("retries while another operation holds the host lock", async () => {
      await withManager(
        [busy, busy, { status: "up-to-date" }],
        async (execute, requests) => {
          const { stdout } = await execute({
            lockWaitMs: 5_000,
            lockRetryMs: 10,
          });
          expect(
            stdout
              .trim()
              .split("\n")
              .map((line): unknown => JSON.parse(line)),
          ).toEqual([
            {
              event: "application_update.deferred",
              code: "MUTATION_LOCK_BUSY",
            },
            { event: "application_update.refresh", status: "up-to-date" },
          ]);
          expect(requests).toEqual(Array(3).fill("POST /v1/refresh"));
        },
      );
    }, 10_000);

    it("waits for an Update Manager that is not accepting connections yet", async () => {
      const root = await mkdtemp(join(tmpdir(), "refresh-start-"));
      const socketPath = join(root, "manager.sock");
      const server = createServer((_request, response) =>
        response.end(JSON.stringify({ status: "up-to-date" })),
      );
      try {
        const refresh = run(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `import { runUpdateRefresh } from "./deploy/scripts/run-update-refresh.mjs";
           process.exitCode = await runUpdateRefresh(JSON.parse(process.argv[1]));`,
            JSON.stringify({
              socketPath,
              token,
              maximumWaitMs: 5_000,
              pollMs: 10,
              lockWaitMs: 5_000,
              lockRetryMs: 10,
            }),
          ],
          { encoding: "utf8", timeout: 8_000 },
        );
        if (!refresh.child.stdout) throw new Error("Missing refresh output");
        await Promise.race([once(refresh.child.stdout, "data"), refresh]);
        server.listen(socketPath);
        const { stdout } = await refresh;
        expect(
          stdout
            .trim()
            .split("\n")
            .map((line): unknown => JSON.parse(line)),
        ).toEqual([
          { event: "application_update.deferred", code: "ENOENT" },
          { event: "application_update.refresh", status: "up-to-date" },
        ]);
      } finally {
        server.closeAllConnections();
        server.close();
        await rm(root, { recursive: true, force: true });
      }
    }, 10_000);

    it("fails when the host lock stays busy and for every other refusal", async () => {
      await withManager([busy], async (execute, requests) => {
        await expect(
          execute({ lockWaitMs: 0, lockRetryMs: 10 }),
        ).rejects.toMatchObject({
          code: 1,
          stderr: expect.stringContaining("Host operation active") as unknown,
        });
        expect(requests).toHaveLength(1);
      });
      const other = {
        error: { code: "UPDATE_ACTIVATION_PENDING", message: "Pending" },
      };
      await withManager([other], async (execute, requests) => {
        await expect(execute()).rejects.toMatchObject({ code: 1 });
        expect(requests).toHaveLength(1);
      });
    }, 10_000);
  },
);
