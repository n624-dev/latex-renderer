import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  selfHostingVersionPaths,
  validateSelfHostingVersion,
} from "../docs-check.js";
const documents = Object.fromEntries(
  selfHostingVersionPaths.map((path) => [path, readFileSync(path, "utf8")]),
);
const metadata = JSON.parse(
  readFileSync("docs/self-hosting-release.json", "utf8"),
) as { version: string };
const stable = metadata.version;
const parts = stable.split(".");
const next = `${parts[0]}.${parts[1]}.${Number(parts[2]) + 1}`;
const candidate = `${next}-rc.1`;
it("pins every current self-hosting entry to the same verified Stable", () => {
  expect(() =>
    validateSelfHostingVersion(stable, candidate, documents),
  ).not.toThrow();
  expect(() =>
    validateSelfHostingVersion(stable, stable, documents),
  ).not.toThrow();
});
it.each(selfHostingVersionPaths)(
  "detects stale version links in %s",
  (path) => {
    expect(() =>
      validateSelfHostingVersion(stable, candidate, {
        ...documents,
        [path]: (documents[path] ?? "").replace(
          `/releases/tag/v${stable}`,
          "/releases/tag/v0.0.1",
        ),
      }),
    ).toThrow();
  },
);

it.each([
  [`/releases/tag/v${stable}`, `/releases/tag/v${stable}+wrong`],
  [`version=${stable}`, `version=${stable}\n> export version=0.0.1`],
  [
    '"https://api.github.com/repos/$repository/releases/tags/v$version"',
    '"https://api.github.com/repos/$repository/releases/tags/v$version-typo"',
  ],
  ["version=$1", "version=$1\n> read -r version <<< 1.7.1"],
])("rejects a download pin changed from %s to %s", (original, replacement) => {
  const path = "docs/public/en/self-hosting.md";
  const guide = documents[path] ?? "";
  expect(guide).toContain(original);
  expect(() =>
    validateSelfHostingVersion(stable, candidate, {
      ...documents,
      [path]: guide.replace(original, replacement),
    }),
  ).toThrow(path);
});

it("rejects RCs as general installation targets and requires Stable promotion updates", () => {
  expect(() =>
    validateSelfHostingVersion(candidate, candidate, documents),
  ).toThrow();
  expect(() => validateSelfHostingVersion(stable, next, documents)).toThrow();
  expect(() =>
    validateSelfHostingVersion(stable, candidate, {
      ...documents,
      "docs/public/de/self-hosting.md": (
        documents["docs/public/de/self-hosting.md"] ?? ""
      ).replace(`version=${stable}`, "version=0.0.1"),
    }),
  ).toThrow();
});
