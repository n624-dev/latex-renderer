import { randomUUID } from "node:crypto";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { selectableFontProviders } from "@latex-renderer/contracts/font-upload";
import {
  debianFontPackage,
  fontsourceMetadataSchema,
  releaseMetadataSchema,
  fontBlobSchema,
  texFontFilename,
  type FontProvider,
  type FontShareTerms,
} from "@latex-renderer/contracts/font-supply";
import { isFontFilename } from "@latex-renderer/contracts";
import {
  assertSourceWritable,
  fontFetchAccess,
  lockdownGeneration,
  fontFamilyGroups,
} from "@latex-renderer/database";
import {
  dispatchFetchedFont,
  fetchFailure,
  isFetchFailure,
  fontStoreForRequest,
  fontShareTerms,
  type FontAcquisition,
} from "@latex-renderer/renderer-core";
import { intakeSlots } from "@latex-renderer/zip-validation";
import { AppError, pageSize, sha256Hex } from "@latex-renderer/shared";
import { requireAppActor } from "../auth/actor.js";
import { automaticFontUpdateStatus } from "../services/font-updates.js";
import { fontFetchService } from "../services/font-fetch-service.js";
import {
  fontObservations,
  fontProviderLookup,
} from "../services/font-observations.js";
import type { AdminDependencies, AppActor } from "../types.js";
import { readBoundedChunks } from "../middleware/body-limit.js";
import { parse, readJson } from "./helpers.js";

export { selectableFontProviders };

const scope = z.enum(["private", "shared"]);
const release = releaseMetadataSchema.shape,
  metadata = fontsourceMetadataSchema.shape;
export const fontIdentifierSchemas = [
  z.strictObject({
    source: z.literal("debian-main"),
    packageName: debianFontPackage,
  }),
  z.strictObject({
    source: z.literal("github-releases"),
    repository: release.repository,
    repositoryId: release.repositoryId,
    releaseId: release.releaseId,
    assetId: release.assets.element.shape.id,
  }),
  z.strictObject({
    source: z.literal("fontsource"),
    id: metadata.api.shape.id,
    version: metadata.api.shape.version,
    subset: metadata.selection.shape.subset,
    format: z.enum(["woff", "woff2"]),
  }),
] as const;
export const fontTransferSchema = z
  .strictObject({
    scope,
    request: z.union([
      z.strictObject({
        source: z.enum(["google-fonts", "debian-main", "fontsource"]),
        query: z.string().max(200),
        offset: z.int().min(0).max(10000).optional(),
      }),
      z.strictObject({
        source: z.literal("github-releases"),
        query: release.repository,
        offset: z.int().min(0).max(10000).optional(),
      }),
      ...fontIdentifierSchemas,
      z.strictObject({
        source: z.literal("local"),
        files: z
          .array(
            fontBlobSchema.extend({
              filename: z
                .string()
                .max(128)
                .refine((name) => isFontFilename(texFontFilename(name))),
            }),
          )
          .min(1)
          .max(64),
      }),
    ]),
  })
  .refine(
    ({ request }) =>
      request.source === "local" || selectableFontProviders.has(request.source),
  );
export const fontChoiceSchema = z.union([
  z.strictObject({
    index: z.int().min(0).max(63),
    subset: metadata.selection.shape.subset.optional(),
  }),
  z.strictObject({ confirm: z.literal(true) }),
]);
type Input = z.infer<typeof fontTransferSchema>;
type Group = Omit<ReturnType<typeof fontFamilyGroups>[number], "positions">;
type State =
  | "waiting"
  | "fetching"
  | "upload"
  | "inspecting"
  | "choose"
  | "confirm"
  | "registering"
  | "cancelling"
  | "cancelled"
  | "added"
  | "failed"
  | "empty";
interface View {
  transferId: string;
  state: State;
  candidates?: {
    name: string;
    variantCount?: number;
    license?: string;
    release?: string;
    latest?: boolean;
    subsets?: string[];
  }[];
  total?: number;
  choices?: Group[];
  sharing?: {
    names: string[];
    fsTypes: number[];
    shareTerms: FontShareTerms[];
  };
  fontId?: string;
  error?: string;
  limit?: { unit: string; count: number; limit: number };
}
interface Transfer {
  user: string;
  session: string;
  scope: Input["scope"];
  view: View;
  resident?: boolean;
  confirm?: () => void;
  refresh?: () => void;
  cancel?: () => void;
  choose?: (i: number, subset?: string) => void;
  upload?: (request: Request) => Promise<void>;
}

