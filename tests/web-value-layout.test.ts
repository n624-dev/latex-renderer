import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { it, expect } from "vitest";

// These are input and terminal formats. Neither string is used to render a row.
const kept = [
  [
    "packages/setup-web/src/setup-browser.ts",
    String.raw`/^Renderer connection: (.+) · (https?:\/\/\S+)$/`,
  ],
  [
    "packages/server-setup-core/src/output-status-view.mjs",
    'values.join(" · ")',
  ],
  // Unspaced Korean punctuation within translated words and lists.
  ["apps/admin-web/locales/admin/ko.json", "추가·편집"],
  ["apps/admin-web/locales/admin/ko.json", "다운로드·검증"],
  ["apps/admin-web/locales/admin/ko.json", "발급·교체·폐기"],
  ["apps/admin-web/locales/admin/ko.json", "처리·대기"],
  ["apps/admin-web/locales/admin/ko.json", "렌더링·관리"],
  ["apps/admin-web/locales/admin/ko.json", "중국어·일본어·한국어"],
  ["apps/admin-web/locales/admin/ko.json", "체코어·슬로바키아어"],
  ["apps/admin-web/locales/site/ko.json", "이전·다음"],
  ["packages/setup-web/src/messages.ts", "일본어·영어"],
] as const;

it("keeps middle dots out of web labels, templates and joined values", () => {
  const files = [
    "apps/admin-web/src",
    "apps/admin-web/locales",
    "packages/setup-web/src",
    "deploy/scripts/setup-locales",
  ].flatMap((directory) =>
    readdirSync(directory, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(?:[cm]?[jt]sx?|json|html|css)$/.test(file))
      .map((file) => join(directory, file).replaceAll("\\", "/")),
  );
  files.push(
    "deploy/scripts/setup-messages.mjs",
    "packages/server-setup-core/src/output-status-view.mjs",
    ...readdirSync("deploy/scripts")
      .filter(
        (name) =>
          name.startsWith("server-setup-") &&
          !["server-setup-cui.mjs", "server-setup-preflight.mjs"].includes(
            name,
          ),
      )
      .map((name) => "deploy/scripts/" + name),
  );
  const unexpected: string[] = [];
  for (const file of files) {
    let source = readFileSync(file, "utf8");
    for (const [path, literal] of kept) {
      if (file === path) source = source.replace(literal, "");
    }
    source.split("\n").forEach((line, index) => {
      if (
        /·|&(?:middot|#0*183(?!\d)|#x0*b7(?![\da-f]));?|\\u(?:00b7|\{0*b7\})|\\xb7|\\0{0,4}b7(?![\da-f])/i.test(
          line,
        )
      )
        unexpected.push(`${file}:${index + 1}`);
    });
  }
  expect(unexpected).toEqual([]);
});
