import { spawnSync } from "node:child_process";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { modelReadableContent } from "../apps/remote-mcp/src/mcp-tool-output.js";
import {
  canonicalSyncInputPath,
  maxSyncInputSpellings,
  maxSyncResultBytes,
  parseSyncResult,
  readSyncResult,
  syncArguments,
  syncInputLookupProgram,
  syncProgram,
} from "../apps/renderer-worker/src/pdf-sync.js";

const sourcePaths = new Set([
  "chapter.tex",
  "parts/chapter.tex",
  "parts/deep/chapter.tex",
  "work/input/chapter.tex",
]);

function editResult(...inputs: string[]) {
  return `SyncTeX result begin
${inputs
  .map(
    (input, index) => `Output:/work/pdf/result.pdf
Input:${input}
Line:${index + 1}
Column:1
`,
  )
  .join("")}SyncTeX result end
`;
}

function lookupRecordedInputs(path: string, inputs: string[]) {
  const result = spawnSync("awk", [syncInputLookupProgram], {
    input: inputs
      .map((input, index) => `Input:${index + 1}:${input}\n`)
      .join(""),
    env: { ...process.env, SYNC_PATH: path },
    encoding: "utf8",
  });
  expect(result.status).toBe(0);
  return result.stdout.split("\n").filter(Boolean);
}

function lookupRecordedInput(path: string, inputs: string[]) {
  return lookupRecordedInputs(path, inputs).join("\n");
}

