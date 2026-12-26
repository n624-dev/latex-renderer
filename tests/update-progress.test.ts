import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as state from "../deploy/scripts/update-manager-state.mjs";

const driver = readFileSync(
  "deploy/scripts/deploy-production-release.sh",
  "utf8",
);
const id = "updop_1700000000000_fixture";
let root: string;
let file: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "update-progress-"));
  file = join(root, "steps");
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});
const files = { appendFileSync, rmSync, writeFileSync };

// Run the driver's own recording function, with only the host path replaced.
function driverSteps(command: string, lock = "application-update") {
  const start = driver.indexOf("progress_step() {");
  const record = driver
    .slice(start, driver.indexOf("\n}\n", start) + 3)
    .replace("/run/latex-renderer-update-progress", '"$1"');
  // "$1" inside the function is the step, so bind the path first.
  const source = record.replace(
    'progress_record="$1"',
    "progress_record=$fixture_record",
  );
  return spawnSync(
    "/bin/sh",
    [
      "-eu",
      "-c",
      `fixture_record=$1 parent_mutation_lock=$2\n${source}\n${command}\necho continued`,
      "driver",
      file,
      lock,
    ],
    {
      encoding: "utf8",
    },
  );
}

it("combines controller, helper and driver steps in the order of the deployment", () => {
  const start = (marker: string) =>
    driver.indexOf(`progress_step ${marker}\ndeployment_checkpoint `);
  const order = ["preflight", "switch", "health", "finalize"].map(start);
  expect(order.every((position) => position > 0)).toBe(true);
  expect(order).toEqual([...order].sort((a, b) => a - b));

  const record = state.createHelperProgress(id, file, files);
  record("build");
  record("backup");
  expect(
    driverSteps("progress_step preflight; progress_step switch").stdout,
  ).toBe("continued\n");
  const progress = state.createProgress([
    "verify",
    "build",
    "backup",
    "preflight",
    "switch",
    "health",
  ]);
  state.startStep(progress, "verify", { at: "2026-12-01T00:00:00.000Z" });
  expect(
    state.mergeHelperProgress(progress, id, readFileSync(file, "utf8")),
  ).toBe(true);
  expect(progress.steps.map((step) => step.status)).toEqual([
    "succeeded",
    "succeeded",
    "succeeded",
    "succeeded",
    "running",
    "planned",
  ]);
  // Reading the same record again changes nothing.
  const once = structuredClone(progress);
  state.mergeHelperProgress(progress, id, readFileSync(file, "utf8"));
  expect(progress.steps).toEqual(once.steps);
  expect(
    state.mergeHelperProgress(
      progress,
      "updop_other",
      readFileSync(file, "utf8"),
    ),
  ).toBe(false);
});

it("keeps the deployment going without a usable step file", () => {
  // An earlier Updater runs this driver without creating the file.
  expect(driverSteps("progress_step switch")).toMatchObject({
    status: 0,
    stdout: "continued\n",
    stderr: "",
  });
  expect(() => readFileSync(file)).toThrow();
  writeFileSync(file, `${id}\n`);
  expect(driverSteps("progress_step switch", "").status).toBe(0);
  expect(readFileSync(file, "utf8")).toBe(`${id}\n`);
  expect(
    driverSteps("printf() { return 1; }; progress_step switch"),
  ).toMatchObject({ status: 0, stdout: "continued\n" });

  // An earlier controller names no operation; its request removes old steps.
  state.createHelperProgress(undefined, file, files)("build");
  expect(() => readFileSync(file)).toThrow();
  const fail = () => {
    throw new Error("read-only");
  };
  expect(() =>
    state.createHelperProgress(id, file, {
      appendFileSync: fail,
      rmSync: fail,
      writeFileSync: fail,
    })("build"),
  ).not.toThrow();
});

it("shows a step of a newer release and leaves out steps without a record", () => {
  const progress = state.createProgress([
    "verify",
    "build",
    "switch",
    "health",
  ]);
  state.startStep(progress, "verify");
  const at = new Date(Date.now() + 1000).toISOString();
  state.mergeHelperProgress(
    progress,
    id,
    `${id}\nswitch ${at}\nmigrate-data ${at}\nbad step\n../x ${at}\n`,
  );
  expect(progress.steps.map((step) => `${step.id}:${step.status}`)).toEqual([
    "verify:succeeded",
    "switch:succeeded",
    "migrate-data:running",
    "health:planned",
  ]);
  state.dropUnreported(progress);
  state.settleProgress(progress, "succeeded");
  expect(progress.steps.map((step) => step.status)).toEqual([
    "succeeded",
    "succeeded",
    "succeeded",
  ]);
});

it("restarts later steps when another candidate is prepared", () => {
  const progress = state.createProgress(["check", "pull", "build", "verify"]);
  for (const step of ["check", "pull", "build", "pull"])
    state.startStep(progress, step);
  expect(progress.steps.map((step) => step.status)).toEqual([
    "succeeded",
    "running",
    "planned",
    "planned",
  ]);
  state.startStep(progress, "verify");
  expect(progress.steps.map((step) => step.status)).toEqual([
    "succeeded",
    "succeeded",
    "skipped",
    "running",
  ]);
  state.settleProgress(progress, "interrupted");
  expect(progress.steps.at(-1)?.status).toBe("interrupted");
});

