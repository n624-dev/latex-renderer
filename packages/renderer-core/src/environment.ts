import { rendererMcpEnglishMessages as messages } from "@latex-renderer/contracts/renderer-mcp-messages";
import { packageExternalProcessing } from "./external-processing.js";
import { constants } from "node:fs";
import { open, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  defaultRenderEngine,
  renderEngineSchema,
  type RenderEngine,
} from "@latex-renderer/contracts";
import { AppError, type ResourceLimits } from "@latex-renderer/shared";
import type { PackageCheck } from "@latex-renderer/contracts/renderer-mcp-definitions";
import {
  DocumentRequirementInventory,
  fontFamilyKey,
} from "./document-requirements.js";

function processingHint(name: string) {
  if (name.endsWith(".cls")) return {};
  const externalProcessing = packageExternalProcessing(
    name.replace(/\.sty$/, ""),
  );
  if (externalProcessing.state === "not_checked") return {};
  return {
    externalProcessing,
    hint:
      externalProcessing.requires === "shell_escape"
        ? messages.packageShell
        : messages.packageProgram,
  };
}

export const INLINE_SOURCE_MAX_BYTES = 64 * 1024;
const DIRECT_SOURCE_MAX_BYTES = 4 * 1024 * 1024;
const DIRECT_SOURCE_MAX_FILE_BYTES = 1024 * 1024;
const DIRECT_SOURCE_MAX_FILES = 100;
export const SOURCE_UPLOAD_CHUNK_MAX_BYTES = 512 * 1024;
const ENVIRONMENT_INDEX_TTL_MS = 30_000;

/**
 * MCP Resource responses are encoded as a single blob/text value.  Keep this
 * well below the renderer's output limit so a client cannot turn a large
 * artifact into an unbounded Buffer + base64/string allocation.
 */
export const MAX_INLINE_ARTIFACT_BYTES = 16 * 1024 * 1024;

export interface RendererCapabilities {
  rendererVersion: string;
  texliveVersion: string;
  runtimeDigest: string | null;
  engineVerification: "verified" | "unknown";
  maxInlineArtifactBytes: number;
  engines: readonly RenderEngine[];
  engineOutputs?: ReadonlyArray<{
    engine: RenderEngine;
    pdf: boolean;
    svg: boolean;
    placement: boolean;
  }>;
  shellEscape: false;
  networkAccess: false;
  maxCompileSeconds: number;
  maxPdfPages: number;
  outputs: readonly ["pdf", "svg"];
  sourceLimits: {
    inlineBytes: number;
    directBytes: number;
    directFiles: number;
    directFileBytes: number;
    uploadBytes: number;
    files: number;
    fileBytes: number;
    chunkBytes: number;
  };
}

export interface EnvironmentSearch {
  state?: "not_checked";
  query: string;
  matches: string[];
  nextCursor: string | null;
}

export class RendererEnvironment {
  readonly requirements: DocumentRequirementInventory;

  constructor(
    private readonly environmentRoot: string,
    private readonly rendererVersion: string,
    private readonly resourceLimits: Readonly<ResourceLimits>,
    readonly maxInlineArtifactBytes: number,
  ) {
    this.requirements = new DocumentRequirementInventory(
      environmentRoot,
      rendererVersion,
    );
  }

  private readonly lists = new Map<
    string,
    { fingerprint: string; expiresAt: number; value: string[] }
  >();

  runtimeDigest() {
    return (
      this.rendererVersion.match(/(?:^|@)(sha256:[a-f0-9]{64})$/)?.[1] ?? null
    );
  }

  capabilities(): RendererCapabilities {
    const direct = directSourceLimits(this.resourceLimits);
    return {
      rendererVersion: this.rendererVersion,
      texliveVersion: "2026",
      runtimeDigest: this.runtimeDigest(),
      engineVerification: "unknown",
      maxInlineArtifactBytes: this.maxInlineArtifactBytes,
      engines: ["lualatex"],
      shellEscape: false,
      networkAccess: false,
      maxCompileSeconds: 300,
      maxPdfPages: 100,
      outputs: ["pdf", "svg"],
      sourceLimits: {
        inlineBytes: Math.min(
          INLINE_SOURCE_MAX_BYTES,
          direct.fileBytes,
          direct.contentBytes,
        ),
        directBytes: direct.contentBytes,
        directFiles: direct.files,
        directFileBytes: direct.fileBytes,
        uploadBytes: this.resourceLimits.maxUploadBytes,
        files: this.resourceLimits.maxFileCount,
        fileBytes: this.resourceLimits.maxUploadBytes,
        chunkBytes: SOURCE_UPLOAD_CHUNK_MAX_BYTES,
      },
    };
  }

