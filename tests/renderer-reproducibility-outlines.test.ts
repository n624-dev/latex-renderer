import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const script = fileURLToPath(
  new URL(
    "../deploy/scripts/smoke-test-renderer-reproducibility-outlines.pl",
    import.meta.url,
  ),
);

const pages = [
  { object: "10 0 R", pageposfrom1: 1 },
  { object: "21 0 R", pageposfrom1: 2 },
];
const destination = ["21 0 R", "/XYZ", 133.768, 667.198, null];
const target = { title: "Target", kids: [] };

function checkOutline(outline: Record<string, unknown>) {
  return spawnSync("perl", [script], {
    input: JSON.stringify({ pages, outlines: [{ ...target, ...outline }] }),
    encoding: "utf8",
  });
}

describe("renderer reproducibility outline evidence", () => {
  it.each([
    { dest: { "/D": destination }, destpageposfrom1: null },
    { dest: destination, destpageposfrom1: 2 },
  ])(
    "checks the same physical page with either qpdf output shape",
    (outline) => {
      const result = checkOutline(outline);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe("Outline: Target -> page 2\n");
    },
  );

  it.each(["10 0 R", "99 0 R"])(
    "rejects a destination that is not the second page (%s)",
    (object) => {
      const result = checkOutline({
        dest: { "/D": [object, ...destination.slice(1)] },
        destpageposfrom1: null,
      });
      expect(result.status).toBeGreaterThan(0);
      expect(result.stderr).toContain(
        "Expected the Target PDF outline to point to physical page 2",
      );
    },
  );

  it("rejects a changed outline title even when the page matches", () => {
    const result = checkOutline({ title: "Other", dest: destination });
    expect(result.status).toBeGreaterThan(0);
    expect(result.stderr).toContain(
      "Expected exactly one PDF outline titled Target",
    );
  });
});
