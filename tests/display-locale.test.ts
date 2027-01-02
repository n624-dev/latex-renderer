import {
  aiMessages,
  operationMessages,
  permissionList,
  missingMcpPermission,
} from "../packages/shared/src/ai-messages.js";
import { cliCatalog } from "../apps/cli/src/messages.js";
import { projectCountKey } from "../apps/admin-web/src/browser/app/project-count.js";
import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { AppError } from "@latex-renderer/shared";
import { retentionLabel } from "../packages/shared/src/retention-labels.js";
import {
  localizedDiagnostic,
  localizedStorageQuotaDetails,
} from "@latex-renderer/shared/diagnostic-locale";
import {
  displayLocales,
  matchDisplayLocale,
  preferredDisplayLanguages,
  resolveDisplayLocale,
} from "../packages/shared/src/locale.js";
import {
  english,
  type EditorCatalog,
} from "../apps/admin-web/src/editor/messages.js";
import { editorContent } from "../apps/admin-web/src/editor/template.js";
import japanese from "../apps/admin-web/src/editor/locales/ja.js";
import { kinds } from "../deploy/scripts/notification-settings.mjs";
import { setupTexts } from "../deploy/scripts/setup-messages.mjs";
import { menuCatalog } from "../apps/cli/src/menu-messages.js";
import { adminCliCatalog } from "../apps/admin-cli/src/messages.js";
import {
  adminCatalog,
  createAdminMessage,
  validateAdminCatalogs,
} from "../apps/admin-web/src/admin-messages.js";
import {
  siteCatalog,
  validateSiteCatalogs,
} from "../apps/admin-web/src/site-messages.js";
import {
  uploadCatalog,
  validateUploadCatalogs,
} from "../apps/admin-web/src/upload-catalog.js";
import { editorChrome } from "../apps/admin-web/src/editor/chrome-messages.js";
import { catalog as localMcpCatalog } from "../apps/mcp-server/src/mcp-messages.js";
import { browserMessages } from "../apps/public-mcp-gateway/src/browser-messages.js";
import { consentCatalog } from "../apps/remote-mcp/src/consent-messages.js";
import {
  draftFilePageConflict,
  rendererMcpEnglishMessages,
} from "../packages/contracts/src/renderer-mcp-messages.js";
import { setupDiagnosticCatalog } from "../packages/setup-core/src/user-diagnostics.js";
import { clientSetupMessages } from "../packages/setup-web/src/messages.js";
import {
  appCatalog,
  validateAppCatalogs,
} from "../apps/admin-web/src/app-messages.js";

const parameters = (value: string) =>
  value.match(/\{\w+\}|\$|\\begin(?=\{document\})|\^/g)?.sort() ?? [];

type Catalog = Readonly<Record<string, string>>;
const translatedLocales = displayLocales.filter((locale) => locale !== "en");

function checkCatalog(name: string, expected: Catalog, actual: Catalog) {
  const problems: string[] = [];
  expect(Object.keys(actual).sort(), name).toEqual(
    Object.keys(expected).sort(),
  );
  for (const [key, source] of Object.entries(expected)) {
    const value = actual[key];
    if (!source.trim() || typeof value !== "string" || !value.trim()) {
      problems.push(`${key} is empty`);
      continue;
    }
    if (parameters(value).join() !== parameters(source).join())
      problems.push(`${key} has different substitutions`);

    for (const token of source.match(/--[a-z-]+|[a-z]+_[a-z_]+/g) ?? []) {
      if (!value.includes(token)) problems.push(`${key} omits ${token}`);
    }

    // Short labels can be cognates, and product names stay unchanged.
    const words = source
      .replace(/LaTeX Renderer|TeX Live|\{\w+\}/g, "")
      .match(/[a-z]+/gi);
    if (words && words.length > 1 && source.trim() === value.trim())
      problems.push(`${key} still uses English`);
  }
  expect(problems, name).toEqual([]);
}

