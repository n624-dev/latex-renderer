export const displayLocales = [
  "en",
  "ja",
  "zh-CN",
  "ko",
  "es",
  "pt",
  "fr",
  "de",
  "it",
  "ru",
  "tr",
  "pl",
  "cs",
  "nl",
  "sv",
  "no",
  "da",
  "fi",
] as const;

export type DisplayLocale = (typeof displayLocales)[number];

const localeByTag: ReadonlyMap<string, DisplayLocale> = new Map(
  displayLocales.map((locale) => [locale, locale]),
);

/** Resolve a BCP 47 tag using the locales with a supported dictionary. */
export function matchDisplayLocale(tag: string): DisplayLocale | undefined {
  let locale: Intl.Locale;
  try {
    locale = new Intl.Locale(tag);
  } catch (error) {
    if (error instanceof RangeError) return undefined;
    throw error;
  }

  if (locale.language === "zh") {
    // Chinese has distinct written forms. Match only Simplified Chinese.
    return locale.maximize().script === "Hans" ? "zh-CN" : undefined;
  }
  // Overleaf's `no` catalog uses Bokmål, reported as `nb` by some clients.
  if (locale.language === "nb") return "no";
  return localeByTag.get(locale.language);
}

export function resolveDisplayLocale(options: {
  selected?: string | undefined;
  saved?: string | undefined;
  preferred?: readonly string[];
}): DisplayLocale {
  const candidates = [
    options.selected,
    options.saved,
    ...(options.preferred ?? []),
  ];
  for (const candidate of candidates) {
    if (candidate === undefined) continue;
    const matched = matchDisplayLocale(candidate);
    if (matched !== undefined) return matched;
  }
  return "en";
}

/** Use the terminal's message locale, including the POSIX encoding suffix. */
export function terminalDisplayLocale(
  environment: Readonly<Record<string, string | undefined>>,
  osLocale: string = new Intl.DateTimeFormat().resolvedOptions().locale,
): DisplayLocale {
  const configured =
    environment.LC_ALL || environment.LC_MESSAGES || environment.LANG;
  if (configured && /^(?:C|POSIX)(?:[.@]|$)/i.test(configured)) return "en";
  const tags = [
    ...(environment.LANGUAGE?.split(":") ?? []),
    configured ?? osLocale,
  ].map((value) => value.split(/[.@]/, 1)[0]?.replaceAll("_", "-") ?? "");
  return resolveDisplayLocale({ preferred: tags });
}

/** Preserve header order for equally preferred locales. */
export function preferredDisplayLanguages(
  header: string | undefined,
): string[] {
  if (header === undefined) return [];
  return header
    .split(",")
    .flatMap((entry, index) => {
      const [language, quality, ...extra] = entry
        .split(";")
        .map((field) => field.trim());
      if (!language || language === "*" || extra.length > 0) return [];
      const match =
        quality === undefined
          ? undefined
          : /^q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/i.exec(quality);
      if (match === null) return [];
      const weight = match === undefined ? 1 : Number(match[1]);
      return weight === 0 ? [] : [{ language, weight, index }];
    })
    .sort((a, b) => b.weight - a.weight || a.index - b.index)
    .map(({ language }) => language);
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) {
    bytes /= 1024;
    index++;
  }
  return `${Number(bytes.toFixed(index === 0 || bytes >= 100 ? 0 : 1))} ${units[index]}`;
}

