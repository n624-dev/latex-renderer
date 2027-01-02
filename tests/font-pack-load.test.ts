import { loadRuntime, reader, start } from "./helpers/font-load-reader.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { fontInspectionSchema } from "../packages/contracts/src/font-supply.js";
import { sha256Hex } from "../packages/shared/src/index.js";
import * as recovery from "../apps/renderer-worker/src/font-recovery.js";
import {
  fontPackLoadUnderLease,
  type FontPackLoadClaim,
} from "../apps/renderer-worker/src/font-pack-load.js";
import {
  generateVerifiedCache,
  type FontLoadAdapter,
} from "../packages/renderer-core/src/font-pack-cache.js";
import { defined } from "./helpers/assert-defined.js";
import { blob, registration } from "./helpers/font-evidence.js";

type Generate = FontLoadAdapter["generateAndLoad"];
const image = "sha256:" + "a".repeat(64);
const recipeSha256 = "b".repeat(64);
const face = defined(
  fontInspectionSchema.shape.faces.parse(JSON.parse(registration().faces))[0],
);

function font(filename: string, ...families: string[]) {
  const output = blob(filename);
  return fontInspectionSchema.parse({
    filename,
    original: output,
    output,
    unpack: null,
    faces: families.map((family, index) => ({
      ...face,
      index,
      family,
      postScriptName: family + "-Regular",
    })),
  });
}