it("writes the display file in order and never reports a write failure", async () => {
  const written: string[] = [];
  let fail = false;
  const store = state.createProgressFile("fixture", {
    readFile: () => Promise.resolve(written.at(-1) ?? ""),
    writeFile: (_path, contents) => {
      if (fail) return Promise.reject(new Error("full"));
      written.push(contents);
      return Promise.resolve();
    },
  });
  const progress = state.createProgress(["check", "pull"]);
  state.startStep(progress, "check");
  void store.save("a", progress);
  state.startStep(progress, "pull");
  await store.save("a", progress);
  expect(written).toHaveLength(2);
  expect((await store.load("a"))?.steps[1]?.status).toBe("running");
  expect(await store.load("b")).toBeUndefined();
  fail = true;
  await expect(store.save("a", progress)).resolves.toBeUndefined();
});

it("reports Updater steps only from the confirmed state", async () => {
  const controller = readFileSync("deploy/scripts/update-manager.mjs", "utf8");
  const source = controller.slice(
    controller.indexOf("const updaterSteps ="),
    controller.indexOf("async function callPrivilegedHelper("),
  );
  type View = (
    operation: object,
    outcome?: object,
    updater?: object,
  ) => Promise<state.OperationProgress>;
  const view = runInNewContext(`${source}; progressView`, {
    ...state,
    updateSteps: [],
    readFile: () => Promise.reject(new Error("missing")),
  }) as View;
  const slotId = "a".repeat(64);
  const finishedAt = "2026-12-01T00:10:00.000Z";
  const operation = {
    id,
    type: "apply",
    status: "succeeded",
    finishedAt,
    expectedUpdater: { slotId },
    progress: { steps: [{ id: "finalize", status: "succeeded" }] },
  };
  const states = async (...args: Parameters<View>) =>
    (await view(...args)).steps
      .filter((step) => step.id !== "finalize")
      .map((step) => step.status);
  const activating = { updater: "activating" };
  expect(
    await states(operation, activating, {
      candidateSlotId: slotId,
      pending: false,
    }),
  ).toEqual(["running", "planned", "planned"]);
  expect(
    await states(operation, activating, {
      candidateSlotId: null,
      pending: true,
    }),
  ).toEqual(["succeeded", "running", "planned"]);
  expect(
    await states(operation, activating, {
      candidateSlotId: null,
      pending: false,
    }),
  ).toEqual(["succeeded", "succeeded", "running"]);
  expect(await states(operation, { updater: "succeeded" })).toEqual([
    "succeeded",
    "succeeded",
    "succeeded",
  ]);
  expect(await states(operation, { updater: "needs-attention" })).toEqual([
    "unconfirmed",
    "unconfirmed",
    "unconfirmed",
  ]);
  expect(await states(operation, { updater: "historical" })).toEqual([]);
  expect(
    await states({ ...operation, type: "rollback" }, { updater: "succeeded" }),
  ).toEqual([]);
  // The application steps finished, but the result was not saved.
  expect(await states({ ...operation, status: "unconfirmed" })).toEqual([
    "unconfirmed",
    "unconfirmed",
    "unconfirmed",
  ]);
  expect(
    await view({ ...operation, progress: undefined }, activating),
  ).toBeUndefined();
});

it("counts the received bytes against the published size", async () => {
  const controller = readFileSync("deploy/scripts/update-manager.mjs", "utf8");
  const part = (from: string, to: string) =>
    controller.slice(controller.indexOf(from), controller.indexOf(to));
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start: (value) => {
      stream = value;
    },
  });
  const download = runInNewContext(
    `${part("function beginStep(", "function recordVersions(")}\n${part("async function downloadBundle(", "async function validateArchive(")}; downloadBundle`,
    {
      ...state,
      progressFile: { save: () => {} },
      maxBundleBytes: 100,
      open,
      pipeline,
      Readable,
      Transform,
      createHash,
      AbortSignal,
      fetch: () => Promise.resolve(new Response(body)),
    },
  ) as (operation: object, release: object, path: string) => Promise<void>;
  const progress = state.createProgress(["check", "download", "verify"]);
  state.startStep(progress, "check");
  const finished = download(
    { id, progress },
    { url: "https://renderer.invalid/", size: 10 },
    join(root, "bundle"),
  );
  const rejected = expect(finished).rejects.toThrow("expected 10, received 6");
  expect(progress.steps[1]).toMatchObject({
    status: "running",
    receivedBytes: 0,
    totalBytes: 10,
  });
  stream?.enqueue(new Uint8Array(6));
  await vi.waitFor(() =>
    expect(progress.steps[1]).toMatchObject({
      receivedBytes: 6,
      totalBytes: 10,
    }),
  );
  expect(progress.steps[1]?.status).toBe("running");
  stream?.close();
  await rejected;
  expect(progress.steps.map((step) => step.status)).toEqual([
    "succeeded",
    "succeeded",
    "running",
  ]);
});
