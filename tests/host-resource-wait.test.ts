import { afterEach, describe, expect, it, vi } from "vitest";
import { displayLocales } from "@latex-renderer/shared/locale";
import { adminCatalog } from "../apps/admin-web/src/admin-messages.js";
import { appCatalog } from "../apps/admin-web/src/app-messages.js";
import {
  describeHostResourceWait,
  formatHostResourceWait,
  hostResourceWaitEnglish,
  hostResourceWaitMessageKeys,
  hostResourceWaitReasons,
  parseHostResourceWait,
  type HostResourceWait,
} from "../packages/contracts/src/host-resource-wait.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const wait = (reason: HostResourceWait["reason"]): HostResourceWait => ({
  reason,
  longWait: reason === "io_pressure",
});

describe("host resource wait status", () => {
  it.each(hostResourceWaitReasons)(
    "round-trips the %s record through the stored English fallback",
    (reason) => {
      const stored = formatHostResourceWait(wait(reason));
      expect(stored).toMatch(/^Waiting for host resources \(/);
      expect(parseHostResourceWait(stored)).toEqual(wait(reason));
    },
  );

  it.each([
    [
      "空きメモリ不足のため開始待機中です。利用可能メモリ: 700MiB、開始条件: 832MiB。長時間待機していますが、待機だけではJobを失敗にしません。不要になった場合はキャンセルできます。",
      { reason: "memory_low", longWait: true },
    ],
    [
      "メモリ回収の負荷が高いのため開始待機中です。利用可能メモリ: 4096MiB、開始条件: 1MiB。条件が整うと自動的に開始します。不要になった場合はキャンセルできます。",
      { reason: "memory_pressure", longWait: false },
    ],
    [
      "ディスクI/Oの負荷が高いのため開始待機中です。利用可能メモリ: 0MiB、開始条件: 1MiB。条件が整うと自動的に開始します。不要になった場合はキャンセルできます。",
      { reason: "io_pressure", longWait: false },
    ],
    [
      "メモリ情報を取得できないのため開始待機中です。利用可能メモリ: 不明、開始条件: 512MiB。条件が整うと自動的に開始します。不要になった場合はキャンセルできます。",
      { reason: "metrics_unavailable", longWait: false },
    ],
  ])("reads a previously stored Japanese status: %s", (stored, expected) => {
    expect(parseHostResourceWait(stored)).toEqual(expected);
  });

  it("reads records with memory values from earlier Workers without showing the values", () => {
    for (const available of ["700", "unknown"]) {
      const stored = `Waiting for host resources (reason=memory_low; availableMiB=${available}; requiredMiB=832; longWait=true). The Job has waited a long time.`;
      expect(parseHostResourceWait(stored)).toEqual({
        reason: "memory_low",
        longWait: true,
      });
      expect(
        describeHostResourceWait(
          stored,
          (key) => hostResourceWaitEnglish[key],
          "en",
        ),
      ).not.toMatch(/\d/);
    }
  });

  it("shows unrecognized or missing text without dropping it", () => {
    const english = (key: keyof typeof hostResourceWaitEnglish) =>
      hostResourceWaitEnglish[key];
    expect(parseHostResourceWait("Waiting for host memory")).toBeUndefined();
    expect(
      describeHostResourceWait("Waiting for host memory", english, "en"),
    ).toBe("Waiting for server resources: Waiting for host memory");
    expect(describeHostResourceWait(null, english, "en")).toBe(
      "Waiting for server resources.",
    );
  });

  it.each(hostResourceWaitReasons)(
    "renders the %s wait in German, French and Korean from the Web and admin catalogs",
    (reason) => {
      const stored = formatHostResourceWait(wait(reason));
      for (const locale of ["de", "fr", "ko"] as const) {
        for (const catalog of [appCatalog(locale), adminCatalog(locale)]) {
          const text = describeHostResourceWait(
            stored,
            (key) => catalog[key],
            locale,
          );
          const reasonKey = {
            memory_low: "resourceWaitMemoryLow",
            memory_pressure: "resourceWaitMemoryPressure",
            io_pressure: "resourceWaitIoPressure",
            metrics_unavailable: "resourceWaitMetricsUnavailable",
            storage_low: "resourceWaitStorageLow",
            storage_unavailable: "resourceWaitStorageUnavailable",
          }[reason] as keyof typeof hostResourceWaitEnglish;
          expect(text, locale).toContain(catalog[reasonKey]);
          expect(text, locale).not.toMatch(/\d/);
          expect(text, locale).not.toMatch(/[぀-ヿ]/);
          expect(text, locale).not.toContain("Waiting for");
          expect(text, locale).not.toMatch(/\{[a-z]+\}/i);
        }
      }
    },
  );

  it("translates every wait message in every Web and admin catalog", () => {
    for (const catalog of [appCatalog("en"), adminCatalog("en")])
      for (const key of hostResourceWaitMessageKeys)
        expect(catalog[key], key).toBe(hostResourceWaitEnglish[key]);
    for (const locale of displayLocales) {
      if (locale === "en") continue;
      for (const catalog of [appCatalog(locale), adminCatalog(locale)])
        for (const key of hostResourceWaitMessageKeys)
          expect(catalog[key], `${locale} ${key}`).not.toBe(
            hostResourceWaitEnglish[key],
          );
    }
  });

  it("localizes the CLI wait status for the terminal language", async () => {
    vi.stubEnv("LANGUAGE", "");
    vi.stubEnv("LC_ALL", "es_ES.UTF-8");
    const { humanResourceWait } = await import("../apps/cli/src/messages.js");
    const text = humanResourceWait(formatHostResourceWait(wait("memory_low")));
    expect(text).toBe(
      "Esperando recursos del servidor porque hay poca memoria libre. El trabajo empezará automáticamente cuando haya recursos disponibles. Puedes cancelarlo si ya no lo necesitas.",
    );
  });
});
