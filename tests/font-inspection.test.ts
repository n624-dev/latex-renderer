import { EventEmitter, once } from "node:events";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Writable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { planFetchedFont } from "@latex-renderer/database/font-handoff";
import { sha256Hex } from "@latex-renderer/shared";
import * as docker from "../apps/renderer-worker/src/docker.js";
import {
  inspectServerIcon,
  inspectFetchedFontIsolated,
  inspectFontArchiveIsolated,
  inspectFontIsolated,
  inspectFontSupplyIsolated,
  loadFontIsolated,
  loadFontsIsolated,
  recoverFontContainer,
} from "../apps/renderer-worker/src/font-inspection.js";
import {
  maxInspectionResponseBytes,
  verifyFontInspection,
} from "../apps/renderer-worker/src/font-inspection-result.js";
import { defined } from "./helpers/assert-defined.js";
import {
  loadPlan,
  xeFamily,
  xeObservation,
} from "../packages/renderer-core/src/font-load-probe.js";
import { inspectStructure } from "../packages/renderer-core/src/font-structure.js";
import { reviewAxis } from "./helpers/font-archive.js";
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
const repeatedName = faces.map((face) => ({
  ...face,
  postScriptName: defined(faces[0]).postScriptName,
}));

it("keeps duplicate PostScript names in ordinary inspection metadata", () => {
  expect(verify(wire({ faces: repeatedName })).inspection.faces).toEqual(
    repeatedName,
  );
});