  async verifiedCapabilities(): Promise<RendererCapabilities> {
    const capabilities = this.capabilities();
    if (capabilities.runtimeDigest === null) return capabilities;
    try {
      const file = await open(
        join(this.environmentRoot, "engines.json"),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const metadata = await file.stat();
        if (!metadata.isFile() || metadata.size > 4096) return capabilities;
        const bytes = Buffer.alloc(metadata.size);
        const { bytesRead } = await file.read(bytes);
        if (bytesRead !== metadata.size) return capabilities;
        const proof = JSON.parse(bytes.toString("utf8")) as {
          schemaVersion?: unknown;
          runtimeImage?: unknown;
          engines?: unknown;
        } | null;
        if (
          proof?.schemaVersion !== 1 ||
          proof.runtimeImage !== this.rendererVersion ||
          !Array.isArray(proof.engines) ||
          proof.engines.length > renderEngineSchema.options.length
        )
          return capabilities;
        const engineOutputs: NonNullable<
          RendererCapabilities["engineOutputs"]
        >[number][] = [];
        const seen = new Set<RenderEngine>();
        for (const entry of proof.engines as unknown[]) {
          if (typeof entry !== "object" || entry === null) return capabilities;
          const item = entry as {
            engine?: unknown;
            pdf?: unknown;
            svg?: unknown;
            placement?: unknown;
          };
          const result = renderEngineSchema.safeParse(item.engine);
          if (
            !result.success ||
            seen.has(result.data) ||
            typeof item.pdf !== "boolean" ||
            typeof item.svg !== "boolean" ||
            typeof item.placement !== "boolean" ||
            (item.placement && !item.svg) ||
            (item.svg && !item.pdf)
          )
            return capabilities;
          seen.add(result.data);
          engineOutputs.push({
            engine: result.data,
            pdf: item.pdf,
            svg: item.svg,
            placement: item.placement,
          });
        }
        const engines = engineOutputs
          .filter(({ pdf }) => pdf)
          .map(({ engine }) => engine);
        return engines.includes(defaultRenderEngine)
          ? {
              ...capabilities,
              engines,
              engineOutputs,
              engineVerification: "verified",
            }
          : capabilities;
      } finally {
        await file.close();
      }
    } catch {
      return capabilities;
    }
  }

  async checkPackages(names: readonly string[]): Promise<PackageCheck[]> {
    const inputs = validatedNames(names);
    const index = await this.requirements.packageIndex();
    if (!index)
      return inputs.map((name) => ({
        name,
        available: false,
        state: "not_checked" as const,
        reason: "no_matching_runtime_inventory" as const,
        ...processingHint(name),
      }));
    // The legacy list also contains helpers. It can explain a negative result,
    // but cannot establish availability or provide a correction.
    const mixed = new Set(
      await this.environmentList("packages.txt").catch(() => []),
    );
    return inputs.map((name): PackageCheck => {
      const requested = name.endsWith(".sty")
        ? "package"
        : name.endsWith(".cls")
          ? "class"
          : undefined;
      const base = requested ? name.slice(0, -4) : name;
      const kind = index.kind(base);
      if (kind && (!requested || kind === "both" || kind === requested))
        return {
          name,
          available: true,
          state: "installed" as const,
          kind,
          ...(kind !== "class" && processingHint(name)),
        };
      const corrections = index.spellings(base).filter((candidate) => {
        if (candidate === base) return false;
        const actual = index.kind(candidate);
        return !requested || actual === requested || actual === "both";
      });
      const distribution = index.distribution(base);
      const provided = index.providedNames(base);
      const reason = kind
        ? "wrong_kind"
        : distribution
          ? "distribution_only"
          : corrections.length
            ? "case_mismatch"
            : mixed.has(base)
              ? "other_file"
              : "not_found";
      return {
        name,
        available: false,
        state: "not_found" as const,
        ...processingHint(name),
        reason,
        ...(kind && { kind }),
        ...(corrections.length === 1 && { suggestedName: corrections[0] }),
        ...(corrections.length > 1 && {
          suggestedNames: corrections.slice(0, 10),
          suggestionsTruncated: corrections.length > 10,
        }),
        ...(provided && {
          provides: [...provided].slice(0, 10),
          providesTruncated: provided.size > 10,
        }),
      };
    });
  }

