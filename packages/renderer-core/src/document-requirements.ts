import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { brotliDecompressSync, crc32, gunzipSync } from "node:zlib";
import {
  documentProbeCharacters,
  documentProbeFontReportPrefix,
  type DocumentProbe,
  type DocumentProbeFontResult,
} from "@latex-renderer/contracts";
import type { DocumentProbeRow } from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { packageExternalProcessing } from "./external-processing.js";

// Match deploy/scripts/document-requirements-inventory.mjs.
const maxEncodedInventoryBytes = 2 * 1024 * 1024;
const maxUncompressedInventoryBytes = 16 * 1024 * 1024;
const maxInventoryRows = 500_000;

export type DocumentRequirement =
  | { kind: "package" | "class" | "distribution"; name: string }
  | {
      kind: "font";
      name: string;
      style?: string | undefined;
      characters?: string | undefined;
      math?: boolean | undefined;
      postScriptName?: string | undefined;
    }
  | { kind: "feature"; name: "network" | "shell_escape" };

type LoadKind = "package" | "class";
function installed(
  entries: ReadonlySet<string>,
  kind: LoadKind | "distribution",
  name: string,
) {
  return entries.has(`${kind}\t${name}`);
}

function indexInventory(rows: string[], ownership: unknown, checksum: unknown) {
  const entries = new Set(rows);
  const names = new Set<string>();
  for (const line of entries) {
    if (line.startsWith("package\t") || line.startsWith("class\t"))
      names.add(line.slice(line.indexOf("\t") + 1));
  }
  // Older images have no ownership data. Only use explicit TeX Live runfiles
  // corroborated by both the distribution and the exact file inventories.
  const providers = new Map<string, Set<string>>();
  if (typeof ownership === "string" && crc32(ownership) === checksum) {
    for (const row of ownership.split("\n")) {
      const [owner, kind, name, extra] = row.split("\t", 4);
      if (
        !owner ||
        !name ||
        extra !== undefined ||
        (kind !== "package" && kind !== "class") ||
        !installed(entries, "distribution", owner) ||
        !installed(entries, kind, name)
      )
        continue;
      const files = providers.get(owner) ?? new Set<string>();
      files.add(name);
      providers.set(owner, files);
    }
  }
  const sorted = [...names].sort((a, b) => a.localeCompare(b, "en"));
  const spellings = new Map<string, string[]>();
  for (const name of sorted) {
    const folded = name.toLowerCase();
    const variants = spellings.get(folded) ?? [];
    variants.push(name);
    spellings.set(folded, variants);
  }
  return { entries, names: sorted, providers, spellings };
}

export function fontFamilyKey(name: string) {
  return name.normalize("NFC").toLocaleLowerCase("en");
}

export function fontFaceAliases(
  filename: string,
  face: {
    family: string;
    legacyFamily?: string | undefined;
    postScriptName: string;
  },
) {
  return new Set(
    [
      filename,
      face.family,
      face.legacyFamily ?? face.family,
      face.postScriptName,
    ].map(fontFamilyKey),
  );
}

export class DocumentRequirementInventory {
  private cached?: { fingerprint: string; version: 1 | 2 | 3 } & ReturnType<
    typeof indexInventory
  >;
  constructor(
    private readonly root: string,
    private readonly runtime: string,
  ) {}

  get configuredDigest() {
    return /(?:^|@)(sha256:[a-f0-9]{64})$/.exec(this.runtime)?.[1] ?? null;
  }

  async reference(runtimeDigest: string | null) {
    const digest = this.configuredDigest;
    if (!digest || digest !== runtimeDigest || !(await this.read()))
      return null;
    return {
      runtimeDigest: digest,
      // The manifest reference has its own schema version.
      version: 1 as const,
      scope: "installed" as const,
    };
  }

  async packageIndex() {
    const inventory = await this.read();
    if (!inventory) return undefined;
    const { entries, names, providers, spellings } = inventory;
    return {
      names,
      spellings: (name: string) => spellings.get(name.toLowerCase()) ?? [],
      kind(name: string): LoadKind | "both" | undefined {
        const sty = installed(entries, "package", name),
          cls = installed(entries, "class", name);
        if (sty) return cls ? "both" : "package";
        return cls ? "class" : undefined;
      },
      distribution: (name: string) => installed(entries, "distribution", name),
      providedNames: (name: string) => providers.get(name),
    };
  }