describe("canonical SyncTeX lookup", () => {
  it("returns only paths belonging to the recorded Source", () => {
    const result = parseSyncResult(
      `SyncTeX result begin
Output:/work/pdf/result.pdf
Input:/usr/share/texmf/format.tex
Line:3
Column:2
Output:/work/pdf/result.pdf
Input:/work/input/chapter/数式.tex
Line:23
Column:-1
Output:/work/pdf/result.pdf
Input:../chapter/数式.tex
Line:7
Column:1
SyncTeX result end
`,
      { direction: "pdf_to_source", page: 1, x: 30, y: 40 },
      new Set(["chapter/数式.tex"]),
    );
    expect(result).toMatchObject({
      state: "candidate",
      sources: [{ path: "chapter/数式.tex", line: 23, column: null }],
      locations: [],
    });
  });

  it("passes a source path as one argument and preserves multiple locations", () => {
    const query = {
      direction: "source_to_pdf",
      path: "chapter/日本語 数式.tex",
      line: 10,
    } as const;
    expect(syncArguments(query)).toEqual([
      "source_to_pdf",
      "10",
      "chapter/日本語 数式.tex",
    ]);
    expect(
      parseSyncResult(
        `SyncTeX result begin
Output:/work/pdf/result.pdf
Page:1
x:100.500
y:200.000
Output:/work/pdf/result.pdf
Page:2
x:100.500
y:110.000
SyncTeX result end
`,
        query,
        new Set(),
      ),
    ).toMatchObject({
      state: "candidate",
      sources: [],
      locations: [
        { page: 1, x: 100.5, y: 200 },
        { page: 2, x: 100.5, y: 110 },
      ],
    });
    expect(parseSyncResult("diagnostic output", query, new Set()).state).toBe(
      "unknown",
    );
  });

  it("canonicalizes equivalent leading Source prefixes for nested files", () => {
    const result = parseSyncResult(
      editResult(
        "/work/input/./parts/chapter.tex",
        ".//./parts/deep/chapter.tex",
        "/work/input//./chapter.tex",
        "././work/input/chapter.tex",
      ),
      { direction: "pdf_to_source", page: 1, x: 30, y: 40 },
      sourcePaths,
    );
    expect(result.sources).toEqual([
      { path: "parts/chapter.tex", line: 1, column: 1 },
      { path: "parts/deep/chapter.tex", line: 2, column: 1 },
      { path: "chapter.tex", line: 3, column: 1 },
      { path: "work/input/chapter.tex", line: 4, column: 1 },
    ]);
  });

  it("keeps prefixed paths inside the Source root and distinct from same-named files", () => {
    for (const input of [
      "/work/input/./../input/chapter.tex",
      "./../chapter.tex",
      "/work/input/.//work/input/../chapter.tex",
      "/work/./input/chapter.tex",
      "/work/input/parts/./chapter.tex",
      "/other/work/input/chapter.tex",
      "./ /work/input/chapter.tex",
      "/work/input",
    ])
      expect(
        parseSyncResult(
          editResult(input),
          { direction: "pdf_to_source", page: 1, x: 30, y: 40 },
          sourcePaths,
        ),
        input,
      ).toMatchObject({ state: "unknown", sources: [] });
    expect(canonicalSyncInputPath("./../chapter.tex")).toBe("../chapter.tex");
    expect(canonicalSyncInputPath(".//work/input/chapter.tex")).toBe(
      "work/input/chapter.tex",
    );
  });

  it("selects the recorded spelling of the exact requested Source file", () => {
    expect(syncProgram).toContain(syncInputLookupProgram);
    const recorded = [
      "/usr/share/texmf/chapter.tex",
      "/work/input/./parts/chapter.tex",
      "./parts/deep/chapter.tex",
      "/work/input/.//chapter.tex",
      "././/work/input/chapter.tex",
    ];
    expect(lookupRecordedInput("chapter.tex", recorded)).toBe(
      "/work/input/.//chapter.tex",
    );
    expect(lookupRecordedInput("parts/chapter.tex", recorded)).toBe(
      "/work/input/./parts/chapter.tex",
    );
    expect(lookupRecordedInput("parts/deep/chapter.tex", recorded)).toBe(
      "./parts/deep/chapter.tex",
    );
    expect(lookupRecordedInput("work/input/chapter.tex", recorded)).toBe(
      "././/work/input/chapter.tex",
    );
    expect(
      lookupRecordedInput("chapter.tex", [
        "/work/input/./../input/chapter.tex",
        "./parts/chapter.tex",
        "/work/./input/chapter.tex",
      ]),
    ).toBe("");
  });

  it("passes the requested path to awk without escape processing", () => {
    const path = String.raw`dir\name\t.tex`;
    expect(
      lookupRecordedInputs(path, [`./${path}`, "dir\\name\t.tex"]),
    ).toEqual([`./${path}`]);
  });

  it("lists each distinct spelling of the requested file in map order, bounded", () => {
    const spellings = [
      "chapter.tex",
      "./chapter.tex",
      "/work/input/chapter.tex",
      "/work/input/./chapter.tex",
      ".//chapter.tex",
    ];
    expect(
      lookupRecordedInputs("chapter.tex", [
        "./parts/chapter.tex",
        spellings[1] ?? "",
        spellings[0] ?? "",
        spellings[1] ?? "",
        ...spellings.slice(2),
      ]),
    ).toEqual([
      spellings[1],
      spellings[0],
      ...spellings.slice(2, 2 + maxSyncInputSpellings - 2),
    ]);
  });

  const query = {
    direction: "source_to_pdf",
    path: "chapter.tex",
    line: 10,
  } as const;

  // Runs the real program with fake timeout and synctex commands. The fake
  // synctex reports page N for the Nth recorded spelling and fails for the
  // spellings listed in `failing`.
  async function runSyncLookup(
    recorded: string[],
    failing: number[] = [],
    { precedingBytes = 0, missingBytes = 0 } = {},
  ) {
    const root = await mkdtemp(join(tmpdir(), "pdf-sync-"));
    const work = join(root, "work");
    const bin = join(root, "bin");
    await Promise.all(
      ["input", "pdf", "output"].map((name) =>
        mkdir(join(work, name), { recursive: true }),
      ),
    );
    await mkdir(bin);
    const spellings = recorded.map((input) => input.replace("{work}", work));
    const position = "h1,120:4736286,11286234:1234567,655360,0\n";
    const map = gzipSync(
      position.repeat(Math.ceil(precedingBytes / position.length)) +
        spellings
          .map((input, index) => `Input:${index + 1}:${input}\n`)
          .join(""),
    );
    await writeFile(
      join(work, "pdf/result.synctex.gz"),
      map.subarray(0, map.length - missingBytes),
    );
    await writeFile(
      join(bin, "timeout"),
      `#!/bin/sh
printf '%s\\n' "$3" >> "${root}/timeouts"
shift 3
exec "$@"
`,
    );
    await writeFile(
      join(bin, "synctex"),
      `#!/bin/sh
input=\${3#10:0:}
printf '%s\\n' "$input" >> "${root}/queries"
page=0
${spellings
  .map((input, index) => `[ "$input" = '${input}' ] && page=${index + 1}`)
  .join("\n")}
printf 'SyncTeX result begin\\nOutput:result.pdf\\nPage:%s\\nx:10\\ny:20\\nSyncTeX result end\\n' "$page"
case " ${failing.join(" ")} " in *" $page "*) exit 1 ;; esac
exit 0
`,
    );
    await chmod(join(bin, "timeout"), 0o755);
    await chmod(join(bin, "synctex"), 0o755);
    const run = spawnSync(
      "/bin/sh",
      [
        "-ec",
        syncProgram
          .replaceAll("/work/", `${work}/`)
          .replaceAll("/mnt/pdf/", `${work}/pdf/`),
        "pdf-inspector",
        ...syncArguments(query),
      ],
      {
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        },
        encoding: "utf8",
      },
    );
    const read = (name: string) =>
      readFile(join(root, name), "utf8").then(
        (text) => text.split("\n").filter(Boolean),
        () => [],
      );
    try {
      return {
        status: run.status,
        stderr: run.stderr,
        work,
        queries: await read("queries"),
        timeouts: (await read("timeouts")).map(Number),
        result: parseSyncResult(
          await readFile(join(work, "output/source-map-result"), "utf8"),
          query,
          new Set(),
        ),
      };
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  it("queries every recorded spelling and merges their locations", async () => {
    const run = await runSyncLookup([
      "{work}/input/./chapter.tex",
      "./parts/chapter.tex",
      "./chapter.tex",
    ]);
    expect(run.status, run.stderr).toBe(0);
    expect(run.queries).toEqual([
      `${run.work}/input/./chapter.tex`,
      "./chapter.tex",
    ]);
    expect(run.result).toMatchObject({
      state: "candidate",
      locations: [
        { page: 1, x: 10, y: 20 },
        { page: 3, x: 10, y: 20 },
      ],
      truncated: false,
    });
  });

  it("finds a file that TeX opens late in a long document", async () => {
    const run = await runSyncLookup(["./chapter.tex"], [], {
      precedingBytes: 20 * 1024 ** 2,
    });
    expect(run.status, run.stderr).toBe(0);
    expect(run.result).toMatchObject({
      state: "candidate",
      locations: [{ page: 1, x: 10, y: 20 }],
      truncated: false,
    });
  });

  it("marks the answer incomplete when the map is not read to its end", async () => {
    // The last eight bytes are the gzip checksum and size.
    const found = await runSyncLookup(["./chapter.tex"], [], {
      missingBytes: 8,
    });
    expect(found.status, found.stderr).toBe(0);
    expect(found.result).toMatchObject({
      state: "candidate",
      locations: [{ page: 1 }],
      truncated: true,
    });
    const missing = await runSyncLookup(["./other.tex"], [], {
      missingBytes: 8,
    });
    expect(missing.status, missing.stderr).toBe(0);
    expect(missing.queries).toEqual([]);
    expect(missing.result).toMatchObject({ state: "unknown", truncated: true });
    expect((await runSyncLookup(["./other.tex"])).result).toMatchObject({
      state: "unknown",
      truncated: false,
    });
  });

  it("tells an MCP reader when the answer is incomplete", () => {
    const text = (truncated: boolean) =>
      JSON.stringify(
        modelReadableContent("en", "locate_render_source", {
          state: "completed",
          jobId: `job_${"a".repeat(32)}`,
          pdfSha256: "b".repeat(64),
          matches: {
            evidence: "canonical_synctex",
            state: "unknown",
            coordinateSystem: "unrotated_page_points_top_left",
            sources: [],
            locations: [],
            truncated,
          },
        }),
      );
    expect(text(true)).toContain("The result is incomplete.");
    expect(text(false)).not.toContain("incomplete");
  });

  it("keeps the other spellings when one query fails and fails only when all do", async () => {
    const spellings = [
      "./chapter.tex",
      "chapter.tex",
      "{work}/input/chapter.tex",
    ];
    const partial = await runSyncLookup(spellings, [1]);
    expect(partial.status, partial.stderr).toBe(0);
    expect(partial.queries).toHaveLength(3);
    expect(partial.result.locations.map(({ page }) => page)).toEqual([2, 3]);
    expect(partial.result.truncated).toBe(true);

    const failed = await runSyncLookup(spellings, [1, 2, 3]);
    expect(failed.status).toBe(70);
    expect(failed.queries).toHaveLength(3);
  });

  it("keeps every query of the most spellings within the inspection time limit", async () => {
    const run = await runSyncLookup([
      "chapter.tex",
      "./chapter.tex",
      "{work}/input/chapter.tex",
      "{work}/input/./chapter.tex",
      ".//chapter.tex",
    ]);
    expect(run.status, run.stderr).toBe(0);
    expect(run.queries).toHaveLength(maxSyncInputSpellings);
    // Each limit runs with a one-second kill grace.
    const worst = run.timeouts.reduce((sum, seconds) => sum + seconds + 1, 0);
    expect(run.timeouts).toHaveLength(maxSyncInputSpellings + 1);
    // The rest of the 50 s timer covers creating, starting and removing the
    // container.
    expect(worst).toBeLessThanOrEqual(41);
    expect(run.timeouts).toEqual([4, 8, 8, 8, 8]);

    const single = await runSyncLookup(["chapter.tex"]);
    expect(single.timeouts).toEqual([4, 10]);
  });

  it("reads a bounded prefix of a long merged answer and marks it truncated", async () => {
    const root = await mkdtemp(join(tmpdir(), "pdf-sync-"));
    try {
      const block = (page: number) =>
        `SyncTeX result begin\nOutput:result.pdf\nPage:${page}\nx:1\ny:2\n${"Context:x\n".repeat(900)}SyncTeX result end\n`;
      const text = [1, 2, 3, 4].map(block).join("");
      expect(Buffer.byteLength(text)).toBeGreaterThan(maxSyncResultBytes);
      await writeFile(join(root, "source-map-result"), text);
      const result = await readSyncResult(root, query, new Set());
      expect(result.truncated).toBe(true);
      expect(result.locations.map(({ page }) => page)).toEqual([1, 2, 3]);

      await writeFile(join(root, "source-map-result"), block(1));
      expect(await readSyncResult(root, query, new Set())).toMatchObject({
        truncated: false,
        locations: [{ page: 1 }],
      });

      // Only a single-link regular file is read; a FIFO is refused at once.
      await link(join(root, "source-map-result"), join(root, "second-link"));
      await expect(readSyncResult(root, query, new Set())).rejects.toThrow(
        "Invalid SyncTeX response",
      );
      await rm(join(root, "second-link"));
      await rm(join(root, "source-map-result"));
      expect(
        spawnSync("mkfifo", [join(root, "source-map-result")]).status,
      ).toBe(0);
      await expect(readSyncResult(root, query, new Set())).rejects.toThrow(
        "Invalid SyncTeX response",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
