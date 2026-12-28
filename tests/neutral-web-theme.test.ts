import { icon } from "../apps/admin-web/src/assets/icons.js";
import { favicon } from "../apps/admin-web/src/favicon.js";
import { accountIcon } from "../apps/remote-mcp/src/consent-icon.js";
import { productIcon } from "../apps/public-mcp-gateway/src/consent-icon.js";
import { consentStyle as relay } from "../apps/remote-mcp/src/consent-style.js";
import { consentStyle as gateway } from "../apps/public-mcp-gateway/src/consent-style.js";
import { tokens } from "../apps/admin-web/src/assets/styles/tokens.js";
import { describe, expect, it } from "vitest";
import { styles } from "../apps/admin-web/src/assets/styles.js";
import { setupCss } from "../packages/setup-web/src/assets.js";
import { setupStyle } from "../deploy/scripts/server-setup-assets.mjs";

const stylesheets: [string, string][] = [
  ["web", styles],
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
    expect(css).toContain("@media (any-pointer: coarse)");
    expect(css).toContain("(forced-colors: active)");
    expect(css).toContain("(prefers-contrast: more)");
    expect(css).not.toMatch(
      /--(?:on-)?accent\b|transition:|font-weight:\s*(?:700|bold)|border-(?:left|inline-start):\s*\d+px/,
    );
    expect(css).toContain(":focus-visible");
    expect(css).not.toMatch(/(?:grayscale|saturate|hue-rotate)\(/);
  });
});

it("ships matching offline components", () => {
  expect(relay).toBe(gateway);
  expect(accountIcon).toBe(icon("account"));
  expect(productIcon).toBe(
    favicon.replace("<svg", '<svg width="22" height="22" aria-hidden="true"'),
  );
  for (const svg of [accountIcon, productIcon]) {
    expect(svg).not.toMatch(
      /<(?:script|style|image|foreignObject|use)\b|(?:href|src|on\w+|style)\s*=|url\((?!#)/i,
    );
  }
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
it.each([
  {
    bg: "ffffff",
    "bg-subtle": "fafafa",
    "bg-strong": "f0f0f0",
    text: "171717",
    "text-muted": "666666",
    line: "e5e5e5",
    "line-control": "8a8a8a",
    action: "056dff",
  },
  {
    bg: "0f0f0f",
    "bg-subtle": "080808",
    "bg-strong": "262626",
    text: "f5f5f5",
    "text-muted": "a1a1a1",
    line: "2b2b2b",
    "line-control": "737373",
    action: "045ede",
  },
])(
  "checks the palette and contrast on every surface with page #$bg",
  (expected) => {
    const blocks = tokens.split("}");
    const overrides = blocks.find((block) =>
      block.includes("--bg: #" + expected.bg),
    );
    if (!overrides) throw new Error("Missing theme");
    // The dark theme inherits common tokens such as white button text.
    const palette = (blocks[0] ?? "") + overrides;
    const colors = new Map<string, string>();
    for (const [, name, hex] of palette.matchAll(/--([\w-]+): #([\da-f]{6})/g))
      if (name && hex) colors.set(name, hex);
    expect(Object.fromEntries(colors)).toMatchObject({
      ...expected,
      "on-action": "ffffff",
    });
    function check(a: string, b: string, minimum = 4.5) {
      const foreground = colors.get(a),
        background = colors.get(b);
      if (!foreground || !background)
        throw new Error("Missing tokens " + a + ", " + b);
      const x = luminance(foreground),
        y = luminance(background);
      expect(
        (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05),
        a + " on " + b,
      ).toBeGreaterThanOrEqual(minimum);
    }
    for (const bg of [
      "bg",
      "bg-subtle",
      "bg-strong",
      "danger-soft",
      "warning-soft",
      "success-soft",
    ]) {
      check("text", bg, 7);
      for (const key of ["line-control", "focus", "action-edge"])
        check(key, bg, 3);
      for (const key of [
        "text-muted",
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
    check("progress", "bg-strong", 3);
    check("on-action", "action");
    check("on-action", "action-hover");
    check("on-danger", "danger");
  },
);
