import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  installedController,
  requireAppliedOperation,
} from "../deploy/ci/installed-update-apply.mjs";

const historical = {
  version: "1.3.4",
  tag: "v1.3.4",
  commit: "a".repeat(40),
};
const refused = "GitHub release lookup failed: HTTP 403";
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

type Outcome =
  | { status: "failed"; error: string }
  | { status: "succeeded" }
  | { status: "busy" };
function lockBusy() {
  return Object.assign(
    new Error(
      "Controller /v1/apply returned HTTP 409: Another application or TeX environment mutation is already running",
    ),
    { status: 409, code: "MUTATION_LOCK_BUSY" },
  );
}

async function harness({
  outcomes,
  lockBusyRetryMs,
}: {
  outcomes: Outcome[];
  lockBusyRetryMs?: number;
}) {
  const root = await mkdtemp(join(tmpdir(), "ci-rate-limit-"));
  roots.push(root);
  let posts = 0;
  const applies: string[] = [];
  const call = vi.fn(async (path: string, payload?: unknown) => {
    if (path === "/v1/apply") {
      expect(payload).toEqual({ version: historical.version });
      const outcome = outcomes[posts++];
      if (!outcome) throw new Error("Unexpected extra apply");
      if (outcome.status === "busy") throw lockBusy();
      const id = `updop_${applies.length + 1}`;
      applies.push(id);
      await writeFile(
        join(root, `${id}.json`),
        JSON.stringify({
          id,
          type: "apply",
          requestedVersion: historical.version,
          status: outcome.status,
          error: outcome.status === "failed" ? outcome.error : null,
          finishedAt: new Date().toISOString(),
        }),
      );
      return { id };
    }
    if (path === "/v1/state") {
      return {
        activeOperationId: null,
        lastOperationId: applies.at(-1) ?? null,
        lastError: null,
      };
    }
    throw new Error(`Unexpected controller path ${path}`);
  });
  const sleep = vi.fn(() => Promise.resolve());
  const run = () =>
    requireAppliedOperation({
      call,
      release: historical,
      operationsRoot: root,
      wait: async () => {},
      timeoutMs: 60_000,
      log: vi.fn(),
      sleep,
      ...(lockBusyRetryMs === undefined ? {} : { lockBusyRetryMs }),
    });
  return { run, applies, sleep };
}

it("does not restart a failed operation even on a GitHub refusal", async () => {
  const t = await harness({
    outcomes: [{ status: "failed", error: refused }, { status: "succeeded" }],
    lockBusyRetryMs: 60_000,
  });
  await expect(t.run()).rejects.toThrow(refused);
  expect(t.applies).toEqual(["updop_1"]);
  expect(t.sleep).not.toHaveBeenCalled();
});

it("repeats the first legacy apply request only when its lock retry is enabled", async () => {
  const enabled = await harness({
    outcomes: [{ status: "busy" }, { status: "succeeded" }],
    lockBusyRetryMs: 60_000,
  });
  await expect(enabled.run()).resolves.toBeDefined();
  expect(enabled.sleep).toHaveBeenCalledExactlyOnceWith(1000);

  const disabled = await harness({
    outcomes: [{ status: "busy" }, { status: "succeeded" }],
  });
  await expect(disabled.run()).rejects.toThrow("HTTP 409");
  expect(disabled.applies).toEqual([]);
});

it("keeps the controller's error code and HTTP status on a refused request", async () => {
  const root = await mkdtemp(join(tmpdir(), "ci-rate-limit-"));
  roots.push(root);
  const socketPath = relative(process.cwd(), join(root, "controller.sock"));
  const tokenPath = join(root, "token");
  await writeFile(tokenPath, "secret".repeat(8));
  const controller = createServer((_req, res) => {
    res.writeHead(409).end(
      JSON.stringify({
        error: { code: "MUTATION_LOCK_BUSY", message: "busy" },
      }),
    );
  });
  await once(controller.listen(socketPath), "listening");
  try {
    const call = await installedController({ socketPath, tokenPath });
    await expect(
      call("/v1/apply", { version: historical.version }, 202),
    ).rejects.toMatchObject({
      message: "Controller /v1/apply returned HTTP 409: busy",
      status: 409,
      code: "MUTATION_LOCK_BUSY",
    });
  } finally {
    await new Promise<void>((resolve, reject) =>
      controller.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