it("binds every face to the same unchanged input and computes eligibility across the collection", () => {
  const first = defined(faces[0]),
    second = defined(faces[1]);
  const variable = {
    ...second,
    fsType: 0xffff,
    version: "",
    licenseName: "Example License",
    licenseText: "Example License\nConditions",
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
      { fsType: 65536 },
      { fsType: 1.25 },
      { fsType: -1 },
      { fsType: undefined },
      { version: "a".repeat(513) },
      { licenseName: "https://example.invalid/" },
      { licenseName: "x".repeat(129) },
      { licenseText: "file:///unsafe" },
      { licenseText: "条件".repeat(2049) },
      { licenseText: "untrusted\u202e" },
      { licenseText: "bad\0" },
      { licenseText: "\ud800" },
      { licenseUrl: "https://example.invalid/" },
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

it.each(["zip", "reviewed-zip", "debian-main"])(
  "mounts only the seven read-only inputs for %s and sends the archive on stdin",
  async (mode) => {
    const f = fixture();
    const input = Buffer.from("opaque archive");
    const member = "fonts/Axis.ttf";
    const supply =
      mode === "zip"
        ? declaration("Fonts.zip", input)
        : reviewAxis(
            input,
            member,
            bytes,
            bytes,
            mode === "debian-main" ? mode : "github-releases",
          );
    f.stdin.once("finish", () => f.close(65));
    await expect(
      inspectFontArchiveIsolated(config, supply, input, f.controller.signal),
    ).rejects.toMatchObject({ code: "INVALID_FONT" });
    const args = defined(f.command.mock.calls[1])[0];
    const core = (name: string) =>
      resolve("packages/renderer-core/dist/" + name + ".js");
    const files: [string, string][] = [
      [process.execPath, "node"],
      [core("font-inspector"), "font-inspector.mjs"],
      ...["font-structure", "font-archive", "font-zip", "font-debian"].map(
        (name): [string, string] => [core(name), name + ".js"],
      ),
      [resolve("packages/shared/dist/source-path.js"), "source-path.js"],
    ];
    expect(args.filter((arg) => arg === "--mount")).toHaveLength(7);
    expect(args.filter((arg) => arg.startsWith("type=bind"))).toEqual(
      files.map(
        ([source, name]) =>
          `type=bind,src=${source},dst=/work/${name},readonly`,
      ),
    );
    expect(args.slice(-5)).toEqual([
      "60",
      "/work/node",
      "/work/font-inspector.mjs",
      mode,
      String(input.length),
    ]);
    expect(args.join(" ")).not.toMatch(
      /Axis\.ttf|Fonts\.zip|--volume|--privileged|docker\.sock/,
    );
    const wire = Buffer.concat(f.received);
    expect(wire.subarray(0, 32).toString("hex")).toBe(sha256Hex(input));
    expect(wire.subarray(mode === "zip" ? 32 : 100)).toEqual(input);
    expect(f.cleanup).toHaveBeenCalledWith(id, true);
  },
);

it("binds the icon reader to a private sandbox and refuses short pixel output", async () => {
  const f = fixture();
  f.stdin.once("finish", () => {
    f.stdout.emit("data", Buffer.alloc(32));
    f.close(0);
  });
  const journal = {
    record: vi.fn().mockResolvedValue(undefined),
    clear: vi.fn().mockResolvedValue(undefined),
  };
  await expect(
    inspectServerIcon(config, Buffer.from("png"), f.controller.signal, journal),
  ).rejects.toMatchObject({ status: 503 });
  const args = defined(f.command.mock.calls[1])[0];
  expect(args).toContain(
    "type=bind,src=" +
      resolve("deploy/scripts/server-icon.mjs") +
      ",dst=/work/server-icon.mjs,readonly",
  );
  expect(args[args.indexOf("--network") + 1]).toBe("none");
  expect(args).toContain("--read-only");
  expect(args).toContain("seccomp=" + config.seccompProfile);
  expect(args.slice(-2)).toEqual(["server-icon", "3"]);
  expect(f.cleanup).toHaveBeenCalledBefore(journal.clear);
});
it.each(["zip", "deb"])(
  "isolates fetched %s without a declaration or caller member path",
  async (ext) => {
    const f = fixture();
    const input = Buffer.from("opaque");
    const file = { filename: "asset." + ext, original: identity(input) };
    const reply = Buffer.from("opaque reader response");
    f.stdin.once("finish", () => {
      f.stdout.emit("data", reply);
      f.close(0);
    });
    await expect(
      inspectFetchedFontIsolated(config, file, input, f.controller.signal),
    ).resolves.toEqual(reply);
    const args = defined(f.command.mock.calls[1])[0];
    expect(args.slice(-2)).toEqual(["fetched-" + ext, String(input.length)]);
    expect(args.filter((arg) => arg === "--mount")).toHaveLength(7);
    expect(args[args.indexOf("--network") + 1]).toBe("none");
    expect(Buffer.concat(f.received)).toEqual(
      Buffer.concat([Buffer.from(file.original.sha256, "hex"), input]),
    );
    expect(f.cleanup).toHaveBeenCalledWith(id, true);
  },
);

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
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    f.command.mockReset().mockResolvedValue(reply);
    await expect(f.run()).rejects.toMatchObject({ code: "FONT_UNAVAILABLE" });
    expect(warn.mock.calls).toEqual([["font-ci engine"]]);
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
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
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
  expect(warn.mock.calls).toEqual([
    [
      fault === "cleanup"
        ? "font-ci cleanup"
        : fault === "malformed"
          ? "font-ci verify"
          : "font-ci exchange",
    ],
  ]);
  expect(clock).toHaveBeenCalledWith(60000);
  expect(f.cleanup).toHaveBeenCalledWith(id, true);
  if (["timeout", "abort", "stdout", "stderr"].includes(fault))
    expect(f.kill).toHaveBeenCalledWith("SIGKILL");
  expect(start).toHaveBeenCalledTimes(1);
});

it("recovers only the matching attempt after an uncertain create", async () => {
  const f = fixture();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  f.command.mockRejectedValueOnce(new Error("private details"));
  await expect(f.run()).rejects.toThrow("Font inspection unavailable");
  expect(warn.mock.calls).toEqual([["font-ci create"]]);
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

it("keeps the WOFF output pin specific to the reviewed input", () => {
  const { review, compressed, output, reply } = webReply();
  const { filename, original } = review.entry;
  const file = { filename, original };
  const fetched = planFetchedFont(file);
  const reviewed = prepareFontSupply(review, compressed);
  const frame = reply();
  const legacy = reviewed.verify(compressed, frame);
  expect(legacy.provenance).toEqual(review);
  expect(fetched.verify(compressed, frame).files).toEqual([
    { ...legacy, provenance: file, member: null },
  ]);
  expect(reviewed.limit).toBeLessThan(fetched.limit);
  const changed = { ...review, output: identity(Buffer.alloc(output.length)) };
  const other = prepareFontSupply(changed, compressed);
  expect(() => other.verify(compressed, frame)).toThrow();
  const replaced = Buffer.alloc(compressed.length);
  expect(() => reviewed.verify(replaced, frame)).toThrow();
  expect(() => fetched.verify(replaced, frame)).toThrow();
});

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

it("rejects archive claims and changed originals before starting the reader", async () => {
  const f = fixture();
  const { review, compressed } = webReply();
  const run = (value: Parameters<typeof inspectFontSupplyIsolated>[1]) =>
    inspectFontSupplyIsolated(config, value, compressed, f.controller.signal);
  for (const format of ["woff", "woff2"]) {
    for (const right of ["unknown", "deny"] as const) {
      const claim = declaration("Demo." + format, compressed);
      claim.license.rights.unpack = right;
      claim.license.rights.convert = "allow";
      expect(() => prepareFontSupply(claim, compressed)).not.toThrow();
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
  expect(() =>
    prepareFontSupply(
      { ...review, entry: { ...review.entry, license: null } },
      compressed,
    ),
  ).not.toThrow();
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
  plan.checkInput(compressed);
  expect(() => plan.verify(Buffer.alloc(compressed.length), reply())).toThrow();
  expect(
    plan.verify(compressed, reply(prefix, { faces: [{ ...face, fsType: 2 }] }))
      .inspection.faces[0]?.fsType,
  ).toBe(2);
  for (const frame of [
    reply(prefix.replace("1 woff", "2 woff")),
    reply(prefix.replace(review.entry.original.sha256, "0".repeat(64))),
    reply(prefix.replace("ttf", "ttc")),
    reply(prefix.replace("ttf", "")),
    reply(prefix.replace(glyph, "")),
    reply(prefix + " " + glyph),
    reply(prefix.replace("7:", "65536:")),
    reply(prefix, { faces: [{ ...face, fsType: 65536 }] }),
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
    inspection: { ...verify(wire()).inspection, originalFilename: "Pair.OTC" },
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
        wire({ faces: [faces[0], { ...faces[1], fsType: -1 }] }),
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
    reply(receipt, { faces: [{ ...face, fsType: 65536 }] }),
  ])
    expect(() => plan.verify(compressed, frame)).toThrow();
});

it.each([
  "verified",
  "duplicate name",
  "missing name",
  "wrong nonce",
  "cache change",
  "extra frame",
  "early reply",
  "empty",
  "overflow",
  "cancel",
  "cleanup",
])(
  "keeps the restricted cache and challenged load on one attachment (%s)",
  async (fault) => {
    const f = fixture();
    const journal = {
      record: vi.fn(() => Promise.resolve()),
      clear: vi.fn(() => Promise.resolve()),
    };
    const cache = Buffer.from("opaque");
    const token = Buffer.alloc(32, 3);
    const challenge = vi.fn((received: Buffer) => {
      expect(received).toEqual(cache);
      if (fault === "cancel") f.controller.abort();
      return Promise.resolve(token);
    });
    if (fault === "cleanup")
      f.cleanup.mockRejectedValueOnce(new Error("cleanup failed"));
    const load = loadFontIsolated(
      config,
      "Pair.ttc",
      bytes,
      f.controller.signal,
      journal,
      challenge,
    );
    await vi.waitFor(() => expect(f.received).toHaveLength(1));
    const header = Buffer.alloc(4);
    header.writeUInt32BE(
      fault === "empty"
        ? 0
        : fault === "overflow"
          ? 32 * 1024 ** 2 + 1
          : cache.length,
    );
    f.stdin.once("finish", () => {
      const frame =
        fault === "duplicate name"
          ? wire({ faces: repeatedName })
          : fault === "missing name"
            ? wire({
                faces: [faces[0], { ...faces[1], postScriptName: undefined }],
              })
            : wire();
      const hash = createHash("sha256")
        .update(fault === "wrong nonce" ? Buffer.alloc(32) : token)
        .update(fault === "cache change" ? Buffer.from("broken") : cache)
        .update(frame)
        .digest();
      f.stdout.emit("data", Buffer.concat([hash, frame]));
      if (fault === "extra frame") f.stdout.emit("data", frame);
      f.close(0);
    });
    f.stdout.emit("data", header.subarray(0, 1));
    f.stdout.emit(
      "data",
      Buffer.concat([
        header.subarray(1),
        cache,
        Buffer.alloc(fault === "early reply" ? 1 : 0),
      ]),
    );
    if (fault === "verified") {
      await expect(load).resolves.toEqual(verify(wire()));
      expect(f.received).toEqual([bytes, token]);
      expect(challenge).toHaveBeenCalledOnce();
      const args = defined(f.command.mock.calls[1])[0];
      expect(args).toContain("load-ttc");
      expect(args).toContain(
        "/tmp:rw,noexec,nosuid,nodev,size=128m,nr_inodes=1024,uid=10000,gid=10000",
      );
      expect(args).toContain("fsize=33554432:33554432");
      expect(args.join(" ")).not.toMatch(
        /Pair|--privileged|docker\.sock|\/bin\/sh/,
      );
      expect(journal.clear).toHaveBeenCalledOnce();
    } else await expect(load).rejects.toThrow();
    expect(f.cleanup).toHaveBeenCalledWith(id, true);
    if (fault === "cleanup") expect(journal.clear).not.toHaveBeenCalled();
  },
);

it("bounds the restricted load description before reading input", async () => {
  expect(loadPlan("ttc", 1)).toEqual([{ format: "ttc", size: 1 }]);
  expect(loadPlan(Array(16).fill("otf:1").join(","), 16)).toHaveLength(16);
  for (const description of [
    "ttf:1",
    "ttf:1,ttc:2",
    "ttc:0,otf:2",
    "ttc:1,otf:01",
    "A.ttf:1,otf:1",
    "ttc:1,otf:1:1",
    "ttc:1,tex:1",
  ])
    expect(() => loadPlan(description, 2)).toThrow();
  expect(() => loadPlan(Array(17).fill("ttf:1").join(","), 17)).toThrow();
  expect(() => loadPlan("ttc", 32 * 1024 ** 2 + 1)).toThrow();
  const f = fixture();
  const journal = { record: vi.fn(), clear: vi.fn() };
  const load = (files: { filename: string; bytes: Buffer }[]) =>
    loadFontsIsolated(config, files, f.controller.signal, journal, vi.fn());
  await expect(
    loadFontIsolated(
      config,
      "Pair.ttc",
      bytes,
      f.controller.signal,
      journal,
      vi.fn(),
      "xelatex",
    ),
  ).rejects.toThrow();
  await expect(load([])).rejects.toThrow();
  await expect(
    load(Array.from({ length: 17 }, () => ({ filename: "A.ttf", bytes }))),
  ).rejects.toThrow();
  const large = Buffer.alloc(16 * 1024 ** 2 + 1);
  await expect(
    load(["A.ttf", "B.ttf"].map((filename) => ({ filename, bytes: large }))),
  ).rejects.toThrow();
  expect(f.command).not.toHaveBeenCalled();
  expect(journal.record).not.toHaveBeenCalled();
});

it("limits Xe family requests to plain, unambiguous static Regular faces", () => {
  const read = (name: string) =>
    inspectStructure(
      name.slice(-3),
      readFileSync("tests/fixtures/managed-fonts/" + name),
    );
  const face = defined(read("Features.otf")[0]);
  expect(xeFamily("otf", [face])).toBe("ProofFeatures");
  for (const name of ["Axis.ttf", "Colour.ttf", "Pair.ttc"])
    expect(() => xeFamily(name.slice(-3), read(name))).toThrow(
      "Font load failed",
    );
  for (const change of [
    { family: "A}\\input{other" },
    { family: "A:style=Bold" },
    { family: "A.otf" },
    { family: "[local]" },
    { family: "A\nB" },
    { family: "A".repeat(81) },
    { legacyFamily: "Other" },
    { style: "Bold" },
    { weight: 700 },
    { index: 1 },
  ])
    expect(() => xeFamily("otf", [{ ...face, ...change }])).toThrow();
});

function xePageFixture() {
  const filename = "/tmp/fonts/lr" + "a".repeat(64) + ".otf";
  const token = "b".repeat(64);
  const special = (payload: Buffer, width = 1) => {
    const header = Buffer.alloc(1 + width);
    header[0] = 238 + width;
    header.writeUIntBE(payload.length, 1, width);
    return Buffer.concat([header, payload]);
  };
  const marker = special(Buffer.from("lr-" + token));
  const preamble = Buffer.alloc(15);
  preamble[0] = 247;
  preamble[1] = 7;
  const page = Buffer.alloc(45);
  page[0] = 139;
  page.writeInt32BE(-1, 41);
  const native = Buffer.alloc(12 + filename.length + 4);
  native[0] = 252;
  native[11] = filename.length;
  native.write(filename, 12);
  const run = Buffer.alloc(18);
  run[0] = 171;
  run[1] = 253;
  run.writeUInt16BE(1, 6);
  run.writeUInt16BE(1, 16);
  const make = (
    instructions: Buffer[] = [marker, native, run],
    definition = native,
  ) => {
    const body = Buffer.concat([
      preamble,
      page,
      ...instructions,
      Buffer.from([140]),
    ]);
    const post = Buffer.alloc(29);
    post[0] = 248;
    post.writeUInt32BE(preamble.length, 1);
    post.writeUInt16BE(1, 25);
    post.writeUInt16BE(1, 27);
    const trailer = Buffer.from([249, 0, 0, 0, 0, 7, 223, 223, 223, 223]);
    trailer.writeUInt32BE(body.length, 1);
    return Buffer.concat([body, post, definition, trailer]);
  };
  const observe = (xdv: Buffer) => xeObservation(xdv, filename, token);
  return { filename, token, special, marker, native, run, make, observe };
}

it("requires a single matching XDV native font on the challenged page and in the postamble", () => {
  const { filename, token, marker, native, run, make, observe } =
    xePageFixture();
  expect(observe(make())).toBe(filename + "#0\n");
  const other = Buffer.from(native);
  other.write("/usr/fonts/", 12);
  const wrongFace = Buffer.from(native);
  wrongFace.writeUInt32BE(1, native.length - 4);
  for (const xdv of [
    make([marker, other, run]),
    make([marker, other, run], other),
    make([marker, wrongFace, run], wrongFace),
    make([marker, native]),
    make([marker, native, Buffer.from(run).fill(172, 0, 1)]),
    make([marker, native, run], Buffer.concat([native, other])),
    make().subarray(0, -1),
    Buffer.from(token + " " + filename + "#0"),
  ])
    expect(() => observe(xdv)).toThrow();
  expect(() => xeObservation(make(), filename, "warm")).toThrow();
});

it("never treats embedded XDV instructions or markers as page evidence", () => {
  const { special, marker, native, run, make, observe, filename } =
    xePageFixture();
  const embedded = Buffer.concat([marker, native, run]);
  for (const width of [1, 2, 3, 4]) {
    const opaque = special(embedded, width);
    for (const instructions of [
      [opaque],
      [marker, special(Buffer.concat([native, run]), width)],
      [special(marker, width), native, run],
      [marker, native, special(run, width)],
    ])
      expect(() => observe(make(instructions))).toThrow("Font load failed");
    // A real page can also have driver specials and positioning commands.
    expect(
      observe(
        make([
          Buffer.from([141, 146, 0, 0, 0, 0, 147, 161]),
          opaque,
          special(marker.subarray(2), width),
          native,
          Buffer.from([235, 0]),
          run.subarray(1),
          Buffer.from([158, 0, 1, 142]),
        ]),
      ),
    ).toBe(filename + "#0\n");
  }
});

it("rejects duplicate or unknown XDV commands and operands crossing the page boundary", () => {
  const { special, marker, native, run, make, observe } = xePageFixture();
  const valid = [marker, native, run];
  for (const instructions of [
    [native, ...valid],
    [marker, native, native, run],
    [...valid, native],
    [...valid, native, run],
    [...valid, marker],
    [special(Buffer.from("lr-warm")), ...valid],
    [...valid, run],
    [...valid, Buffer.from([255])],
    [...valid, Buffer.alloc(64 * 1024, 138)],
    [...valid, Buffer.from([141])],
    [...valid, Buffer.from([142])],
    [...valid, Buffer.from([146, 0, 0, 0])],
    [...valid, Buffer.from([242, 0, 0])],
    [...valid, Buffer.from([239, 1])],
    [Buffer.from([242, 255, 255, 255, 255]), ...valid],
    [Buffer.from(marker).fill(marker.length - 1, 1, 2), native, run],
    [marker, native.subarray(0, -1)],
    [marker, native, Buffer.from([238, 0, 0])],
    [marker, native, run.subarray(0, -1)],
    [marker, native, Buffer.from(run).fill(2, 7, 8)],
  ])
    expect(() => observe(make(instructions))).toThrow("Font load failed");

  const badComment = make();
  badComment[14] = 1;
  const badPage = make();
  const trailer = badPage.length - 10;
  const post = badPage.readUInt32BE(trailer + 1);
  badPage.writeUInt32BE(post - 1, post + 1);
  const badPost = make();
  badPost.writeUInt32BE(trailer, trailer + 1);
  const badName = Buffer.from(native);
  badName[11] = 255;
  for (const xdv of [
    badComment,
    badPage,
    badPost,
    make([marker, badName, run], badName),
  ])
    expect(() => observe(xdv)).toThrow("Font load failed");
});

it.each([
  "verified",
  "Lua cache",
  "wrong output",
  "unrelated cache",
  "Lua receipt",
  "old challenge",
  "other path",
  "changed cache",
  "cancel",
])(
  "binds the Xe attachment to the selected file, engine and fresh challenge (%s)",
  async (fault) => {
    const f = fixture();
    const journal = { record: vi.fn(), clear: vi.fn() };
    const input = readFileSync("tests/fixtures/managed-fonts/Features.otf");
    const sha256 = sha256Hex(input);
    const frame = wire({
      format: "otf",
      size: input.length,
      sha256,
      faceCount: 1,
      faces: inspectStructure("otf", input),
    });
    const cache = Buffer.concat([
      Buffer.from(fault === "Lua cache" ? "opaque" : "xelatex-fc-v1\n"),
      Buffer.from(fault === "wrong output" ? report.sha256 : sha256, "hex"),
      Buffer.from(
        fault === "unrelated cache" ? "other" : "lr" + sha256 + ".otf\0",
      ),
    ]);
    const token = Buffer.alloc(32, 5);
    const challenge = vi.fn(() => {
      if (fault === "cancel") f.controller.abort();
      return Promise.resolve(token);
    });
    const pending = loadFontIsolated(
      config,
      "Features.otf",
      input,
      f.controller.signal,
      journal,
      challenge,
      "xelatex",
    );
    await vi.waitFor(() => expect(f.received).toHaveLength(1));
    const args = defined(f.command.mock.calls[1])[0];
    expect(args).toContain("load-xelatex-otf");
    expect(args.join(" ")).not.toMatch(
      /Features|--privileged|docker\.sock|\/bin\/sh/,
    );
    expect(args.filter((arg) => arg === "--mount")).toHaveLength(4);
    f.stdin.once("finish", () => {
      const receipt = createHash("sha256");
      if (fault !== "Lua receipt")
        receipt
          .update("xelatex-xdv7\0")
          .update(
            "/tmp/fonts/lr" +
              (fault === "other path" ? report.sha256 : sha256) +
              ".otf#0\n",
          );
      const digest = receipt
        .update(fault === "old challenge" ? Buffer.alloc(32) : token)
        .update(fault === "changed cache" ? Buffer.alloc(cache.length) : cache)
        .update(frame)
        .digest();
      f.stdout.emit("data", Buffer.concat([digest, frame]));
      f.close(0);
    });
    const header = Buffer.alloc(4);
    header.writeUInt32BE(cache.length);
    f.stdout.emit("data", Buffer.concat([header, cache]));
    if (fault === "verified") {
      await expect(pending).resolves.toEqual(
        verifyFontInspection("Features.otf", input, frame),
      );
      expect(f.received).toEqual([input, token]);
    } else await expect(pending).rejects.toThrow();
    expect(challenge).toHaveBeenCalledTimes(
      ["Lua cache", "wrong output", "unrelated cache"].includes(fault) ? 0 : 1,
    );
    expect(f.cleanup).toHaveBeenCalledWith(id, true);
    expect(journal.clear).toHaveBeenCalledOnce();
  },
);

it.each([
  "verified",
  "cache prefix",
  "cache order",
  "empty group",
  "cache trailer",
  "frame prefix",
  "frame order",
  "extra frame",
  "substitution",
  "duplicate name",
  "wrong token",
  "changed cache",
  "cancel",
  "timeout",
  "face budget",
  "frame budget",
])(
  "verifies the ordered load on one restricted attachment (%s)",
  async (fault) => {
    const f = fixture();
    const journal = {
      record: vi.fn(() => Promise.resolve()),
      clear: vi.fn(() => Promise.resolve()),
    };
    const other = Buffer.from("second collection");
    const files = [
      { filename: "Pair.ttc", bytes },
      { filename: "Next.ttc", bytes: other },
    ];
    const token = Buffer.alloc(32, 7);
    const groups = files.map(({ bytes }, index) =>
      Buffer.concat([
        createHash("sha256").update(bytes).digest(),
        Buffer.from([
          0,
          0,
          0,
          fault === "empty group" && index === 1 ? 0 : 1,
          index,
        ]),
      ]),
    );
    if (fault === "cache prefix") groups.pop();
    if (fault === "cache order") groups.reverse();
    if (fault === "cache trailer") groups.push(Buffer.from("extra"));
    const cache = Buffer.concat(groups);
    const challenge = vi.fn((received: Buffer) => {
      expect(received).toEqual(cache);
      if (fault === "cancel") f.controller.abort();
      return Promise.resolve(token);
    });
    const timer = new AbortController();
    const clock = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(timer.signal);
    const pending = loadFontsIsolated(
      { ...config, jobTimeoutMs: 12000 },
      files,
      f.controller.signal,
      journal,
      challenge,
    );
    await vi.waitFor(() => expect(f.received).toHaveLength(1));
    const header = Buffer.alloc(4);
    header.writeUInt32BE(cache.length);
    f.stdin.once("finish", () => {
      if (fault === "timeout") {
        f.stdout.emit("data", Buffer.alloc(32));
        timer.abort();
        return;
      }
      const next = Array.from(
        { length: fault === "face budget" ? 31 : 1 },
        (_, index) => ({
          ...faces[0],
          index,
          family: `Next${index}`,
          postScriptName:
            fault === "duplicate name"
              ? faces[0]?.postScriptName
              : `Next-Regular${index}`,
        }),
      );
      const frames = [
        wire(),
        wire({
          size: other.length,
          sha256: sha256Hex(fault === "substitution" ? bytes : other),
          faceCount: next.length,
          faces: next,
        }),
      ];
      if (fault === "frame prefix") frames.pop();
      if (fault === "frame order") frames.reverse();
      if (fault === "extra frame") frames.push(wire());
      if (fault === "frame budget")
        frames.push(Buffer.alloc(maxInspectionResponseBytes));
      const body = Buffer.from(
        frames.map((frame) => frame.toString()).join("\n"),
      );
      const digest = createHash("sha256")
        .update(fault === "wrong token" ? Buffer.alloc(32) : token)
        .update(fault === "changed cache" ? Buffer.alloc(cache.length) : cache)
        .update(body)
        .digest();
      f.stdout.emit("data", Buffer.concat([digest, body]));
      f.close(0);
    });
    f.stdout.emit("data", Buffer.concat([header, cache]));
    if (fault === "verified") {
      const result = await pending;
      expect(result.map(({ inspection }) => inspection.filename)).toEqual([
        "Pair.ttc",
        "Next.ttc",
      ]);
      expect(f.received).toEqual([Buffer.concat([bytes, other]), token]);
      const args = defined(f.command.mock.calls[1])[0];
      expect(args.slice(-2)).toEqual([
        `load-ttc:${bytes.length},ttc:${other.length}`,
        String(bytes.length + other.length),
      ]);
      expect(args.join(" ")).not.toMatch(
        /Pair|Next|--privileged|docker\.sock|\/bin\/sh/,
      );
      expect(args.filter((arg) => arg === "--mount")).toHaveLength(4);
      expect(args).toContain("12");
    } else await expect(pending).rejects.toThrow();
    expect(challenge).toHaveBeenCalledTimes(
      ["cache prefix", "cache order", "empty group", "cache trailer"].includes(
        fault,
      )
        ? 0
        : 1,
    );
    expect(start).toHaveBeenCalledOnce();
    expect(clock).toHaveBeenCalledExactlyOnceWith(12000);
    expect(journal.record).toHaveBeenCalledOnce();
    expect(journal.clear).toHaveBeenCalledOnce();
    expect(f.cleanup).toHaveBeenCalledWith(id, true);
  },
);

it("reports a reader exit before warmup without exposing stderr or skipping cleanup", async () => {
  const f = fixture();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const journal = { record: vi.fn(), clear: vi.fn() };
  const challenge = vi.fn();
  const pending = loadFontIsolated(
    config,
    "Features.otf",
    readFileSync("tests/fixtures/managed-fonts/Features.otf"),
    f.controller.signal,
    journal,
    challenge,
    "lualatex",
  );
  await vi.waitFor(() => expect(f.received).toHaveLength(1));
  f.stderr.emit("data", Buffer.from("private /secret --argument"));
  f.close(70);
  await expect(pending).rejects.toMatchObject({ code: "FONT_UNAVAILABLE" });
  expect(challenge).not.toHaveBeenCalled();
  expect(f.cleanup).toHaveBeenCalledWith(id, true);
  expect(journal.clear).toHaveBeenCalledOnce();
  expect(warn.mock.calls).toEqual([
    ["font-ci warm-reader"],
    ["font-ci exchange"],
  ]);
});