/** The web list can also report a partial empty result. CLI and MCP share the filter advice. */
export function sourceSearchNotice(
  locale: DisplayLocale,
  count: unknown,
  emptyPage = false,
): string {
  if (
    typeof count !== "number" ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 200
  )
    return "";
  const messages: Record<DisplayLocale, string> = {
    en:
      count === 1
        ? "One source could not be searched by file name."
        : "{count} sources could not be searched by file name.",
    ja: "今回調べた中に、ファイル名の記録がなく検索できなかった入力が{count}件あります。",
    "zh-CN": "有 {count} 份源文件包无法按文件名搜索。",
    ko: "입력 자료 {count}건은 파일 이름으로 검색할 수 없었습니다.",
    es:
      count === 1
        ? "No se pudo buscar por nombre de archivo en un paquete de origen."
        : "No se pudo buscar por nombre de archivo en {count} paquetes de origen.",
    pt:
      count === 1
        ? "Não foi possível pesquisar por nome de ficheiro num pacote de origem."
        : "Não foi possível pesquisar por nome de ficheiro em {count} pacotes de origem.",
    fr:
      count === 1
        ? "La recherche par nom de fichier a été impossible pour une source."
        : "La recherche par nom de fichier a été impossible pour {count} sources.",
    de:
      count === 1
        ? "Bei einer Eingabe war die Suche nach Dateinamen nicht möglich."
        : "Bei {count} Eingaben war die Suche nach Dateinamen nicht möglich.",
    it:
      count === 1
        ? "Impossibile cercare per nome di file in un archivio sorgente."
        : "Impossibile cercare per nome di file in {count} archivi sorgente.",
    ru: "Не удалось выполнить поиск по имени файла в исходных архивах ({count}).",
    tr: "{count} kaynakta dosya adına göre arama yapılamadı.",
    pl: "Nie można było wyszukać plików po nazwie w części źródeł ({count}).",
    cs: "V části zdrojů ({count}) nebylo možné hledat podle názvu souboru.",
    nl:
      count === 1
        ? "Zoeken op bestandsnaam was niet mogelijk voor één bron."
        : "Zoeken op bestandsnaam was niet mogelijk voor {count} bronnen.",
    sv:
      count === 1
        ? "Det gick inte att söka efter filnamn i en källa."
        : "Det gick inte att söka efter filnamn i {count} källor.",
    no:
      count === 1
        ? "Det var ikke mulig å søke etter filnavn i én kilde."
        : "Det var ikke mulig å søke etter filnavn i {count} kilder.",
    da:
      count === 1
        ? "Det var ikke muligt at søge efter filnavn i én kilde."
        : "Det var ikke muligt at søge efter filnavn i {count} kilder.",
    fi:
      count === 1
        ? "Tiedostonimihaku ei onnistunut yhdessä lähteessä."
        : "Tiedostonimihaku ei onnistunut {count} lähteessä.",
  };
  const details: Record<DisplayLocale, [empty: string, help: string]> = {
    en: [
      "No matches among the sources we could search.",
      "This page’s count covers sources with no recorded file names. Remove the file name filter and search by creation date or project.",
    ],
    ja: [
      "検索できた範囲では見つかりませんでした。",
      "ファイル名の指定を外し、作成日かプロジェクト名で検索してください。",
    ],
    "zh-CN": [
      "在可搜索的源文件包中没有找到匹配项。",
      "此数量仅统计本页中未记录文件名的源文件包。请清除文件名，按创建日期或项目搜索。",
    ],
    ko: [
      "검색할 수 있는 입력 자료 중에는 일치하는 항목이 없습니다.",
      "이 페이지에서 파일 이름이 기록되지 않은 입력 자료만 집계했습니다. 파일 이름을 지우고 생성일이나 프로젝트로 검색하세요.",
    ],
    es: [
      "No se encontraron coincidencias en los paquetes que se pudieron consultar.",
      "La cifra solo incluye los paquetes de esta página cuyos nombres de archivo no se registraron. Quite el filtro de nombre de archivo y busque por fecha de creación o proyecto.",
    ],
    pt: [
      "Não foram encontrados resultados nos pacotes que foi possível pesquisar.",
      "A contagem inclui apenas os pacotes desta página sem nomes de ficheiro registados. Remova o filtro de nome de ficheiro e pesquise por data de criação ou projeto.",
    ],
    fr: [
      "Aucun résultat parmi les sources consultables.",
      "Ce nombre ne concerne que les sources de cette page dont les noms de fichiers n’ont pas été enregistrés. Retirez le filtre de nom de fichier et recherchez par date de création ou par projet.",
    ],
    de: [
      "Keine Treffer in den durchsuchbaren Eingaben.",
      "Gezählt werden nur Eingaben auf dieser Seite, für die keine Dateinamen erfasst wurden. Entfernen Sie den Dateinamen und suchen Sie nach Erstellungsdatum oder Projekt.",
    ],
    it: [
      "Nessun risultato negli archivi in cui è stato possibile cercare.",
      "Il conteggio include solo gli archivi di questa pagina per cui non sono stati registrati i nomi dei file. Rimuovi il filtro sul nome del file e cerca per data di creazione o progetto.",
    ],
    ru: [
      "В доступных для поиска архивах совпадений нет.",
      "Учтены только архивы на этой странице, для которых не записаны имена файлов. Уберите фильтр по имени файла и ищите по дате создания или проекту.",
    ],
    tr: [
      "Aranabilen kaynaklarda eşleşme bulunamadı.",
      "Bu sayıya yalnızca bu sayfada dosya adları kaydedilmemiş kaynaklar dahildir. Dosya adı filtresini kaldırıp oluşturma tarihine veya projeye göre arayın.",
    ],
    pl: [
      "W przeszukanych źródłach nie znaleziono dopasowań.",
      "Liczba obejmuje tylko źródła na tej stronie, dla których nie zapisano nazw plików. Usuń filtr nazwy pliku i wyszukaj według daty utworzenia lub projektu.",
    ],
    cs: [
      "V prohledaných zdrojích nebyla nalezena žádná shoda.",
      "Počet zahrnuje jen zdroje na této stránce, u kterých nebyly zaznamenány názvy souborů. Zrušte filtr názvu souboru a hledejte podle data vytvoření nebo projektu.",
    ],
    nl: [
      "Geen resultaten in de doorzochte bronnen.",
      "Dit aantal omvat alleen bronnen op deze pagina waarvoor geen bestandsnamen zijn vastgelegd. Verwijder het filter op bestandsnaam en zoek op aanmaakdatum of project.",
    ],
    sv: [
      "Inga träffar i de källor som gick att söka i.",
      "Antalet gäller bara källor på den här sidan där filnamnen inte registrerades. Ta bort filnamnsfiltret och sök efter skapandedatum eller projekt.",
    ],
    no: [
      "Ingen treff i kildene det var mulig å søke i.",
      "Tallet gjelder bare kilder på denne siden der filnavnene ikke ble registrert. Fjern filnavnfilteret og søk etter opprettelsesdato eller prosjekt.",
    ],
    da: [
      "Ingen resultater i de kilder, der kunne søges i.",
      "Antallet omfatter kun kilder på denne side, hvor filnavnene ikke blev registreret. Fjern filnavnsfilteret, og søg efter oprettelsesdato eller projekt.",
    ],
    fi: [
      "Haettavissa olevista lähteistä ei löytynyt osumia.",
      "Lukuun sisältyvät vain tämän sivun lähteet, joiden tiedostonimiä ei tallennettu. Poista tiedostonimisuodatin ja hae luontipäivän tai projektin perusteella.",
    ],
  };
  const [empty, help] = details[locale];
  return [
    emptyPage ? empty : "",
    messages[locale].replace("{count}", String(count)),
    help,
  ]
    .filter(Boolean)
    .join(locale === "ja" || locale === "zh-CN" ? "" : " ");
}

