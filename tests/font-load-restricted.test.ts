import { checkLuaGroups } from "../deploy/ci/test-hosts/font-load-proof.mjs";
import { restrictedPackLoad } from "./helpers/restricted-pack-load.js";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, expect, it, vi } from "vitest";
import {
  rendererIsolationArguments,
  rendererProcessLimits,
  runDocker,
} from "../apps/renderer-worker/src/docker.js";
import {
  absent,
  config,
  image,
  loadImage,
  proof,
  required,
  results,
  worker,
} from "./helpers/restricted-font.js";
import { requireLoadNames } from "../packages/renderer-core/src/font-load-probe.js";
import { sha256Hex } from "@latex-renderer/shared";
import { testFont } from "./helpers/fonts.js";

// This metadata-only check runs offline, even without a Runtime.
it("requires a unique PostScript name for every face before warmup", () => {
  const first = { postScriptName: "ProofTTCFirst-Regular" };
  const second = { postScriptName: "ProofTTCSecond-Regular" };
  expect(() => requireLoadNames([first, second])).not.toThrow();
  for (const ambiguous of [{ ...first }, {}, { postScriptName: " " }])
    expect(() => requireLoadNames([first, second, ambiguous])).toThrow(
      "Font load failed",
    );
});

// No direct use of the inspection ID, including outside required CI.
if ((required || image !== undefined) && !loadImage)
  throw new Error("Missing verified guest TeX Runtime");

if (required) {
  beforeAll(async () => {
    const pins = JSON.parse(readFileSync(proof + "images.json", "utf8")) as {
      nodeSha256: string;
      readerSha256: string;
      parserSha256: string;
      workerSha256: string;
      seccompSha256: string;
      atomic: boolean;
      mountHashes: Record<string, string>;
    };
    const runtime = JSON.parse(
      readFileSync(proof + "runtime.json", "utf8"),
    ) as { loadProbeSha256: string };
    expect(
      sha256Hex(readFileSync("apps/renderer-worker/dist/font-inspection.js")),
    ).toBe(pins.workerSha256);
    expect(sha256Hex(readFileSync(config.seccompProfile))).toBe(
      pins.seccompSha256,
    );
    expect(pins.mountHashes).toMatchObject({
      node: pins.nodeSha256,
      "font-inspector.mjs": pins.readerSha256,
      "font-structure.js": pins.parserSha256,
    });
    for (const [target, source] of Object.entries(mounts)) {
      expect(sha256Hex(readFileSync(source))).toBe(
        target === "font-load-probe.js"
          ? runtime.loadProbeSha256
          : pins.mountHashes[target],
      );
    }
    // Measure installed packages independently of the Debian reader builds.
    const packages = await runDocker(
      [
        "run",
        "--rm",
        "--pull=never",
        "--ipc=none",
        "--cgroupns=private",
        ...rendererIsolationArguments(config),
        "--pids-limit=32",
        "--cpus=1",
        "--memory=512m",
        "--memory-swap=512m",
        ...rendererProcessLimits(0),
        "--ulimit",
        "core=0:0",
        "--entrypoint",
        "/usr/bin/timeout",
        config.image,
        "--signal=KILL",
        "10",
        "/usr/bin/dpkg-query",
        "-W",
        "-f=${binary:Package}\\t${Version}\\n",
      ],
      20000,
    );
    const rows = packages.trimEnd().split("\n").sort();
    expect(rows.some((row) => row.startsWith("libc6:"))).toBe(true);
    if (pins.atomic)
      expect(
        rows.some((row) => /^libatomic1[:\t]/.test(row)),
        "Packaged Node requires libatomic1 in the TeX Runtime",
      ).toBe(true);
    writeFileSync(
      results + "runtime-packages.json",
      JSON.stringify({ image: loadImage, rows }),
      { flag: "wx" },
    );
    await absent();
  }, 60000);

  // The hosted report requires exactly four titles and three single-file
  // receipts. Give each additional attempt its own failing suite hook.
  beforeAll(async () => {
    expect(await load("Pair.ttc", false, "Features.otf")).toEqual([
      { index: 0, postScriptName: "ProofTTCFirst-Regular" },
      { index: 1, postScriptName: "ProofTTCSecond-Regular" },
      { index: 0, postScriptName: "ProofFeatures-Regular" },
    ]);
  }, 90000);
  beforeAll(async () => {
    await load("Pair.ttc", true, "Features.otf");
  }, 90000);
  beforeAll(async () => {
    expect(await load("Features.otf", false, "Regular.ttf", "xelatex")).toEqual(
      [
        { index: 0, postScriptName: "ProofFeatures-Regular" },
        { index: 0, postScriptName: "SampleTypeSans" },
      ],
    );
  }, 90000);
  beforeAll(async () => {
    await load("Features.otf", true, undefined, "xelatex");
  }, 90000);
  beforeAll(async () => {
    const challenge = vi.fn();
    const journal = { record: vi.fn(), clear: vi.fn() };
    await expect(
      worker.loadFontIsolated(
        config,
        "Axis.ttf",
        readFileSync("tests/fixtures/managed-fonts/Axis.ttf"),
        new AbortController().signal,
        journal,
        challenge,
        "xelatex",
      ),
    ).rejects.toThrow();
    expect(challenge).not.toHaveBeenCalled();
    expect(journal.record).toHaveBeenCalledOnce();
    expect(journal.clear).toHaveBeenCalledOnce();
    await absent();
  }, 90000);
  beforeAll(restrictedPackLoad, 90000);
}

