import { EventEmitter, once } from "node:events";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Writable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { sha256Hex } from "@latex-renderer/shared";
import * as docker from "../apps/renderer-worker/src/docker.js";
import { inspectFontIsolated } from "../apps/renderer-worker/src/font-inspection.js";
import {
  maxInspectionResponseBytes,
  verifyFontInspection,
} from "../apps/renderer-worker/src/font-inspection-result.js";
import { defined } from "./helpers/assert-defined.js";

const start = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn: start,
}));

const id = "b".repeat(64);
const config = {
  image: "sha256:" + "a".repeat(64),
  containerUid: 10000,
  containerGid: 10000,
  jobTimeoutMs: 420000,
  seccompProfile: resolve("deploy/security/seccomp.json"),
  apparmorProfile: undefined,
};
const info = '["name=seccomp,profile=builtin","name=rootless"]\ntrue true\n';
const bytes = readFileSync("tests/fixtures/managed-fonts/Pair.ttc");
const faces = ["ProofTTCFirst", "ProofTTCSecond"].map((family, index) => ({
  index,
  family,
  style: "Regular",
  version: "Version 1.0",
  postScriptName: family + "-Regular",
  weight: 400,
  width: 5,
  slant: "upright",
  variable: false,
  colorTables: [],
  math: false,
  verticalMetrics: false,
  fsType: 0,
  outlines: "truetype",
}));
const report = {
  format: "ttc",
  size: bytes.length,
  sha256: sha256Hex(bytes),
  faceCount: 2,
  faces,
};
const wire = (changes: object = {}) =>
  Buffer.from(JSON.stringify({ ...report, ...changes }));
const verify = (body: Buffer) => verifyFontInspection("Pair.ttc", bytes, body);

it("binds every face to the same unchanged input and computes eligibility across the collection", () => {
  const first = defined(faces[0]),
    second = defined(faces[1]);
  const variable = {
    ...second,
    legacyFamily: "別名",
    variable: true,
    axes: [{ tag: "wght", min: 100, default: 400, max: 900 }],
    verticalMetrics: true,
    math: true,
  };
  const blob = { size: report.size, sha256: report.sha256 };
  expect(verify(wire({ faces: [first, variable] }))).toStrictEqual({
    inspection: {
      filename: "Pair.ttc",
      original: blob,
      output: blob,
      unpack: null,
      faces: [first, variable],
    },
    engines: ["lualatex"],
  });
  expect(
    verify(
      wire({ faces: [first, { ...variable, colorTables: ["COLR", "SVG "] }] }),
    ).engines,
  ).toEqual([]);
});

it("rejects forged, incomplete, ambiguous or excessively large replies", () => {
  const first = defined(faces[0]),
    second = defined(faces[1]);
  for (const changes of [
    { format: "otf" },
    { sha256: "0".repeat(64) },
    { size: bytes.length - 1 },
    { faceCount: 1 },
    { faces: [] },
    { faces: [first] },
    {
      faceCount: 33,
      faces: Array.from({ length: 33 }, (_, index) => ({ ...first, index })),
    },
    { output: report },
    { unpack: null },
    { path: "/work/name" },
    ...[
      { index: 0 },
      { fsType: 2 },
      { fsType: undefined },
      { family: "bad\nname" },
      { colorTables: undefined },
      { variable: true },
      { axes: Array.from({ length: 65 }, () => null) },
      { unknown: true },
      { width: 0 },
      { slant: null },
    ].map((change) => ({ faces: [first, { ...second, ...change }] })),
  ])
    expect(() => verify(wire(changes))).toThrow(/inspection response/);
  for (const body of [
    Buffer.alloc(0),
    wire().subarray(1),
    Buffer.concat([wire(), wire()]),
    Buffer.concat([Buffer.from([239, 187, 191]), wire()]),
    Buffer.concat([Buffer.from([255]), wire()]),
    Buffer.from(
      wire().toString().replace('{"format"', '{"format":"ttf","format"'),
    ),
    Buffer.from(
      wire().toString().replace('"fsType":0', '"fsType":2,"fsType":0'),
    ),
    Buffer.alloc(maxInspectionResponseBytes + 1),
  ])
    expect(() => verify(body)).toThrow(/inspection response/);
  expect(() =>
    verifyFontInspection(
      "A.otf",
      bytes,
      wire({ format: "otf", faceCount: 1, faces: [first] }),
    ),
  ).toThrow();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  start.mockReset();
});

