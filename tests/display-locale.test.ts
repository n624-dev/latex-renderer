import { cliCatalog } from "../apps/cli/src/messages.js";
import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { AppError } from "@latex-renderer/shared";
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
import japanese from "../apps/admin-web/src/editor/locales/ja.js";
import { setupTexts } from "../deploy/scripts/setup-messages.mjs";
import { appCatalog } from "../apps/admin-web/src/app-messages.js";

const parameters = (value: string) => value.match(/\{\w+\}/g)?.sort() ?? [];

describe("display locale", () => {
  it("checks all CLI keys and substitutions without filling gaps from English", () => {
    const expected = cliCatalog("en");
    for (const locale of displayLocales) {
      const catalog = cliCatalog(locale);
      expect(Object.keys(catalog).sort()).toEqual(Object.keys(expected).sort());
      for (const key of Object.keys(expected) as (keyof typeof expected)[]) {
        expect(catalog[key].trim()).not.toBe("");
        expect(parameters(catalog[key]), `${locale} ${key}`).toEqual(
          parameters(expected[key]),
        );
      }
      if (locale !== "en")
        expect(catalog.connectionMenu).not.toBe(expected.connectionMenu);
    }
  });
  it.each(displayLocales.filter((locale) => locale !== "en"))(
    "localizes final-version protections and their guide label in %s",
    (locale) => {
      for (const message of [
        "Clear the final version before deleting this Project",
        "Clear the Project's final version before deleting this Job",
        "Clear the final version before retrying this Job's SVG stage",
      ]) {
        expect(localizedDiagnostic(message, locale)).not.toBe(message);
      }
      expect(appCatalog(locale).projectFinalVersionGuide).not.toBe(
        appCatalog("en").projectFinalVersionGuide,
      );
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
    const root = new URL(
      "../apps/admin-web/src/editor/locales/",
      import.meta.url,
    );
    const locales = displayLocales.filter((name) => name !== "en");
    expect((await readdir(root)).sort()).toEqual(
      locales.map((name) => `${name}.ts`).sort(),
    );
    for (const name of locales) {
      const resource = new URL(`${name}.ts`, root).href;
      const { default: catalog } = (await import(resource)) as {
        default: EditorCatalog;
      };
      expect(Object.keys(catalog.messages).sort(), name).toEqual(
        Object.keys(english).sort(),
      );
      for (const [key, expected] of Object.entries(english)) {
        const message = catalog.messages[key as keyof typeof english];
        expect(message.trim(), `${name}/${key}`).not.toBe("");
        expect(parameters(message), `${name}/${key}`).toEqual(
          parameters(expected),
        );
      }
      expect(Object.keys(catalog.phrases).sort(), name).toEqual(
        Object.keys(japanese.phrases).sort(),
      );
      for (const parameter of [
        "replaced $ matches",
        "replaced match on line $",
      ])
        expect(catalog.phrases[parameter], `${name}/${parameter}`).toContain(
          "$",
        );
    }
  });

  it("matches the setup catalog keys and message parameters in all 18 languages", async () => {
    const root = new URL("../deploy/scripts/setup-locales/", import.meta.url);
    const setupEnglish = setupTexts("en");
    for (const locale of displayLocales) {
      const file = await readFile(new URL(`${locale}.json`, root), "utf8");
      const messages = JSON.parse(file) as Record<string, string>;
      if (locale === "en") expect(messages).toEqual(setupEnglish);
      expect(Object.keys(messages).sort(), locale).toEqual(
        Object.keys(setupEnglish).sort(),
      );
      for (const [key, value] of Object.entries(setupEnglish)) {
        expect(messages[key]?.trim(), `${locale}/${key}`).toBeTruthy();
        expect(parameters(messages[key] ?? ""), `${locale}/${key}`).toEqual(
          parameters(value),
        );
      }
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
