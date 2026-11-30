import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isMainModule } from "./is-main-module.mjs";

function readObservation(text, name) {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .join("\n");
  const match =
    /^Page: ([1-9]\d*)\nPageref: ([1-9]\d*)\nJobname: ([a-z]+)\nDate: (\d{4}\/\d+\/\d+\/\d+)\nLua sample: (\d{6}\/\d{6})$/.exec(
      lines,
    );
  if (!match)
    throw new Error(`${name}: missing or unresolved fixture text: ${lines}`);
  const [, page, pageref, jobname, date, sample] = match;
  return { page, pageref, jobname, date, sample };
}

const objectPath = "svg/objects/tikz-000002.svg";

function readCapture({ text, manifest, svg, convertedSvg }, name) {
  const objects = manifest?.objects;
  if (
    manifest?.schemaVersion !== 2 ||
    !Array.isArray(objects) ||
    objects.length !== 2 ||
    objects.some(
      (object, i) =>
        object?.id !== i + 1 ||
        object.kind !== "tikz" ||
        object.sourceFile !== "paired.tex" ||
        object.artifact !==
          (i === 0 ? "svg/objects/tikz-000001.svg" : objectPath),
    )
  ) {
    throw new Error(
      `${name}: expected the target and observation SVG objects from paired.tex`,
    );
  }
  // Cairo writes the visible text as glyph paths. Re-export the page from
  // which text was extracted to prove that it produced this specific SVG.
  if (!/<svg\b/.test(svg) || svg !== convertedSvg) {
    throw new Error(
      `${name}: exported SVG does not match the observed capture page`,
    );
  }
  return readObservation(text, name);
}

export function verifyRendererPdfSvg(pdfText, captures) {
  const pdf = readObservation(pdfText, "PDF");
  if (
    pdf.page !== "4" ||
    pdf.pageref !== "3" ||
    pdf.jobname !== "paired" ||
    pdf.date !== "2024/5/6/754"
  ) {
    throw new Error(
      `Unexpected canonical PDF observations: ${JSON.stringify(pdf)}`,
    );
  }

  const svg = {};
  for (const name of ["same", "date", "seed"]) {
    const capture = readCapture(captures[name], name);
    if (
      capture.page === pdf.page ||
      capture.pageref !== "1" ||
      capture.jobname !== "objects" ||
      (svg.same && capture.page !== svg.same.page)
    ) {
      throw new Error(
        `${name}: unexpected SVG page, pageref or jobname: ${JSON.stringify(capture)}`,
      );
    }
    const expectedDate = name === "date" ? "2024/5/7/754" : pdf.date;
    if (capture.date !== expectedDate) {
      throw new Error(
        `${name}: expected date ${expectedDate}, got ${capture.date}`,
      );
    }
    const sampleMatches = capture.sample === pdf.sample;
    if (sampleMatches !== (name !== "seed")) {
      throw new Error(
        `${name}: unexpected Lua sample ${capture.sample} for PDF sample ${pdf.sample}`,
      );
    }
    if (name !== "same" && captures[name].svg === captures.same.svg) {
      throw new Error(
        `${name}: changing the fixture value left the SVG identical`,
      );
    }
    svg[name] = capture;
  }
  return { pdf, svg };
}

if (isMainModule(import.meta.url)) {
  if (process.argv.length !== 3)
    throw new Error("Usage: verify-renderer-pdf-svg.mjs SMOKE_ROOT");
  const root = process.argv[2];
  const read = (name, path) => readFile(join(root, name, path), "utf8");
  const captures = {};
  for (const name of ["same", "date", "seed"]) {
    captures[name] = {
      text: await read(name, "observed.txt"),
      manifest: JSON.parse(await read(name, "svg/manifest.json")),
      svg: await read(name, objectPath),
      convertedSvg: await read(name, "capture-page.svg"),
    };
  }
  const evidence = verifyRendererPdfSvg(
    await read("pdf", "observed.txt"),
    captures,
  );
  console.log(
    `RENDERER_PDF_SVG comparison=fixture_extracted_text observations=${JSON.stringify(evidence)}`,
  );
}