function fixture() {
  vi.stubEnv(
    "DOCKER_HOST",
    "unix:///run/user/" + String(process.getuid?.()) + "/docker.sock",
  );
  vi.stubEnv("DOCKER_CONTEXT", undefined);
  const command = vi
    .spyOn(docker, "runDocker")
    .mockResolvedValueOnce(info)
    .mockResolvedValue(id);
  const cleanup = vi
    .spyOn(docker, "dockerStopVerified")
    .mockResolvedValue(undefined);
  const controller = new AbortController();
  const received: Buffer[] = [];
  const stdin = new Writable({
    write(chunk: Buffer, _encoding, done) {
      received.push(chunk);
      done();
    },
  });
  const stdout = new EventEmitter(),
    stderr = new EventEmitter();
  const child = new EventEmitter();
  const close = (code: number | null, signal: string | null = null) =>
    child.emit("close", code, signal);
  const kill = vi.fn(() => close(null, "SIGKILL"));
  start.mockReturnValue(Object.assign(child, { stdin, stdout, stderr, kill }));
  const run = (input = bytes, overrides: Partial<typeof config> = {}) =>
    inspectFontIsolated(
      { ...config, ...overrides },
      "Pair.ttc",
      input,
      controller.signal,
    );
  return {
    controller,
    run,
    command,
    cleanup,
    kill,
    stdout,
    stderr,
    stdin,
    received,
    close,
  };
}

it("starts only the pinned, restricted reader and returns a private snapshot after verified cleanup", async () => {
  const f = fixture();
  const input = Buffer.from(bytes);
  f.stdin.once("finish", () => {
    f.stdout.emit("data", wire());
    f.close(0);
  });
  const result = f.run(input);
  input.fill(0);
  await expect(result).resolves.toStrictEqual({ bytes, ...verify(wire()) });
  expect(Buffer.concat(f.received)).toEqual(bytes);
  const args = defined(f.command.mock.calls[1])[0];
  expect(args.slice(0, 6)).toEqual([
    "create",
    "--rm",
    "--interactive",
    "--init",
    "--pull",
    "never",
  ]);
  const value = (flag: string) => args[args.indexOf(flag) + 1];
  expect(value("--network")).toBe("none");
  expect(value("--user")).toBe("10000:10000");
  expect(value("--cap-drop")).toBe("ALL");
  expect(value("--cpus")).toBe("1");
  expect(value("--pids-limit")).toBe("32");
  expect(value("--memory")).toBe(String(512 * 1024 ** 2));
  expect(value("--memory-swap")).toBe(value("--memory"));
  expect(args).toEqual(
    expect.arrayContaining([
      "--read-only",
      "no-new-privileges",
      "seccomp=" + config.seccompProfile,
      "fsize=0:0",
      "nofile=256:256",
    ]),
  );
  expect(args.filter((arg) => arg.startsWith("type=bind"))).toEqual([
    "type=bind,src=" + process.execPath + ",dst=/work/node,readonly",
    "type=bind,src=" +
      resolve("packages/renderer-core/dist/font-inspector.js") +
      ",dst=/work/font-inspector.mjs,readonly",
    "type=bind,src=" +
      resolve("packages/renderer-core/dist/font-structure.js") +
      ",dst=/work/font-structure.js,readonly",
  ]);
  expect(args.slice(args.indexOf("--entrypoint"))).toEqual([
    "--entrypoint",
    "/usr/bin/timeout",
    config.image,
    "--signal=KILL",
    "60",
    "/work/node",
    "/work/font-inspector.mjs",
    "ttc",
    String(bytes.length),
  ]);
  expect(args.join(" ")).not.toMatch(
    /Pair|--privileged|docker\.sock|\/bin\/sh/,
  );
  expect(start).toHaveBeenCalledWith(
    "docker",
    ["start", "--attach", "--interactive", id],
    expect.objectContaining({ stdio: ["pipe", "pipe", "pipe"] }),
  );
  expect(f.cleanup).toHaveBeenCalledWith(id, true);
});

