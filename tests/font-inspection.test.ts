import { EventEmitter, once } from "node:events";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Writable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { sha256Hex } from "@latex-renderer/shared";
import * as docker from "../apps/renderer-worker/src/docker.js";
import {
  inspectFontIsolated,
  inspectFontSupplyIsolated,
  recoverFontContainer,
} from "../apps/renderer-worker/src/font-inspection.js";
import {
  maxInspectionResponseBytes,
  verifyFontInspection,
} from "../apps/renderer-worker/src/font-inspection-result.js";
import { defined } from "./helpers/assert-defined.js";
import { declaration, identity } from "./helpers/web-font.js";
import { prepareFontSupply } from "../apps/renderer-worker/src/font-supply-inspection.js";
import type { FontCatalogueEntry } from "@latex-renderer/contracts/font-supply";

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
  for (const filename of [
    "../A.ttf",
    "A.otc",
    "A.woff",
    "A.woff2",
    "A.zip",
    "--A.ttf",
  ])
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

it("recovers a stopped create only by exact name, receipt label and full ID", async () => {
  const f = fixture();
  const attempt = "12345678-1234-4234-8234-123456789abc";
  await expect(recoverFontContainer(config, "foreign")).rejects.toMatchObject({
    code: "FONT_UNAVAILABLE",
  });
  expect(f.command).not.toHaveBeenCalled();
  await recoverFontContainer(config, attempt);
  expect(f.command).toHaveBeenLastCalledWith(
    [
      "ps",
      "-aq",
      "--no-trunc",
      "--filter",
      "name=^/latex-render-font-inspection-g0$",
      "--filter",
      "label=latex-renderer.font-inspection=" + attempt,
    ],
    2000,
  );
  expect(f.cleanup).toHaveBeenCalledWith(id, true);
  f.command.mockResolvedValueOnce(info).mockResolvedValueOnce("");
  await recoverFontContainer(config, attempt);
  f.command.mockResolvedValueOnce(info).mockResolvedValueOnce(id + "\n" + id);
  await expect(recoverFontContainer(config, attempt)).rejects.toMatchObject({
    code: "FONT_UNAVAILABLE",
  });
  expect(f.cleanup).toHaveBeenCalledOnce();
  expect(start).not.toHaveBeenCalled();
});

it("persists ownership before create and leaves it recoverable on failed removal", async () => {
  const f = fixture();
  const clear = vi.fn(() => Promise.resolve());
  const record = vi
    .fn<(attempt: string) => Promise<void>>()
    .mockResolvedValue(undefined);
  f.stdin.once("finish", () => {
    f.stdout.emit("data", wire());
    f.close(0);
  });
  f.cleanup.mockRejectedValueOnce(new Error("daemon unavailable"));
  await expect(
    inspectFontIsolated(config, "Pair.ttc", bytes, f.controller.signal, {
      record,
      clear,
    }),
  ).rejects.toMatchObject({ code: "FONT_UNAVAILABLE" });
  expect(defined(record.mock.invocationCallOrder[0])).toBeLessThan(
    defined(f.command.mock.invocationCallOrder[1]),
  );
  expect(defined(f.command.mock.calls[1])[0]).toContain(
    "latex-renderer.font-inspection=" + defined(record.mock.calls[0])[0],
  );
  expect(clear).not.toHaveBeenCalled();
});

// Synthetic reader output exercises framing without decoding on the host.
function webReply() {
  const compressed = Buffer.from("opaque input");
  const output = Buffer.from("opaque output");
  const { original, license, filename, version } = declaration(
    "Demo.woff",
    compressed,
  );
  license.basis = "review";
  const face = defined(faces[0]);
  const { index, family, style, postScriptName, weight } = face;
  const entry: FontCatalogueEntry = {
    original,
    license,
    filename,
    version,
    faces: [{ index, family, style, postScriptName, weight }],
    source: {
      source: "fontsource",
      itemId: "demo",
      version: "1.0.0",
      artifact: original,
    },
    engines: ["lualatex", "xelatex"],
  };
  const review = { entry, output: identity(output), member: null };
  const glyph = "7:" + "e".repeat(64);
  const prefix = [
    "1",
    "woff",
    compressed.length,
    original.sha256,
    process.versions.node,
    process.versions.zlib,
    "ttf",
    glyph,
  ].join(" ");
  const reply = (receipt = prefix, changes: object = {}, payload = output) =>
    Buffer.concat([
      Buffer.from(receipt + "\n"),
      wire({
        format: "ttf",
        ...identity(output),
        faceCount: 1,
        faces: [face],
        ...changes,
      }),
      Buffer.from("\n"),
      payload,
    ]);
  return { review, compressed, output, reply, prefix, glyph, face };
}