  async searchPackages(query: string, cursor = 0): Promise<EnvironmentSearch> {
    validateSearch(query, cursor);
    const names = await this.requirements.searchPackages(query);
    if (names !== undefined) return searchPage(query, cursor, names);
    // Older images list distributions and helper files alongside packages.
    // A match is a search hint only, never proof of an installed package.
    // The list has no extensions and does not tell classes from packages.
    const folded = query
      .trim()
      .toLowerCase()
      .replace(/\.(?:sty|cls)$/, "");
    const mixed = await this.environmentList("packages.txt");
    return {
      ...searchPage(
        query,
        cursor,
        mixed.filter((name) => name.toLowerCase().includes(folded)),
      ),
      state: "not_checked",
    };
  }

  async checkFonts(names: readonly string[]) {
    const families = new Set(
      (await this.environmentList("fonts.txt")).map(fontFamilyKey),
    );
    return validatedNames(names).map((input) => {
      const name = input.trim();
      return { name, available: families.has(fontFamilyKey(name)) };
    });
  }

  async searchFonts(query: string, cursor = 0): Promise<EnvironmentSearch> {
    validateSearch(query, cursor);
    const folded = fontFamilyKey(query.trim());
    const [fonts, verified] = await Promise.all([
      this.environmentList("fonts.txt"),
      this.requirements.hasInventory(),
    ]);
    const page = searchPage(
      query,
      cursor,
      fonts.filter((name) => fontFamilyKey(name).includes(folded)),
    );
    return verified ? page : { ...page, state: "not_checked" };
  }

  private async environmentList(name: "packages.txt" | "fonts.txt") {
    const path = join(this.environmentRoot, name);
    const info = await stat(path).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw new AppError(
          "ENVIRONMENT_INVENTORY_UNAVAILABLE",
          "Renderer environment inventory is unavailable",
          503,
        );
      throw error;
    });
    if (!info.isFile() || info.size > 8 * 1024 * 1024)
      throw new AppError(
        "ENVIRONMENT_INVENTORY_UNAVAILABLE",
        "Renderer environment inventory is unavailable",
        503,
      );
    const fingerprint = `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
    const cached = this.lists.get(name);
    if (cached?.fingerprint === fingerprint && cached.expiresAt > Date.now())
      return cached.value;
    const value = await readEnvironmentList(path);
    this.lists.set(name, {
      fingerprint,
      expiresAt: Date.now() + ENVIRONMENT_INDEX_TTL_MS,
      value,
    });
    return value;
  }
}

export function directSourceLimits(resourceLimits: Readonly<ResourceLimits>) {
  return {
    files: Math.min(DIRECT_SOURCE_MAX_FILES, resourceLimits.maxFileCount),
    fileBytes: Math.min(
      DIRECT_SOURCE_MAX_FILE_BYTES,
      resourceLimits.maxUploadBytes,
      resourceLimits.maxExtractedBytes,
    ),
    contentBytes: Math.min(
      DIRECT_SOURCE_MAX_BYTES,
      resourceLimits.maxExtractedBytes,
    ),
  };
}

async function readEnvironmentList(path: string): Promise<string[]> {
  let content: string;
  try {
    content = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new AppError(
        "ENVIRONMENT_INVENTORY_UNAVAILABLE",
        "Renderer environment inventory is unavailable",
        503,
      );
    throw error;
  }
  return [
    ...new Set(
      content
        .split(/\r?\n/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ].sort((left, right) => left.localeCompare(right));
}

function validatedNames(names: readonly string[]) {
  if (names.length < 1 || names.length > 50)
    throw new AppError(
      "ENVIRONMENT_NAME_COUNT",
      "Between 1 and 50 names are required",
      400,
    );
  for (const name of names) {
    if (!name.trim() || name.length > 200)
      throw new AppError(
        "ENVIRONMENT_NAME",
        "Package or font name is invalid",
        400,
      );
  }
  return names;
}

function validateSearch(query: string, cursor: number) {
  const normalizedQuery = query.trim();
  if (normalizedQuery.length < 1 || normalizedQuery.length > 100)
    throw new AppError(
      "ENVIRONMENT_QUERY",
      "Search query must be between 1 and 100 characters",
      400,
    );
  if (!Number.isSafeInteger(cursor) || cursor < 0)
    throw new AppError("ENVIRONMENT_CURSOR", "Search cursor is invalid", 400);
}

function searchPage(
  query: string,
  cursor: number,
  all: string[],
): EnvironmentSearch {
  const matches = all.slice(cursor, cursor + 50),
    next = cursor + matches.length;
  return {
    query,
    matches,
    nextCursor: next < all.length ? String(next) : null,
  };
}

export function inlineArtifactLimit(maxOutputBytes: number): number {
  return Math.min(
    MAX_INLINE_ARTIFACT_BYTES,
    Number.isSafeInteger(maxOutputBytes) && maxOutputBytes > 0
      ? maxOutputBytes
      : MAX_INLINE_ARTIFACT_BYTES,
  );
}