  async hasInventory() {
    return (await this.read()) !== undefined;
  }

  async searchPackages(query: string) {
    const index = await this.packageIndex();
    if (!index) return undefined;
    const folded = query.trim().toLowerCase();
    const kind = folded.endsWith(".sty")
      ? "package"
      : folded.endsWith(".cls")
        ? "class"
        : undefined;
    const text = kind ? folded.slice(0, -4) : folded;
    return index.names.filter(
      (name) =>
        name.toLowerCase().includes(text) &&
        (!kind || index.kind(name) === kind || index.kind(name) === "both"),
    );
  }

  async check(
    requirements: readonly DocumentRequirement[],
    options?: { requireUniqueFace: boolean },
  ) {
    const inventory = await this.read();
    const inventoryVersion = inventory?.version ?? null;
    if (requirements.length === 0) return { items: [], inventoryVersion };
    const data = inventory?.entries ?? new Set<string>();
    const indexedFaces = [...data].flatMap((line) => {
      if (!line.startsWith("font\t")) return [];
      const [, names, styles, charset] = line.split("\t");
      return names && styles && charset
        ? [{ names: names.split(","), styles, charset }]
        : [];
    });
    const items = requirements.map((requirement) => {
      if (requirement.kind === "feature")
        return {
          ...requirement,
          state: "unsupported_by_sandbox",
          evidence: "sandbox_policy",
        };
      const external = requirement.kind === "package" && {
        externalProcessing: packageExternalProcessing(requirement.name),
      };
      if (inventory === undefined)
        return {
          ...requirement,
          state: "not_checked",
          evidence: "no_matching_runtime_inventory",
          ...external,
        };
      if (requirement.kind !== "font") {
        const found = installed(data, requirement.kind, requirement.name);
        return {
          ...requirement,
          state: found ? "installed" : "not_found",
          canonicalName: found ? requirement.name : null,
          loadable: "not_checked",
          evidence: "runtime_inventory",
          ...external,
        };
      }
      const family = fontFamilyKey(requirement.name);
      const faces = indexedFaces.flatMap(({ names, styles, charset }) => {
        const name = names.find(
          (candidate) => fontFamilyKey(candidate) === family,
        );
        return name === undefined ? [] : [{ name, styles, charset }];
      });
      if (faces.length === 0)
        return {
          ...requirement,
          state: "not_found",
          loadable: "not_checked",
          evidence: "runtime_font_inventory",
        };
      const style = requirement.style?.toLocaleLowerCase("en");
      const candidates = faces.filter(
        ({ styles }) =>
          style === undefined ||
          styles
            .split(",")
            .some((candidate) => candidate.toLocaleLowerCase("en") === style),
      );
      if (candidates.length === 0)
        return {
          ...requirement,
          state: "missing_style",
          canonicalName: faces[0]?.name,
          loadable: "not_checked",
          styles: [
            ...new Set(faces.flatMap(({ styles }) => styles.split(","))),
          ].slice(0, 20),
          evidence: "runtime_font_inventory",
        };
      // A family match alone cannot identify which face TeX will use.
      if (
        options?.requireUniqueFace &&
        (candidates.length !== 1 || !parseCharset(candidates[0]?.charset ?? ""))
      )
        return {
          ...requirement,
          state: "installed",
          loadable: "not_checked",
          evidence: "runtime_font_inventory",
        };
      const characters = documentProbeCharacters(requirement.characters);
      const codePoints = characters.filter(({ isolated }) => isolated);
      const uncheckedCodePoints = characters
        .filter(({ isolated, inSequence }) => !isolated || inSequence)
        .map(({ point }) => formatCodePoint(point));
      // Coverage applies to one concrete face. Never union multiple faces to
      // claim the requested style renders characters in the document.
      const coverage = candidates.map(({ charset }) => {
        const ranges: [number, number][] = [];
        parseCharset(charset, ranges);
        return codePoints.filter(
          ({ point }) =>
            !ranges.some(([lower, upper]) => point >= lower && point <= upper),
        );
      });
      const missing = coverage.reduce(
        (best, found) => (found.length < best.length ? found : best),
        codePoints,
      );
      return {
        ...requirement,
        canonicalName: candidates[0]?.name,
        state: missing.length
          ? "missing_glyphs"
          : uncheckedCodePoints.length
            ? "not_checked"
            : "installed",
        missingCodePoints: missing.map(({ point }) => formatCodePoint(point)),
        ...(uncheckedCodePoints.length && { uncheckedCodePoints }),
        loadable: "not_checked",
        mathSupport: requirement.math === true ? "not_checked" : null,
        evidence: "fontconfig_face_and_charset",
      };
    });
    return { items, inventoryVersion };
  }

