import { describe, expect, it } from "vitest";
import { staticEntrypointRequirements } from "../packages/renderer-core/src/entrypoint-requirements.js";

describe("saved entrypoint requirement inspection", () => {
  it("reports unresolved names and included files without returning guessed names", () => {
    const tex = String.raw`\documentclass{\ClassName}
\usepackage{literal,\PackageName}
\usepackage[\PackageOptions]{geometry}
\usepackage
  [dvipsnames]{xcolor}
\setmainfont{\FontFamily}
\input{chapters/\Chapter}
\input chapters/intro
\input chapters/\Chapter
\include{appendix}
\newcommand\loadpackage{
  \RequirePackage{deferred}
}`;
    const { items, unknownRequirements, truncated } =
      staticEntrypointRequirements(tex, false);
    expect(items).toEqual([{ kind: "package", name: "xcolor", line: 4 }]);
    expect(
      unknownRequirements.map(({ line, reason }) => [line, reason]),
    ).toEqual([
      [1, "dynamic_argument"],
      [2, "dynamic_argument"],
      [3, "dynamic_argument"],
      [6, "dynamic_argument"],
      [7, "dynamic_argument"],
      [8, "included_file"],
      [9, "dynamic_argument"],
      [10, "included_file"],
      [12, "unresolved_context"],
    ]);
    expect(truncated).toBe(false);
  });

  it("treats inline, grouped and primitive conditional branches as unknown", () => {
    const tex = String.raw`\IfFileExists{choice.sty}{\usepackage{choice}}{\usepackage{fallback}}
\InputIfFileExists
  % A comment between arguments
  {choice.tex}
  {
    \IfFileExists{nested.sty}{\usepackage{nested}}{}
  }{
    \setmainfont{Alternative}
  }
\newif\ifmyfont
\ifmyfont
  \def\unused{\fi}
  \ifdefined\fi
    \setmainfont{Chosen}
  \fi
\else
  \usepackage{other}
\fi
\RequirePackage{amsmath}`;
    const { items, unknownRequirements, truncated } =
      staticEntrypointRequirements(tex, false);
    expect(items).toEqual([{ kind: "package", name: "amsmath", line: 19 }]);
    expect(unknownRequirements).toEqual([
      {
        state: "unknown",
        command: "\\IfFileExists",
        line: 1,
        reason: "conditional",
      },
      {
        state: "unknown",
        command: "\\InputIfFileExists",
        line: 2,
        reason: "conditional",
      },
      {
        state: "unknown",
        command: "\\ifmyfont",
        line: 11,
        reason: "conditional",
      },
    ]);
    expect(truncated).toBe(false);
  });

  it("ignores comments, escaped commands and verbatim examples", () => {
    const tex = String.raw`  % \input{\ignored}
\\usepackage{\example}
\verb|\IfFileExists{chapter.tex}{}{}|
\begin{verbatim}
  \usepackage{\example}
\end{verbatim}
\documentclass[11pt]{article}
\usepackage{amsmath, amsmath}`.replaceAll("\n", "\r\n");
    expect(staticEntrypointRequirements(tex, false)).toEqual({
      items: [
        { kind: "class", name: "article", line: 7 },
        { kind: "package", name: "amsmath", line: 8 },
      ],
      unknownRequirements: [],
      truncated: false,
    });
  });

  it("keeps both result lists bounded and flags clipped source or results", () => {
    const candidates = Array.from(
      { length: 33 },
      (_, i) => String.raw`\usepackage{package${i}}`,
    );
    const unknowns = Array.from(
      { length: 33 },
      () => String.raw`\input\chapter`,
    );
    for (const [literal, dynamic] of [
      [candidates, unknowns.slice(0, 1)],
      [candidates.slice(0, 1), unknowns],
    ] as const) {
      const result = staticEntrypointRequirements(
        [...literal, ...dynamic].join("\n"),
        false,
      );
      expect(result.items).toHaveLength(Math.min(literal.length, 32));
      expect(result.unknownRequirements).toHaveLength(
        Math.min(dynamic.length, 32),
      );
      expect(result.truncated).toBe(true);
    }
    const clipped = staticEntrypointRequirements(
      [candidates[0], unknowns[0], String.raw`\usepackage{cut`].join("\n"),
      true,
    );
    expect(clipped.items).toHaveLength(1);
    expect(clipped.unknownRequirements).toHaveLength(1);
    expect(clipped.truncated).toBe(true);
  });
});