const mounts = {
  node: process.execPath,
  "font-inspector.mjs": resolve(
    "packages/renderer-core/dist/font-inspector.js",
  ),
  "font-structure.js": resolve("packages/renderer-core/dist/font-structure.js"),
  "font-load-probe.js": resolve(
    "packages/renderer-core/dist/font-load-probe.js",
  ),
};

async function load(
  filename: string,
  cancel = false,
  second?: string,
  engine: "lualatex" | "xelatex" = "lualatex",
) {
  const files = (second ? [filename, second] : [filename]).map((name) => {
    const bytes =
      name === "Regular.ttf"
        ? testFont()
        : readFileSync("tests/fixtures/managed-fonts/" + name);
    return {
      filename: name,
      bytes,
      original: { sha256: sha256Hex(bytes), size: bytes.length },
    };
  });
  const first = files[0];
  if (!first) throw new Error("Missing first fixture");
  const { bytes, original } = first;
  const controller = new AbortController();
  const reason = new Error("Cancelled after warmup");
  const journal = {
    record: vi
      .fn<(attempt: string) => Promise<void>>()
      .mockResolvedValue(undefined),
    clear: vi.fn(() => Promise.resolve()),
  };
  const challenge = vi.fn(async (cache: Buffer) => {
    expect(cache.length).toBeGreaterThan(0);
    expect(cache.length).toBeLessThanOrEqual(32 * 1024 ** 2);
    if (engine === "xelatex") {
      const prefix = Buffer.concat([
        Buffer.from("xelatex-fc-v1\n"),
        ...files.map(({ original }) => Buffer.from(original.sha256, "hex")),
      ]);
      expect(cache.subarray(0, prefix.length)).toEqual(prefix);
      for (const file of files)
        expect(
          cache
            .subarray(prefix.length)
            .includes(
              "lr" + file.original.sha256 + "." + file.filename.slice(-3),
            ),
        ).toBe(true);
    } else if (second) {
      checkLuaGroups(
        cache,
        files.map((file) => file.original),
      );
    }
    // Observe the actual waiting reader before sending a fresh challenge.
    const [reader] = JSON.parse(
      await runDocker(
        ["container", "inspect", "latex-render-font-inspection-g0"],
        5000,
      ),
    ) as {
      Image: string;
      State: { Running: boolean };
      Config: { Labels: Record<string, string> };
      Mounts: {
        Type: string;
        RW: boolean;
        Destination: string;
        Source: string;
      }[];
      HostConfig: { Tmpfs: Record<string, string> };
    }[];
    expect(reader?.Image).toBe(loadImage);
    expect(reader?.State.Running).toBe(true);
    expect(reader?.Config.Labels["latex-renderer.font-inspection"]).toBe(
      journal.record.mock.calls[0]?.[0],
    );
    expect(reader?.Mounts).toHaveLength(4);
    for (const [name, source] of Object.entries(mounts))
      expect(reader?.Mounts).toContainEqual(
        expect.objectContaining({
          Type: "bind",
          RW: false,
          Destination: "/work/" + name,
          Source: source,
        }),
      );
    expect(reader?.HostConfig.Tmpfs).toEqual({
      "/tmp":
        "rw,noexec,nosuid,nodev,size=128m,nr_inodes=1024,uid=10000,gid=10000",
    });
    if (cancel) controller.abort(reason);
    return randomBytes(32);
  });
  const pending = second
    ? worker.loadFontsIsolated(
        config,
        files,
        controller.signal,
        journal,
        challenge,
        engine,
      )
    : worker
        .loadFontIsolated(
          config,
          filename,
          bytes,
          controller.signal,
          journal,
          challenge,
          engine,
        )
        .then((result) => [result]);
  let faces;
  if (cancel) await expect(pending).rejects.toBe(reason);
  else {
    const loaded = await pending;
    expect(loaded).toHaveLength(files.length);
    faces = loaded.flatMap(({ inspection }, i) => {
      expect(inspection.filename).toBe(files[i]?.filename);
      expect(inspection.output).toEqual(files[i]?.original);
      return inspection.faces.map(({ index, postScriptName }) => ({
        index,
        postScriptName,
      }));
    });
  }
  expect(sha256Hex(bytes)).toBe(original.sha256);
  for (const file of files)
    expect(sha256Hex(file.bytes)).toBe(file.original.sha256);
  expect(journal.record).toHaveBeenCalledOnce();
  expect(challenge).toHaveBeenCalledOnce();
  expect(journal.clear).toHaveBeenCalledOnce();
  await absent();
  const cache = challenge.mock.calls[0]?.[0];
  if (!cache) throw new Error("Missing warm cache");
  // Keep the installed rehearsal's existing single-file receipt format.
  if (second || engine === "xelatex") return faces;
  const name = cancel ? "cancel" : filename;
  writeFileSync(
    results + name + ".json",
    JSON.stringify({
      name,
      image: loadImage,
      original,
      faces,
      cacheBytes: cache.length,
      cacheSha256: sha256Hex(cache),
    }),
    { flag: "wx" },
  );
  return faces;
}

for (const [filename, names] of [
  ["Pair.ttc", ["ProofTTCFirst-Regular", "ProofTTCSecond-Regular"]],
  ["Features.otf", ["ProofFeatures-Regular"]],
] as const) {
  it.skipIf(!required)(
    "warms and reloads every face in " + filename + " with restricted LuaLaTeX",
    async () => {
      expect(await load(filename)).toEqual(
        names.map((postScriptName, index) => ({ index, postScriptName })),
      );
    },
    90000,
  );
}

it.skipIf(!required)(
  "cancels after warmup and removes the restricted reader",
  async () => {
    await load("Pair.ttc", true);
  },
  90000,
);