const denied = () => fetchFailure("FONT_FETCH_DENIED");
const conflict = () =>
  new AppError("FONT_CONFLICT", "Check the status before retrying.", 409);
function failure(error: unknown): Pick<View, "error" | "limit"> {
  if (isFetchFailure(error)) return { error: error.code };
  if (error instanceof AppError) {
    const { unit, count, limit } = error.details ?? {};
    if (
      error.code === "FONT_LIMIT" &&
      (unit === "files" || unit === "bytes" || unit === "faces") &&
      typeof count === "number" &&
      typeof limit === "number"
    )
      return { error: error.code, limit: { unit, count, limit } };
    if (
      [
        "FONT_FILENAME_CONFLICT",
        "FONT_CONFLICT",
        "USER_STORAGE_QUOTA",
        "STORAGE_PRESSURE",
      ].includes(error.code)
    )
      return { error: error.code };
    if (
      ["FONT_TOO_LARGE", "REQUEST_TOO_LARGE", "FONT_LIMIT"].includes(error.code)
    )
      return { error: "FONT_FETCH_SIZE" };
    if (error.status === 429) return { error: "FONT_FETCH_BUSY" };
    if (error.code === "FONT_UNAVAILABLE")
      return { error: "FONT_FETCH_UNSAFE" };
    if (error.status === 503) return { error: "FONT_FETCH_CONNECTION" };
    if (error.status === 403) return { error: "FONT_FETCH_DENIED" };
  }
  return { error: "FONT_FETCH_UNSAFE" };
}

function binding(
  deps: AdminDependencies,
  c: Context,
  actor: AppActor,
  target: Input["scope"],
) {
  const session = new Request(c.req.url, {
    headers: {
      Cookie: c.req.header("Cookie") ?? "",
      "X-Background-Refresh": "1",
    },
  });
  const principal = () => deps.browserAuth.authenticateSession(session);
  const initial = principal();
  if (
    !initial?.session?.token_hash ||
    initial.user.id !== actor.userId ||
    initial.user.role !== actor.role ||
    (target === "shared" && actor.role === "user")
  )
    throw denied();
  const connectionId = initial.session.token_hash;
  const securityVersion = initial.user.security_version;
  const generation = lockdownGeneration(deps.database);
  const grant = () => {
    const live = principal();
    if (
      !live ||
      live.session?.token_hash !== connectionId ||
      live.user.id !== actor.userId ||
      live.user.security_version !== securityVersion ||
      live.user.role !== actor.role ||
      generation === undefined ||
      generation !== lockdownGeneration(deps.database) ||
      !deps.writeEnabled
    )
      return;
    return {
      kind: "web" as const,
      userId: actor.userId,
      securityVersion,
      connectionId,
      scope: target,
    };
  };
  return { connectionId, grant, access: fontFetchAccess(deps.database, grant) };
}