  // Older inventories may lack TeX file names.
  async texFontFiles() {
    const inventory = await this.read();
    const metrics = new Set<string>();
    const definitions = new Set<string>();
    for (const line of inventory?.entries ?? []) {
      if (line.startsWith("metric\t")) metrics.add(line.slice(7));
      if (line.startsWith("nfss\t"))
        definitions.add(line.slice(5).toLowerCase());
    }
    return { metrics, definitions };
  }

  private async read() {
    try {
      const file = await open(
        join(this.root, "document-requirements.json"),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return undefined;
        const fingerprint = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
        if (this.cached?.fingerprint === fingerprint) return this.cached;
        const bytes = Buffer.alloc(stat.size);
        if ((await file.read(bytes)).bytesRead !== stat.size) return undefined;
        const value = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        ) as {
          version?: number;
          runtime?: string;
          entries?: string;
          crc32?: number;
          ownership?: unknown;
          ownershipCrc32?: unknown;
        } | null;
        if (
          (value?.version !== 1 &&
            value?.version !== 2 &&
            value?.version !== 3) ||
          value.runtime !== this.runtime ||
          typeof value.entries !== "string"
        )
          return undefined;
        const { version, entries } = value;
        let data = entries;
        if (version !== 1) {
          if (entries.length > maxEncodedInventoryBytes) return undefined;
          const compressed = Buffer.from(entries, "base64");
          if (compressed.toString("base64") !== entries) return undefined;
          const decompress = version === 2 ? gunzipSync : brotliDecompressSync;
          const decoded = decompress(compressed, {
            maxOutputLength: maxUncompressedInventoryBytes,
            rejectGarbageAfterEnd: true,
          });
          if (version === 3 && crc32(decoded) !== value.crc32) return undefined;
          data = new TextDecoder("utf-8", { fatal: true }).decode(decoded);
        }
        const rows = inventoryRows(data, version === 3);
        if (!rows) return undefined;
        this.cached = {
          fingerprint,
          version,
          ...indexInventory(rows, value.ownership, value.ownershipCrc32),
        };
        return this.cached;
      } finally {
        await file.close();
      }
    } catch {
      return undefined;
    }
  }
}

function inventoryRows(data: string, strict: boolean) {
  // Bound the split itself, even for a file made entirely of newlines.
  const rows = data.split("\n", maxInventoryRows + 2);
  if (rows.at(-1) === "") rows.pop();
  if (!rows.length || rows.length > maxInventoryRows) return undefined;
  // Versions 1 and 2 wrote raw Fontconfig output last. A continuation
  // can look exactly like a TeX file row, so join it before indexing.
  const firstFont = strict
    ? -1
    : rows.findIndex((row) => row.startsWith("font\t"));
  if (firstFont === -1) return validInventoryRows(rows) ? rows : undefined;
  if (!validInventoryRows(rows.slice(0, firstFont))) return undefined;
  return [...rows.slice(0, firstFont), ...joinedFontRows(rows, firstFont)];
}

// Fontconfig printed all four fields of each face. A row with fewer fields
// continues on the next line, whatever that line starts with.
function* joinedFontRows(rows: string[], start: number) {
  let parts: string[] = [];
  let tabs = 0;
  for (const row of rows.slice(start)) {
    if (!parts.length && !row.startsWith("font\t")) continue;
    parts.push(row);
    tabs += row.split("\t").length - 1;
    if (tabs < 3) continue;
    yield parts.join(" ");
    parts = [];
    tabs = 0;
  }
}