it("keeps the exact reviewed pin, rights, original, output and decoder options through cleanup", async () => {
  const f = fixture();
  const { review, compressed, output, reply } = webReply();
  const expected = structuredClone(review);
  const input = Buffer.from(compressed);
  f.stdin.once("finish", () => {
    const frame = reply();
    f.stdout.emit("data", frame.subarray(0, -2));
    f.stdout.emit("data", frame.subarray(-2));
    f.close(0);
  });
  const attempt = inspectFontSupplyIsolated(
    config,
    review,
    input,
    f.controller.signal,
  );
  review.entry.source.version = "other";
  input.fill(0);
  const result = await attempt;
  expect(result.provenance).toEqual(expected);
  expect(result.originalBytes).toEqual(compressed);
  expect(result.bytes).toEqual(output);
  const options = defined(result.optionsBytes);
  expect(JSON.parse(options.toString())).toMatchObject({
    node: process.versions.node,
    codec: "zlib",
    codecVersion: process.versions.zlib,
    transforms: "none",
    rejectGarbageAfterEnd: true,
  });
  expect(result.inspection).toMatchObject({
    filename: "Demo.ttf",
    original: identity(compressed),
    output: identity(output),
    unpack: {
      format: "woff",
      tool: { name: "sfnt-unpack", version: "1" },
      options: identity(options),
    },
  });
  expect(result.glyphs).toEqual([
    { index: 0, count: 7, cmapSha256: "e".repeat(64) },
  ]);
  expect(f.cleanup).toHaveBeenCalledWith(id, true);
  expect(defined(f.command.mock.calls[1])[0].slice(-2)).toEqual([
    "woff",
    String(compressed.length),
  ]);
});