// Browsers disagree on these names, or give only the offset.
const zoneNames = new Map([
  ["Asia/Tokyo", "JST"],
  ["Asia/Seoul", "KST"],
]);

/** Names a time zone with its offset, such as `JST (GMT+9)`. Zones without a
 * common short name show the offset alone. */
export function timeZoneLabel(
  locale: string,
  date = new Date(),
  timeZone?: string,
): string {
  const part = (language: string, timeZoneName: "short" | "shortOffset") =>
    new Intl.DateTimeFormat(language, {
      ...(timeZone === undefined ? {} : { timeZone }),
      timeZoneName,
    })
      .formatToParts(date)
      .find(({ type }) => type === "timeZoneName")?.value ?? "";
  const zone = new Intl.DateTimeFormat(locale, {
    ...(timeZone === undefined ? {} : { timeZone }),
  }).resolvedOptions().timeZone;
  const offset = part("en", "shortOffset");
  const regionalName = zoneNames.get(zone);
  if (regionalName) return `${regionalName} (${offset})`;
  if (offset === "GMT+9") return offset;
  // English regions name the zones that they use themselves.
  const name = [locale, "en-US", "en-GB", "en-AU", "en-IN"]
    .map((language) => part(language, "short"))
    .find((value) => value && !/\d/.test(value));
  if (!name) return offset;
  return /^(?:GMT|UTC)$/.test(name) ? name : `${name} (${offset})`;
}

