import { describe, expect, it } from "vitest";
import { verifyRendererPdfSvg } from "../deploy/scripts/verify-renderer-pdf-svg.mjs";

const pdf = `Page: 4
Pageref: 3
Jobname: paired
Date: 2024/5/6/754
Lua sample: 890487/520205`;

function evidence() {
  const manifest = {
    schemaVersion: 2,
    objects: [1, 2].map((id) => ({
      id,
      kind: "tikz",
      sourceFile: "paired.tex",
      artifact: `svg/objects/tikz-00000${id}.svg`,
    })),
  };
  const text = pdf
    .replace("Page: 4", "Page: 3")
    .replace("Pageref: 3", "Pageref: 1")
    .replace("paired", "objects");
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0H1"/></svg>';
  const same = { text, manifest, svg, convertedSvg: svg };
  const dateSvg = svg.replace("H1", "H2");
  const seedSvg = svg.replace("H1", "H3");
  return {
    same,
    date: {
      ...same,
      text: text.replace("2024/5/6", "2024/5/7"),
      svg: dateSvg,
      convertedSvg: dateSvg,
    },
    seed: {
      ...same,
      text: text.replace("890487/520205", "369954/799764"),
      svg: seedSvg,
      convertedSvg: seedSvg,
    },
  };
}

describe("paired Runtime PDF/SVG comparison", () => {
  it("checks pagination, jobname, date and Lua sample separately", () => {
    const { pdf: observed, svg } = verifyRendererPdfSvg(pdf, evidence());
    expect(observed).toEqual({
      page: "4",
      pageref: "3",
      jobname: "paired",
      date: "2024/5/6/754",
      sample: "890487/520205",
    });
    expect(svg.same).toEqual({
      ...observed,
      page: "3",
      pageref: "1",
      jobname: "objects",
    });
    expect(svg.date).toEqual({ ...svg.same, date: "2024/5/7/754" });
    expect(svg.seed).toEqual({ ...svg.same, sample: "369954/799764" });
  });

  it.each([
    ["Page: 3", "Page: 4", /page, pageref or jobname/],
    ["Pageref: 1", "Pageref: 3", /page, pageref or jobname/],
    ["Pageref: 1", "Pageref: ??", /missing or unresolved/],
    ["Jobname: objects", "Jobname: paired", /page, pageref or jobname/],
    ["2024/5/6/754", "2024/5/7/754", /expected date/],
    ["890487/520205", "369954/799764", /Lua sample/],
  ] as const)("rejects replacing %s with %s", (before, after, message) => {
    const captures = evidence();
    captures.same.text = captures.same.text.replace(before, after);
    expect(() => verifyRendererPdfSvg(pdf, captures)).toThrow(message);
  });

  it("requires the date-only and seed-only changes", () => {
    const captures = evidence();
    expect(() =>
      verifyRendererPdfSvg(pdf, { ...captures, date: captures.same }),
    ).toThrow(/date: expected date/);
    expect(() =>
      verifyRendererPdfSvg(pdf, { ...captures, seed: captures.same }),
    ).toThrow(/seed: unexpected Lua sample/);
  });

  it("requires the changed value to affect the exported SVG", () => {
    const captures = evidence();
    expect(() =>
      verifyRendererPdfSvg(pdf, {
        ...captures,
        date: {
          ...captures.same,
          text: captures.date.text,
        },
      }),
    ).toThrow(/left the SVG identical/);
  });

  it("rejects text evidence from a page that did not produce the manifest's SVG", () => {
    const captures = evidence();
    const { same } = captures;
    expect(() =>
      verifyRendererPdfSvg(pdf, {
        ...captures,
        same: { ...same, svg: same.svg.replace("H1", "H2") },
      }),
    ).toThrow(/observed capture page/);
    expect(() =>
      verifyRendererPdfSvg(pdf, {
        ...captures,
        same: {
          ...same,
          manifest: {
            schemaVersion: 2,
            objects: [...same.manifest.objects].reverse(),
          },
        },
      }),
    ).toThrow(/expected the target and observation SVG objects/);
  });
});