it("rejects missing unpack permission, archive claims and changed originals before starting the reader", async () => {
  const f = fixture();
  const { review, compressed } = webReply();
  const run = (value: Parameters<typeof inspectFontSupplyIsolated>[1]) =>
    inspectFontSupplyIsolated(config, value, compressed, f.controller.signal);
  for (const format of ["woff", "woff2"]) {
    for (const right of ["unknown", "deny"] as const) {
      const claim = declaration("Demo." + format, compressed);
      claim.license.rights.unpack = right;
      claim.license.rights.convert = "allow";
      await expect(run(claim)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  }
  await expect(run({ ...review, member: "font.woff" })).rejects.toMatchObject({
    code: "INVALID_FONT",
  });
  await expect(
    run({ ...review, output: review.entry.original }),
  ).rejects.toMatchObject({ code: "INVALID_FONT" });
  await expect(
    run(declaration("../Demo.otc", compressed)),
  ).rejects.toMatchObject({ code: "INVALID_FONT" });
  await expect(
    run({ ...review, entry: { ...review.entry, license: null } }),
  ).rejects.toMatchObject({ code: "INVALID_FONT" });
  const other = structuredClone(review);
  other.entry.source.artifact.sha256 = "0".repeat(64);
  await expect(run(other)).rejects.toMatchObject({ code: "INVALID_FONT" });
  compressed.fill(0);
  await expect(run(review)).rejects.toMatchObject({ code: "INVALID_FONT" });
  expect(f.command).not.toHaveBeenCalled();
});

it("rejects unbound receipts, substituted outputs, missing glyph evidence and catalogue drift", () => {
  const { review, compressed, reply, prefix, glyph, face, output } = webReply();
  const plan = prepareFontSupply(review, compressed);
  const other = Buffer.alloc(output.length);
  for (const frame of [
    reply(prefix.replace("1 woff", "2 woff")),
    reply(prefix.replace(review.entry.original.sha256, "0".repeat(64))),
    reply(prefix.replace("ttf", "ttc")),
    reply(prefix.replace("ttf", "")),
    reply(prefix.replace(glyph, "")),
    reply(prefix + " " + glyph),
    reply(prefix.replace("7:", "65536:")),
    reply(prefix, { faces: [{ ...face, fsType: 2 }] }),
    reply(prefix, { faces: [{ ...face, family: "Other" }] }),
    reply(prefix, { faces: [{ ...face, colorTables: ["COLR"] }] }),
    reply(prefix, identity(other), other),
    reply().subarray(0, -1),
    Buffer.concat([reply(), Buffer.from([0])]),
    Buffer.concat([Buffer.alloc(4097), reply()]),
  ])
    expect(() => plan.verify(compressed, frame)).toThrow();
});

it("kills a timed out web font reader with a partial binary result", async () => {
  const f = fixture();
  const { review, compressed, reply } = webReply();
  const timer = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(timer.signal);
  f.stdin.once("finish", () => {
    f.stdout.emit("data", reply().subarray(0, -1));
    timer.abort();
  });
  await expect(
    inspectFontSupplyIsolated(config, review, compressed, f.controller.signal),
  ).rejects.toMatchObject({ code: "FONT_UNAVAILABLE" });
  expect(f.kill).toHaveBeenCalledWith("SIGKILL");
  expect(f.cleanup).toHaveBeenCalledWith(id, true);
});

it("accepts OTC only as unchanged TTC bytes with one glyph record per face", () => {
  const claim = declaration("Pair.OTC", bytes);
  claim.license.rights.unpack = "deny";
  const plan = prepareFontSupply(claim, bytes);
  const glyph = "7:" + "e".repeat(64);
  const frame = (records: string[], body = wire()) =>
    Buffer.concat([
      Buffer.from(
        [
          "1",
          "otc",
          bytes.length,
          report.sha256,
          process.versions.node,
          "-",
          "ttc",
          ...records,
        ].join(" ") + "\n",
      ),
      body,
      Buffer.from("\n"),
    ]);
  const valid = frame([glyph, glyph]);
  expect(plan.verify(bytes, valid)).toEqual({
    provenance: claim,
    originalBytes: bytes,
    bytes,
    optionsBytes: null,
    ...verify(wire()),
    glyphs: [0, 1].map((index) => ({
      index,
      count: 7,
      cmapSha256: "e".repeat(64),
    })),
  });
  expect(() => plan.verify(bytes, frame([glyph]))).toThrow();
  expect(() => plan.verify(bytes, Buffer.concat([valid, bytes]))).toThrow();
  expect(() =>
    plan.verify(
      bytes,
      frame(
        [glyph, glyph],
        wire({ faces: [faces[0], { ...faces[1], fsType: 4 }] }),
      ),
    ),
  ).toThrow();
});

it("requires the mounted Brotli version and a distinct WOFF2 output", () => {
  const { compressed, reply, prefix } = webReply();
  const claim = declaration("Subset.WOFF2", compressed);
  const plan = prepareFontSupply(claim, compressed);
  const receipt = prefix
    .replace(" woff ", " woff2 ")
    .replace(
      " " + process.versions.zlib + " ",
      " " + defined(process.versions.brotli) + " ",
    );
  expect(
    plan.verify(compressed, reply(receipt)).inspection.unpack?.format,
  ).toBe("woff2");
  expect(() =>
    plan.verify(compressed, reply(receipt.replace(" woff2 ", " woff2 other "))),
  ).toThrow();
  expect(() =>
    plan.verify(compressed, reply(receipt, identity(compressed), compressed)),
  ).toThrow();
});

it("binds the transformed recipe to the signed snapshot, review and exact output", () => {
  const { review, compressed, output, reply, prefix, face, glyph } = webReply();
  review.entry.filename = "Demo.woff2";
  const plan = prepareFontSupply(review, compressed);
  const hash = "b".repeat(64);
  // Synthetic package versions, independent of the architecture under test.
  const decoder = "glyf+loca+hmtx 20261224T235959Z 1.2-3 4.5-6 " + hash;
  const receipt = prefix
    .replace("1 woff ", "2 woff2 ")
    .replace(
      " " + process.versions.zlib + " ",
      " " + defined(process.versions.brotli) + " ",
    )
    .replace("ttf ", "ttf " + decoder + " ");
  const result = plan.verify(compressed, reply(receipt));
  expect(result.provenance).toEqual(review);
  expect(result.inspection).toMatchObject({
    original: review.entry.original,
    output: review.output,
    unpack: {
      format: "woff2",
      tool: { name: "sfnt-unpack", version: "2" },
      options: identity(defined(result.optionsBytes)),
    },
  });
  expect(JSON.parse(defined(result.optionsBytes).toString())).toMatchObject({
    transforms: "glyf+loca+hmtx",
    decoder: {
      name: "woff2-reader",
      version: "1",
      sha256: hash,
      libwoff1: "1.2-3",
      libbrotli1: "4.5-6",
      snapshot: "20261224T235959Z",
    },
    maxSfntBytes: 32 * 1024 ** 2,
    rejectGarbageAfterEnd: true,
  });
  const other = Buffer.alloc(output.length);
  for (const frame of [
    reply(receipt.replace(decoder + " ", "")),
    reply(receipt.replace("2 woff2", "1 woff2")),
    reply(receipt.replace("20261224", "20261223")),
    reply(receipt.replace("glyf+loca+hmtx", "glyf")),
    reply(receipt.replace("1.2-3", "../tool")),
    reply(receipt.replace(hash, hash.slice(1))),
    reply(receipt.replace("ttf", "otf"), { format: "otf" }),
    reply(receipt.replace(glyph, "")),
    reply(receipt, identity(other), other),
    reply(receipt, { faces: [{ ...face, family: "Other" }] }),
    reply(receipt, { faces: [{ ...face, variable: true }] }),
    reply(receipt, { faces: [{ ...face, fsType: 2 }] }),
  ])
    expect(() => plan.verify(compressed, frame)).toThrow();
});