function validInventoryRows(rows: string[]) {
  for (const row of rows) {
    if (row.includes("\0") || row.includes("\r")) return false;
    const fields = row.split("\t", 5);
    const [kind, name, styles, charset] = fields;
    if (!name) return false;
    if (kind === "font") {
      if (fields.length !== 4 || !styles || !charset || !parseCharset(charset))
        return false;
      continue;
    }
    if (fields.length !== 2 || name.includes("/")) return false;
    switch (kind) {
      case "package":
      case "class":
      case "distribution":
        break;
      case "metric":
        if (!name.endsWith(".tfm") || name.length === 4) return false;
        break;
      case "nfss":
        if (!name.endsWith(".fd") || name.length === 3) return false;
        break;
      default:
        return false;
    }
  }
  return true;
}

// Validate every range at load time, allocating ranges only for queried faces.
function parseCharset(charset: string, ranges?: [number, number][]) {
  const range = /([0-9a-f]{1,6})(?:-([0-9a-f]{1,6}))?(?: |$)/iy;
  while (range.lastIndex < charset.length) {
    const match = range.exec(charset);
    if (!match?.[1]) return false;
    const lower = Number.parseInt(match[1], 16);
    const upper =
      match[2] === undefined ? lower : Number.parseInt(match[2], 16);
    if (lower > upper || upper > 0x10ffff) return false;
    ranges?.push([lower, upper]);
  }
  return !charset.endsWith(" ");
}

export function requirementsFingerprint(input: unknown) {
  return sha256Hex(JSON.stringify(input));
}

function formatCodePoint(point: number) {
  return `U+${point.toString(16).toUpperCase().padStart(4, "0")}`;
}

export function documentProbeEvidence(
  result: Pick<DocumentProbeRow, "status" | "result_code">,
  input: DocumentProbe,
) {
  const encoded = result.result_code?.startsWith(documentProbeFontReportPrefix)
    ? result.result_code.slice(documentProbeFontReportPrefix.length).split(",")
    : undefined;
  const evidence = syntheticDocumentEvidence(
    result.status,
    encoded ? "DOCUMENT_PROBE_COMPILED" : result.result_code,
  );
  if (!input.fontFaces) return evidence;
  const fontFaces = input.fontFaces.map(
    ({ postScriptName, characters, math }, index): DocumentProbeFontResult => {
      const points = documentProbeCharacters(characters);
      const report =
        input.engine === "lualatex" ? (encoded?.[index] ?? "") : "";
      const [, glyphReport, mathReport] =
        /^L([GMU]*)(?::([PMU]))?$/.exec(report) ?? [];
      let load: DocumentProbeFontResult["load"] = "not_checked";
      if (report === "F") load = "load_failed";
      else if (glyphReport?.length === points.length) load = "loaded";
      let mathSupport: DocumentProbeFontResult["mathSupport"];
      if (math === true) {
        mathSupport = "not_checked";
        if (load === "loaded" && mathReport === "P") mathSupport = "present";
        if (load === "loaded" && mathReport === "M") mathSupport = "missing";
      }
      return {
        postScriptName,
        load,
        ...(mathSupport && { mathSupport }),
        glyphs: points.map(({ point, isolated, inSequence }, glyph) => {
          const marker =
            load === "loaded" && isolated ? glyphReport?.[glyph] : "U";
          return {
            codePoint: formatCodePoint(point),
            outcome:
              marker === "G"
                ? "rendered"
                : marker === "M"
                  ? "missing_glyph"
                  : "not_checked",
            ...(inSequence && { sequenceCoverage: "not_checked" }),
          };
        }),
      };
    },
  );
  return { ...evidence, fontFaces };
}

function syntheticDocumentEvidence(
  status: DocumentProbeRow["status"],
  code: string | null,
) {
  const version = 1 as const;
  switch (code) {
    case "DOCUMENT_PROBE_COMPILED":
      return { version, outcome: "compiled" } as const;
    case "DOCUMENT_PROBE_LOAD_FAILED":
      return { version, outcome: "load_failed" } as const;
    case "DOCUMENT_PROBE_MISSING_IMPORT":
      return { version, outcome: "missing_import" } as const;
    case "DOCUMENT_PROBE_INCOMPATIBLE_ENGINE":
      return { version, outcome: "incompatible_engine" } as const;
    default:
      return {
        version,
        outcome: "not_checked",
        reason: code ?? status,
      } as const;
  }
}
