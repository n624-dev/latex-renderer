import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("shipped renderer AppArmor profile", () => {
  const grants = readFileSync("deploy/security/latex-renderer.apparmor", "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => !line.startsWith("#") && !line.startsWith("deny "));

  it("reads only the checkpoints and preflight PDFs through the extra mounts", () => {
    expect(grants.filter((rule) => /\/(mnt|work)\//.test(rule)).sort()).toEqual(
      [
        "/mnt/input/**.[pP][dD][fF] r,",
        "/mnt/pdf/result.pdf r,",
        "/mnt/pdf/result.synctex.gz r,",
        "/work/fonts/ r,",
        "/work/fonts/* r,",
        "/work/input/ r,",
        "/work/input/** r,",
        "/work/output/ rw,",
        "/work/output/** rwk,",
        "/work/pdf/result.pdf r,",
        "/work/pdf/result.synctex.gz r,",
      ],
    );
    expect(
      grants.filter((rule) => /\s\w*[wakl]\w*,$/.test(rule)).sort(),
    ).toEqual([
      "/dev/null rw,",
      "/tmp/ rw,",
      "/tmp/** rwk,",
      "/work/output/ rw,",
      "/work/output/** rwk,",
    ]);
  });

  it("inherits confinement for the exact Bookworm tools and the existing TeX Live tree", () => {
    for (const file of [
      "svg-wrapper.tex",
      "language-collections.txt",
      "resource-inventory.tsv",
    ])
      expect(grants).toContain(`/opt/renderer/${file} r,`);
    const tools = [
      "awk basename cat chmod cp cut dash date dirname du env fc-list fc-match",
      "find grep gzip head mawk mkdir mktemp mv od perl sed sha256sum stat",
      "tail timeout touch tr wc xargs",
      "pdffonts pdfinfo pdftocairo pdftoppm pdftotext qpdf",
      "convert-im6.q16 identify-im6.q16 montage-im6.q16",
    ]
      .join(" ")
      .split(" ");
    expect(grants.filter((rule) => /\s\w*x\w*,$/.test(rule)).sort()).toEqual(
      [
        "/bin/sh rix,",
        "/opt/renderer/compile.sh rix,",
        "/opt/renderer/export-svg.pl rix,",
        "/opt/texlive/** rix,",
        ...tools.map((tool) => `/usr/bin/${tool} rix,`),
      ].sort(),
    );
    // Both builds resolve synctex inside the allowed tree, without a
    // separate Debian binary or an executable wildcard in /usr/bin.
    expect(readFileSync("renderer/Dockerfile.base", "utf8")).toContain(
      'ENV PATH="/opt/texlive/2026/bin/x86_64-linux:/opt/texlive/2026/bin/aarch64-linux:',
    );
  });
});