export function installFontTransfers(router: Hono, deps: AdminDependencies) {
  const transfers = new Map<string, Transfer>();
  const service = deps.fontFamilyIntake?.service ?? fontFetchService(deps);
  const available = () =>
    Boolean(
      deps.fontFamilyIntake &&
      deps.fontInspection?.workerUid &&
      deps.writeEnabled,
    );
  router.get("/fonts/families", async (c) => {
    const actor = await requireAppActor(deps, c);
    const target = parse(scope, c.req.query("scope") ?? "private");
    if (target === "shared" && actor.role === "user") throw denied();
    const page = fontStoreForRequest(deps, actor, "read").familyPage(
      actor.userId,
      target,
      c.req.query("cursor"),
      pageSize(c.req.query("pageSize"), { defaultSize: 20, maxSize: 50 }),
    );
    const local =
      available() &&
      (deps.fontFamilyIntake?.current?.() ?? true) &&
      !!deps.browserAuth.authenticateSession(c.req.raw)?.session;
    const providers = local
      ? binding(deps, c, actor, target).access.enabled.filter(
          (p) =>
            selectableFontProviders.has(p) &&
            (p !== "debian-main" || deps.fontFamilyIntake?.debian),
        )
      : [];
    const items = page.items.map((family) => {
      const { update, ...item } = family;
      // A Google commit identifies the download. Show the embedded font
      // version if present, keeping provider revisions out of the list.
      const version =
        item.source === "google-fonts"
          ? (deps.database.fonts
              .inspect(actor.userId, item.id)
              .faces.find((face) => face.version)?.version ?? "")
          : item.version;
      const last = update?.last;
      return {
        ...item,
        version,
        ...automaticFontUpdateStatus(deps, actor, family),
        ...(update && {
          last:
            last && item.source === "google-fonts"
              ? { ...last, version: "" }
              : last,
        }),
      };
    });
    return c.json({ ...page, items, local, providers });
  });

  async function lookup(c: Context) {
    const actor = await requireAppActor(deps, c);
    const entry = transfers.get(c.req.param("transferId") ?? "");
    if (
      !entry ||
      entry.user !== actor.userId ||
      binding(deps, c, actor, entry.scope).connectionId !== entry.session
    )
      throw fetchFailure("FONT_FETCH_MISSING");
    if (c.req.method === "GET") entry.refresh?.();
    fontStoreForRequest(deps, actor, c.req.method === "GET" ? "read" : "write");
    return entry;
  }
  router.get("/fonts/transfers/:transferId", async (c) =>
    c.json((await lookup(c)).view),
  );
  router.delete("/fonts/transfers/:transferId", async (c) => {
    const entry = await lookup(c);
    entry.cancel?.();
    return c.json(entry.view);
  });
  router.post("/fonts/transfers/:transferId/selection", async (c) => {
    const entry = await lookup(c);
    const pending = entry.choose,
      confirm = entry.confirm;
    const action = parse(fontChoiceSchema, await readJson(c));
    if ("confirm" in action) {
      if (!confirm || entry.confirm !== confirm) throw conflict();
      confirm();
    } else {
      if (!pending || pending !== entry.choose) throw conflict();
      pending(action.index, action.subset);
    }
    return c.json(entry.view, 202);
  });

  router.post("/fonts/transfers/:transferId/files", async (c) => {
    const entry = await lookup(c);
    if (!entry.upload) throw conflict();
    if (
      c.req.header("Content-Type")?.split(";")[0]?.trim().toLowerCase() !==
      "application/octet-stream"
    )
      throw new AppError(
        "UNSUPPORTED_MEDIA_TYPE",
        "Use application/octet-stream",
        415,
      );
    await entry.upload(c.req.raw);
    return c.json(entry.view, 202);
  });
  router.post("/fonts/transfers", async (c) => {
    const actor = await requireAppActor(deps, c);
    const { scope: target, request } = parse(
      fontTransferSchema,
      await readJson(c),
    );
    const { source } = request;
    const { connectionId, grant, access } = binding(deps, c, actor, target);
    const { database, storageRoot, minFreeStorageBytes } = deps;
    const workerUid = deps.fontInspection?.workerUid;
    const wiring = deps.fontFamilyIntake;
    const trust = wiring?.debian;
    const minimumReleaseDate = trust?.minimumReleaseDate;
    const packages = trust?.packages,
      localRelease = trust?.localRelease;
    const wired = () =>
      available() &&
      deps.fontFamilyIntake === wiring &&
      (wiring?.current?.() ?? true) &&
      deps.fontInspection?.workerUid === workerUid &&
      (source !== "debian-main" ||
        (!!trust &&
          trust === wiring.debian &&
          trust.packages === packages &&
          trust.localRelease === localRelease &&
          trust.minimumReleaseDate === minimumReleaseDate));
    const current = (provider: FontProvider) =>
      source === provider && wired() && access.current(provider);
    const stop = new AbortController();
    const { signal } = stop;
    const authorize = () => {
      signal.throwIfAborted();
      if (source === "local" ? !wired() || !grant() : !current(source))
        throw denied();
      assertSourceWritable(database);
    };
    authorize();
    if (!workerUid) throw denied();
    const dispatch = {
      database,
      workerUid,
      userId: actor.userId,
      storageRoot,
      minFreeStorageBytes,
      authorize,
    };
    const userId = actor.userId;
    const store = fontStoreForRequest(deps, actor, "upload");
    const active = [...transfers.values()].filter((t) => t.cancel);
    if (
      active.length >= 9 ||
      active.some((t) => t.user === userId) ||
      transfers.size >= 256
    )
      throw fetchFailure("FONT_FETCH_BUSY");
    const transferId = randomUUID();
    const view = (state: State, extra: Partial<View> = {}): View => ({
      transferId,
      state,
      ...extra,
    });
    const entry: Transfer = {
      user: userId,
      session: connectionId,
      scope: target,
      view: view("waiting"),
    };
    transfers.set(transferId, entry);
    function hold() {
      if (entry.resident) return;
      if (
        [...transfers.values()].filter((t) => t.resident).length >=
        intakeSlots.length
      )
        throw fetchFailure("FONT_FETCH_BUSY");
      entry.resident = true;
    }
    let cancelled = false;
    const abort = (reason: unknown) => {
      if (signal.aborted) return;
      entry.view = view("cancelling");
      delete entry.choose;
      delete entry.confirm;
      delete entry.upload;
      stop.abort(reason);
    };
    entry.cancel = () => {
      if (!signal.aborted) {
        cancelled = true;
        abort(conflict());
      }
    };
    entry.refresh = () => {
      try {
        authorize();
      } catch {
        abort(denied());
      }
    };
    const watch = setInterval(entry.refresh, 500);
    watch.unref();
    function wait<T>(install: (resume: (v: T) => void) => void) {
      authorize();
      return new Promise<T>((resolve, reject) => {
        const expires = performance.now() + 90000;
        const timeout = setTimeout(
          () => abort(fetchFailure("FONT_FETCH_BUSY")),
          90000,
        );
        const release = () => {
          clearTimeout(timeout);
          signal.removeEventListener("abort", fail);
          delete entry.choose;
          delete entry.confirm;
          delete entry.upload;
        };
        function fail() {
          release();
          reject(denied());
        }
        signal.addEventListener("abort", fail, { once: true });
        install((value) => {
          if (performance.now() >= expires) {
            abort(fetchFailure("FONT_FETCH_BUSY"));
            return;
          }
          release();
          resolve(value);
        });
      });
    }
    const choose = async (choices: Group[]) => {
      entry.view = view("choose", { choices });
      return wait<string[]>((resume) => {
        entry.choose = (i, subset) => {
          authorize();
          if (subset !== undefined) throw conflict();
          const group = choices[i];
          if (!group) throw conflict();
          entry.view = view("registering");
          resume(group.names);
        };
      });
    };

    async function beginRegistration(
      files: readonly Parameters<typeof fontShareTerms>[0][],
    ) {
      authorize();
      if (target === "private") {
        entry.view = view("registering");
        return;
      }
      const group = fontFamilyGroups(files)[0];
      if (!group || group.fileCount !== files.length) throw conflict();
      const fsTypes = [
        ...new Set(files.flatMap((f) => f.faces.map((face) => face.fsType))),
      ];
      entry.view = view("confirm", {
        sharing: {
          names: group.names,
          fsTypes,
          shareTerms: files.map((file) => fontShareTerms(file, "unknown")),
        },
      });
      await wait<true>((resume) => {
        entry.confirm = () => {
          authorize();
          entry.view = view("registering");
          resume(true);
        };
      });
    }
    async function run() {
      if (request.source === "local") {
        const size = request.files.reduce((n, f) => n + f.size, 0);
        if (size > 64 * 1024 ** 2) throw fetchFailure("FONT_FETCH_SIZE");
        entry.view = view("upload");
        const data = await wait<Buffer>((resume) => {
          entry.upload = async (raw) => {
            delete entry.upload;
            try {
              authorize();
              hold();
              const bytes = Buffer.alloc(size);
              const [received] = await readBoundedChunks(raw, size, {
                signal: AbortSignal.any([signal, raw.signal]),
                buffer: bytes,
              });
              if (received?.length !== size || raw.signal.aborted)
                throw fetchFailure("FONT_FETCH_CONNECTION");
              authorize();
              entry.view = view("inspecting");
              resume(bytes);
            } catch (error) {
              abort(error);
            }
          };
        });
        let at = 0;
        const uploads = request.files.map(({ filename, sha256, size }) => {
          const bytes = data.subarray(at, at + size);
          at += size;
          if (sha256Hex(bytes) !== sha256)
            throw fetchFailure("FONT_FETCH_UNSAFE");
          const header =
            JSON.stringify({
              filename,
              version: "",
              licenseName: "",
              licenseText: "",
            }) + "\n";
          const body = new Blob([header, Uint8Array.from(bytes)]);
          return new Request("http://localhost/fonts", {
            method: "POST",
            headers: {
              "Content-Type": "application/octet-stream",
              "Content-Length": String(body.size),
            },
            body,
            signal,
          });
        });
        return store.importLocalFamily(
          userId,
          uploads,
          choose,
          authorize,
          target,
          beginRegistration,
        );
      }
      const observed = new Set<string>();
      const fetcher = service();
      const owner: FontAcquisition = {
        signal,
        current,
        progress(state) {
          authorize();
          entry.view = view(state);
        },
        accepts: fontObservations(database, authorize, observed),
        inspect(file, bytes, inspection) {
          authorize();
          hold();
          entry.view = view("inspecting");
          return dispatchFetchedFont(dispatch, file, bytes, inspection);
        },
      };
      async function fromDistribution(
        distribution: Awaited<ReturnType<typeof fetcher.acquire>>,
      ) {
        const names =
          distribution.choices.length > 1
            ? await choose(distribution.choices)
            : undefined;
        return distribution.selectGroup(names);
      }
      async function acquire() {
        if ("query" in request) {
          const { source, query, offset } = request;
          if (source === "google-fonts") await fetcher.refreshGoogle(owner);
          const page =
            source === "google-fonts"
              ? fetcher.searchGoogle(owner, query, offset)
              : await fetcher.search(owner, source, query, offset);
          const candidates: NonNullable<View["candidates"]> =
            "entries" in page
              ? page.entries.map(({ name, variantCount, license }) => ({
                  name,
                  ...(variantCount && { variantCount }),
                  ...(license && { license }),
                }))
              : page.candidates;
          if (!candidates.length) return;
          entry.view = view("choose", { candidates, total: page.total });
          const { index, subset } = await wait<{
            index: number;
            subset: string | undefined;
          }>((resume) => {
            entry.choose = (index, subset) => {
              authorize();
              const candidate = candidates[index];
              if (
                !candidate ||
                (candidate.subsets
                  ? !subset || !candidate.subsets.includes(subset)
                  : subset !== undefined)
              )
                throw conflict();
              entry.view = view("waiting");
              resume({ index, subset });
            };
          });
          if ("entries" in page) {
            const row = page.entries[index];
            const live = fetcher.searchGoogle(owner, query, offset);
            if (
              !row ||
              live.version !== page.version ||
              live.entries[index]?.id !== row.id
            )
              throw conflict();
            return {
              input: { source: "google-fonts" as const },
              selected: await (
                await fetcher.googleStyles(owner, row.id)
              ).acquireFamily(owner),
            };
          }
          const result = await page.select(index, subset);
          return {
            input: result.input,
            selected:
              "distribution" in result
                ? await fromDistribution(result.distribution)
                : result.family,
          };
        }
        if (request.source === "local") throw denied();
        return {
          input: request,
          selected:
            request.source === "fontsource"
              ? await fetcher.fontsourceFamily(owner, request)
              : await fromDistribution(await fetcher.acquire(owner, request)),
        };
      }
      const result = await acquire();
      if (!result) return;
      const { selected, input } = result;
      await beginRegistration(selected.inputs.map((f) => f.inspection));
      authorize();
      return store.applyFamily(
        userId,
        {
          ...selected,
          lookup: fontProviderLookup(input, selected.names),
          observed,
        },
        null,
        undefined,
        signal,
        authorize,
        target,
      );
    }
    const release = wiring?.hold?.();
    void run()
      .then(
        (result) => {
          entry.view = result
            ? view("added", { fontId: result.id })
            : view("empty");
        },
        (error: unknown) => {
          entry.view = cancelled
            ? view("cancelled")
            : view("failed", failure(signal.aborted ? signal.reason : error));
        },
      )
      .finally(() => {
        release?.();
        clearInterval(watch);
        delete entry.choose;
        delete entry.confirm;
        delete entry.upload;
        delete entry.cancel;
        delete entry.resident;
        delete entry.refresh;
        setTimeout(() => transfers.delete(transferId), 300000).unref();
      });
    return c.json(entry.view, 202);
  });
}
