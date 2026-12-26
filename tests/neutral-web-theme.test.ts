import { tokens } from "../apps/admin-web/src/assets/styles/tokens.js";
import { describe, expect, it } from "vitest";
import { styles } from "../apps/admin-web/src/assets/styles.js";
import { setupCss } from "../packages/setup-web/src/assets.js";
import { setupStyle } from "../deploy/scripts/server-setup-assets.mjs";

const stylesheets: [string, string][] = [
  ["client setup", setupCss],
  ["server setup", setupStyle],
];

describe.each(stylesheets)("neutral theme: %s", (_name, css) => {
  it("keeps every literal color achromatic, including translucent surfaces", () => {
    const hex = [...css.matchAll(/#([\da-f]{6}|[\da-f]{3})\b/gi)];
    expect(hex.length).toBeGreaterThan(10);
    for (const match of hex) {
      const value = match[1];
      if (value === undefined) throw new Error("Missing CSS color");
      const full = value.length === 3 ? value.replace(/./g, "$&$&") : value;
      expect(full.slice(0, 2), `neutral #${value}`).toBe(full.slice(2, 4));
      expect(full.slice(2, 4), `neutral #${value}`).toBe(full.slice(4, 6));
    }
    for (const [, red, green, blue] of css.matchAll(
      /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/g,
    )) {
      expect(Number(red)).toBe(Number(green));
      expect(Number(green)).toBe(Number(blue));
    }
    expect(css).not.toMatch(/\b(?:hsla?|oklch|oklab|lab|lch|hwb)\(/i);
    expect(css).not.toMatch(/:\s*(?:blue|red|green|navy|teal|purple)\b/i);
  });

  it("supports the system theme without desaturating rendered documents", () => {
    expect(css).toMatch(/prefers-color-scheme:\s*dark/);
    expect(css).toContain("::selection");
    expect(css).toContain(":focus-visible");
    expect(css).not.toMatch(/(?:grayscale|saturate|hue-rotate)\(/);
  });
});

function luminance(hex: string) {
  const linear = (offset: number) => {
    const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(0) + 0.7152 * linear(2) + 0.0722 * linear(4);
}
it("keeps the shared components on the approved palette", () => {
  expect(styles.startsWith(tokens)).toBe(true);
  expect(styles.slice(tokens.length)).not.toMatch(
    /#(?:[\da-f]{3}|[\da-f]{6})\b/i,
  );
  expect(styles).not.toMatch(/(?:grayscale|saturate|hue-rotate)\(/);
  expect(styles).toContain("@media (any-pointer: coarse)");
  expect(styles).toContain("::selection");
});
it.each(["1f5f99", "8dbbe8"])(
  "checks WCAG contrast with accent #%s",
  (accent) => {
    const palette = tokens
      .split("}")
      .find((block) => block.includes("--accent: #" + accent));
    if (!palette) throw new Error("Missing theme");
    const colors = new Map(
      [...palette.matchAll(/--([\w-]+): #([\da-f]{6})/g)].map(
        ([, name, hex]) => [name, luminance(hex ?? "")],
      ),
    );
    function check(a: string, b: string, minimum = 4.5) {
      const x = colors.get(a),
        y = colors.get(b);
      if (x === undefined || y === undefined)
        throw new Error(`Missing tokens ${a}, ${b}`);
      expect(
        (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05),
        a + " on " + b,
      ).toBeGreaterThanOrEqual(minimum);
    }
    for (const bg of ["bg", "bg-subtle"]) {
      check("text", bg, 7);
      check("line-control", bg, 3);
      for (const key of [
        "text-muted",
        "accent",
        "accent-hover",
        "danger",
        "warning",
        "success",
        "code-command",
        "code-math",
        "code-brace",
        "code-comment",
      ])
        check(key, bg);
    }
    check("on-accent", "accent");
    check("on-accent", "accent-hover");
    check("on-danger", "danger");
    check("accent", "accent-soft");
  },
);
