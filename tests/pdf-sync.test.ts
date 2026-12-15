import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  canonicalSyncInputPath,
  maxSyncInputSpellings,
  parseSyncResult,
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
${inputs.map((input, index) => `Output:/work/pdf/result.pdf
Input:${input}
Line:${index + 1}
Column:1
`).join("")}SyncTeX result end
`;
}

function lookupRecordedInputs(path: string, inputs: string[]) {
  const result = spawnSync("awk", [syncInputLookupProgram], {
    input: inputs.map((input, index) => `Input:${index + 1}:${input}\n`).join(""),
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
    expect(lookupRecordedInputs(path, [`./${path}`, "dir\\name\t.tex"])).toEqual(
      [`./${path}`],
    );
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

  it("queries every recorded spelling and merges their locations", async () => {
    const root = await mkdtemp(join(tmpdir(), "pdf-sync-"));
    try {
      const work = join(root, "work");
      const bin = join(root, "bin");
      await Promise.all(
        ["input", "pdf", "output"].map((name) =>
          mkdir(join(work, name), { recursive: true }),
        ),
      );
      await mkdir(bin);
      const recorded = [
        `${work}/input/./chapter.tex`,
        "./parts/chapter.tex",
        "./chapter.tex",
      ];
      await writeFile(
        join(work, "pdf/result.synctex.gz"),
        gzipSync(
          recorded.map((input, index) => `Input:${index + 1}:${input}\n`).join(""),
        ),
      );
      // The fake CLI reports one location per queried spelling.
      await writeFile(
        join(bin, "synctex"),
        `#!/bin/sh
printf '%s\\n' "$3" >> "${root}/queries"
case "$3" in
  *"/input/./chapter.tex") page=1 ;;
  "10:0:./chapter.tex") page=2 ;;
  *) page=99 ;;
esac
printf 'SyncTeX result begin\\nOutput:result.pdf\\nPage:%s\\nx:10\\ny:20\\nSyncTeX result end\\n' "$page"
`,
      );
      await chmod(join(bin, "synctex"), 0o755);
      const query = {
        direction: "source_to_pdf",
        path: "chapter.tex",
        line: 10,
      } as const;
      const run = spawnSync(
        "/bin/sh",
        ["-ec", syncProgram.replaceAll("/work/", `${work}/`), "pdf-inspector", ...syncArguments(query)],
        {
          env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}` },
          encoding: "utf8",
        },
      );
      expect(run.status, run.stderr).toBe(0);
      expect((await readFile(join(root, "queries"), "utf8")).split("\n")).toEqual([
        `10:0:${work}/input/./chapter.tex`,
        "10:0:./chapter.tex",
        "",
      ]);
      expect(
        parseSyncResult(
          await readFile(join(work, "output/source-map-result"), "utf8"),
          query,
          new Set(),
        ),
      ).toMatchObject({
        state: "candidate",
        locations: [
          { page: 1, x: 10, y: 20 },
          { page: 2, x: 10, y: 20 },
        ],
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
