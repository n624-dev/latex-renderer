import { describe, expect, it } from "vitest";
import { parseCompileLog, parseRecorder } from "./index.js";

describe("compile log parser", () => {
  it("reads the broken command from TeX context and keeps the physical log line", () => {
    const log = [
      "! Undefined control sequence.",
      "l.17 \\section{Title}\\unknownmacro",
      "                              {argument}",
      "! Emergency stop.",
      "l.19 \\end{document}",
    ].join("\r\n");
    expect(parseCompileLog(log, 12).errors).toMatchObject([
      {
        line: 17,
        logLine: 1,
        message: "Undefined control sequence. \\unknownmacro",
      },
      {
        line: 19,
        logLine: 4,
        message: expect.stringContaining("where TeX stopped") as unknown,
      },
    ]);
  });

  it("uses the start of the environment instead of the closing document", () => {
    const log = [
      "/work/input/parts/a.tex:39: LaTeX Error: \\begin{itemize} on input line 12 ended by \\end{document}.",
      "l.39 \\end{document}",
    ].join("\n");
    expect(parseCompileLog(log, 12).errors[0]).toMatchObject({
      file: "parts/a.tex",
      line: 12,
      logLine: 1,
    });
  });

  it("distinguishes an unknown opening brace from a known end", () => {
    const log = [
      "Runaway argument?",
      "{Unfinished title \\par \\begin {document}",
      "! File ended while scanning use of \\title.",
      "<inserted text>",
      "                \\par",
      "<*> /work/input/main.tex",
    ].join("\n");
    expect(parseCompileLog(log, 12).errors).toMatchObject([
      {
        line: null,
        logLine: 3,
        message: expect.stringContaining("no opening line") as unknown,
      },
    ]);
    expect(
      parseCompileLog("Runaway argument?\n{Text\nl.51 \\end{document}", 12)
        .errors[0],
    ).toMatchObject({
      line: 51,
      message: expect.stringContaining("where TeX stopped") as unknown,
    });
    expect(
      parseCompileLog(
        "! Emergency stop.\n(\\end occurred inside a group at level 1)\n### simple group (level 1) entered at line 9",
        12,
      ).errors[0],
    ).toMatchObject({ line: 9 });
  });

  it("keeps the missing file with the input location and skips the fatal summary", () => {
    const log =
      "/work/input/main.tex:4: LaTeX Error: File `missing.sty' not found.\n/work/input/main.tex:4:  ==> Fatal error occurred, no output PDF file produced!";
    expect(parseCompileLog(log, 12).errors).toMatchObject([
      {
        file: "main.tex",
        line: 4,
        message: "LaTeX Error: File `missing.sty' not found.",
      },
    ]);
  });

  it("preserves dot-heavy recorder names without permitting parent components", () => {
    expect(
      parseRecorder(
        [
          "INPUT /work/input/..draft/main.tex",
          "INPUT /work/input/chapter..v2.tex",
          "INPUT ../outside.tex",
          "INPUT chapters/../../outside.tex",
          "INPUT /etc/passwd",
          "OUTPUT /work/output/..draft/main.aux",
        ].join("\n"),
      ),
    ).toEqual({
      inputs: ["..draft/main.tex", "chapter..v2.tex"],
      outputs: ["..draft/main.aux"],
      inputsOmitted: 0,
      outputsOmitted: 0,
    });
  });
  it("counts distinct recorder paths left out by the list limit", () => {
    const name = (i: number) => `f${String(i).padStart(4, "0")}.tex`;
    const result = parseRecorder(
      [
        ...Array.from(
          { length: 5_002 },
          (_, i) => `INPUT /work/input/${name(i)}`,
        ),
        `INPUT /work/input/${name(0)}`,
        ...Array.from(
          { length: 5_000 },
          (_, i) => `OUTPUT /work/output/${name(i)}`,
        ),
      ].join("\n"),
    );
    expect(result.inputs).toHaveLength(5_000);
    expect(result.inputs.at(-1)).toBe(name(4_999));
    expect(result.inputsOmitted).toBe(2);
    expect(result.outputs).toHaveLength(5_000);
    expect(result.outputsOmitted).toBe(0);
  });
  it("extracts file, line, and message without a backtracking expression", () => {
    expect(
      parseCompileLog(
        "/work/input/main.tex:164: Paragraph ended before the command completed.",
        1,
      ).errors,
    ).toEqual([
      {
        file: "main.tex",
        line: 164,
        logLine: 1,
        message: "Paragraph ended before the command completed.",
      },
    ]);
  });

  it("handles a long malformed diagnostic as ordinary text", () => {
    const result = parseCompileLog(`.tex:0:${" ".repeat(100_000)}`, 1);
    expect(result.errors).toEqual([
      {
        file: "main.tex",
        line: null,
        message: "Compilation failed with exit code 1",
      },
    ]);
  });

  it("preserves supported TeX source filenames and their compiler line numbers", () => {
    const result = parseCompileLog(
      [
        "/work/input/styles/my package.sty:7: Undefined control sequence.",
        "/work/input/classes/custom.cls:12: Missing } inserted.",
        "/work/input/chapters/CHAPTER.TEX:43: Extra alignment tab.",
        "/work/input/chapters/chapter..v2.tex:8: Illegal parameter number.",
      ].join("\n"),
      1,
    );
    expect(result.errors).toEqual([
      {
        file: "styles/my package.sty",
        line: 7,
        logLine: 1,
        message: "Undefined control sequence.",
      },
      {
        file: "classes/custom.cls",
        line: 12,
        logLine: 2,
        message: "Missing } inserted.",
      },
      {
        file: "chapters/CHAPTER.TEX",
        line: 43,
        logLine: 3,
        message: "Extra alignment tab.",
      },
      {
        file: "chapters/chapter..v2.tex",
        line: 8,
        logLine: 4,
        message: "Illegal parameter number.",
      },
    ]);
  });

  it.each([
    [
      "main.bbl",
      15,
      "Misplaced alignment tab character &.",
      "l.15 \\newblock Research &",
      "refs.bib",
    ],
    [
      "main.toc",
      3,
      "Missing $ inserted.",
      "l.3 ...ntents line {section}{a_",
      "the TeX files",
    ],
    [
      "main.aux",
      8,
      "Undefined control sequence.",
      "l.8 \\newlabel{x}{{\\broken",
      "the TeX files",
      " \\broken",
    ],
    [
      "chapters/one.aux",
      2,
      "Extra }, or forgotten \\endgroup.",
      "l.2 }",
      "chapters/one.tex",
    ],
  ])(
    "reports an error in the generated %s with its origin",
    (file, line, message, context, origin, command = "") => {
      const log = [
        "Run number 1 of rule 'bibtex main'",
        "Database file #1: refs.bib",
        "Run number 2 of rule 'lualatex'",
        "(/work/input/main.tex (./chapters/one.tex)",
        `(/work/output/${file}`,
        `/work/output/${file}:${line}: ${message}`,
        context,
        "",
        `/work/output/${file}:${line}:  ==> Fatal error occurred, no output PDF file produced!`,
        "Latexmk: Errors, so I did not complete making targets",
      ].join("\n");
      expect(parseCompileLog(log, 12).errors).toEqual([
        {
          file,
          line,
          logLine: 6,
          texPass: { number: 2, isFinal: true },
          message: `${message}${command} This file is generated from ${origin}. Correct the text there.`,
        },
      ]);
    },
  );

  it("names Biber's data source, and no file when none is logged", () => {
    const error = [
      "Run number 2 of rule 'pdflatex'",
      "/work/output/main.bbl:9: Missing $ inserted.",
    ];
    const biber =
      "INFO - Found BibTeX data source '/work/input/bib/all works.bib'";
    expect(
      parseCompileLog([biber, ...error].join("\n"), 12).errors[0]?.message,
    ).toContain("generated from bib/all works.bib.");
    expect(parseCompileLog(error.join("\n"), 12).errors[0]?.message).toContain(
      "generated from the .bib files.",
    );
  });

  it("reports errors in supplied and TeX distribution files of any type", () => {
    const log = [
      "Run number 1 of rule 'pdflatex'",
      "/work/input/main.bbl:4: Missing $ inserted.",
      "./figures/my plot.tikz:7: Missing number, treated as zero.",
      "data/table.dat:2: Misplaced \\cr.",
      "/usr/share/texmf-dist/tex/latex/base/t1enc.def:30: LaTeX Error: Too late.",
      "/usr/share/texmf-dist/tex/latex/demo/demo.cfg:5: Missing } inserted.",
    ].join("\n");
    expect(
      parseCompileLog(log, 1).errors.map(({ file, line, message }) => [
        file,
        line,
        message,
      ]),
    ).toEqual([
      ["main.bbl", 4, "Missing $ inserted."],
      ["./figures/my plot.tikz", 7, "Missing number, treated as zero."],
      ["data/table.dat", 2, "Misplaced \\cr."],
      [
        "/usr/share/texmf-dist/tex/latex/base/t1enc.def",
        30,
        "LaTeX Error: Too late.",
      ],
      [
        "/usr/share/texmf-dist/tex/latex/demo/demo.cfg",
        5,
        "Missing } inserted.",
      ],
    ]);
  });

  it("does not take other positions in the log for TeX errors", () => {
    const result = parseCompileLog(
      [
        "/usr/share/perl5/Tool.pm:12: notice",
        "Run number 1 of rule 'lualatex'",
        "/usr/share/texmf-dist/tex/luatex/demo.lua:12: in function 'load'",
        "\t/work/input/demo.lua:3: in main chunk",
        "(./notes.dat:3: text",
        "Checked at 12:30: done",
        "see main.bbl:3: text",
        "https://example.com:443: text",
        "LaTeX Warning: Citation `main.bbl:3: key' undefined on input line 4.",
      ].join("\n"),
      0,
    );
    expect(result.errors).toEqual([]);
    expect(result.warnings).toMatchObject([{ line: 4 }]);
  });

  it("uses the actual entrypoint for a fallback error", () => {
    expect(
      parseCompileLog("No structured error", 1, "docs/thesis.tex").errors,
    ).toEqual([
      {
        file: "docs/thesis.tex",
        line: null,
        message: "Compilation failed with exit code 1",
      },
    ]);
  });

  it("uses a stage-specific fallback when a timeout has no file-line error", () => {
    expect(
      parseCompileLog(
        "renderer: PDF preview timed out",
        82,
        "docs/thesis.tex",
        "The PDF preview stage timed out",
      ).errors,
    ).toEqual([
      {
        file: "docs/thesis.tex",
        line: null,
        message: "The PDF preview stage timed out",
      },
    ]);
  });

  it("keeps TeX errors that have no file and line prefix", () => {
    const result = parseCompileLog(
      [
        "! I can't find file `main.tex'.",
        "<*> /work/input/main.tex",
        "! Emergency stop.",
        "!  ==> Fatal error occurred, no output PDF file produced!",
      ].join("\n"),
      12,
      "docs/thesis.tex",
    );
    expect(result.errors).toEqual([
      {
        file: "docs/thesis.tex",
        line: null,
        logLine: 1,
        message: "I can't find file `main.tex'.",
      },
      {
        file: "docs/thesis.tex",
        line: null,
        logLine: 3,
        message: "Emergency stop. The log gives no opening line.",
      },
    ]);
    expect(result.coverage).toMatchObject({ errorsOmitted: 0 });
  });

  it("does not repeat an unprefixed error that a file-line error already reported", () => {
    const result = parseCompileLog(
      [
        "Run number 1 of rule 'pdflatex'",
        "/work/input/main.tex:5: Undefined control sequence.",
        "/work/input/main.tex:5: Emergency stop.",
        "! Emergency stop.",
        "! Undefined control sequence.",
        "! TeX capacity exceeded, sorry [input stack size=10000].",
        "!  ==> Fatal error occurred, no output PDF file produced!",
      ].join("\n"),
      12,
    );
    expect(result.errors).toEqual([
      {
        file: "main.tex",
        line: 5,
        logLine: 2,
        message: "Undefined control sequence.",
        texPass: { number: 1, isFinal: true },
      },
      {
        file: "main.tex",
        line: 5,
        logLine: 3,
        message:
          "Emergency stop. This is where TeX stopped. The opening line is unknown.",
        texPass: { number: 1, isFinal: true },
      },
      {
        file: "main.tex",
        line: null,
        logLine: 6,
        message: "TeX capacity exceeded, sorry [input stack size=10000].",
        texPass: { number: 1, isFinal: true },
      },
    ]);
    expect(result.coverage).toMatchObject({ errorsOmitted: 0 });
  });

  it("ignores trailing whitespace when matching an unprefixed error to a file-line error", () => {
    const result = parseCompileLog(
      [
        "/work/input/main.tex:5: Undefined control sequence. \t",
        "/work/input/main.tex:5: Emergency stop.",
        "! Undefined control sequence.",
        "! Emergency stop.  ",
        "! Missing $ inserted.  ",
      ].join("\n"),
      12,
    );
    expect(result.errors).toEqual([
      {
        file: "main.tex",
        line: 5,
        logLine: 1,
        message: "Undefined control sequence. \t",
      },
      {
        file: "main.tex",
        line: 5,
        logLine: 2,
        message:
          "Emergency stop. This is where TeX stopped. The opening line is unknown.",
      },
      {
        file: "main.tex",
        line: null,
        logLine: 5,
        message: "Missing $ inserted.",
      },
    ]);
    expect(result.coverage).toMatchObject({ errorsOmitted: 0 });
  });

  it("prefers an unprefixed TeX error over the fallback messages", () => {
    expect(
      parseCompileLog(
        "! Emergency stop.\n",
        12,
        "main.tex",
        "The renderer exited abnormally",
      ).errors,
    ).toEqual([
      {
        file: "main.tex",
        line: null,
        logLine: 1,
        message: "Emergency stop. The log gives no opening line.",
      },
    ]);
    for (const log of [
      "!  ==> Fatal error occurred, no output PDF file produced!",
      "! ",
      "!important is not a TeX error",
    ]) {
      expect(parseCompileLog(log, 12).errors).toEqual([
        {
          file: "main.tex",
          line: null,
          message: "Compilation failed with exit code 12",
        },
      ]);
    }
  });

  it("counts unprefixed errors against the shared error limit", () => {
    const result = parseCompileLog(
      [
        ...Array.from(
          { length: 199 },
          (_, index) => `main.tex:${index + 1}: error`,
        ),
        "! first unprefixed error",
        "! second unprefixed error",
        "! error",
        `! ${"x".repeat(2100)}`,
      ].join("\n"),
      1,
    );
    expect(result.errors).toHaveLength(200);
    expect(result.errors.at(-1)).toEqual({
      file: "main.tex",
      line: null,
      logLine: 200,
      message: "first unprefixed error",
    });
    expect(result.coverage).toMatchObject({
      errorsOmitted: 2,
      messagesTruncated: 0,
    });
    const truncated = parseCompileLog(`! ${"x".repeat(2100)}`, 1);
    expect(truncated.errors[0]).toMatchObject({
      message: "x".repeat(2000),
      messageTruncated: true,
    });
    expect(truncated.coverage).toMatchObject({ messagesTruncated: 1 });
  });

  it("caps errors and warnings independently", () => {
    const log = [
      ...Array.from(
        { length: 1000 },
        (_, index) => `main.tex:${index + 1}: error`,
      ),
      ...Array.from(
        { length: 1000 },
        () => "LaTeX Warning: undefined reference",
      ),
    ].join("\n");
    const result = parseCompileLog(log, 1);
    expect(result.errors).toHaveLength(200);
    expect(result.warnings).toHaveLength(500);
    expect(result.coverage).toMatchObject({
      scannedLines: 2000,
      errorsOmitted: 800,
      warningsOmitted: 500,
    });
    expect(result.errors.at(-1)?.line).toBe(200);
  });

  it("captures missing glyphs, multiline font warnings, and bibliography and conversion warnings", () => {
    const result = parseCompileLog(
      [
        "Missing character: There is no 字 in font Example!",
        "LaTeX Font Warning: Font shape unavailable",
        "(Font) using regular shape instead.",
        "WARN - Duplicate entry key: 'foo' in file 'refs.bib'",
        "Warning--empty publisher in Example",
        "dvipdfmx:warning: Font conversion warning",
        `main.tex:5: ${"x".repeat(2100)}`,
      ].join("\n"),
      0,
    );
    expect(result.success).toBe(true);
    expect(result.warnings.map((item) => item.type)).toEqual([
      "missing-character",
      "font-warning",
      "biber-warning",
      "bibtex-warning",
      "dvipdfmx-warning",
    ]);
    expect(result.warnings[1]?.message).toContain(
      "using regular shape instead",
    );
    expect(result.errors[0]).toMatchObject({
      logLine: 7,
      messageTruncated: true,
    });
    expect(result.coverage?.messagesTruncated).toBe(1);
  });

  it("locates bibliography and conversion problems reported by every supported engine path", () => {
    const result = parseCompileLog(
      [
        "Run number 1 of rule 'bibtex main'",
        "This is upBibTeX, Version 0.99d-j0.36-u1.30 (utf8.uptex)",
        "I couldn't open database file missing.bib",
        "---line 3 of file main.aux",
        " : \\bibdata{missing",
        "Repeated entry---line 8 of file refs.bib",
        "I found no \\bibstyle command---while reading file main.aux",
        "You can't pop an empty literal stack for entry foo",
        "while executing---line 12 of file custom.bst",
        'Warning--string name "acm" is undefined',
        "--line 21 of file refs.bib",
        'Warning--I didn\'t find a database entry for "absent"',
        "WARN - Duplicate entry key: 'foo' in file 'refs.bib', skipping ...",
        "ERROR - Error loading data source file 'other.bib'",
        "xdvipdfmx:warning: Could not find a glyph",
        'xdvipdfmx:fatal: Unable to open "figure.pdf".',
      ].join("\n"),
      12,
    );
    expect(
      result.errors.map(({ tool, file, line, logLine }) => [
        tool,
        file,
        line,
        logLine,
      ]),
    ).toEqual([
      ["bibtex", "main.aux", 3, 3],
      ["bibtex", "refs.bib", 8, 6],
      ["bibtex", "main.aux", null, 7],
      ["bibtex", "custom.bst", 12, 8],
      ["biber", "other.bib", null, 14],
      ["xdvipdfmx", "main.tex", null, 16],
    ]);
    expect(result.errors.map(({ message }) => message).slice(0, 4)).toEqual([
      "I couldn't open database file missing.bib",
      "Repeated entry---line 8 of file refs.bib",
      "I found no \\bibstyle command---while reading file main.aux",
      "You can't pop an empty literal stack for entry foo",
    ]);
    expect(
      result.warnings.map(({ type, file, line, logLine }) => [
        type,
        file,
        line,
        logLine,
      ]),
    ).toEqual([
      ["bibtex-warning", "refs.bib", 21, 10],
      ["bibtex-warning", null, null, 12],
      ["biber-warning", "refs.bib", null, 13],
      ["xdvipdfmx-warning", null, null, 15],
    ]);
  });

  it("does not read BibTeX positions from text printed during a TeX pass", () => {
    const result = parseCompileLog(
      [
        "Run number 1 of rule 'lualatex'",
        "Notes---line 4 of file notes.txt",
      ].join("\n"),
      0,
    );
    expect(result.errors).toEqual([]);
  });

  it("joins every line of kernel, module and package warnings and keeps a trailing input line", () => {
    const result = parseCompileLog(
      [
        "LaTeX Warning: You have requested package `style',",
        "               but the package provides `local'.",
        "",
        "    Indented document text after the blank line",
        "LaTeX Warning: Unused global option(s):",
        "    [draftmode].",
        "",
        "LaTeX hooks Warning: Hook 'example' is deprecated",
        "(hooks)              and will be removed on input line 9.",
        "Package hyperref Warning: Token not allowed in a PDF string (Unicode):",
        "(hyperref)                removing `math shift' on input line 42.",
        "LaTeX Font Warning: Font shape `TU/x/b/n' undefined",
        "(Font)              using `TU/x/m/n' instead on input line 7.",
        "[1] ordinary text on input line 99",
      ].join("\n"),
      0,
    );
    expect(
      result.warnings.map(({ type, line, logLine, message }) => [
        type,
        line,
        logLine,
        message,
      ]),
    ).toEqual([
      [
        "latex-warning",
        null,
        1,
        "LaTeX Warning: You have requested package `style', but the package provides `local'.",
      ],
      [
        "latex-warning",
        null,
        5,
        "LaTeX Warning: Unused global option(s): [draftmode].",
      ],
      [
        "latex-warning",
        9,
        8,
        "LaTeX hooks Warning: Hook 'example' is deprecated and will be removed on input line 9.",
      ],
      [
        "latex-warning",
        42,
        10,
        "Package hyperref Warning: Token not allowed in a PDF string (Unicode): removing `math shift' on input line 42.",
      ],
      [
        "font-warning",
        7,
        12,
        "LaTeX Font Warning: Font shape `TU/x/b/n' undefined using `TU/x/m/n' instead on input line 7.",
      ],
    ]);
  });

  it("preserves repeated undefined references and missing glyphs with their observed positions", () => {
    const reference = (line: number) =>
      "LaTeX Warning: Reference `eq:balance' on page 1 undefined on input line " +
      String(line) +
      ".";
    const missing =
      "Missing character: There is no 字 (U+5B57) in font Example!";
    const result = parseCompileLog(
      [
        reference(12),
        missing,
        reference(37),
        missing,
        "LaTeX Warning: There were undefined references.",
      ].join("\n"),
      0,
    );
    expect(result.success).toBe(true);
    expect(result.warnings).toEqual([
      {
        type: "latex-warning",
        file: null,
        line: 12,
        logLine: 1,
        message: reference(12),
      },
      {
        type: "missing-character",
        file: null,
        line: null,
        logLine: 2,
        message: missing,
      },
      {
        type: "latex-warning",
        file: null,
        line: 37,
        logLine: 3,
        message: reference(37),
      },
      {
        type: "missing-character",
        file: null,
        line: null,
        logLine: 4,
        message: missing,
      },
      {
        type: "latex-warning",
        file: null,
        line: null,
        logLine: 5,
        message: "LaTeX Warning: There were undefined references.",
      },
    ]);
  });

  it("distinguishes resolved first-pass warnings from warnings in the final pass", () => {
    const resolved =
      "LaTeX Warning: Reference `eq:later' on page 1 undefined on input line 10.";
    const persistent =
      "LaTeX Warning: Reference `eq:missing' on page 1 undefined on input line 15.";
    const result = parseCompileLog(
      [
        "Run number 1 of rule 'lualatex'",
        resolved,
        persistent,
        "Run number 2 of rule 'lualatex'",
        persistent,
      ].join("\n"),
      0,
    );
    expect(result.warnings).toMatchObject([
      {
        message: resolved,
        line: 10,
        logLine: 2,
        texPass: { number: 1, isFinal: false },
      },
      {
        message: persistent,
        line: 15,
        logLine: 3,
        texPass: { number: 1, isFinal: false },
      },
      {
        message: persistent,
        line: 15,
        logLine: 5,
        texPass: { number: 2, isFinal: true },
      },
    ]);
  });

  it("tracks a final TeX pass even after the warning cap is reached", () => {
    const result = parseCompileLog(
      [
        "Run number 1 of rule 'pdflatex'",
        ...Array<string>(500).fill("LaTeX Warning: undefined reference"),
        "Run number 2 of rule 'pdflatex'",
        "Output written on main.pdf (1 page).",
      ].join("\n"),
      0,
    );
    expect(result.warnings).toHaveLength(500);
    expect(result.warnings.at(-1)?.texPass).toEqual({
      number: 1,
      isFinal: false,
    });
    expect(result.coverage?.warningsOmitted).toBe(0);
  });

  it("keeps auxiliary tools and separate renderer invocations outside the TeX pass sequence", () => {
    const result = parseCompileLog(
      [
        "Run number 1 of rule 'latex'",
        "LaTeX Warning: Undefined citations.",
        "Run number 1 of rule 'bibtex main'",
        "Warning--empty publisher in Example",
        "Package bibliography Warning: Auxiliary tool output.",
        "Run number 2 of rule 'latex'",
        "LaTeX Warning: Unused global option.",
        "Latexmk: applying rule 'dvipdf'...",
        "dvipdfmx:warning: Font conversion warning",
        "RENDERER_METRIC stage=compile elapsed_seconds=1",
        "Latexmk: Run number 1 of rule 'xelatex'",
        "Latexmk: Running 'xelatex main.tex'",
        "/work/input/main.tex:10: Undefined control sequence.",
      ].join("\r\n"),
      1,
    );
    expect(result.warnings.map((item) => item.texPass)).toEqual([
      { number: 1, isFinal: false },
      undefined,
      undefined,
      { number: 2, isFinal: true },
      undefined,
    ]);
    expect(result.errors).toMatchObject([
      { file: "main.tex", line: 10, texPass: { number: 1, isFinal: true } },
    ]);
  });

  it("keeps the first affected line of overfull and underfull warnings", () => {
    const result = parseCompileLog(
      [
        "Overfull \\hbox (8.0pt too wide) in paragraph at lines 17--20",
        "Underfull \\vbox (badness 10000) at line 31",
        "Overfull \\hbox (8.0pt too wide) in paragraph",
      ].join("\n"),
      0,
    );
    expect(result.warnings.map(({ type, line }) => ({ type, line }))).toEqual([
      { type: "overfull", line: 17 },
      { type: "underfull", line: 31 },
      { type: "overfull", line: null },
    ]);
  });
});
