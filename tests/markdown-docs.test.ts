import { browserMessages } from "../apps/public-mcp-gateway/src/browser-messages.js";
import { aiMessages } from "@latex-renderer/shared/ai-messages";
import { displayLocales } from "@latex-renderer/shared/locale";
import { appCatalog } from "../apps/admin-web/src/app-messages.js";
import { adminCatalog } from "../apps/admin-web/src/admin-messages.js";
import { serverArchive } from "../deploy/scripts/release-build-policy.mjs";
import {
  fontStatusCommand,
  setupTexts,
} from "../deploy/scripts/setup-messages.mjs";
import { escapeHtml } from "../apps/admin-web/src/templates-shared.js";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  docsPage,
  getPublicDocs,
  integrationsDocsPage,
  publicDocs,
  renderPublicDoc,
  renderMarkdown,
} from "../apps/admin-web/src/markdown-docs.js";

describe("Markdown public documentation", () => {
  it.each(displayLocales)(
    "points from the terminal menu to live font settings in %s",
    (locale) => {
      const pages = getPublicDocs(locale);
      const guide = pages.find(({ slug }) => slug === "server-setup");
      const section = guide?.markdown
        .split("{#font-status}")[1]
        ?.split(/^## /m)[0];
      if (!section) throw new Error("Missing font update guidance");
      const admin = adminCatalog(locale);
      const web = pages.find(({ slug }) => slug === "web")?.markdown;
      expect(web).toContain(admin.fontWeeklyOwners);
      expect(web).toContain(admin.fontRemovalRetry);
      expect(web).not.toMatch(/debian/i);
      const setup = setupTexts(locale);
      const updates = pages.find(({ slug }) => slug === "updates")?.markdown;
      const prefix = locale === "ja" ? "" : "/" + locale;
      expect(section).toContain("(" + prefix + "/docs/updates/#font-updates)");
      const fonts = updates?.split("{#font-updates}")[1]?.split(/^## /m)[0];
      if (!fonts) throw new Error("Missing weekly update guidance");
      for (const text of [fonts, section]) {
        expect(text).not.toContain(admin.fontArchiveCheck);
        expect(text).not.toMatch(
          /all backup processes|子プロセスを含む|子プロセスも含めて|書庫|世代|回収設定は固定値|fixed retirement/i,
        );
      }
      for (const message of [
        admin.fontAuthorization,
        admin.fontSafety,
        admin.fontDelivery,
      ]) {
        expect(fonts.split(message)).toHaveLength(2);
        expect(section).not.toContain(message);
      }
      expect(fonts).toContain("30");
      expect(fonts).toContain("(/admin/fonts/)");
      expect(fonts).toContain("(/app/fonts/)");
      expect(updates).toMatch(
        /^- .+\n\n {2}```sh\n {2}sudo \/usr\/bin\/n624-latex server updater-bootstrap recover\n {2}```$/m,
      );
      if (locale === "ja")
        expect(fonts).toMatch(
          /参照されない状態が30日以上.*バックアップの作成と検証/,
        );
      if (locale === "en")
        expect(fonts).toMatch(
          /30 consecutive days without references.*completed, verified backup/,
        );
      expect(section).not.toContain(fontStatusCommand);
      for (const [scope, command] of [
        ["read", fontStatusCommand],
        [
          "write",
          "n624-latex admin system set-font-updates '<id>' --expected-revision '<revision>' --enabled on --normal-updates on --security-updates off --reason Review --yes",
        ],
      ] as const) {
        const block = "```sh\n" + command + "\n```";
        const parts = fonts.split(block);
        expect(parts).toHaveLength(2);
        const intro = parts[0]?.trim().split("\n").at(-1);
        expect(intro).toContain("`admin:system:" + scope + "`");
        expect(intro?.replace(/`.*?`/g, "")).toMatch(/\p{L}/u);
        expect(renderPublicDoc("updates", locale)).toContain(
          '<code class="language-sh">' + escapeHtml(command),
        );
      }
      expect(section).toContain(setup.fontStatus);
      expect(section).toContain(
        `[${admin.fonts}](/admin/fonts/) → ${admin.fontFetchHeading}`,
      );
      expect(section).toContain("Google Fonts");
      expect(section).toContain("Fontsource");
      expect(section).toContain("MCP");
      expect(section).not.toMatch(/debian/i);
      if (locale === "ja") {
        expect(section).toContain(
          "ブラウザーでFontsourceを使えるのは管理者だけ",
        );
        expect(section).toContain("検索時にFontsourceを指定");
        expect(fonts).toContain(
          "週次更新の対象は管理者とサーバー所有者のフォントだけ",
        );
      }
      if (locale === "en") {
        expect(section).toContain(
          "Only administrators can use Fontsource in the browser",
        );
        expect(section).toContain("regular users allowed to download fonts");
        expect(fonts).toContain(
          "Weekly updates cover only fonts owned by administrators and server owners",
        );
      }
      expect(section).not.toContain(setup.fontPolicy);
      expect(section).not.toContain(setup.fontAccount);
    },
  );

  it.each(displayLocales)(
    "separates optional consent and new render key permissions since v1.12.2 in %s",
    (locale) => {
      const pages = getPublicDocs(locale);
      const updates = pages.find(({ slug }) => slug === "updates");
      const section = updates?.markdown
        .split(/^## /m)
        .find((part) => part.split("\n")[0]?.includes("{#permission-changes}"));
      expect(section).toContain("v1.12.2 Stable");
      expect(section).toContain("`mcp`");
      expect(section).not.toMatch(
        /backup request|latex-renderer-ingress-completion|installation-transaction|LoadState|UnitFileState|ActiveState|NextElapseUSecRealtime/,
      );
      expect(updates?.markdown).not.toMatch(/^- `[^`]+`$/m);
      const lines = section?.split("\n") ?? [];
      const remote = lines.find((line) => line.includes("`mcp:fonts:prepare`"));
      expect(remote).toContain(aiMessages[locale].prepareFontsScope);
      expect(remote).toContain("Remote");
      expect(remote).toContain("Renderer");
      expect(remote).not.toContain("render:");
      const local = lines.find((line) =>
        line.includes("`render:fonts:prepare`"),
      );
      expect(local).toContain("Local MCP");
      expect(local).not.toContain("mcp:");
      expect(local).toContain(adminCatalog(locale).findMyFonts);
      const api = pages.find((page) => page.slug === "api")?.markdown;
      const mcp = pages.find((page) => page.slug === "mcp")?.markdown;
      for (const scope of [
        "render:fonts:prepare",
        "render:create",
        "render:project:read",
        "render:fonts:read",
        "render:fonts:write",
      ])
        for (const text of [api, local, mcp])
          expect(text).toContain("`" + scope + "`");
      expect(mcp).toContain("`mcp:read` + `mcp:render` + `mcp:fonts:prepare`");
      const tool = mcp
        ?.split("\n")
        .find((line) => line.includes("`prepare_personal_fonts`"));
      for (const field of [
        "search",
        "select",
        "subset",
        "reference",
        "digest",
        "confirm",
        "result",
        "fontIds",
      ])
        expect(tool).toContain("`" + field + "`");
      expect(mcp).toContain("Google Fonts");
      expect(mcp).toContain("GitHub Releases");
      expect(mcp).toContain("Fontsource");
      expect(tool).not.toMatch(/debian/i);
      if (locale === "ja") {
        expect(mcp).toContain("別画面で承認する必要はありません");
        expect(section).toContain("どちらの権限も初めはオフ");
      }
      if (locale === "en") {
        expect(mcp).toContain("no separate approval screen");
        expect(section).toContain("Both permissions are off by default");
      }
      const prefix = locale === "ja" ? "" : `/${locale}`;
      expect(section).toContain(
        "(" + prefix + "/docs/server-setup/#font-status)",
      );
      for (const slug of ["ai-connections", "api", "mcp", "backups"])
        expect(
          pages.find((page) => page.slug === slug)?.markdown,
          slug,
        ).toContain(`(${prefix}/docs/updates/#permission-changes)`);
    },
  );

  it.each(displayLocales)(
    "uses the screen label for revision cleanup and readable API disclosures in %s",
    (locale) => {
      const docs = getPublicDocs(locale);
      const projects = docs.find((doc) => doc.slug === "projects")?.markdown;
      expect(projects).toContain(
        `[${appCatalog(locale).projectStorage}](/app/storage/)`,
      );
      const api = docs.find((doc) => doc.slug === "api")?.markdown;
      expect(api).not.toMatch(/^> \[!DETAILS\].*`svg\/manifest\.json`/m);
      expect(api).toContain("409 IDEMPOTENCY_CONFLICT");
      expect(api).toContain("410 IDEMPOTENT_RESOURCE_GONE");
      if (locale === "ja") {
        expect(api).not.toMatch(
          /参照してください最終版|必要です\. |確認、`POST/,
        );
        expect(api).toContain("キーを交換");
        for (const doc of docs)
          expect(doc.markdown).not.toMatch(
            /保存版|ローテーション|鍵の切り替え/,
          );
      }
    },
  );

  it("bounds empty YAML merge sources in the actual frontmatter dependency", () => {
    const require = createRequire(
      new URL("../apps/admin-web/package.json", import.meta.url),
    );
    const matter = require("gray-matter") as (source: string) => {
      data: Record<string, unknown>;
    };
    expect(matter("---\ntitle: Example\n---\nBody").data.title).toBe("Example");
    // Small fixture exceeding the default 10,000-source budget, not a CPU benchmark.
    const sources = Array.from({ length: 100 }, () => "{}").join(",");
    const targets = "  - <<: *arr\n".repeat(101);
    expect(() =>
      matter(`---\narr: &arr [${sources}]\ntargets:\n${targets}---\nBody`),
    ).toThrow(/maxTotalMergeKeys/);
  });

  it("loads ordered, complete frontmatter from repository Markdown files", () => {
    expect(publicDocs.map(({ slug }) => slug)).toEqual([
      "index",
      "web",
      "client",
      "windows",
      "cli",
      "integrations",
      "mcp",
      "ai-connections",
      "projects",
      "outputs",
      "troubleshooting",
      "self-hosting",
      "server-setup",
      "lan-https",
      "lan-https-authority",
      "updates",
      "backups",
      "api",
      "security",
      "contributing",
      "reference",
    ]);
    expect(new Set(publicDocs.map(({ navOrder }) => navOrder)).size).toBe(
      publicDocs.length,
    );
    for (const document of publicDocs) {
      expect(document.sourcePath).toBe(`docs/public/${document.slug}.md`);
      expect(document.title).not.toBe("");
      expect(document.category).not.toBe("");
      expect(document.description).not.toBe("");
      expect(document.updated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(document.since).toMatch(/^v[0-9]+\.[0-9]+\.[0-9]+$/);
      expect(
        readFileSync(
          new URL(`../${document.sourcePath}`, import.meta.url),
          "utf8",
        ),
      ).toContain(`slug: ${document.slug}`);
    }
  });

  const migrationLinks = {
    cs: "Aktualizace z verze v1.6.9 nebo starší",
    da: "Opdater fra v1.6.9 eller tidligere",
    de: "Update von v1.6.9 oder älter",
    en: "Upgrading from v1.6.9 or earlier",
    es: "Actualizar desde v1.6.9 o una versión anterior",
    fi: "Päivitys versiosta v1.6.9 tai vanhemmasta",
    fr: "Mise à jour depuis la version v1.6.9 ou une version antérieure",
    it: "Aggiornamento da v1.6.9 o versioni precedenti",
    ko: "v1.6.9 이하에서 업데이트하는 방법",
    nl: "Bijwerken vanaf v1.6.9 of ouder",
    no: "Oppdater fra v1.6.9 eller eldre",
    pl: "Aktualizacja z wersji v1.6.9 lub starszej",
    pt: "Atualizar a partir da versão v1.6.9 ou anterior",
    ru: "Обновление с версии v1.6.9 или более ранней",
    sv: "Uppdatera från v1.6.9 eller tidigare",
    tr: "v1.6.9 veya daha eski bir sürümden güncelleme",
    ja: "v1.6.9以前から更新する手順",
    "zh-CN": "从 v1.6.9 或更早版本升级",
  };

  const recoveryWarnings = {
    ja: "このリリースではアプリだけを前の版に戻せません",
    en: "This release does not allow application-only rollback",
    cs: "Tato verze neumožňuje návrat samotné aplikace",
    da: "I denne version kan du ikke nøjes med at rulle programmet tilbage",
    de: "Bei dieser Version lässt sich die Anwendung allein nicht zurücksetzen",
    es: "Esta versión no permite revertir solo la aplicación",
    fi: "Tässä versiossa pelkkää sovellusta ei voi palauttaa",
    fr: "Cette version ne permet pas de rétablir uniquement l’application",
    it: "Questa versione non consente di ripristinare la sola applicazione",
    ko: "이 릴리스에서는 애플리케이션만 이전 버전으로 되돌릴 수 없습니다",
    nl: "Bij deze release kun je de toepassing niet afzonderlijk terugzetten",
    no: "I denne versjonen kan du ikke rulle tilbake bare programmet",
    pl: "W tej wersji nie można cofnąć aktualizacji samej aplikacji",
    pt: "Esta versão não permite reverter apenas a aplicação",
    ru: "В этом выпуске откатить только приложение нельзя",
    sv: "I den här versionen går det inte att återställa enbart programmet",
    tr: "Bu sürümde yalnızca uygulamayı geri alamazsınız",
    "zh-CN": "此版本不支持单独回滚应用",
  };

  it.each(displayLocales)(
    "explains document selection and PDF delivery to readers in %s",
    (locale) => {
      const direct = getPublicDocs(locale).find(({ slug }) => slug === "mcp");
      const guidance = direct?.markdown
        .split(/\r?\n\r?\n`list_projects` \(/)[0]
        ?.split(/\r?\n\r?\n/)
        .at(-1);
      expect(guidance).toContain("Renderer");
      expect(guidance).toContain("PDF");
      if (locale === "en")
        expect(guidance).toMatch(
          /^The AI asks which document.*only if.*without asking.*new one.*cannot publish.*PDF download/,
        );
    },
  );

  it.each(displayLocales)(
    "compares gateway registration before asking for the personal server address in %s",
    (locale) => {
      const guide = getPublicDocs(locale).find(
        ({ slug }) => slug === "ai-connections",
      );
      expect(guide?.markdown).toContain(
        `**${browserMessages[locale].allowConnection}**`,
      );
      const step =
        guide?.markdown
          .split("\n")
          .find((line) => line.includes("/oauth/relay")) ?? "";
      expect(guide?.markdown).toContain(`**${aiMessages[locale].approve}**`);
      const menu = adminCatalog(locale).aiIntegrations;
      expect(step).toContain(menu);
      expect(step.indexOf("/oauth/relay")).toBeGreaterThan(step.indexOf(menu));
      const pages = getPublicDocs(locale);
      const direct = pages.find(({ slug }) => slug === "mcp");
      const index = pages.find(({ slug }) => slug === "index");
      expect(direct?.title).not.toBe(guide?.title);
      const messages = aiMessages[locale];
      for (const page of [guide, direct]) {
        const fonts = page?.markdown
          .split("\n")
          .find(
            (line) =>
              line.startsWith("- ") && line.includes("`mcp:fonts:prepare`"),
          );
        expect(fonts).toContain(messages.prepareFontsScope);
        expect(fonts).toContain(messages.prepareFontsHint);
        for (const key of ["read", "render", "cancel", "delete"] as const) {
          const line = page?.markdown
            .split("\n")
            .find(
              (row) =>
                row.startsWith("- ") && row.includes("`mcp:" + key + "`"),
            );
          expect(line).toContain(messages[`${key}Scope`]);
          expect(line).toContain(messages[`${key}Hint`]);
        }
      }
      expect(direct?.markdown.trimStart().split("\n")[0]).toContain(
        "/docs/ai-connections/",
      );
      expect(guide?.markdown.trimStart().split("\n")[0]).toContain(
        "/docs/mcp/",
      );
      for (const target of ["mcp", "ai-connections"])
        expect(index?.markdown).toContain("/docs/" + target + "/");
      for (const page of pages) expect(page.markdown).not.toMatch(/[·・]/);
      const markdown = guide?.markdown ?? "";
      const tables = markdown
        .split("\n\n")
        .filter((block) => block.startsWith("| "));
      const html = guide?.html ?? "";
      const rendered = html.match(/<table\b[^>]*>[\s\S]*?<\/table>/g) ?? [];
      expect(tables).toHaveLength(1);
      expect(rendered).toHaveLength(1);
      const table = tables[0] ?? "";
      const markup = rendered[0] ?? "";
      const gateway = "https://latex-mcp.n624.jp/mcp";
      const address = "latex.example.com";
      for (const [page, comparison] of [
        [markdown, table],
        [html, markup],
      ] as const) {
        expect(comparison).not.toContain(address);
        expect(page.indexOf(address)).toBeGreaterThan(
          page.indexOf(comparison) + comparison.length,
        );
        expect(page.indexOf(address)).toBeGreaterThan(
          page.lastIndexOf(gateway),
        );
      }
      const identity = "Claude's OAuth client (CIMD)";
      const setup = markdown.slice(0, markdown.indexOf(table));
      const directory = setup.indexOf(
        "](https://claude.ai/plugins/id/fe9a51f9-03b9-4f45-9c0b-87eeb570f3f4%40anthropic-plugin-directory?via=directory)",
      );
      expect(directory).toBeGreaterThan(0);
      const connection = setup.indexOf("](#renderer-への接続方式を選ぶ)");
      expect(connection).toBeGreaterThan(directory);
      expect(setup.indexOf("ChatGPT", connection)).toBeGreaterThan(connection);
      expect(table).toContain("`" + identity + "`");
      expect(table).toContain("`" + gateway + "` | `" + gateway + "`");
      expect(markdown).toContain("`latex.example.com`");
      const cells = table
        .split("\n")
        .filter((_, i) => i !== 1)
        .map((row) =>
          row
            .split("|")
            .slice(1, -1)
            .map((cell) => cell.trim()),
        );
      const expectedRows = cells.map((row, index) => {
        const tag = index === 0 ? "th" : "td";
        return row.map((cell) => {
          const content = escapeHtml(cell)
            .replaceAll(/`([^`]+)`/g, "<code>$1</code>")
            .replaceAll(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
          return `<${tag}>${content}</${tag}>`;
        });
      });
      const htmlRows = Array.from(
        markup.matchAll(/<tr>([\s\S]*?)<\/tr>/g),
        ([, row]) => (row ?? "").trim().split("\n"),
      );
      expect(htmlRows).toEqual(expectedRows);
      const rows = cells.map((row) =>
        row.map((cell) => cell.replaceAll(/`|\*\*/g, "")),
      );
      const [empty, none] = {
        ja: ["両方とも空欄", "なし"],
        en: ["Leave both empty", "None"],
        cs: ["Obě pole nechte prázdná", "Žádné"],
        da: ["Lad begge felter stå tomme", "Ingen"],
        de: ["Beide Felder leer lassen", "Keine"],
        es: ["Deja ambos en blanco", "Ninguna"],
        fi: ["Jätä molemmat kentät tyhjiksi", "Ei mitään"],
        fr: ["Laissez les deux champs vides", "Aucun"],
        it: ["Lascia vuoti entrambi i campi", "Nessuna"],
        ko: ["둘 다 비워 둠", "없음"],
        nl: ["Laat beide velden leeg", "Geen"],
        no: ["La begge feltene stå tomme", "Ingen"],
        pl: ["Pozostaw oba pola puste", "Brak"],
        pt: ["Deixe ambos em branco", "Nenhum"],
        ru: ["Оставьте оба поля пустыми", "Не нужны"],
        sv: ["Lämna båda fälten tomma", "Inga"],
        tr: ["İkisini de boş bırakın", "Yok"],
        "zh-CN": ["两项都留空", "无"],
      }[locale];
      expect(rows.map((row) => row.slice(1))).toEqual([
        ["ChatGPT", "Claude"],
        [expect.stringMatching(/\S/), expect.stringMatching(/\S/)],
        [expect.stringMatching(/\S/), expect.stringMatching(/\S/)],
        [gateway, gateway],
        ["OAuth", expect.stringMatching(/^OAuth.+/)],
        [empty, "—"],
        ["—", identity],
        ["—", none],
      ]);
      expect(markdown).toMatch(/^> .*LuaLaTeX.*TikZ/m);
      if (locale === "en") {
        expect(rows[1]?.[1]).toContain("developer mode");
        expect(rows[1]?.[2]).toContain("custom connector");
        expect(rows[2]?.slice(1)).toEqual([
          "Any name you haven’t used yet",
          "Any name",
        ]);
        expect(rows[4]?.[2]).toBe("OAuth (detected automatically)");
        expect(table).toContain("Client ID and secret | Leave both empty");
        expect(table).toContain("Extra headers | — | None");
        expect(markdown).toContain(
          "Can I use LuaLaTeX and TikZ on this server? Please check before compiling anything.",
        );
      }
    },
  );

  it.each(displayLocales)(
    "keeps transfer recovery and operator instructions reachable in %s",
    (locale) => {
      const pages = getPublicDocs(locale);
      const root = locale === "ja" ? "/docs/" : `/${locale}/docs/`;
      const page = (slug: string) => {
        const found = pages.find((doc) => doc.slug === slug);
        if (!found) throw new Error(`Missing ${root}${slug}/`);
        return found;
      };
      const guide = page("ai-connections");
      const direct = page("mcp");
      const host = page("self-hosting");
      const linked = (from: typeof guide, to: typeof guide, id: string) => {
        expect(from.markdown).toContain(`](${root}${to.slug}/#${id})`);
        expect(to.html).toContain(`id="${id}"`);
      };
      linked(host, guide, "アプリを追加する");
      linked(direct, guide, "権限");
      linked(direct, guide, "接続できないとき");
      expect(direct.markdown).toMatch(
        /get_render_status.*nextCheckSeconds.*gateway_busy.*#接続できないとき/,
      );
      linked(direct, guide, "添付とダウンロード");
      linked(direct, host, "chatgpt-attachments");
      for (const id of [
        "ai-relay",
        "chatgpt-attachments",
        "public-mcp-gateway",
      ])
        linked(guide, host, id);
      for (const id of [
        "chunked-upload",
        "添付の取り込み結果を確認する",
        "chatgptに添付したpdfを検査する",
      ])
        linked(guide, direct, id);
      expect(guide.html).toContain('id="管理者向けの操作"');
      expect(guide.markdown).toContain(`](${root}web/)`);
      expect(guide.markdown).toMatch(
        /ATTACHMENT_UNSUPPORTED.*attachment_unsupported.*#chatgpt-attachments/,
      );
      expect(guide.markdown).toMatch(
        /ATTACHMENT_EXPIRED.*#添付の取り込み結果を確認する/,
      );
      expect(guide.markdown).toMatch(
        /gateway_busy.*retryAfterSeconds|retryAfterSeconds.*gateway_busy/,
      );
      expect(guide.markdown).not.toContain("sudo n624-latex server ai");
      const transfers = direct.markdown
        .split("{#chunked-upload}")[1]
        ?.split("\n## ")[0];
      expect(transfers).toMatch(
        /begin_source_upload.*upload_source_chunk.*finalize_source_upload/,
      );
      expect(transfers).toMatch(/get_source_upload_status.*receivedBytes/);
      expect(transfers).toMatch(
        /archiveReceipt.*source\.paths.*receipts.*nonUtf8Paths/,
      );
      expect(transfers).toMatch(/request_attached_pdf_inspection.*pdfSha256/);
      for (const field of [
        "get_source_attachment_status",
        "idempotencyKey",
        "unknown",
        "unavailable",
      ])
        expect(transfers).toContain("`" + field + "`");

      const [renderer = "", gateway = ""] = host.markdown.split(
        "{#public-mcp-gateway}",
      );
      expect(renderer).toContain(
        "sudo n624-latex server ai https status --json",
      );
      expect(renderer).toContain("--rotate-agent-key");
      expect(renderer).toContain("REMOTE_MCP_FILE_ORIGINS=*");
      expect(renderer).toContain("ATTACHMENT_ORIGIN_INVALID");
      expect(renderer).toContain("](#public-mcp-gateway)");
      expect(gateway).toContain("](#chatgpt-attachments)");
      expect(gateway).toContain("`https://files.oaiusercontent.com`");
      expect(renderer).toContain(
        "sudo systemctl restart latex-renderer-remote-mcp.service",
      );
      expect(renderer).toContain("attachmentImport");
      expect(renderer).toMatch(
        /get_profile.*REMOTE_MCP_ATTACHMENT_VERIFICATION_USER.*verify_attachment_delivery_origin/,
      );
      expect(gateway).not.toContain("verify_attachment_delivery_origin");
      for (const setting of [
        "GATEWAY_FILE_ORIGINS=*",
        "GATEWAY_MAX_OPERATIONS=2",
        "GATEWAY_MAX_OPERATIONS_PER_PROFILE",
        "GATEWAY_QUEUE_WAIT_MS",
        "GATEWAY_MAX_QUEUED",
        "GATEWAY_MAX_QUEUED_PER_PROFILE",
        "GATEWAY_LARGE_BUDGET_BYTES",
        "GATEWAY_LARGE_BUDGET_BYTES_PER_PROFILE",
        "GATEWAY_REPLY_DELIVERY_MS",
        "GATEWAY_ORDINARY_RESPONSE_BYTES",
        "GATEWAY_MAX_RESPONSE_BYTES",
        "GATEWAY_NATIVE_UPLOADS=off",
        "GATEWAY_NATIVE_UPLOAD_TEST_PROFILE_IDS",
      ])
        expect(gateway).toContain("`" + setting + "`");
      expect(gateway).toMatch(
        /GATEWAY_MAX_OPERATIONS`.*256.*GATEWAY_MAX_OPERATIONS_PER_PROFILE.*32/,
      );
      expect(gateway).toMatch(/GATEWAY_QUEUE_WAIT_MS.*10000.*gateway_busy/);
      expect(gateway).not.toContain("GATEWAY_MAX_LARGE_PER_PROFILE");
      expect(gateway).toMatch(
        /GATEWAY_ORDINARY_RESPONSE_BYTES.*160 KiB.*GATEWAY_LARGE_BUDGET_BYTES.*48 MiB.*GATEWAY_MAX_RESPONSE_BYTES.*24 MiB.*HTTPS/,
      );
      expect(gateway).toMatch(
        /GATEWAY_NATIVE_UPLOADS=off.*`test`.*`on`.*`mcp:render`.*74.*77/,
      );
      expect(gateway).toContain("](#service-memory-limits)");
      expect(gateway).toContain(
        "https://github.com/n624-dev/latex-renderer/blob/main/docs/public-mcp-gateway.md",
      );
    },
  );

  it.each(displayLocales)(
    "documents the guarded update and recovery in %s",
    (locale) => {
      const docs = getPublicDocs(locale);
      const updates = docs.find(({ slug }) => slug === "updates")?.markdown;
      expect(updates).toContain(
        "Release vX has no latex-renderer-server-X.tar.gz asset",
      );
      for (const command of [
        "update-preflight",
        "updater-bootstrap upgrade VERSION",
        "updater-bootstrap recover",
      ]) {
        expect(updates).toContain(`sudo /usr/bin/n624-latex server ${command}`);
      }
      expect(updates).toContain(recoveryWarnings[locale]);
      expect(updates).toContain("/backups/#データを復旧する場合");
      const rollback = adminCatalog(locale).rollBackToPrevious;
      for (const { slug, markdown } of docs) {
        expect(markdown, slug).not.toContain(`**${rollback}**`);
        expect(markdown, slug).not.toContain("/updates/#前の版へ戻す");
      }
      const reference = docs.find(({ slug }) => slug === "reference")?.markdown;
      expect(updates).toContain(
        `[${migrationLinks[locale]}](${locale === "ja" ? "" : `/${locale}`}/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)`,
      );
      expect(updates).toContain("v1.3.3 → v1.3.4");
      expect(reference).toContain("version=1.3.3");
      expect(reference).toContain("VERSION=1.3.3");
      expect(reference).toContain("v1.3.1–v1.3.2 → v1.3.3");
      const prerequisites = (through: string) =>
        reference
          ?.split(`**v1.2.x / v1.3.1–${through}**`)[1]
          ?.split("\n> **")[0];
      const deployment = prerequisites("v1.3.3");
      expect(deployment).toContain("`UPDATE_DEPLOY_USER`");
      expect(deployment).toMatch(
        /v1\.3\.3–v1\.3\.4.*`\$HOME\/\.local\/share\/pnpm\/bin\/pnpm`.*`11\.24\.0`/,
      );
      expect(reference).toContain("`/usr/local/bin/pnpm` 11.24.0");
      const packages = prerequisites("v1.3.9");
      expect(packages).toMatch(/v1\.7\.3.*`\/usr\/bin\/bsdtar`/);
      expect(packages).toContain(
        "sudo apt-get install acl libarchive-tools unzip",
      );
      const backup = prerequisites("v1.6.9");
      expect(backup).toContain(
        "sudo systemctl start latex-renderer-backup.service",
      );
      expect(backup).toContain(
        "/opt/latex-renderer/current/deploy/scripts/restore-test.mjs",
      );
      const backups = docs.find(({ slug }) => slug === "backups")?.markdown;
      expect(backups).toContain(recoveryWarnings[locale]);
      expect(updates).toContain("/backups/#save-172");
      expect(backups).toContain(
        'sudo cp "$src/recovery.tar.age" "$src/summary.json" "$dst/"',
      );
      expect(backups).toContain("v1.7.2–v1.7.3");
      expect(backups).toContain("v1.7.4–v1.7.8");
      expect(backups).toContain(
        "sudo /usr/bin/n624-latex server recovery status",
      );
      expect(backups).toContain(
        "sudo /usr/bin/n624-latex server recovery acknowledge POINT_ID",
      );
      expect(backups).toContain(
        "sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs acknowledge POINT_ID",
      );
    },
  );

  it("publishes the versioned general-user self-hosting guide", () => {
    const selfHosting = publicDocs.find(({ slug }) => slug === "self-hosting");
    const reference = publicDocs.find(({ slug }) => slug === "reference");
    const { version } = JSON.parse(
      readFileSync(
        new URL("../docs/self-hosting-release.json", import.meta.url),
        "utf8",
      ),
    ) as { version: string };
    expect(selfHosting).toBeDefined();
    expect(selfHosting?.html).toContain(serverArchive(version));
    expect(selfHosting?.html).toContain("/opt/latex-renderer/update-staging");
    expect(selfHosting?.html).toContain("bootstrap-published-host.mjs");
    expect(selfHosting?.html).toContain("/opt/latex-renderer/updater");
    expect(reference?.html).toContain("bootstrap-update-manager-transition.sh");
    expect(reference?.html).toContain("専用 UID");
    expect(reference?.html).toContain("GitHub トークンを渡しません");
    expect(selfHosting?.html).toContain("--bundle");
    expect(selfHosting?.html).not.toContain(
      "chmod 2770 /var/lib/latex-renderer",
    );
    expect(selfHosting?.html).toContain("現在の提供状況");
    expect(selfHosting?.html).toContain(
      "公開後にタグや配布ファイルを差し替えできない",
    );
    expect(selfHosting?.html).toContain("sha256sum --check");
    expect(selfHosting?.html).toContain("install-host.sh");
    expect(selfHosting?.html).not.toContain("まだ正式提供前");
    expect(selfHosting?.html).toContain("main");
    expect(selfHosting?.html).toContain('id="tex環境の初期設定"');
    expect(selfHosting?.html).toContain(
      "最初の TeX 実行環境はセットアップで用意されます",
    );
    expect(selfHosting?.html).toContain("バックアップ");
  });

  it("renders Japanese, code, tables, admonitions, and stable heading anchors", () => {
    const page = docsPage();

    expect(page).toContain("最短でPDFを作る");
    expect(page).toContain(
      '<pre tabindex="0" role="region" aria-label="コード例"><code class="language-latex">',
    );
    expect(renderPublicDoc("api")).toContain('<div class="table-wrap"><table>');
    expect(page).toContain('<div class="notice warning">');
    expect(page).toContain('id="最短でpdfを作る"');
    expect(page).toContain('href="#最短でpdfを作る"');
    expect(page).toContain('aria-current="page"');
    expect(page).toContain(`<time datetime="${publicDocs[0]?.updated}">`);
    expect(page).toMatch(/<time datetime="[^"]+">\d{4}\/\d{2}\/\d{2}<\/time>/);
  });

  it("deduplicates heading fragments and escapes raw HTML", () => {
    const html = renderMarkdown(
      "## 同じ見出し\n\n## 同じ見出し\n\n<script>alert(1)</script>",
    );

    expect(html).toContain('id="同じ見出し"');
    expect(html).toContain('id="同じ見出し-2"');
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>");
  });

  it("keeps an explicit heading fragment when the release changes", () => {
    const html = renderMarkdown(
      "> [!DETAILS] 手動ダウンロード\n>\n> ### v1.7.0をダウンロードして検証 {#v1-6-9をダウンロードして検証}",
    );

    expect(html).toContain(
      '<h3 id="v1-6-9をダウンロードして検証">v1.7.0をダウンロードして検証',
    );
    expect(html).not.toContain("{#");
  });

  it("folds Markdown details without allowing raw HTML and retains nested anchors", () => {
    const html = renderMarkdown(
      '> [!DETAILS] <img src=x onerror=alert(1)>\n>\n> ### 詳細の見出し\n>\n> ```js\n> console.log("example");\n> ```\n>\n> <script>alert(1)</script>',
    );
    expect(html).toContain('<details class="docs-details">');
    expect(html).toContain("<summary>&lt;img");
    expect(html).toContain('id="詳細の見出し"');
    expect(html).toContain('class="language-js"');
    expect(html).not.toMatch(/<(?:script|img)\b/);
  });

  it("keeps relocated operating constraints and safe recovery procedures reachable", () => {
    const reference = renderPublicDoc("reference");
    for (const text of [
      "OUTPUT_BUSY",
      "X-Latex-Renderer-Client-IP",
      "remote_mcp.rpc_result",
      "bootstrap-update-manager-transition.sh",
      "ファイル自体は絶対に削除しないでください",
      "Content",
      "1,000",
      "10,000",
    ]) {
      expect(reference).toContain(text);
    }
    expect(
      renderPublicDoc("api").match(/class="docs-details"/g)?.length ?? 0,
    ).toBeGreaterThanOrEqual(4);
  });

  it("keeps every document reachable without decorative headings or repeated metadata", () => {
    for (const document of publicDocs) {
      const page = renderPublicDoc(document.slug);
      expect(page).not.toContain('class="eyebrow"');
      expect(page).toContain(
        '<details class="docs-menu"><summary>ガイド一覧</summary>',
      );
      expect(page.match(/class="docs-nav-group group"/g)).toHaveLength(3);
      for (const entry of publicDocs) {
        expect(page).toContain(
          `href="${entry.slug === "index" ? "/docs/" : `/docs/${entry.slug}/`}"`,
        );
      }
      expect(page.indexOf('class="docs-meta"')).toBeGreaterThan(
        page.indexOf("</article>"),
      );
      expect(page).toContain(
        `href="https://github.com/n624-dev/latex-renderer/blob/main/${document.sourcePath}"`,
      );
      if (document.slug !== "contributing")
        expect(page).toContain("このガイドへのフィードバック");
      expect(page.includes('class="docs-toc"')).toBe(
        document.headings.length >= 5,
      );
    }
  });

  it.each([
    {
      label: "balanced parentheses",
      markdown: "[docs](/docs/(renderer))",
      href: "/docs/(renderer)",
    },
    {
      label: "unbalanced parentheses",
      markdown: "[docs](/docs/(renderer)",
      href: null,
    },
    {
      // CommonMark excludes only ASCII spaces and controls from a destination.
      label: "Unicode whitespace after the destination",
      markdown: `[docs](/docs/${"\u2000".repeat(128)})`,
      href: `/docs/${"%E2%80%80".repeat(128)}`,
    },
  ])(
    "renders $label through the actual documentation renderer",
    ({ markdown, href }) => {
      const html = renderMarkdown(markdown);
      if (href === null) {
        expect(html).not.toContain("<a ");
        expect(html).toContain(markdown);
      } else {
        expect(html).toContain(`<a href="${href}">docs</a>`);
      }
    },
  );

  it("keeps detailed AI guidance outside the minimal Skill entry point", () => {
    const page = integrationsDocsPage();
    const skill = readFileSync(
      new URL(
        "../integrations/latex-renderer/skills/latex-renderer/SKILL.md",
        import.meta.url,
      ),
      "utf8",
    );

    expect(page).toContain("references/");
    expect(skill).toContain("references/workflow.md");
    expect(skill).toContain("never render every `.tex` automatically");
    expect(skill.split("\n").length).toBeLessThan(30);
  });

  it("is deterministic", () => {
    expect(docsPage()).toBe(docsPage());
  });
});