it("refuses unsupported inputs, paths, privilege and mutable images before invoking Docker", async () => {
  const f = fixture();
  for (const filename of ["../A.ttf", "A.otc", "A.woff", "A.zip", "--A.ttf"])
    await expect(
      inspectFontIsolated(config, filename, bytes, f.controller.signal),
    ).rejects.toMatchObject({ code: "INVALID_FONT" });
  for (const input of [Buffer.alloc(0), Buffer.alloc(32 * 1024 ** 2 + 1)])
    await expect(f.run(input)).rejects.toMatchObject({ code: "INVALID_FONT" });
  for (const diff of [
    { containerUid: 0 },
    { containerGid: 0 },
    { image: "runtime:latest" },
    { seccompProfile: "unconfined" },
    { seccompProfile: "/other/seccomp.json" },
  ])
    await expect(f.run(bytes, diff)).rejects.toMatchObject({
      code: "FONT_UNAVAILABLE",
    });
  vi.stubEnv("DOCKER_HOST", "tcp://example.invalid");
  await expect(f.run()).rejects.toMatchObject({ code: "FONT_UNAVAILABLE" });
  f.controller.abort();
  await expect(f.run()).rejects.toMatchObject({ name: "AbortError" });
  expect(f.command).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

it.each([
  '["name=seccomp"]\ntrue true',
  '["name=rootless"]\ntrue true',
  info.replace("true true", "true false"),
  "",
])(
  "fails closed on unsupported daemon %j even with a development override",
  async (reply) => {
    vi.stubEnv("ALLOW_ROOTFUL_DOCKER", "true");
    const f = fixture();
    f.command.mockReset().mockResolvedValue(reply);
    await expect(f.run()).rejects.toMatchObject({ code: "FONT_UNAVAILABLE" });
    expect(f.command).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
  },
);

it.each([
  "timeout",
  "abort",
  "stdout",
  "stderr",
  "signal",
  "exit",
  "parser",
  "malformed",
  "cleanup",
])("rejects %s and holds the slot through cleanup", async (fault) => {
  const f = fixture();
  const timer = new AbortController();
  const clock = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timer.signal);
  const cleanup = new EventEmitter();
  const pending = once(cleanup, "pending");
  f.cleanup.mockImplementation(async () => {
    cleanup.emit("pending");
    await once(cleanup, "release");
    if (fault === "cleanup") throw new Error("private details");
  });
  f.stdin.once("finish", () => {
    f.stdout.emit("data", fault === "malformed" ? Buffer.from("{}") : wire());
    if (fault === "timeout") timer.abort();
    else if (fault === "abort") f.controller.abort();
    else if (fault === "stdout")
      f.stdout.emit("data", Buffer.alloc(maxInspectionResponseBytes));
    else if (fault === "stderr") f.stderr.emit("data", Buffer.alloc(16385));
    else if (fault === "signal") f.close(null, "SIGKILL");
    else f.close(fault === "exit" ? 137 : fault === "parser" ? 65 : 0);
  });
  const outcome = f.run();
  await pending;
  await expect(
    inspectFontIsolated(
      config,
      "Pair.ttc",
      bytes,
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: "FONT_UPLOAD_BUSY" });
  cleanup.emit("release");
  await expect(outcome).rejects.toMatchObject(
    fault === "abort"
      ? { name: "AbortError" }
      : { code: fault === "parser" ? "INVALID_FONT" : "FONT_UNAVAILABLE" },
  );
  expect(clock).toHaveBeenCalledWith(60000);
  expect(f.cleanup).toHaveBeenCalledWith(id, true);
  if (["timeout", "abort", "stdout", "stderr"].includes(fault))
    expect(f.kill).toHaveBeenCalledWith("SIGKILL");
  expect(start).toHaveBeenCalledTimes(1);
});

it("recovers only the matching attempt after an uncertain create", async () => {
  const f = fixture();
  f.command.mockRejectedValueOnce(new Error("private details"));
  await expect(f.run()).rejects.toThrow("Font inspection unavailable");
  const args = defined(f.command.mock.calls[1])[0];
  const label = defined(args[args.indexOf("--label") + 1]);
  expect(f.command).toHaveBeenLastCalledWith(
    ["ps", "-aq", "--no-trunc", "--filter", "label=" + label],
    2000,
  );
  expect(f.cleanup).toHaveBeenCalledWith(id, true);
  expect(start).not.toHaveBeenCalled();
});

it("never stops the current occupant on a name conflict", async () => {
  const f = fixture();
  f.command
    .mockRejectedValueOnce(new Error("conflict"))
    .mockResolvedValueOnce("");
  await expect(f.run()).rejects.toMatchObject({ code: "FONT_UNAVAILABLE" });
  expect(f.cleanup).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

it("removes an unstarted container on cancellation during create", async () => {
  const f = fixture();
  f.command.mockImplementationOnce(() => {
    f.controller.abort();
    return Promise.resolve(id);
  });
  await expect(f.run()).rejects.toMatchObject({ name: "AbortError" });
  expect(f.cleanup).toHaveBeenCalledWith(id, true);
  expect(start).not.toHaveBeenCalled();
});