function fixture(
  inspections = [
    font("Pair.ttc", "First", "Second"),
    font("Other.ttf", "Other"),
  ],
) {
  const root = mkdtempSync(join(tmpdir(), "pack-load-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const { config, env, cleanup } = loadRuntime(root, image);
  const approved: FontPackLoadClaim = {
    operationId: "updop_pack",
    targetId: 2,
    revision: 3,
    workerId: config.workerId,
    leaseId: "live",
    expiresAt: Date.now() + 60_000,
    runtimeDigest: image,
    engine: "lualatex",
    recipeSha256,
    inspections,
  };
  const current = vi.fn<() => FontPackLoadClaim | undefined>(() => approved);
  const caller = new AbortController(),
    revoked = new AbortController();
  const journal = {
    record: vi.fn(() => Promise.resolve()),
    clear: vi.fn(() => Promise.resolve()),
  };
  const lease = vi.spyOn(recovery, "fontLeaseId").mockReturnValue("live");
  const bind = () =>
    fontPackLoadUnderLease(config, journal, approved, current, revoked.signal);
  const run = (generate: Generate = bind()) =>
    generateVerifiedCache(
      { runtimeDigest: image, engine: approved.engine, recipeSha256 },
      inspections,
      (hash) =>
        Buffer.from(
          defined(inspections.find((file) => file.output.sha256 === hash))
            .filename,
        ),
      generate,
      caller.signal,
      () => caller.signal.throwIfAborted(),
      approved.challenge,
    );
  return {
    bind,
    run,
    approved,
    current,
    caller,
    revoked,
    inspections,
    cleanup,
    lease,
    journal,
    env,
  };
}

it("returns only the challenged cache and ordered loads through generateVerifiedCache", async () => {
  const f = fixture();
  const peer = reader(f);
  const generate = f.bind();
  const result = await f.run(async (input, signal) => {
    const reply = await generate(input, signal);
    expect(reply.loaded).toEqual(
      f.inspections.flatMap(({ output, faces }) =>
        faces.map(({ index }) => ({ sha256: output.sha256, faceIndex: index })),
      ),
    );
    expect(f.journal.clear).toHaveBeenCalledOnce();
    return reply;
  });
  expect(peer.writes[0]).toEqual(Buffer.from("Pair.ttcOther.ttf"));
  expect(peer.writes[1]).toHaveLength(32);
  expect(result.bytes).toEqual(peer.warmed);
  expect(result.cache).toEqual({
    size: peer.warmed.length,
    sha256: sha256Hex(peer.warmed),
  });
  await expect(f.run(generate)).rejects.toThrow();
  const replay = reader(f, { replay: defined(peer.writes[1]) });
  await expect(f.run()).rejects.toThrow();
  expect(replay.writes[1]).not.toEqual(peer.writes[1]);
  expect(f.cleanup).toHaveBeenCalledTimes(2);
});

it("accepts newly read licence text on a later face without changing the stored inspection", async () => {
  const f = fixture();
  const peer = reader(f);
  defined(defined(peer.observed[0]).faces[1]).licenseText = "Embedded terms";
  expect((await f.run()).bytes).toEqual(peer.warmed);
  expect(defined(f.inspections[0]).faces[1]).not.toHaveProperty("licenseText");
});

it("binds the caller nonce as well as the fresh XeLaTeX load", async () => {
  const f = fixture([font("Regular.ttf", "Regular")]);
  f.approved.engine = "xelatex";
  f.approved.challenge = "attempt";
  const peer = reader(f);
  expect((await f.run()).bytes).toEqual(peer.warmed);
});

it("rejects an oversized selection before taking a reader slot", () => {
  const f = fixture(
    Array.from({ length: 17 }, (_, i) => font(`F${i}.ttf`, `F${i}`)),
  );
  expect(f.bind).toThrow();
  expect(start).not.toHaveBeenCalled();
});

it.each(["collection on XeLaTeX", "colour", "33 faces", "unpacked"])(
  "does not split or downgrade unsupported inputs (%s)",
  async (fault) => {
    const f = fixture();
    const first = defined(f.inspections[0]);
    if (fault === "collection on XeLaTeX") f.approved.engine = "xelatex";
    if (fault === "colour") defined(first.faces[0]).colorTables.push("COLR");
    if (fault === "33 faces")
      f.inspections[0] = font(
        "Pair.ttc",
        ...Array.from({ length: 32 }, (_, i) => "Face" + String(i)),
      );
    if (fault === "unpacked")
      first.unpack = {
        format: "woff2",
        tool: { name: "decoder", version: "1" },
        options: blob("options"),
      };
    await expect(f.run()).rejects.toThrow();
    expect(start).not.toHaveBeenCalled();
  },
);

it.each([
  "recipe",
  "runtime",
  "engine",
  "digest",
  "order",
  "face",
  "bytes",
  "challenge",
])("refuses a substituted %s before starting the reader", async (fault) => {
  const f = fixture();
  const generate = f.bind();
  await expect(
    f.run((input, signal) => {
      const first = defined(input.fonts[0]);
      if (fault === "recipe") input.recipeSha256 = "d".repeat(64);
      if (fault === "runtime") input.runtimeDigest = "sha256:" + "e".repeat(64);
      if (fault === "engine") input.engine = "xelatex";
      if (fault === "order") input.fonts.reverse();
      if (fault === "face") defined(first.inspection.faces[0]).weight = 700;
      if (fault === "bytes") first.bytes.fill(0);
      if (fault === "challenge") input.challenge = "other";
      const { runtimeDigest, engine, recipeSha256, challenge } = input;
      input.inputSha256 =
        fault === "digest"
          ? "f".repeat(64)
          : sha256Hex(
              JSON.stringify({
                runtimeDigest,
                engine,
                recipeSha256,
                inspections: input.fonts.map((file) => file.inspection),
                challenge,
              }),
            );
      return generate(input, signal);
    }),
  ).rejects.toThrow();
  await expect(f.run(generate)).rejects.toThrow();
  expect(start).not.toHaveBeenCalled();
});

it.each([
  "operationId",
  "targetId",
  "revision",
  "revoked",
  "expired",
  "lease",
  "runtime",
] as const)("withholds the second frame after loss of %s", async (fault) => {
  const f = fixture();
  const peer = reader(f, {
    beforeWarm() {
      if (fault === "operationId") f.approved.operationId = "updop_other";
      if (fault === "targetId") f.approved.targetId++;
      if (fault === "revision") f.approved.revision++;
      if (fault === "revoked") f.current.mockReturnValue(undefined);
      if (fault === "expired")
        vi.spyOn(Date, "now").mockReturnValue(f.approved.expiresAt);
      if (fault === "lease") f.lease.mockReturnValue(undefined);
      if (fault === "runtime") writeFileSync(f.env, "RENDERER_IMAGE=other");
    },
  });
  await expect(f.run()).rejects.toThrow();
  expect(peer.writes).toHaveLength(1);
  expect(peer.kill).toHaveBeenCalledOnce();
  expect(f.journal.clear).toHaveBeenCalledOnce();
});

it.each([
  "cache",
  "missing",
  "face",
  "license",
  "cancel",
  "revoke",
  "stale",
  "cleanup",
])("discards an incomplete or stale probe after warmup (%s)", async (fault) => {
  const f = fixture();
  if (fault === "license")
    defined(defined(f.inspections[0]).faces[1]).licenseText = "Embedded terms";
  const peer = reader(f, {
    changeCache: fault === "cache",
    afterToken() {
      if (fault === "cancel") f.caller.abort();
      if (fault === "revoke") f.revoked.abort();
    },
  });
  if (fault === "missing") peer.observed.pop();
  if (fault === "face")
    defined(defined(peer.observed[0]).faces[1]).weight = 500;
  if (fault === "license")
    defined(defined(peer.observed[0]).faces[1]).licenseText = "Other terms";
  if (fault === "stale")
    f.journal.clear.mockImplementation(() => {
      f.current.mockReturnValue(undefined);
      return Promise.resolve();
    });
  if (fault === "cleanup")
    f.cleanup.mockRejectedValue(new Error("removal failed"));
  await expect(f.run()).rejects.toThrow();
  expect(peer.writes).toHaveLength(2);
  expect(f.cleanup).toHaveBeenCalledOnce();
  expect(f.journal.clear).toHaveBeenCalledTimes(fault === "cleanup" ? 0 : 1);
});
