import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const script = fileURLToPath(
  new URL(
    "../deploy/scripts/smoke-test-renderer-tagged-semantics.pl",
    import.meta.url,
  ),
);

// Reduced qpdf 11.3.0 output for the rendered Japanese semantic fixture.
const fixture = readFileSync(
  new URL(
    "./fixtures/renderer-authoring/tagged-semantics-qpdf.json",
    import.meta.url,
  ),
  "utf8",
);

type PdfDictionary = Record<string, unknown>;
type QpdfObjects = Record<string, { value: PdfDictionary }>;

function checkRoles(
  change?: (objectValue: (ref: string) => PdfDictionary) => void,
) {
  const pdf = JSON.parse(fixture) as { qpdf: [unknown, QpdfObjects] };
  change?.((ref) => {
    const object = pdf.qpdf[1][`obj:${ref}`];
    if (!object) throw new Error(`Missing fixture object ${ref}`);
    return object.value;
  });
  return spawnSync("perl", [script], {
    input: JSON.stringify(pdf),
    encoding: "utf8",
  });
}

describe("renderer authoring tagged PDF semantics", () => {
  it("resolves LaTeX heading and list roles through the PDF 2.0 namespace map", () => {
    const result = checkRoles();
    expect(result.status, result.stderr).toBe(0);
  });

  it("accepts explicit PDF roles and the alternate MathML integral role", () => {
    const result = checkRoles((objectValue) => {
      const heading = objectValue("30 0 R");
      heading["/S"] = "/H1";
      heading["/NS"] = "11 0 R";
      const list = objectValue("33 0 R");
      list["/S"] = "/L";
      list["/NS"] = "11 0 R";
      objectValue("228 0 R")["/S"] = "/munderover";
    });
    expect(result.status, result.stderr).toBe(0);
  });

  it("uses the document role map for tags without a namespace", () => {
    const result = checkRoles((objectValue) => {
      delete objectValue("30 0 R")["/NS"];
      delete objectValue("33 0 R")["/NS"];
    });
    expect(result.status, result.stderr).toBe(0);
  });

  it("requires the heading to resolve to H1 in its own namespace", () => {
    const result = checkRoles((objectValue) => {
      objectValue("16 0 R")["/section-heading"] = ["/H2", "11 0 R"];
    });
    expect(result.status).toBeGreaterThan(0);
    expect(result.stderr).toContain("Missing PDF structure roles: H1");
  });

  it("requires the MathML role to be reachable from the structure tree", () => {
    const result = checkRoles((objectValue) => {
      objectValue("248 0 R")["/K"] = [];
    });
    expect(result.status).toBeGreaterThan(0);
    expect(result.stderr).toContain("Missing PDF structure roles: mtable");
  });
});