async function readJsonCatalog(path: string) {
  const text = await readFile(new URL(path, import.meta.url), "utf8");
  const catalog = JSON.parse(text) as Catalog;
  // Parsing a flat catalog silently discards earlier values of repeated keys.
  expect(text.match(/^\s*"/gm), path).toHaveLength(Object.keys(catalog).length);
  return catalog;
}

function keyedBySource(messages: Catalog): Record<string, string> {
  return Object.fromEntries(Object.keys(messages).map((key) => [key, key]));
}

describe("display locale", () => {
  it.each(displayLocales)(
    "distinguishes page actions and cleanup outcomes in %s",
    (locale) => {
      const app = appCatalog(locale);
      const actions = [
        app.cleanupSkipPage,
        app.cleanupDeletePage,
        app.cleanupReviewRemaining,
      ];
      const outcomes = [app.cleanupPageMore, app.cleanupPageLast];
      const messages = [...actions, ...outcomes];
      expect(new Set(messages).size).toBe(messages.length);
      for (const old of [
        app.more,
        app.cleanupOutputs,
        app.storageDeleteResults,
        app.retentionSaved,
      ])
        expect(messages).not.toContain(old);
      for (const label of [app.cleanupDeletePage, ...outcomes])
        expect(parameters(label)).toEqual(["{count}"]);
      for (const label of [app.cleanupSkipPage, app.cleanupReviewRemaining])
        expect(parameters(label)).toEqual([]);
    },
  );

  it.each(displayLocales)(
    "names account actions and external user IDs consistently in %s",
    (locale) => {
      const t = adminCatalog(locale);
      expect(t.externalUserIdentifierSubject).toBe(t.signInSourceId);
      expect(t.identitySubject).toBe(t.signInSourceId);
      const questions = [
        t.disableUserQuestion,
        t.disableServiceAccountQuestion,
        t.disableAndRevokeQuestion,
        t.revokeKeyQuestion,
      ];
      expect(new Set(questions).size).toBe(questions.length);
      for (const question of questions) expect(question).toMatch(/[?？]$/u);
      // The column label is also visible on phones, so the value stands alone.
      expect(t.neverExpires.trim()).not.toBe("");
      expect(t.neverExpires).not.toContain(t.expires);
      if (locale === "en") expect(t.neverExpires).toBe("Never");
      if (locale === "ja") expect(t.neverExpires).toBe("なし");
    },
  );

  it.each(displayLocales)(
    "distinguishes admin deadline actions in %s",
    (locale) => {
      const admin = adminCatalog(locale);
      const actions = [
        admin.cleanupSkipPage,
        admin.cleanupReviewCurrent,
        admin.cleanupApplyPage,
      ];
      expect(new Set(actions).size).toBe(actions.length);
      expect(actions).not.toContain(admin.nextPage);
      expect(actions).not.toContain(admin.applyChanges);
      expect(parameters(admin.cleanupApplyPage)).toEqual(["{count}"]);
      expect(parameters(admin.cleanupSkipPage)).toEqual([]);
      expect(parameters(admin.cleanupReviewCurrent)).toEqual([]);
    },
  );

  it("uses Japanese wording and punctuation for retention reasons, including regional tags", () => {
    const value = {
      state: "none",
      reasons: ["user", "job", "download"],
    } as const;
    expect(retentionLabel(value, "ja-JP")).toBe(
      "期限なし、利用者の設定、変換で使用中、ダウンロード中",
    );
    expect(retentionLabel(value, "ja", false)).toBe(
      "利用者の設定、変換で使用中、ダウンロード中",
    );
    expect(retentionLabel(value, "en", false)).toBe(
      "User setting, Used by a job, Download in progress",
    );
  });

  it.each(displayLocales)(
    "distinguishes review and file deadlines in %s",
    (locale) => {
      const app = appCatalog(locale),
        admin = adminCatalog(locale);
      expect(app.cleanupApplyBy).toBe(admin.cleanupApplyBy);
      expect(app.cleanupApplyBy).toContain("{date}");
      expect(app.cleanupApplyBy).not.toBe(app.keptUntil);
      expect(admin.cleanupBefore).not.toBe(admin.cleanupAfter);
      expect(admin.cleanupUnchanged).toBe(app.cleanupUnchanged);
      expect(app.cleanupUnchanged).not.toBe(app.cleanupRemove);
      expect(admin.cleanupBackup).not.toBe(admin.cleanupBackupPending);
    },
  );

  it.each(displayLocales)(
    "distinguishes request decisions and names the selected account in %s",
    (locale) => {
      const labels = adminCatalog(locale);
      expect(labels.approveRequestTitle).not.toBe(labels.approveRequest);
      expect(labels.declineRequestTitle).not.toBe(labels.declineRequest);
      expect(labels.approveRequestTitle).not.toBe(labels.declineRequestTitle);
      expect(labels.confirmLink.split("{account}")).toHaveLength(2);
      expect(labels.noOpenNotifications).not.toMatch(/\(0\)|（0）/);
    },
  );

  it.each(displayLocales)(
    "names the delivery setting exactly as in server setup in %s",
    (locale) => {
      const admin = adminCatalog(locale);
      const setting = setupTexts(locale).delivery;
      expect(admin.delivery).toBe(setting);
      const help = createAdminMessage(admin)("deliverySetupHelp", {
        delivery: admin.delivery,
      });
      expect(help).toContain(setting);
      for (const text of [
        admin.deliveryEmail,
        admin.deliveryPending,
        admin.deliverySetup,
        help,
      ])
        expect(text).not.toMatch(/[・·/]/);
    },
  );

  it.each(displayLocales)("uses the Project mode names in %s", (locale) => {
    const project = appCatalog(locale);
    const help = adminCatalog(locale).projectPinningHelp;
    expect(help.trim()).not.toBe("");
    expect(setupTexts(locale).projectPinningHelp).toBe(help);
    for (const catalog of [
      adminCatalog(locale),
      adminCliCatalog(locale),
      setupTexts(locale),
    ]) {
      for (const key of [
        "timedOutputs",
        "finalOnly",
        "individualOutputs",
        "latestSuccess",
        "allSuccesses",
      ] as const)
        expect(catalog[key]).toBe(project[key]);
      expect(catalog.pinningSetting).toBe(adminCatalog(locale).pinningSetting);
      expect(catalog.pinningSetting).not.toMatch(/[0-9]/);
      expect(catalog.projectOutputMode).not.toMatch(/[0-9]/);
    }
  });

  it.each(displayLocales)(
    "warns about revision source ZIPs before deletion in %s",
    (locale) => {
      const warning = appCatalog(locale).removeThisProjectFromYourList;
      expect(warning).not.toMatch(/[·・]/);
      const paragraphs = warning.split("\n\n");
      expect(paragraphs).toHaveLength(2);
      expect(paragraphs[0]).toContain(operationMessages[locale].revisionZip);
      expect(paragraphs[1]).toMatch(/\S/);
      for (const message of Object.values(operationMessages[locale]))
        expect(message).not.toMatch(/[·・]/);
    },
  );

  it.each(displayLocales)(
    "uses the connection page name throughout the web menus in %s",
    (locale) => {
      const { approve, denyConnection, connectionServer } = aiMessages[locale];
      expect(consentCatalog(locale)).toMatchObject({
        approve,
        deny: denyConnection,
      });
      expect(browserMessages[locale]).toMatchObject({
        allowConnection: approve,
        installation: connectionServer,
      });
      const name = aiMessages[locale].connections;
      expect(siteCatalog(locale).aiIntegrations).toBe(name);
      expect(siteCatalog(locale).externalName).toBe(name);
      expect(adminCatalog(locale).aiIntegrations).toBe(name);
    },
  );
  it.each(displayLocales)(
    "explains each granted permission in the %s connection overview",
    (locale) => {
      const t = aiMessages[locale];
      const scopes = [
        "mcp:read",
        "mcp:render",
        "mcp:cancel",
        "mcp:delete",
        "mcp:fonts:prepare",
      ] as const;
      const missing = missingMcpPermission(t, "mcp:fonts:prepare");
      expect(missing).toContain("mcp:fonts:prepare");
      expect(missing).toContain(t.prepareFontsScope);
      expect(missing).toContain(t.missingPermission);
      const approval = permissionList(
        scopes,
        locale,
        (value) => value,
        "approval",
      );
      const overview = permissionList(
        scopes,
        locale,
        (value) => value,
        "overview",
      );
      for (const key of [
        "read",
        "render",
        "cancel",
        "delete",
        "prepareFonts",
      ] as const) {
        const label = t[`${key}Scope`];
        const hint = t[`${key}Hint`];
        expect(approval).toContain(label);
        expect(approval).toContain(hint);
        expect(overview).toContain(label);
        expect(overview).toContain(
          `<span>${label}</span><small>${hint}</small>`,
        );
      }
    },
  );
  it("distinguishes editing document files from deleting saved projects", () => {
    expect(aiMessages.ja).toMatchObject({
      renderHint: "文書内のファイルの追加と削除もできます。",
      deleteScope: "プロジェクトや変換結果の削除を許可",
      deleteHint: "改訂も削除できます。結果の保存期間や最終版も変更できます。",
    });
    expect(aiMessages.en.deleteScope).toBe(
      "Allow deleting projects and conversion results",
    );
  });
  it("checks web catalogues before English fallback", () => {
    expect(validateAppCatalogs()).toEqual([]);
    expect(validateAdminCatalogs()).toEqual([]);
    expect(validateSiteCatalogs()).toEqual([]);
    expect(validateUploadCatalogs()).toEqual([]);
  });

  it.each(translatedLocales)(
    "checks translated interface messages in %s",
    async (locale) => {
      const { sessionReload, reloadPage } = siteCatalog(locale);
      expect(appCatalog(locale).reloadThePageToRefreshYour).toBe(sessionReload);
      expect(adminCatalog(locale).reloadThePageToRefreshYour).toBe(
        sessionReload,
      );
      expect(reloadPage).not.toBe(siteCatalog("en").reloadPage);
      for (const [name, read] of Object.entries({
        appCatalog,
        adminCatalog,
        siteCatalog,
        uploadCatalog,
        cliCatalog,
        menuCatalog,
        adminCliCatalog,
        clientSetupMessages,
        consentCatalog,
        localMcpCatalog,
      })) {
        checkCatalog(name, read("en"), read(locale));
      }
      const connectionActions = [
        "connectionAdd",
        "connectionDefault",
        "connectionImport",
        "connectionRemove",
        "connectionExit",
      ] as const;
      expect(
        connectionActions.map((key) => cliCatalog(locale)[key]),
      ).not.toEqual(connectionActions.map((key) => cliCatalog("en")[key]));
      checkCatalog("editor controls", editorChrome.en, editorChrome[locale]);
      checkCatalog("connection", browserMessages.en, browserMessages[locale]);
      expect(adminCatalog(locale).dailyMath).toContain("_");
      expect(browserMessages[locale].enterCode).toContain(
        browserMessages[locale].connections,
      );

      const diagnostics = await readJsonCatalog(
        `../packages/shared/locales/diagnostics/${locale}.json`,
      );
      const canonical = await readJsonCatalog(
        "../packages/shared/locales/diagnostics/ja.json",
      );
      const keys = keyedBySource(canonical);
      // Non-Japanese catalogues also accept five legacy Japanese consent messages.
      if (locale !== "ja") {
        for (const key of [
          "Remote MCPを承認 | LaTeX Renderer",
          "ジョブ状態と成果物メタデータの確認",
          "レンダリングの作成・確認・中止・削除",
          "レンダリングジョブの作成",
          "許可すると、この接続はあなたが所有する入力ファイルと変換だけを操作できます。",
        ])
          keys[key] = key;
      }
      checkCatalog("diagnostics", keys, diagnostics);
      expect(localizedDiagnostic(draftFilePageConflict, locale)).toBe(
        localMcpCatalog(locale).restartDraftFiles,
      );
      checkCatalog(
        "setup diagnostics",
        keyedBySource(setupDiagnosticCatalog("ja")),
        setupDiagnosticCatalog(locale),
      );

      const remote = await readJsonCatalog(
        `../apps/remote-mcp/locales/${locale}.json`,
      );
      checkCatalog("Remote MCP", rendererMcpEnglishMessages, remote);
    },
  );

  it.each(displayLocales)(
    "names the actual delete action after clearing the final version in %s",
    (locale) => {
      const { projectReleaseFirst, deleteProject } = appCatalog(locale);
      expect(projectReleaseFirst).toContain(deleteProject);
    },
  );

  it.each(displayLocales)(
    "describes the same emergency stop in the confirmation and CLI in %s",
    (locale) => {
      const { emergencyLockdown, stopAllUse } = adminCatalog(locale);
      expect(stopAllUse.startsWith(emergencyLockdown)).toBe(false);
      expect(adminCliCatalog(locale).emergencyStop).toContain(stopAllUse);
    },
  );

  it.each(displayLocales)(
    "inflects project counts and deletion messages in %s",
    (locale) => {
      const app = appCatalog(locale);
      const rules = new Intl.PluralRules(locale);
      for (const key of [
        "projectRevisionCount",
        "storageResultsQuestion",
        "storageRevisionsQuestion",
        "storageDeleteResults",
        "storageDeleteRevisions",
        "storageWorking",
        "storageDone",
        "storageLoseTex",
      ] as const) {
        for (const count of [0, 1, 2, 5, 11, 21, 22, 25, 50]) {
          const category = rules.select(count);
          const selected = projectCountKey(key, count, rules);
          expect(selected).toBe(
            key +
              (category === "one" ? "One" : category === "few" ? "Few" : ""),
          );
          expect(parameters(app[selected])).toEqual(["{count}"]);
          expect(app[selected]).not.toMatch(/[（(]\{count\}[）)]/);
        }
      }
      expect(app.sourceFileNameColumn).not.toBe(app.sourceFileName);
    },
  );

  it.each([
    ["en", 1, "Delete 1 revision?"],
    ["en", 2, "Delete 2 revisions?"],
    ["cs", 2, "Smazat 2 revize?"],
    ["cs", 5, "Smazat 5 revizí?"],
    ["ru", 21, "Удалить 21 версию?"],
    ["ru", 22, "Удалить 22 версии?"],
    ["ru", 25, "Удалить 25 версий?"],
    ["pl", 1, "Usunąć 1 wersję?"],
    ["pl", 21, "Usunąć 21 wersji?"],
    ["pl", 22, "Usunąć 22 wersje?"],
  ] as const)(
    "asks for confirmation in %s for %i revisions",
    (locale, count, question) => {
      const key = projectCountKey(
        "storageRevisionsQuestion",
        count,
        new Intl.PluralRules(locale),
      );
      expect(appCatalog(locale)[key].replace("{count}", String(count))).toBe(
        question,
      );
    },
  );

  it.each(displayLocales)(
    "keeps uninflected count labels independent of the number in %s",
    (locale) => {
      // These templates only interpolate. They cannot inflect a noun after the number.
      const categories = new Intl.PluralRules(locale).resolvedOptions()
        .pluralCategories;
      // Turkish keeps the noun singular after numerals even with multiple categories.
      if (categories.length === 1 || locale === "tr") return;
      const app = appCatalog(locale);
      const admin = adminCatalog(locale);
      for (const message of [
        app.historyDays,
        app.countRevisionsDate,
        app.cleanupDeletePage,
        app.cleanupPageMore,
        app.cleanupPageLast,
        admin.retryJobsCreated,
        admin.retentionDeletionList,
        admin.retentionDeletedArchives,
      ]) {
        expect(message).not.toMatch(
          /\{(?:count|days|generations|maxAgeDays|maxGenerations)\}\s+\p{L}/u,
        );
      }
    },
  );
  it.each(translatedLocales)(
    "localizes output protections and their guide labels in %s",
    (locale) => {
      for (const message of [
        "Release the retained Project outputs before deleting this Job",
        "Release the retained Project outputs before retrying SVG",
        "Review and apply release-all before deleting this Project",
        "Review the current retention plan again",
        "Select individual storage and a Job that is not already kept",
        "This Job has no separate retention to release",
        "Only pin and release require a target. Only latest supports immediate cleanup.",
        "Clear the final version before deleting this Project",
        "Clear the Project's final version before deleting this Job",
        "Clear the final version before retrying this Job's SVG stage",
      ]) {
        expect(localizedDiagnostic(message, locale)).not.toBe(message);
      }
      for (const key of [
        "projectFinalVersionGuide",
        "projectOutputRetentionGuide",
        "confirmClearFinalVersion",
        "confirmReplaceFinalVersion",
        "finalVersionCleared",
      ] as const) {
        expect(appCatalog(locale)[key], key).not.toBe(appCatalog("en")[key]);
      }
    },
  );

  it("localizes quota diagnostics and interpolates each visible category in all 18 languages", () => {
    const message = "User storage quota is exhausted";
    const error = new AppError("USER_STORAGE_QUOTA", message, 429, {
      requestedBytes: 101,
      used: 202,
      maximum: 303,
      visible: {
        sourceBytes: 404,
        outputBytes: 505,
        legacyJobSourceBytes: 606,
        reservedOutputBytes: 707,
        previewReservationBytes: 808,
        draftCacheBytes: 909,
        jobMetadataBytes: 919,
      },
      quotaOnly: { retainedJobMetadataBytes: 929, otherInternalBytes: 939 },
    });
    const preview = new AppError("PREVIEW_FAILED", "Preview failed", 409, {
      previewErrorCode: "USER_STORAGE_QUOTA_EXCEEDED",
    });
    const draftReply = (reason: "account" | "server") =>
      new AppError(
        "DRAFT_REPLY_STORAGE_QUOTA",
        "Draft reply storage is full",
        429,
        {
          draftReplyQuota: { usedBytes: 8192, quotaBytes: 12288, reason },
        },
      );
    const english = localizedStorageQuotaDetails(error, "en", true);
    const englishPreview = localizedStorageQuotaDetails(preview, "en");
    expect(english?.storageGuidance).toContain(
      "revisions linked to retained Job history are protected",
    );
    expect(englishPreview?.storageGuidance).toContain("Job's output budget");
    for (const locale of displayLocales) {
      const diagnostic = localizedStorageQuotaDetails(error, locale, true);
      const previewDiagnostic = localizedStorageQuotaDetails(preview, locale);
      const accountError = draftReply("account");
      const replyDiagnostic = localizedStorageQuotaDetails(
        accountError,
        locale,
        true,
      );
      const serverDiagnostic = localizedStorageQuotaDetails(
        draftReply("server"),
        locale,
        true,
      );
      const legacyDiagnostic = localizedStorageQuotaDetails(error, locale);
      expect(
        localizedStorageQuotaDetails(accountError, locale),
      ).toBeUndefined();
      const localized = localizedDiagnostic(message, locale);
      expect(
        diagnostic?.storageUsage?.match(/\d+/g)?.map(Number).sort(),
        locale,
      ).toEqual([101, 202, 303, 404, 505, 606, 707, 808, 909, 919, 929, 939]);
      expect(
        legacyDiagnostic?.storageUsage?.match(/\d+/g)?.map(Number).sort(),
        locale,
      ).toEqual([101, 202, 303, 404, 505, 606, 707, 808, 909]);
      expect(diagnostic?.storageUsage, locale).not.toMatch(/\{\w+\}/);
      expect(diagnostic?.storageGuidance, locale).toBeTruthy();
      expect(previewDiagnostic?.storageGuidance, locale).toContain(
        diagnostic?.storageGuidance ?? "",
      );
      expect(replyDiagnostic?.draftReplyQuota, locale).toEqual({
        usedBytes: 8192,
        quotaBytes: 12288,
        reason: "account",
      });
      expect(serverDiagnostic?.draftReplyQuota, locale).toEqual({
        usedBytes: 8192,
        quotaBytes: 12288,
        reason: "server",
      });
      expect(serverDiagnostic?.storageGuidance, locale).not.toBe(
        replyDiagnostic?.storageGuidance,
      );
      expect(
        replyDiagnostic?.storageUsage?.match(/\d+/g)?.map(Number).sort(),
        locale,
      ).toEqual([12288, 8192]);
      if (locale === "en") continue;
      expect(localized, locale).not.toBe(message);
      expect(diagnostic?.storageUsage, locale).not.toBe(english?.storageUsage);
      expect(diagnostic?.storageGuidance, locale).not.toBe(
        english?.storageGuidance,
      );
      expect(previewDiagnostic?.storageGuidance, locale).not.toContain(
        "Job's output budget",
      );
      expect(replyDiagnostic?.storageUsage, locale).not.toContain(
        "Retained Draft replies use",
      );
      expect(replyDiagnostic?.storageGuidance, locale).not.toContain(
        "Your account's Draft reply limit",
      );
      expect(serverDiagnostic?.storageGuidance, locale).not.toContain(
        "The server-wide Draft reply limit",
      );
      expect(localizedDiagnostic(accountError.message, locale)).not.toBe(
        accountError.message,
      );
    }
  });

  it("provides all 18 editor catalogs with matching message parameters and CodeMirror phrases", async () => {
    expect(english.file).toBe("Files");
    expect(adminCatalog("en").files).toBe(english.file);
    expect(appCatalog("en").files).toBe(english.file);
    expect(adminCatalog("en").file).toBe("File");
    expect(adminCatalog("en").language).toBe("Languages");
    const root = new URL(
      "../apps/admin-web/src/editor/locales/",
      import.meta.url,
    );
    expect((await readdir(root)).sort()).toEqual(
      translatedLocales.map((name) => `${name}.ts`).sort(),
    );
    for (const name of displayLocales) {
      const chrome = editorChrome[name];
      expect(Object.keys(chrome).sort(), name).toEqual(
        Object.keys(editorChrome.en).sort(),
      );
      for (const match of editorContent("fixture", name).matchAll(
        /data-editor-(?:aria|message)="([^"]+)"/g,
      )) {
        const key = match[1] ?? "";
        expect(
          Object.hasOwn(chrome, key) || Object.hasOwn(english, key),
          `${name}/${key}`,
        ).toBe(true);
      }
    }
    for (const name of translatedLocales) {
      const resource = new URL(`${name}.ts`, root).href;
      const { default: catalog } = (await import(resource)) as {
        default: EditorCatalog;
      };
      checkCatalog(name, english, catalog.messages);
      expect(catalog.messages.file, name).toBe(adminCatalog(name).files);
      expect(catalog.messages.file, name).toBe(appCatalog(name).files);
      checkCatalog(name, keyedBySource(japanese.phrases), catalog.phrases);
      expect(catalog.messages.saveRevision).toBe(
        appCatalog(name).saveARevision,
      );
      expect(catalog.messages.undefinedCommand).toBe(
        adminCatalog(name).dailyUndefined,
      );
    }
  });

  it.each(displayLocales)(
    "keeps font events and status messages distinct in %s",
    (locale) => {
      const admin = adminCatalog(locale);
      const app = appCatalog(locale);
      const setup = setupTexts(locale);
      expect(admin.findMyFonts.trim()).not.toBe("");
      expect(admin.findMyFonts).not.toMatch(/MCP|render:/);
      expect(admin.findMyFonts.length).toBeLessThan(
        admin.preparePrivateFonts.length,
      );
      expect(admin.texSecurityAwaitingEvidence).not.toMatch(/evidence|証拠/i);
      const events = kinds.filter((key) => key.startsWith("font_"));
      expect(events).toEqual([
        "font_unavailable",
        "font_update_available",
        "font_license_changed",
        "font_security_issue",
        "font_original_damaged",
        "font_compatibility_changed",
        "font_auto_update_failed",
        "font_auto_repair_failed",
      ]);
      for (const key of events) expect(setup[key], key).toBe(admin[key]);
      // A restore pause is a status, separate from the notification kinds.
      const labels = events.map((key) => admin[key]);
      expect(admin.fontsourcePaused).toContain("Fontsource");
      expect(setup.restoreFontsourcePaused).toContain("Fontsource");
      const adminFontMessages = [...labels, admin.fontsourcePaused];
      const message = createAdminMessage(admin);
      for (const key of ["fontRecentTargets", "fontHistoryLimit"] as const)
        expect(message(key, { count: 10 })).toContain("10");
      const setupFontMessages = [
        ...events.map((key) => setup[key]),
        setup.restoreFontsourcePaused,
      ];
      expect(adminFontMessages).toHaveLength(9);
      expect(setupFontMessages).toHaveLength(9);
      for (const group of [
        adminFontMessages,
        setupFontMessages,
        [admin.fontRecentTargets, admin.fontHistoryLimit, admin.fontRecent],
        [admin.fontVersionState, admin.role, admin.status],
        [
          admin.fontPreparation,
          admin.fontValidation,
          admin.fontInterrupted,
          admin.fontCancelled,
        ],
        [
          admin.httpsSetupPending,
          admin.httpsReloadPending,
          admin.httpsClear,
          admin.httpsUnavailable,
        ],
        [
          admin.texSecurityAwaitingEvidence,
          admin.texSecurityNoApplicableAdvisory,
          admin.texSecurityBaseUnidentified,
          admin.texSecurityUpdateApplied,
          admin.texAdvisoryFailed,
          admin.texFixFailed,
        ],
        [
          admin.fontActive,
          admin.fontLastGood,
          admin.fontPinned,
          admin.fontStaged,
          admin.fontRetained,
          admin.fontRetired,
        ],
        [app.fontVersionsUnknown, app.notRecorded, app.noExtraFontsSaved],
        [
          app.fontMissingGlyphs,
          app.fontAbsent,
          app.fontChoose,
          app.fontNoDiagnosis,
          app.fontTexAdvice,
        ],
      ]) {
        expect(new Set(group).size, group.join(" / ")).toBe(group.length);
        for (const text of group) expect(text).not.toMatch(/[・·]/);
      }
      expect(app.fontSample).not.toMatch(/32|UTF-16|Runtime/);
      expect(app.fontSampleLimit).toContain("32");
      expect(app.fontSampleLimit).not.toMatch(/UTF-16|Runtime/);
      expect(app.unavailableDeadline).not.toBe(app.originalDeadline);
    },
  );

  it("uses the Admin font policy and destination in every setup language", () => {
    for (const locale of displayLocales) {
      const setup = setupTexts(locale);
      const admin = adminCatalog(locale);
      expect(admin.fontCollection, locale).not.toBe(admin.fontFixedCollection);
      expect(admin.fontFixedCollection, locale).toContain(admin.fontCollection);
      expect(setup.fontPolicy, locale).toBe(admin.fontUpdatesOff);
      expect(setup.fontAuthorization, locale).toBe(admin.fontAuthorization);
      expect(setup.fontSafety, locale).toBe(admin.fontSafety);
      expect(setup.fontRetirementCheck, locale).toBe(admin.fontRetirementCheck);
      expect(setup.fontArchiveCheck, locale).toBe(admin.fontArchiveCheck);
      expect(setup.fontDelivery, locale).toBe(admin.fontDelivery);
      expect(admin.fontRetirementCheck, locale).toContain("30");
      expect(admin.fontSaved, locale).not.toMatch(/[（(]/);
      expect(
        new Set([
          admin.fontUpdatesOff,
          admin.fontAuthorization,
          admin.fontSafety,
          admin.fontRetirementCheck,
          admin.fontArchiveCheck,
          admin.fontDelivery,
          admin.fontSaveOnly,
        ]).size,
        locale,
      ).toBe(7);
      if (locale === "ja" || locale === "en") {
        expect(admin.fontAuthorization).not.toMatch(
          /個別の許可|separate authorization/,
        );
        expect(admin.fontUploadProtection).toMatch(
          locale === "ja" ? /読み取り/ : /reading the fonts/,
        );
        expect(admin.fontUploadProtection).not.toMatch(/送信|upload/i);
        expect(admin.fontArchiveCheck).toMatch(
          locale === "ja" ? /同じ書庫/ : /same archive/,
        );
        expect(admin.fontDelivery).toMatch(
          locale === "ja" ? /送信に失敗/ : /Upload failures/,
        );
        expect(admin.fontFixedCollection).toContain(
          locale === "ja" ? "固定値" : "fixed value",
        );
        expect(setup.fontPolicy).not.toMatch(
          /配布元は未設定|自動修復は無効|Sources are not configured|automatic repair are disabled/,
        );
        expect(admin.fontStored).not.toMatch(
          /更新は無効|Updates remain disabled/,
        );
      }
      expect(setup.fontAdmin, locale).toContain(
        admin.fonts + " → " + admin.fontFetchHeading,
      );
      expect(setup.fontCli, locale).toContain("admin:system:read");
    }
  });

  it("matches the setup catalog keys and message parameters in all 18 languages", async () => {
    const setupEnglish = setupTexts("en");
    for (const locale of displayLocales) {
      const path = `../deploy/scripts/setup-locales/${locale}.json`;
      const file = await readFile(new URL(path, import.meta.url), "utf8");
      const messages = JSON.parse(file) as Catalog;
      expect(messages.queuedJobs, locale).toBe(
        adminCatalog(locale).maximumQueueLength,
      );
      expect(file.match(/^\s*"([^"]+)":/gm), locale).toHaveLength(
        Object.keys(messages).length,
      );
      expect(messages.optionalChatGptConnection, locale).toBe(
        browserMessages[locale].connections,
      );
      expect(clientSetupMessages(locale).aiIntegrations, locale).toBe(
        browserMessages[locale].connections,
      );
      const { enterCode, connections } = browserMessages[locale];
      expect(enterCode).toContain(connections);
      expect(enterCode.indexOf("/oauth/relay")).toBeGreaterThan(
        enterCode.indexOf(connections),
      );
      expect(clientSetupMessages(locale).exitSetup).toBe(messages.webExit);
      expect(browserMessages[locale].allowConnection).not.toBe(
        browserMessages[locale].confirm,
      );
      expect(browserMessages[locale].codeHint).toContain("8");
      expect(messages.certificateMethod).not.toBe(messages.httpsMethod);
      expect(messages.retire, locale).not.toBe(messages.retireLegacyKey);
      if (locale === "en") expect(messages).toEqual(setupEnglish);
      else checkCatalog(locale, setupEnglish, messages);
    }
  });

  it("resolves all initial catalogs and has Intl formatting and plural data for each", () => {
    expect(new Set(displayLocales).size).toBe(18);
    for (const locale of displayLocales)
      expect(matchDisplayLocale(locale)).toBe(locale);
    expect(Intl.DateTimeFormat.supportedLocalesOf(displayLocales)).toHaveLength(
      18,
    );
    expect(Intl.NumberFormat.supportedLocalesOf(displayLocales)).toHaveLength(
      18,
    );
    expect(Intl.PluralRules.supportedLocalesOf(displayLocales)).toHaveLength(
      18,
    );
  });

  it("gives the explicit selection priority over saved and device preferences", () => {
    expect(
      resolveDisplayLocale({ selected: "ja", saved: "de", preferred: ["fr"] }),
    ).toBe("ja");
    expect(resolveDisplayLocale({ saved: "de", preferred: ["fr"] })).toBe("de");
    expect(resolveDisplayLocale({ preferred: ["fr-CA", "de"] })).toBe("fr");
  });

  it("skips invalid and unsupported tags before falling back to English", () => {
    expect(
      resolveDisplayLocale({ selected: "!", preferred: ["ar", "ko-KR"] }),
    ).toBe("ko");
    expect(resolveDisplayLocale({ preferred: ["ar", "zh-TW"] })).toBe("en");
    expect(resolveDisplayLocale({})).toBe("en");
  });

  it("matches Simplified Chinese and Bokmål without substituting a distinct script or language", () => {
    expect(matchDisplayLocale("zh-Hans-SG")).toBe("zh-CN");
    expect(matchDisplayLocale("zh")).toBe("zh-CN");
    expect(matchDisplayLocale("zh-Hant-CN")).toBeUndefined();
    expect(matchDisplayLocale("nb-NO")).toBe("no");
    expect(matchDisplayLocale("nn-NO")).toBeUndefined();
  });

  it("honors accepted language weights and rejects malformed or disabled preferences", () => {
    expect(
      preferredDisplayLanguages(
        "ja;q=0.5, fr-CA, de;q=0.5, ko;q=0, xx;q=bogus, *;q=0.3",
      ),
    ).toEqual(["fr-CA", "ja", "de"]);
  });

  it("accepts whitespace around a single quality parameter and ignores extra parameters", () => {
    expect(
      preferredDisplayLanguages("ja \t ; \t q=0.5, de;q=1;ignored, en"),
    ).toEqual(["en", "ja"]);
  });
});
