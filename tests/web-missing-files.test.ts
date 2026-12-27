import { describe, expect, it } from "vitest";
import { DEFAULT_RESOURCE_LIMITS as limits } from "@latex-renderer/shared/resource-limits";
import { texTokens } from "@latex-renderer/shared/tex-tokens";
import { missingFiles } from "../apps/admin-web/src/browser/render/missing-files.js";
import {
  addSourceFile,
  packSourceFiles,
} from "../apps/admin-web/src/browser/render/source-files.js";
import {
  zipSourceFiles,
  zipStoredFiles,
} from "../apps/admin-web/src/browser/render/zip-writer.js";

const current = () => true;
const tex = String.raw;
function archive(files: Record<string, string | Uint8Array>, stored = false) {
  return (stored ? zipStoredFiles : zipSourceFiles)(
    Object.entries(files).map(([name, content]) => ({
      name,
      bytes:
        typeof content === "string"
          ? new TextEncoder().encode(content)
          : content,
    })),
  );
}

const scan = (bytes: Uint8Array, overrides = {}) =>
  missingFiles(
    [{ bytes, entrypoint: "main.tex", label: "main.tex" }],
    { ...limits, ...overrides },
    current,
  );

async function paths(
  text: string,
  files: Record<string, string | Uint8Array> = {},
) {
  return (await scan(archive({ "main.tex": text, ...files }))).map(
    (item) => item.path,
  );
}

describe("selected Source paths", () => {
  const pack = (path: string) =>
    packSourceFiles(
      [
        {
          path: "folder/" + path,
          file: new File(["text"], path.slice(path.lastIndexOf("/") + 1)),
        },
      ],
      limits,
      (name) => new Error("Invalid path for " + name),
      current,
    );
  it.each([
    "CON.tex",
    "lPt9/file.tex",
    "part./file.tex",
    "part /file.tex",
    "part/../file.tex",
    "C:/file.tex",
    "bad\tname/file.tex",
    "a/".repeat(10) + "file.tex",
    "a".repeat(201) + "/file.tex",
    "あ".repeat(86) + "/file.tex",
  ])("names the file rejected before packing %s", async (path) => {
    await expect(pack(path)).rejects.toThrow("Invalid path for " + path);
  });
  it("counts depth after removing the selected folder", async () => {
    const path = "a/".repeat(9) + "a".repeat(196) + ".tex";
    await expect(pack(path)).resolves.toMatchObject({ names: [path] });
  });
});

