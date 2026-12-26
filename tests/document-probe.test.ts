import {
  DOCUMENT_CHECKER_VERSION,
  documentProbeSchema,
} from "../packages/contracts/src/index.js";
import { documentProbeFontReportPrefix } from "../packages/contracts/src/document-probe-fonts.js";
import { rendererMcpToolDefinitions } from "../packages/contracts/src/renderer-mcp-definitions.js";
import {
  documentProbeFingerprint,
  RendererDatabase,
} from "@latex-renderer/database";
import { DEFAULT_RESOURCE_LIMITS } from "@latex-renderer/shared";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { loadWorkerConfig } from "../apps/renderer-worker/src/config.js";
import { modelReadableContent } from "../apps/remote-mcp/src/mcp-tool-output.js";
import * as rendererStage from "../apps/renderer-worker/src/renderer-stage.js";
import {
  documentProbeSource,
  processDocumentProbe,
} from "../apps/renderer-worker/src/pdf-inspection.js";
import {
  RendererDocumentEnvironment,
  RendererEnvironment,
} from "../packages/renderer-core/src/index.js";
import { documentProbeEvidence } from "../packages/renderer-core/src/document-requirements.js";

const probeOperation = "probe_document_requirements";
const { outputSchema } = rendererMcpToolDefinitions(1)[probeOperation];
const bold = { postScriptName: "LMRoman10-Bold", characters: "A字\uFE0F🙂A" };
const missing = { postScriptName: "Missing-Italic", characters: "Z" };
const textFaceForMath = { ...bold, math: true };
const mathFace = { postScriptName: "LatinModernMath-Regular", math: true };