const zoneMessages: Record<DisplayLocale, string> = {
  en: "Times in {zone}",
  cs: "Časy v {zone}",
  da: "Tider i {zone}",
  de: "Zeitzone {zone}",
  es: "Horas en {zone}",
  fi: "Aikavyöhyke {zone}",
  fr: "Heures en {zone}",
  it: "Orari in {zone}",
  ja: "日時は{zone}",
  ko: "시간대 {zone}",
  nl: "Tijden in {zone}",
  no: "Tider i {zone}",
  pl: "Strefa czasowa {zone}",
  pt: "Horas em {zone}",
  ru: "Часовой пояс {zone}",
  sv: "Tider i {zone}",
  tr: "Saat dilimi {zone}",
  "zh-CN": "时区为 {zone}",
};

// Keep the same key for a whole zone across independently loaded page bundles.
// A change of clocks can give two different instants the same wall time.
function zoneKey(locale: string, timeZone?: string) {
  const year = new Date().getUTCFullYear();
  const key = JSON.stringify([locale, timeZone, year]);
  if (cached?.key === key) return cached;
  const offset = new Intl.DateTimeFormat("en", {
    ...(timeZone === undefined ? {} : { timeZone }),
    timeZoneName: "shortOffset",
  });
  const at = (date: Date) =>
    offset.formatToParts(date).find((p) => p.type === "timeZoneName")?.value;
  const samples = [0, 6].map((month) => new Date(Date.UTC(year, month, 15)));
  const names = new Map(
    samples.map((d) => [at(d), timeZoneLabel(locale, d, timeZone)]),
  );
  const marks = names.size === 1 ? [""] : ["①", "②"];
  const label = [...names.values()]
    .map((name, i) => [marks[i], name].filter(Boolean).join(" "))
    .join(", ");
  const suffix = (instant: Date) => {
    const value = at(instant);
    const index = [...names.keys()].indexOf(value);
    // An unusual historical or temporary offset must never be assigned the wrong key.
    const mark = index < 0 ? value : marks[index];
    return mark ? " " + mark : "";
  };
  cached = { key, label, suffix };
  return cached;
}
let cached:
  { key: string; label: string; suffix: (date: Date) => string } | undefined;

export function dateZone(locale: string, timeZone?: string) {
  const message = zoneMessages[matchDisplayLocale(locale) ?? "en"];
  return message.replace("{zone}", zoneKey(locale, timeZone).label);
}

export function displayTime(
  value: string | number | Date,
  locale: string,
  timeZone?: string,
  precision: "minute" | "second" | "day" = "minute",
): string | undefined {
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime())) return;
  try {
    const day = precision === "day";
    const text = new Intl.DateTimeFormat(locale, {
      ...(day
        ? { timeZone: "UTC" }
        : timeZone === undefined
          ? {}
          : { timeZone }),
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      ...(!day && { hour: "2-digit", minute: "2-digit" }),
      ...(precision === "second" && { second: "2-digit" }),
    }).format(instant);
    return day ? text : text + zoneKey(locale, timeZone).suffix(instant);
  } catch {
    return;
  }
}

export function formatDate(
  value: string | number | Date | null | undefined,
  locale: string,
  mode: "minute" | "log" = "minute",
) {
  return value == null
    ? "—"
    : (displayTime(
        value,
        locale,
        undefined,
        mode === "log" ? "second" : "minute",
      ) ?? "—");
}

/** Native datetime-local controls take wall time, independent of the UI language. */
export function localInputValue(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}

// Interpret an entered wall time exactly as the form submission does.
export function inputZoneMark(value: string, locale: string) {
  const instant = new Date(value);
  return Number.isFinite(instant.getTime())
    ? zoneKey(locale).suffix(instant).trim()
    : "";
}

// Terminal confirmation retains the original UTC timestamp including milliseconds.
export function terminalFontExpiry(value: number, locale: string) {
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
    timeZoneName: "short",
    timeZone: "UTC",
  }).format(value);
}