describe("local file references", () => {
  it.each([
    [tex`\input{part}`, "part.tex"],
    [tex`\input part.tex`, "part.tex"],
    [tex`\include{chapter/a}`, "chapter/a.tex"],
    [tex`\subfile{./one}`, "one.tex"],
    [tex`\import{parts/}{first}`, "parts/first.tex"],
    [tex`\subimport{parts}{next.tex}`, "parts/next.tex"],
    [tex`\includegraphics*[width=0.9\linewidth]{image}`, "image"],
    [tex`\includegraphics[trim={0 1 0 1}]{art/photo.jpg}`, "art/photo.jpg"],
    [tex`\bibliography{refs}`, "refs.bib"],
    [tex`\addbibresource[location=local]{refs.bib}`, "refs.bib"],
    [tex`\lstinputlisting[language=C]{sample.txt}`, "sample.txt"],
    [tex`\verbatiminput{log.dat}`, "log.dat"],
    [tex`\includepdf[pages=-]{appendix}`, "appendix.pdf"],
    [tex`\usepackage[option]{amsmath,./here}`, "here.sty"],
    [tex`\documentclass[12pt]{local/book}`, "local/book.cls"],
    [tex`\bibliographystyle{bib/my.bst}`, "bib/my.bst"],
  ])("recognizes %s", async (source, path) => {
    expect(await paths(source)).toEqual([path]);
  });

  it("preserves the first location and skips unreferenced documents", async () => {
    const files = await scan(
      archive(
        {
          "main.tex": tex`\input{a}\input{b}`,
          "a.tex": "% nothing\r\n\r\n\\bibliography{one,two}",
          "b.tex": tex`\bibliography{one.bib}`,
          "example.tex": tex`\include{unused}`,
        },
        true,
      ),
    );
    expect(files).toMatchObject([
      { path: "one.bib", source: "a.tex", line: 3 },
      { path: "two.bib", source: "a.tex", line: 3 },
    ]);
  });

  it("follows selected local classes and packages, leaving bare system names alone", async () => {
    expect(
      await paths(
        tex`\documentclass{local}\usepackage{amsmath}\bibliographystyle{plain}`,
        {
          "local.cls": tex`\RequirePackage{layout}`,
          "layout.sty": tex`\input{header}`,
        },
      ),
    ).toEqual(["header.tex"]);
  });

  it("does not report files that come with TeX Live", async () => {
    expect(
      await paths(tex`\input{glyphtounicode}\input glyphtounicode.tex
\includegraphics{example-image-a}\includegraphics{example-grid-100x100pt.pdf}
\bibliography{IEEEabrv,refs}\input{part/xy}`),
    ).toEqual(["refs.bib", "part/xy.tex"]);
  });

  it.each(["eps", "EPS", "svg"])(
    "finds an image that is present as .%s",
    async (ext) => {
      expect(
        await paths(tex`\includegraphics{plot}`, { ["plot." + ext]: "x" }),
      ).toEqual([]);
    },
  );

  it("propagates import directories and returns to the previous search path", async () => {
    expect(
      await paths(tex`\import{book/}{a}\input{end}`, {
        "book/a.tex": tex`\subimport{chap/}{b}`,
        "book/chap/b.tex": tex`\includegraphics{plots/p.png}`,
      }),
    ).toEqual(["book/chap/plots/p.png", "end.tex"]);
  });

  it("follows cycles only once", async () => {
    expect(
      await paths(tex`\include{a}\input{a}`, {
        "a.tex": tex`\subfile{b}`,
        "b.tex": tex`\input{a}\input{main}\input{absent}`,
      }),
    ).toEqual(["absent.tex"]);
  });

  it("checks a file again when it is used from another folder", async () => {
    expect(
      await paths(tex`\subfile{chap/one}\input{chap/one}`, {
        "chap/one.tex": tex`\input{two}`,
        "chap/two.tex": "present",
      }),
    ).toEqual(["two.tex"]);
  });

  it("keeps checking what a custom input path does not affect", async () => {
    const setup = tex`\makeatletter\def\input@path{{parts/}}\makeatother`;
    expect(
      await paths(
        setup + tex`\input{a}\includegraphics{b.png}\bibliography{refs}`,
      ),
    ).toEqual(["refs.bib"]);
    expect(
      await paths(setup + tex`\graphicspath{{art/}}\includegraphics{b.png}`),
    ).toEqual(["art/b.png"]);
  });

  it("reads thousands of filecontents environments", async () => {
    const text = tex`\begin{filecontents}{x}\end{filecontents}`.repeat(4000);
    expect(await paths(text + tex`\input{absent}`)).toEqual(["absent.tex"]);
  });

  it("resolves subfiles inside their directory and ordinary inputs from the root", async () => {
    expect(
      await paths(tex`\subfile{book/chapter}\input{book/notes}`, {
        "book/chapter.tex": tex`\input{body}\input{../abstract}`,
        "book/notes.tex": tex`\input{conclusion}`,
      }),
    ).toEqual(["book/body.tex", "abstract.tex", "conclusion.tex"]);
  });

  it("keeps an imported graphics search path local to the import", async () => {
    expect(
      await paths(
        tex`\graphicspath{{shared/}}\import{part/}{a}\includegraphics{end}`,
        {
          "part/a.tex": tex`\graphicspath{{img/}}\includegraphics{start}`,
        },
      ),
    ).toEqual(["part/img/start", "shared/end"]);
  });

  it("checks the graphics directory in both the project and the imported folder", async () => {
    expect(
      await paths(tex`\graphicspath{{art/}}\import{book/}{part}`, {
        "book/part.tex": tex`\includegraphics{one}\includegraphics{two}`,
        "book/art/one.png": "",
        "art/two.pdf": "",
      }),
    ).toEqual([]);
  });

  it("skips includes restricted by an input preamble", async () => {
    expect(
      await paths(tex`\input{options}\include{unused}\input{body}`, {
        "options.tex": tex`\includeonly{chosen}`,
      }),
    ).toEqual(["body.tex"]);
  });

  it("reports a file only filed beside its source, unless input@path is set", async () => {
    const files = {
      "parts/a.tex": tex`\input{b}\includegraphics{c}`,
      "parts/b.tex": "",
      "parts/c.png": "",
    };
    expect(
      await scan(archive({ "main.tex": tex`\input{parts/a}`, ...files })),
    ).toMatchObject([
      { path: "b.tex", existing: "parts/b.tex" },
      { path: "c", existing: "parts/c.png" },
    ]);
    expect(
      await paths(
        tex`\makeatletter\def\input@path{{parts/}}\makeatother\input{a}`,
        files,
      ),
    ).toEqual([]);
    expect(
      await paths(
        "% \\input@path\n" +
          tex`\input{early}\makeatletter\def\input@path{{x/}}\input{late}`,
      ),
    ).toEqual(["early.tex"]);
  });

  it("offers no addition which the server would refuse", async () => {
    const found = await scan(
      archive({
        "main.tex": tex`\input{aux}\input{a/b/c/d/e/f/g/h/i/j/k}\input{new/a}\input{logo.png}\input{empty/b}\input{last}`,
        "logo.png": Uint8Array.of(0x89, 0, 0xff),
        "Empty/": "",
      }),
    );
    expect(
      found.map(({ path, canAdd, existing }) => [path, canAdd, existing]),
    ).toEqual([
      ["aux.tex", false, undefined],
      ["a/b/c/d/e/f/g/h/i/j/k.tex", false, undefined],
      ["new/a.tex", true, undefined],
      ["empty/b.tex", true, "Empty/"],
      ["last.tex", true, undefined],
    ]);
  });

  it("checks commands in alltt", async () => {
    expect(
      await paths(tex`\begin{alltt}
\input{chapter}
\end{alltt}`),
    ).toEqual(["chapter.tex"]);
  });

  it("records the file written by VerbatimOut and ignores its literal contents", async () => {
    expect(
      await paths(tex`\begin{VerbatimOut}[gobble=2]{example.tex}
  \input{literal}
\end{VerbatimOut}
\input{example}
\input{missing}`),
    ).toEqual(["missing.tex"]);
  });

  it("counts filecontents only once written, outside conditionals and definitions", async () => {
    const written = (name: string) =>
      `\\begin{filecontents*}{${name}}\n\\end{filecontents*}\n`;
    expect(
      await paths(
        tex`\iffalse` +
          "\n" +
          written("a.bib") +
          tex`\fi` +
          "\n" +
          written("b.bib") +
          tex`\bibliography{a,b}`,
      ),
    ).toEqual(["a.bib"]);
    expect(
      await paths(
        tex`\newcommand{\demo}{` +
          written("a.bib") +
          "}" +
          written("b.bib") +
          tex`\bibliography{a,b,c}` +
          "\n" +
          written("c.bib"),
      ),
    ).toEqual(["a.bib", "c.bib"]);
    expect(
      await paths(tex`\input{setup}\bibliography{a,b}`, {
        "setup.tex":
          written("a.bib") + tex`\endinput` + "\n" + written("b.bib"),
      }),
    ).toEqual(["b.bib"]);
    expect(
      await paths(tex`\input{setup}\bibliography{a}`, {
        "setup.tex": written("a.bib"),
      }),
    ).toEqual([]);
  });

  it("follows includes selected by includeonly", async () => {
    expect(
      await paths(
        "\\includeonly{% list\n chosen, % yes\n absent}\\include{chosen}\\include{unused}\\include{absent}",
        {
          "chosen.tex": tex`\input{inside}`,
        },
      ),
    ).toEqual(["inside.tex", "absent.tex"]);
    expect(
      await paths(tex`\includeonly{\chapters}\include{chosen}\input{body}`),
    ).toEqual(["body.tex"]);
  });

  it("finds bibliography files in any folder, as the renderer does", async () => {
    expect(
      await paths(tex`\bibliography{refs,sub/more,other}\input{refs}`, {
        "bib/Refs.bib": "",
        "lib/sub/more.bib": "",
        "x/another.bib": "",
        "x/refs.tex": "",
      }),
    ).toEqual(["other.bib", "refs.tex"]);
  });

  it("does not request a bibliography generated by filecontents", async () => {
    expect(
      await paths(tex`\begin{filecontents*}[overwrite]{refs.bib}
\input{literal}
\end{filecontents*}
\bibliography{refs,other}`),
    ).toEqual(["other.bib"]);
  });

  it.each(["pdf", "png", "jpg", "jpeg", "PNG", "JpEg"])(
    "searches graphicspath for .%s",
    async (ext) => {
      expect(
        await paths(
          tex`\input{setup}\includegraphics{figure}\includegraphics{other}`,
          {
            "setup.tex": tex`\graphicspath{{img/} {assets/}}`,
            ["assets/Figure." + ext]: "",
          },
        ),
      ).toEqual(["img/other"]);
    },
  );

  it("accepts file name case like TeX and names other spellings", async () => {
    const found = async (text: string, files: Record<string, string>) =>
      (await scan(archive({ "main.tex": text, ...files }))).map(
        ({ path, existing }) => [path, existing],
      );
    expect(
      await found(tex`\input{Part}\input{Notes/Chapter}\bibliography{DB}`, {
        "part.TEX": "",
        "Notes/chapter.tex": "",
        "db.bib": "",
      }),
    ).toEqual([]);
    expect(
      await found(tex`\input{Notes/ÉTÉ}`, { "Notes/été.tex": "" }),
    ).toEqual([["Notes/ÉTÉ.tex", "Notes/été.tex"]]);
    expect(
      await found(tex`\input{caf\u00e9}`.replace("\\u00e9", "\u00e9"), {
        "cafe\u0301.tex": "",
      }),
    ).toEqual([["caf\u00e9.tex", "cafe\u0301.tex"]]);
    expect(
      await found(
        tex`\includegraphics{images/plot}\includegraphics{art/b}\input{new/a}`,
        {
          "Images/plot.png": "",
          "Art/other.png": "",
          "new/b.tex": "",
        },
      ),
    ).toEqual([
      ["images/plot", "Images/"],
      ["art/b", "Art/"],
      ["new/a.tex", undefined],
    ]);
  });

  it.each([
    "verbatim",
    "verbatim*",
    "Verbatim",
    "lstlisting",
    "minted",
    "comment",
    "filecontents*",
  ])("ignores %s environments", async (env) => {
    expect(
      await paths(
        `\\begin{${env}}\n\\input{bad}\n\\end{${env}}\n\\include{ok}`,
      ),
    ).toEqual(["ok.tex"]);
  });

  it.each([
    tex`% \input{comment}`,
    tex`\\input{escaped} \verb|\input{literal}| \lstinline!\input{example}!`,
    tex`\input{ch/\name} \input part\number \includegraphics{#1}`,
    tex`\newcommand{\demo}{\input{example}} \def\two{\input{two}}`,
    tex`\IfFileExists{a}{\input{a}}{\input{other}}\InputIfFileExists{b}{\input{b}}{}`,
    tex`\ifdefined\foo \iftrue\input{yes}\fi\else\include{no}\fi`,
    tex`\newif\ifdraft\ifdraft\includegraphics{draft}\fi`,
    tex`\ifthenelse{\boolean{draft}}{\include{proof}}{\include{final}}`,
    tex`\ifx\a\b\def\unused{\fi}\iftrue\input{ignored}\fi\fi`,
    tex`\verb[example \input{bad}[ \mintinline{tex}|\include{bad}|`,
    tex`\begin% comment
{Verbatim}
\input{literal}
\end{Verbatim}`,
    tex`\graphicspath\paths\includegraphics{figure}`,
    tex`\IfFileExists{dir}{\graphicspath{{img/}}}{}\includegraphics{x}`,
    tex`\iftrue\graphicspath{{img/}}\fi\includegraphics{x}`,
    tex`\input{local.sty}\input{other.cls}\input{style.bst}`,
    tex`\documentclass{article}\usepackage{amsmath,geometry}\bibliographystyle{plain}`,
    tex`\import{\folder}{body}\subimport{dir/}{\part}`,
    tex`\graphicspath{{\dir/}}\includegraphics{x}`,
    tex`\input{/etc/example} \input{C:/absolute} \input{../outside}`,
    tex`\includegraphics{https://example.com/file} \addbibresource{ftp://example.org/db}`,
  ])("ignores %s", async (source) => {
    expect(await paths(source + "\n\\input{ok}")).toEqual(["ok.tex"]);
  });

  it("keeps UTF-8 names, BOM and correct lines after comments and examples", async () => {
    expect(
      await scan(
        archive({
          "main.tex":
            "\uFEFF\\% % \\input{ignored}\n\\begin{verbatim}\nX\n\\end{verbatim}\n\\input%\n{資料}",
        }),
      ),
    ).toMatchObject([{ path: "資料.tex", line: 5 }]);
  });

  it.each([Uint8Array.of(0x82, 0xa0), Uint8Array.of(65, 0, 66, 0)])(
    "stops at unsupported encodings",
    async (bytes) => {
      expect(
        await paths(tex`\input{one}\input{two}\input{three}`, {
          "two.tex": bytes,
        }),
      ).toEqual(["one.tex"]);
    },
  );

  it.each([
    { maxFileCount: 1 },
    { maxZipEntries: 1 },
    { maxUploadBytes: 10 },
    { maxExtractedBytes: 10 },
  ])("honors %o", async (overrides) => {
    expect(
      await scan(
        archive({ "main.tex": tex`\input{a}`, "b.tex": "" }),
        overrides,
      ),
    ).toEqual([]);
  });

  it("bounds individual and total reads even with many highly compressed files", async () => {
    for (const [count, bytes] of [
      [1, 262145],
      [5, 220000],
      [50, 1],
    ] as const) {
      const names = Array.from({ length: count }, (_, i) => `a${i}.tex`);
      expect(
        await paths(
          tex`\include{first}` +
            names.map((name) => `\\input{${name}}`).join("") +
            tex`\include{last}`,
          Object.fromEntries(names.map((name) => [name, " ".repeat(bytes)])),
        ),
      ).toEqual(["first.tex"]);
    }
  });

  it("does not inflate large unreferenced binary files", async () => {
    expect(
      await paths(tex`\includegraphics{big}\include{part}`, {
        "big.png": new Uint8Array(300000),
      }),
    ).toEqual(["part.tex"]);
  });

  it.each(["\\input{x}".repeat(1025), "{}".repeat(17000)])(
    "stops at parser limits %#",
    async (text) => {
      expect(
        await paths(tex`\input{first}\input{long}\input{last}`, {
          "long.tex": text,
        }),
      ).not.toContain("last.tex");
      expect(
        await paths(tex`\input{first}\input{long}\input{last}`, {
          "long.tex": text,
        }),
      ).toContain("first.tex");
    },
  );

  it("uses one file budget across separate conversions", async () => {
    const docs = Array.from({ length: 49 }, (_, i) => ({
      bytes: archive({ "main.tex": "\\input{x}" }),
      label: `${i}.tex`,
      entrypoint: "main.tex",
    }));
    expect(await missingFiles(docs, limits, current)).toHaveLength(48);
  });

  it("deduplicates warnings for shared archives only", async () => {
    const bytes = archive({ "a.tex": "\\input{x}", "b.tex": "\\input{x}" });
    const main = { bytes, entrypoint: "a.tex", label: "a.tex" };
    expect(
      await missingFiles(
        [
          main,
          { bytes, entrypoint: "b.tex", label: "b.tex" },
          { ...main, bytes: bytes.slice() },
        ],
        limits,
        current,
      ),
    ).toHaveLength(2);
  });

  it.each([false, true])(
    "discards members with a bad checksum (stored %s)",
    async (stored) => {
      const bytes = archive({ "main.tex": "\\input{abc}" }, stored);
      const view = new DataView(bytes.buffer, bytes.byteOffset);
      view.setUint32(view.getUint32(bytes.length - 6, true) + 16, 0, true);
      expect(await scan(bytes)).toEqual([]);
    },
  );

  it("abandons a ZIP that expands beyond its declared size", async () => {
    const bytes = archive({
      "main.tex": tex`\input{missing}` + " ".repeat(5000),
    });
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    const directory = view.getUint32(bytes.length - 6, true);
    view.setUint32(directory + 24, 32, true);
    expect(await scan(bytes)).toEqual([]);
  });

  it("applies count and size limits to additions without damaging the original", async () => {
    const bytes = archive({ "main.tex": tex`\input{part}` });
    const add = (overrides: Partial<typeof limits>) =>
      addSourceFile(
        bytes,
        { path: "part.tex", file: new File(["x".repeat(200)], "part.tex") },
        { ...limits, ...overrides },
        current,
      );
    await expect(add({ maxFileCount: 1 })).rejects.toMatchObject({
      code: "fileCount",
    });
    await expect(add({ maxZipEntries: 1 })).rejects.toMatchObject({
      code: "zipPackCount",
    });
    await expect(add({ maxExtractedBytes: 100 })).rejects.toMatchObject({
      code: "zipExpandedSize",
    });
    await expect(
      add({ maxUploadBytes: bytes.length + 30 }),
    ).rejects.toBeDefined();
    expect(await scan(bytes)).toHaveLength(1);
  });

  it("refuses an addition which the server would reject as a duplicate", async () => {
    const bytes = archive({ "main.tex": "", "Images/other.png": "" });
    const add = (path: string) =>
      addSourceFile(
        bytes,
        { path, file: new File(["x"], "x") },
        limits,
        current,
      );
    const empty = archive({ "main.tex": "", "Empty/": "" });
    await expect(
      addSourceFile(
        empty,
        { path: "empty/a.tex", file: new File(["x"], "a.tex") },
        limits,
        current,
      ),
    ).rejects.toMatchObject({ code: "zipPackFile" });
    for (const path of [
      "aux.tex",
      "a/b/c/d/e/f/g/h/i/j/k.tex",
      "a./b.tex",
      "x".repeat(201) + ".tex",
      "images/plot.png",
      "MAIN.tex",
      "main.tex/a.tex",
      "Images",
    ])
      await expect(add(path)).rejects.toMatchObject({ code: "zipPackFile" });
    await expect(add("Images/plot.png")).resolves.toBeDefined();
  });

  it("keeps all previous entries when appending twice to a stored ZIP", async () => {
    const original = archive(
      { "main.tex": tex`\input{body}\input{end}` },
      true,
    );
    const add = (bytes: Uint8Array, path: string) =>
      addSourceFile(
        bytes,
        { path, file: new File(["text"], path) },
        limits,
        current,
      );
    const first = await add(original, "body.tex");
    if (!first) throw new Error("Expected the first addition");
    const second = await add(first.archive, "end.tex");
    if (!second) throw new Error("Expected the second addition");
    expect(second.names).toEqual(["main.tex", "body.tex", "end.tex"]);
    expect(await scan(second.archive)).toEqual([]);
    expect(await scan(first.archive)).toMatchObject([{ path: "end.tex" }]);
    expect(await scan(original)).toHaveLength(2);
  });

  it.each([
    ["listing options", "\\mintinline[", "]"],
    ["verbatim options", "\\Verb[ ", ""],
    ["file options", "\\begin{filecontents}[\\end{filecontents}", ""],
  ])("reads many unfinished %s once", (_name, command, end) => {
    const started = performance.now();
    texTokens(command.repeat(60_000) + end, {
      maxTokens: 1_000_000,
      onFileContents: () => undefined,
    });
    // A search repeated from every command takes from 20 to 100 seconds.
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it("counts mixed line endings in a large verbatim block", () => {
    const source =
      tex`\begin{verbatim}` +
      "\r\nX\rY\n".repeat(100_000) +
      tex`\end{verbatim}\input{x}`;
    expect(texTokens(source)[0]).toMatchObject({
      value: "\\input",
      line: 300_001,
    });
  });

  it("keeps delimiter searches local to each line with many distinct unfinished commands", () => {
    const unfinished = Array.from(
      { length: 10_000 },
      (_, i) => "\\verb" + String.fromCharCode(0x4e00 + i),
    ).join("");
    const tokens = texTokens(
      unfinished + "\\verb!hidden!\n\\verb!open\n\\verb!hidden! visible",
    );
    expect(tokens).toHaveLength(20_003);
    expect(tokens.slice(-3).map(({ value }) => value)).toEqual([
      "\\verb",
      "!open",
      "visible",
    ]);
  });

  it("keeps the rules for delimiters and options", () => {
    const words = (source: string) =>
      texTokens(source, { maxTokens: 100, onFileContents: () => undefined })
        .map((token) => token.value)
        .join(" ");
    expect(words(tex`\verb*!a! b`)).toBe("b");
    expect(words(tex`\verb*!a* b`)).toBe("b");
    expect(words(tex`\Verb[x=1]|a| b`)).toBe("b");
    expect(words(tex`\mintinline[x]{tex}|a| b`)).toBe("b");
    expect(words("\\verb!a\nb!")).toBe("\\verb !a b!");
  });
});