describe("isolated document requirements probe", () => {
  it("generates a bounded synthetic Japanese and mathematics fixture", () => {
    const source = documentProbeSource(
      documentProbeSchema.parse({
        engine: "lualatex",
        japanese: true,
        font: "Harano Aji Mincho",
        mathFont: "Latin Modern Math",
        packages: ["amsmath", "amsmath"],
      }),
    );
    expect(source.match(/usepackage\{amsmath\}/g)).toHaveLength(1);
    expect(source).toContain(String.raw`\setmainjfont{Harano Aji Mincho}`);
    expect(source).toContain(String.raw`\setmathfont{Latin Modern Math}`);
    expect(source).toContain("日本語");
  });

  it("rejects TeX markup in names and engine settings outside the fixture contract", () => {
    expect(
      documentProbeSchema.safeParse({
        engine: "lualatex",
        documentClass: String.raw`article}\input{other`,
      }).success,
    ).toBe(false);
    expect(
      documentProbeSchema.safeParse({
        engine: "pdflatex",
        font: "Harano Aji Mincho",
      }).success,
    ).toBe(false);
  });

  it("publishes the length of a font name without its character pattern", () => {
    const name = { type: "string", minLength: 1, maxLength: 100 };
    const { properties } = documentProbeSchema.toJSONSchema({
      io: "input",
      unrepresentable: "any",
    });
    expect(properties).toMatchObject({ font: name, mathFont: name });
    expect(properties?.font).not.toHaveProperty("pattern");
    for (const [font, success] of [
      ["あ".repeat(100), true],
      ["あ".repeat(101), false],
      ["Name{x}", false],
    ] as const)
      expect(
        documentProbeSchema.safeParse({ engine: "lualatex", font }).success,
      ).toBe(success);
    expect(
      documentProbeSchema.safeParse({ engine: "lualatex", font: "Name{x}" })
        .error?.issues[0],
    ).toMatchObject({
      path: ["font"],
      message: expect.stringContaining("letters, digits") as unknown,
    });
  });

  it("bounds face and character requests and puts only numbers into the glyph fixture", () => {
    for (const fontFaces of [
      Array.from({ length: 5 }, () => bold),
      [{ ...bold, characters: "A".repeat(33) }],
      [{ ...bold, postScriptName: 'Bad";os.execute' }],
    ])
      expect(
        documentProbeSchema.safeParse({ engine: "lualatex", fontFaces })
          .success,
      ).toBe(false);
    const source = documentProbeSource(
      documentProbeSchema.parse({
        engine: "lualatex",
        fontFaces: [{ ...bold, characters: String.raw`%{}\#` + "\u0301🙂" }],
      }),
    );
    expect(source).toContain(
      String.raw`\font\DocumentProbeFont={name:LMRoman10-Bold}`,
    );
    expect(source).toContain("ipairs({37,123,125,92,-1,-1,128578})");
    expect(source).not.toContain("metadata.math");
  });

  it("leaves math unchecked for an old font report without math evidence", () => {
    const input = documentProbeSchema.parse({
      engine: "lualatex",
      fontFaces: [mathFace],
    });
    expect(
      documentProbeEvidence(
        { status: "ready", result_code: `${documentProbeFontReportPrefix}L` },
        input,
      ),
    ).toMatchObject({
      outcome: "compiled",
      fontFaces: [{ load: "loaded", mathSupport: "not_checked" }],
    });
  });

  it("reports math evidence alongside face loading in MCP text", () => {
    const evidence = documentProbeEvidence(
      { status: "ready", result_code: `${documentProbeFontReportPrefix}L:M` },
      documentProbeSchema.parse({
        engine: "lualatex",
        fontFaces: [{ postScriptName: bold.postScriptName, math: true }],
      }),
    );
    const [content] = modelReadableContent("en", probeOperation, { evidence });
    if (content?.type !== "text") throw new Error("Expected MCP text output");
    expect(content.text).toContain(
      'Font face "LMRoman10-Bold" (loaded). OpenType MATH data missing.',
    );
  });

  it("decodes failed and unverified face loads separately", () => {
    const unverified = { postScriptName: "Unverified-Italic", characters: "A" };
    const input = documentProbeSchema.parse({
      engine: "lualatex",
      fontFaces: [missing, unverified],
    });
    const evidence = documentProbeEvidence(
      { status: "ready", result_code: `${documentProbeFontReportPrefix}F,U` },
      input,
    );
    expect(evidence).toEqual({
      version: 1,
      outcome: "compiled",
      fontFaces: [
        {
          postScriptName: missing.postScriptName,
          load: "load_failed",
          glyphs: [{ codePoint: "U+005A", outcome: "not_checked" }],
        },
        {
          postScriptName: unverified.postScriptName,
          load: "not_checked",
          glyphs: [{ codePoint: "U+0041", outcome: "not_checked" }],
        },
      ],
    });
  });

  it.each([
    {
      name: "validated synthetic PDF",
      exitCode: 0,
      pdf: "%PDF-1.7\n",
      outcome: "compiled",
      code: "DOCUMENT_PROBE_COMPILED",
    },
    {
      name: "exact face with rendered, missing and unchecked glyphs plus a failed face",
      fontFaces: [bold, missing],
      exitCode: 0,
      pdf: "%PDF-1.7\n",
      fontLog: "LR-FONT-PROBE-1 0 LGMUM\nLR-FONT-PROBE-1 1 F\n",
      outcome: "compiled",
      code: "DOCUMENT_PROBE_COMPILED",
      fontResults: [
        {
          postScriptName: bold.postScriptName,
          load: "loaded",
          glyphs: [
            { codePoint: "U+0041", outcome: "rendered" },
            { codePoint: "U+5B57", outcome: "not_checked" },
            { codePoint: "U+FE0F", outcome: "not_checked" },
            { codePoint: "U+1F642", outcome: "missing_glyph" },
          ],
        },
        {
          postScriptName: missing.postScriptName,
          load: "load_failed",
          glyphs: [{ codePoint: "U+005A", outcome: "not_checked" }],
        },
      ],
    },
    {
      name: "a missing standalone glyph also used in an unchecked sequence",
      fontFaces: [{ ...bold, characters: "AA\u0301" }],
      exitCode: 0,
      pdf: "%PDF-1.7\n",
      fontLog: "LR-FONT-PROBE-1 0 LMU\n",
      sourcePoints: "ipairs({65,-1})",
      outcome: "compiled",
      code: "DOCUMENT_PROBE_COMPILED",
      fontResults: [
        {
          postScriptName: bold.postScriptName,
          load: "loaded",
          glyphs: [
            {
              codePoint: "U+0041",
              outcome: "missing_glyph",
              sequenceCoverage: "not_checked",
            },
            {
              codePoint: "U+0301",
              outcome: "not_checked",
              sequenceCoverage: "not_checked",
            },
          ],
        },
      ],
    },
    {
      name: "OpenType MATH independently of a successful font load and glyph render",
      fontFaces: [textFaceForMath, mathFace, { ...missing, math: true }],
      exitCode: 0,
      pdf: "%PDF-1.7\n",
      fontLog:
        "LR-FONT-PROBE-1 0 LGMUM:M\nLR-FONT-PROBE-1 1 L:P\nLR-FONT-PROBE-1 2 F\n",
      outcome: "compiled",
      code: "DOCUMENT_PROBE_COMPILED",
      fontResults: [
        {
          postScriptName: bold.postScriptName,
          load: "loaded",
          mathSupport: "missing",
          glyphs: [
            { codePoint: "U+0041", outcome: "rendered" },
            { codePoint: "U+5B57", outcome: "not_checked" },
            { codePoint: "U+FE0F", outcome: "not_checked" },
            { codePoint: "U+1F642", outcome: "missing_glyph" },
          ],
        },
        {
          postScriptName: mathFace.postScriptName,
          load: "loaded",
          mathSupport: "present",
          glyphs: [],
        },
        {
          postScriptName: missing.postScriptName,
          load: "load_failed",
          mathSupport: "not_checked",
          glyphs: [{ codePoint: "U+005A", outcome: "not_checked" }],
        },
      ],
    },
    {
      name: "incomplete final face evidence",
      fontFaces: [{ ...missing, math: true }],
      exitCode: 0,
      pdf: "%PDF-1.7\n",
      fontLog: "LR-FONT-PROBE-1 0 L:P\n",
      outcome: "compiled",
      code: "DOCUMENT_PROBE_COMPILED",
    },
    {
      name: "engine without exact face verification",
      engine: "xelatex" as const,
      fontFaces: [{ ...missing, math: true }],
      exitCode: 0,
      pdf: "%PDF-1.7\n",
      fontLog: "LR-FONT-PROBE-1 0 LG:P\n",
      outcome: "compiled",
      code: "DOCUMENT_PROBE_COMPILED",
    },
    {
      name: "missing class",
      fontFaces: [missing],
      exitCode: 12,
      log: "/work/input/main.tex:1: LaTeX Error: File `missing.cls' not found.\n",
      fontLog: "LR-FONT-PROBE-1 0 LG\n",
      outcome: "missing_import",
      code: "DOCUMENT_PROBE_MISSING_IMPORT",
    },
    {
      name: "missing package",
      exitCode: 12,
      log: "! LaTeX Error: File `missing.sty' not found.\n",
      outcome: "missing_import",
      code: "DOCUMENT_PROBE_MISSING_IMPORT",
    },
    {
      name: "multiline font load error",
      exitCode: 12,
      log: '/work/input/main.tex:3: Package fontspec Error:\n(fontspec) The font "Missing Font"\n(fontspec) cannot be found.\n',
      outcome: "load_failed",
      code: "DOCUMENT_PROBE_DID_NOT_COMPILE",
    },
    {
      name: "engine incompatible with fontspec",
      engine: "pdflatex" as const,
      exitCode: 12,
      log: "/tex/fontspec.sty:1: Fatal Package fontspec Error: The fontspec package requires either XeTeX or\n(fontspec) LuaTeX.\n",
      outcome: "incompatible_engine",
      code: "DOCUMENT_PROBE_INCOMPATIBLE_ENGINE",
    },
    {
      name: "engine incompatible with a Japanese class dependency",
      engine: "xelatex" as const,
      exitCode: 12,
      log: "! Package luatexja-core Error: This package requires Lua(HB)(La)TeX.\n",
      outcome: "incompatible_engine",
      code: "DOCUMENT_PROBE_INCOMPATIBLE_ENGINE",
    },
    {
      name: "unrelated compile error",
      exitCode: 12,
      log: "/work/input/main.tex:4: Undefined control sequence.\n",
      outcome: "not_checked",
      code: "DOCUMENT_PROBE_DID_NOT_COMPILE",
    },
    {
      name: "Docker start failure",
      exitCode: 125,
      log: "! LaTeX Error: File `missing.sty' not found.\n",
      outcome: "not_checked",
      code: "DOCUMENT_PROBE_DID_NOT_COMPILE",
    },
    {
      name: "invalid PDF after a successful exit",
      exitCode: 0,
      pdf: "invalid\n",
      outcome: "not_checked",
      code: "PDF_MAGIC_INVALID",
    },
    {
      name: "Runtime compile timeout",
      fontFaces: [{ ...missing, math: true }],
      exitCode: 81,
      outcome: "not_checked",
      code: "DOCUMENT_PROBE_TIMEOUT",
    },
    {
      name: "worker timeout with a late successful exit",
      exitCode: 0,
      timedOut: true,
      outcome: "not_checked",
      code: "DOCUMENT_PROBE_TIMEOUT",
    },
    {
      name: "Runtime memory limit",
      exitCode: 84,
      outcome: "not_checked",
      code: "RENDERER_MEMORY_LIMIT",
    },
    {
      name: "a request queued by a previous checker version",
      exitCode: 0,
      storedCheckerVersion: DOCUMENT_CHECKER_VERSION - 1,
      outcome: "not_checked",
      code: "DOCUMENT_PROBE_CHECKER_CHANGED",
    },
  ])("returns probe evidence for $name and cleans up", async (scenario) => {
    const root = await mkdtemp(join(tmpdir(), "document-probe-budget-"));
    const db = new RendererDatabase(":memory:");
    try {
      db.migrate();
      const timestamp = new Date().toISOString();
      db.users.insertInvitation({
        id: "user_probe",
        email: null,
        displayName: "Probe owner",
        role: "user",
        createdBy: "fixture",
        timestamp,
      });
      const image = "sha256:" + "d".repeat(64);
      for (const [key, value] of Object.entries({
        DATABASE_PATH: ":memory:",
        STORAGE_ROOT: root,
        RENDERER_IMAGE: image,
        RENDERER_SECCOMP_PROFILE: "fixture-only",
        WORKER_ID: "probe-worker",
      }))
        vi.stubEnv(key, value);
      const config = { ...loadWorkerConfig(), minFreeStorageBytes: 0 };
      const input = documentProbeSchema.parse({
        engine: scenario.engine ?? "lualatex",
        fontFaces: scenario.fontFaces,
      });
      const environment = new RendererDocumentEnvironment(
        db,
        root,
        image,
        new RendererEnvironment(root, image, DEFAULT_RESOURCE_LIMITS, 100),
        () => {
          throw new Error("Synthetic probes do not read saved sources");
        },
      );
      const poll = () => {
        const result = environment.documentProbe("user_probe", input);
        return outputSchema.parse({
          success: true,
          operation: probeOperation,
          result,
        }).result;
      };
      const queued = poll();
      if (!queued?.probeId) throw new Error("Probe was not queued");
      const pendingFaces = input.fontFaces?.map(({ postScriptName, math }) => ({
        postScriptName,
        load: "not_checked",
        ...(math === true && { mathSupport: "not_checked" }),
      }));
      expect(queued).toMatchObject({
        checkerVersion: DOCUMENT_CHECKER_VERSION,
        state: "queued",
        code: null,
        evidence: { version: 1, outcome: "not_checked", reason: "queued" },
      });
      if (scenario.storedCheckerVersion !== undefined) {
        db.raw
          .prepare("UPDATE document_probes SET input_json=? WHERE id=?")
          .run(
            JSON.stringify({
              checkerVersion: scenario.storedCheckerVersion,
              input,
            }),
            queued.probeId,
          );
      }
      const claim = db.documentProbes.claim(config.workerId, timestamp);
      if (!claim) throw new Error("Probe was not claimed");
      expect(poll()?.evidence).toMatchObject({
        version: 1,
        outcome: "not_checked",
        reason: "running",
        ...(pendingFaces ? { fontFaces: pendingFaces } : {}),
      });
      const run = vi
        .spyOn(rendererStage, "runRendererStage")
        .mockImplementationOnce(
          async (_db, _config, _job, directory, output) => {
            if (scenario.sourcePoints !== undefined)
              expect(
                await readFile(join(directory, "main.tex"), "utf8"),
              ).toContain(scenario.sourcePoints);
            if (scenario.log !== undefined)
              await writeFile(join(output, "compile.log"), scenario.log);
            if (scenario.fontLog !== undefined)
              await writeFile(join(output, "main.log"), scenario.fontLog);
            if (scenario.pdf !== undefined)
              await writeFile(join(output, "result.pdf"), scenario.pdf);
            return {
              exitCode: scenario.exitCode,
              timedOut: scenario.timedOut ?? false,
              stderr: "",
            };
          },
        );
      await processDocumentProbe(db, config, claim);
      expect(run).toHaveBeenCalledTimes(
        scenario.storedCheckerVersion === undefined ? 1 : 0,
      );
      const completed = poll();
      expect(completed).toMatchObject({
        probeId: queued.probeId,
        requestFingerprint: queued.requestFingerprint,
        runtimeDigest: image,
        input,
        scope: "isolated_synthetic_document",
        state: scenario.outcome === "compiled" ? "ready" : "failed",
        code: scenario.code,
      });
      expect(completed?.evidence).toMatchObject({
        version: 1,
        outcome: scenario.outcome,
        ...(scenario.outcome === "not_checked"
          ? { reason: scenario.code }
          : {}),
        ...(pendingFaces
          ? {
              fontFaces:
                scenario.fontResults ??
                pendingFaces.map((face) => ({
                  ...face,
                  glyphs: [{ codePoint: "U+005A", outcome: "not_checked" }],
                })),
            }
          : {}),
      });
      if (!input.fontFaces)
        expect(completed?.evidence.fontFaces).toBeUndefined();
      expect(db.jobs.countActive()).toBe(0);
      await expect(
        stat(join(root, "pdf-inspections", queued.probeId)),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      db.close();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keys results by Runtime, requirements, and checker version and fences completion", () => {
    const db = new RendererDatabase(":memory:");
    try {
      db.migrate();
      const time = "2026-11-26T00:00:00.000Z";
      db.users.insertInvitation({
        id: "user_fixture",
        email: "fixture@example.test",
        displayName: "Fixture",
        role: "admin",
        createdBy: "fixture",
        timestamp: time,
      });
      const input = documentProbeSchema.parse({ engine: "lualatex" });
      const first = db.documentProbes.request(
        "user_fixture",
        "runtime-one",
        input,
        time,
      );
      expect(
        db.documentProbes.request("user_fixture", "runtime-one", input, time)
          .id,
      ).toBe(first.id);
      const previousVersion = DOCUMENT_CHECKER_VERSION - 1;
      const oldFingerprint = documentProbeFingerprint(
        "runtime-one",
        input,
        previousVersion,
      );
      db.raw
        .prepare(
          `UPDATE document_probes SET status='ready', result_code='DOCUMENT_PROBE_COMPILED',
         fingerprint=?, input_json=? WHERE id=?`,
        )
        .run(
          oldFingerprint,
          JSON.stringify({ checkerVersion: previousVersion, input }),
          first.id,
        );
      const replacement = db.documentProbes.request(
        "user_fixture",
        "runtime-one",
        input,
        time,
      );
      expect(replacement).toMatchObject({
        fingerprint: first.fingerprint,
        status: "queued",
      });
      expect(replacement.id).not.toBe(first.id);
      expect(replacement.fingerprint).not.toBe(oldFingerprint);
      expect(
        db.raw
          .prepare("SELECT id FROM document_probes WHERE id=?")
          .get(first.id),
      ).toBeUndefined();
      expect(
        db.documentProbes.request("user_fixture", "runtime-two", input, time)
          .fingerprint,
      ).not.toBe(replacement.fingerprint);
      const otherEngine = db.documentProbes.request(
        "user_fixture",
        "runtime-one",
        documentProbeSchema.parse({ engine: "xelatex" }),
        time,
      );
      expect(otherEngine.id).not.toBe(first.id);
      expect(otherEngine.fingerprint).not.toBe(first.fingerprint);
      const fingerprints = [
        bold,
        { ...bold, characters: "B" },
        missing,
        textFaceForMath,
      ].map(
        (face) =>
          db.documentProbes.request(
            "user_fixture",
            "runtime-one",
            documentProbeSchema.parse({
              engine: "lualatex",
              fontFaces: [face],
            }),
            time,
          ).fingerprint,
      );
      expect(new Set([first.fingerprint, ...fingerprints]).size).toBe(5);
      const claimed = db.documentProbes.claim("worker-one", time);
      if (!claimed) throw new Error("Probe was not claimed");
      expect(db.documentProbes.claim("worker-two", time)).toBeUndefined();
      db.documentProbes.finish(claimed.id, "worker-two", "wrong", "failed");
      expect(db.documentProbes.running()?.id).toBe(claimed.id);
      db.documentProbes.finish(
        claimed.id,
        "worker-one",
        "DOCUMENT_PROBE_COMPILED",
        "ready",
      );
      expect(db.documentProbes.running()).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
