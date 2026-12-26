import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";
import {
  icon,
  iconNames,
  publicIcons,
} from "../apps/admin-web/src/assets/icons.js";
import { editor } from "../apps/admin-web/src/assets/styles/editor.js";
import {
  disclosureIcon as client,
  setupIcons,
} from "../packages/setup-web/src/icons.js";
const server =
  readFileSync("deploy/scripts/server-setup-assets.mjs", "utf8").split(
    "`",
  )[1] ?? "";

const directory = "apps/admin-web/icon-assets/";
const read = (name: string) => readFileSync(directory + name, "utf8");
it("pins the approved Lucide 1.89.0 subset and licence, including offline copies", () => {
  const files = [
    ...Object.values(iconNames).map((name) => name + ".svg"),
    "Lucide-LICENSE.txt",
  ].sort();
  expect(readdirSync(directory).sort()).toEqual([...files, "README.md"].sort());
  const inventory = read("README.md");
  const combined = createHash("sha256");
  for (const file of files) {
    const bytes = read(file);
    combined.update(bytes);
    expect(inventory).toContain(
      createHash("sha256").update(bytes).digest("hex") + "  " + file,
    );
  }
  expect(combined.digest("hex")).toBe(
    "84893f6c14af1c69c913e68cbb06ebceb7c0e5c3a922621ff063372928763bb9",
  );
  expect(server).toBe(read("chevron-right.svg"));
  expect(client).toBe(server);
  for (const [meaning, svg] of Object.entries(setupIcons))
    expect(svg).toBe(
      read(iconNames[meaning as keyof typeof iconNames] + ".svg"),
    );
  expect(icon("menu")).toContain('aria-hidden="true"');
  expect(
    publicIcons.find(
      (asset) => asset.path === "assets/icons/Lucide-LICENSE.txt",
    )?.content,
  ).toBe(read("Lucide-LICENSE.txt"));
  for (const file of [
    "client/build-client.mjs",
    "deploy/winget/build-package.mjs",
    "deploy/apt/build-package.mjs",
    "deploy/homebrew/formula.mjs",
  ])
    expect(readFileSync(file, "utf8"), file).toContain("LUCIDE-LICENSE.txt");
  expect(readFileSync("deploy/scripts/release-assembly.mjs", "utf8")).toContain(
    "Lucide-LICENSE.txt",
  );
});
it("marks editor errors with the approved failure icon", () => {
  const rule = editor.match(/\.editor-error-number::before\s*\{([^}]+)\}/)?.[1];
  expect(rule).toContain(
    `mask:url("data:image/svg+xml,${encodeURIComponent(icon("failure"))}")`,
  );
});
it("keeps hand-drawn SVG out of controls", () => {
  const paths = ["apps/admin-web/src", "packages/setup-web/src"].flatMap(
    (directory) =>
      readdirSync(directory, { recursive: true, encoding: "utf8" })
        .filter((file) => file.endsWith(".ts"))
        .map((file) => directory + "/" + file),
  );
  for (const path of [...paths, "deploy/scripts/server-setup-assets.mjs"]) {
    let source = readFileSync(path, "utf8").replace(server, "");
    if (path === "packages/setup-web/src/icons.ts")
      for (const svg of Object.values(setupIcons))
        source = source.replace(svg, "");
    if (path.endsWith("/assets/icons.ts"))
      source = source.replace(
        '.replace("<svg", \'<svg aria-hidden="true"\')',
        "",
      );
    if (path.endsWith("/styles/symbols.ts"))
      source = source.replace(
        "data:image/svg+xml,${encodeURIComponent(icon(meaning))}",
        "",
      );
    expect(source, path).not.toMatch(
      /<(?:svg|path|polyline|polygon|circle)\b|createElementNS\(|data:image\/svg/,
    );
  }
});
