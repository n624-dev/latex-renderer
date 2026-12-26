import { consentStyle as relay } from "../apps/remote-mcp/src/consent-style.js";
import { consentStyle as gateway } from "../apps/public-mcp-gateway/src/consent-style.js";
import { tokens } from "../apps/admin-web/src/assets/styles/tokens.js";
import { describe, expect, it } from "vitest";
import { styles } from "../apps/admin-web/src/assets/styles.js";
import { setupCss } from "../packages/setup-web/src/assets.js";
import { setupStyle } from "../deploy/scripts/server-setup-assets.mjs";

const stylesheets: [string, string][] = [
  ["client setup", setupCss],
  ["server setup", setupStyle],
  ["gateway consent", gateway],
  ["relay consent", relay],
];

describe.each(stylesheets)("neutral theme: %s", (_name, css) => {
  it("embeds the approved tokens unchanged", () => {
    expect(css.startsWith(tokens)).toBe(true);
    expect(css.slice(tokens.length)).not.toMatch(
      /#(?:[\da-f]{3}|[\da-f]{6})\b/i,
    );
  });
  it("supports the system theme without desaturating rendered documents", () => {
    expect(css).toMatch(/prefers-color-scheme:\s*dark/);
    expect(css).toContain("::selection");
    expect(css).toContain(":focus-visible");
    expect(css).not.toMatch(/(?:grayscale|saturate|hue-rotate)\(/);
  });
});

it("ships matching offline setup components", () => {
  expect(setupStyle).toBe(setupCss);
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
