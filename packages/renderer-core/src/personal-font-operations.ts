import { isDeepStrictEqual } from "node:util";
import {
  personalFontToolRequest,
  personalFontToolResult,
  type PersonalFontToolRequest as Request,
  type PersonalFontToolResult as Result,
} from "@latex-renderer/contracts/personal-font-tool";
import {
  fontFetchAccess,
  personalFamilyResult,
  requestSignal,
} from "@latex-renderer/database";
import { fontPeerUid } from "@latex-renderer/database/font-handoff";
import { randomSecret, sha256Hex } from "@latex-renderer/shared";
import { intakeSlots } from "@latex-renderer/zip-validation";
import { fontFetchService } from "./font-fetch-service.js";
import { createFontTransfer, type InspectedFamily } from "./font-transfer.js";
import { fetchFailure } from "./font-https.js";
import { fontStoreForRequest } from "./font-store.js";
import { personalFontPreview } from "./personal-font-preview.js";
import { fontFamilyKey } from "./document-requirements.js";
import type {
  PersonalFontIdentity,
  PersonalFontTool,
  PersonalFontToolContext as Context,
  PersonalFontToolDependencies,
} from "./personal-font-tool.js";

type Identity = PersonalFontIdentity & { accountVersion?: number };
type Start = Extract<Request, { action: "preview" | "search" }>;
type Lookup = Exclude<Request, Start>;
type Page = Awaited<
  ReturnType<ReturnType<typeof createFontTransfer>["search"]>
>;
type Acquisition = Awaited<ReturnType<Page["select"]>>;
type Selection = Extract<Request, { action: "select" }>;
type Pending = {
  owner: Identity;
  digest: string;
  busy: boolean;
  resident: boolean;
  stop: AbortController;
  timeout?: NodeJS.Timeout;
  expires: number;
  run(request: Request, context: Context): Promise<Result>;
};
const stopped = { status: "stopped" } as const;
const unknown = { status: "unknown" } as const;
const denied = () => fetchFailure("FONT_FETCH_DENIED");
const hash = (...data: unknown[]) => sha256Hex(JSON.stringify(data));
function attempt(owner: Identity, { reference, digest }: Lookup) {
  return hash(
    "personal-family/v1",
    owner.kind,
    owner.userId,
    owner.securityVersion,
    owner.connectionId,
    owner.kind === "render" ? owner.serviceAccountId : null,
    owner.accountVersion,
    reference,
    digest,
  );
}

export function personalFontOperations(
  deps: PersonalFontToolDependencies,
): PersonalFontTool {
  const {
    database: db,
    storageRoot,
    maxUserStorageBytes,
    minFreeStorageBytes = 0,
  } = deps;
  const service = fontFetchService({ database: db });
  const inspection = deps.fontInspection;
  const workerUid = inspection?.workerUid ?? fontPeerUid("api");
  const pending = new Map<string, Pending>();
  let disposed = false;

  function identity(context: Context) {
    context.signal.throwIfAborted();
    const live = context.authorize();
    if (
      disposed ||
      !live?.connectionId.trim() ||
      !live.userId.trim() ||
      !["render", "mcp"].includes(live.kind)
    )
      throw denied();
    if (live.kind === "render") {
      const account = db.serviceAccounts.get(live.serviceAccountId);
      if (account?.status !== "active" || account.owner_user_id !== live.userId)
        throw denied();
      context.signal.throwIfAborted();
      return { ...live, accountVersion: account.security_version };
    }
    context.signal.throwIfAborted();
    return live;
  }

  // A retry can only read the exact live family. Never infer success from
  // the family name, an earlier active target, or an inspection response.
  function result(owner: Identity, request: Lookup, context: Context): Result {
    return db.readSnapshot<Result>(() => {
      const row = personalFamilyResult(
        db,
        owner.userId,
        attempt(owner, request),
      );
      if (!row || row.provider === "debian-main") return unknown;
      const access = fontFetchAccess(db, () =>
        isDeepStrictEqual(identity(context), owner)
          ? { ...owner, scope: "private", requestedProvider: row.provider }
          : undefined,
      );
      return access.current(row.provider)
        ? { status: "committed", fontIds: [row.id] }
        : unknown;
    });
  }

  function drop(reference: string, entry: Pending) {
    clearTimeout(entry.timeout);
    entry.stop.abort();
    if (!entry.busy) pending.delete(reference);
  }

  function begin(owner: Identity, request: Start, reference: string): Pending {
    if (!workerUid || !storageRoot) throw denied();
    // A new page can replace this connection's own idle search. Keep the
    // Web limit of one active transfer per owner, including retained bytes.
    for (const [id, prior] of pending) {
      if (prior.owner.userId !== owner.userId) continue;
      if (
        prior.busy ||
        prior.resident ||
        !isDeepStrictEqual(prior.owner, owner)
      )
        throw denied();
      drop(id, prior);
    }
    if (pending.size >= 9) throw fetchFailure("FONT_FETCH_BUSY");
    const actor =
      owner.kind === "render"
        ? {
            userId: owner.userId,
            type: "service_account",
            id: owner.serviceAccountId,
          }
        : { userId: owner.userId, type: "user", id: owner.userId };
    const source =
      request.action === "search" ? request.source : "google-fonts";
    const stop = new AbortController();
    let live: Context | undefined;
    const grant = () => {
      if (
        !stop.signal.aborted &&
        live &&
        isDeepStrictEqual(identity(live), owner)
      )
        return {
          ...owner,
          scope: "private" as const,
          requestedProvider: source,
        };
    };
    let access: ReturnType<typeof fontFetchAccess> | undefined;
    const requireAccess = () => {
      if (
        !access?.current(source) ||
        stop.signal.aborted ||
        deps.fontInspection !== inspection ||
        (inspection && workerUid !== inspection.workerUid)
      )
        throw denied();
    };
    let document: Awaited<ReturnType<typeof personalFontPreview>> | undefined;
    const authorize = () => {
      requireAccess();
      document?.check();
    };
    let next: ((input: Selection) => Promise<Acquisition>) | undefined;
    let ready: InspectedFamily | undefined;
    let transfer: ReturnType<typeof createFontTransfer>;
    let license: string | undefined;
    const entry: Pending = {
      owner,
      digest: hash(reference, request),
      busy: false,
      resident: false,
      stop,
      expires: Infinity,
      run,
    };
    function hold() {
      if (entry.resident) return;
      if (
        [...pending.values()].filter((p) => p.resident).length >=
        intakeSlots.length
      )
        throw fetchFailure("FONT_FETCH_BUSY");
      entry.resident = true;
    }
    function acquired(value: Acquisition): Result {
      authorize();
      if ("choices" in value) {
        next = ({ index, subset }) => {
          const group = value.choices[index];
          if (!group || subset !== undefined) throw denied();
          return Promise.resolve(value.choose(group.names));
        };
        return {
          status: "choices",
          reference,
          digest: entry.digest,
          source,
          choices: value.choices.map(({ names, fileCount }) => ({
            names,
            fileCount,
          })),
        };
      }
      const { selected } = value;
      selected.check();
      if (selected.pin.source !== source) throw denied();
      document?.validate(value);
      ready = value;
      entry.digest = hash(entry.digest, selected.pin, selected.names);
      const licenses = new Set(
        selected.inputs.flatMap(({ inspection }) =>
          inspection.faces.flatMap((face) =>
            face.licenseName ? [face.licenseName] : [],
          ),
        ),
      );
      if (license) licenses.add(license);
      return {
        status: "confirmation_required",
        reference,
        digest: entry.digest,
        source,
        names: selected.names,
        fileCount: selected.fileCount,
        licenses: [...licenses],
      };
    }
    async function start(): Promise<Result> {
      access = fontFetchAccess(db, grant);
      authorize();
      const store = fontStoreForRequest(
        {
          database: db,
          storageRoot,
          maxUserStorageBytes,
          minFreeStorageBytes,
          fontInspection: { workerUid },
        },
        actor,
        "upload",
      );
      transfer = createFontTransfer(
        service(),
        {
          database: db,
          storageRoot,
          userId: owner.userId,
          workerUid,
          minFreeStorageBytes,
          authorize,
        },
        store,
        stop.signal,
        (provider) => provider === source && !!access?.current(provider),
        (state) => {
          if (state === "inspecting") hold();
        },
      );
      if (request.action === "preview") {
        document = await personalFontPreview(
          deps,
          actor,
          request.input,
          requireAccess,
        );
        authorize();
        const page = await transfer.search(source, document.query);
        const key = fontFamilyKey(document.query);
        const matches = page.candidates.flatMap((row, i) =>
          fontFamilyKey(row.name) === key ? [i] : [],
        );
        const [index] = matches;
        if (index === undefined || matches.length !== 1) throw denied();
        license = page.candidates[index]?.license;
        const value = await page.select(index);
        if (
          !("selected" in value) ||
          !value.selected.names.some((name) => fontFamilyKey(name) === key)
        )
          throw denied();
        return acquired(value);
      }
      const page = await transfer.search(source, request.query, request.offset);
      next = ({ index, subset }) => {
        license = page.candidates[index]?.license;
        return page.select(index, subset);
      };
      return {
        status: "candidates",
        reference,
        digest: entry.digest,
        source,
        candidates: page.candidates,
        total: page.total,
      };
    }
    async function run(input: Request, context: Context): Promise<Result> {
      // Claim this step synchronously, before any network or Worker await.
      entry.busy = true;
      clearTimeout(entry.timeout);
      live = context;
      const abort = () => stop.abort();
      context.signal.addEventListener("abort", abort, { once: true });
      const watch = setInterval(() => {
        try {
          authorize();
        } catch {
          abort();
        }
      }, 500).unref();
      let retain = false;
      try {
        let reply: Result;
        if (input.action === "confirm") {
          if (!ready) throw denied();
          authorize();
          await transfer.register(ready, "private", attempt(owner, input));
          return result(owner, input, context);
        }
        if (input.action === "select") {
          authorize();
          const select = next;
          if (!select) throw denied();
          next = undefined;
          const selection = await select(input);
          entry.digest = hash(entry.digest, input.index, input.subset);
          reply = acquired(selection);
        } else reply = await start();
        authorize();
        if (!("digest" in reply)) throw denied();
        entry.digest = hash(entry.digest, reply);
        reply.digest = entry.digest;
        const copy = personalFontToolResult.parse(reply);
        if (reply.status !== "candidates" || reply.candidates.length) {
          entry.expires = performance.now() + 90000;
          entry.timeout = setTimeout(
            () => drop(reference, entry),
            90000,
          ).unref();
          retain = true;
        }
        return copy;
      } finally {
        clearInterval(watch);
        context.signal.removeEventListener("abort", abort);
        live = undefined;
        entry.busy = false;
        if (!retain) drop(reference, entry);
      }
    }
    return entry;
  }
  return {
    async handle(value, context) {
      const input = personalFontToolRequest.safeParse(value).data;
      if (!input || db.raw.isTransaction) return stopped;
      const call = {
        authorize: () => context.authorize(),
        signal: requestSignal(context.signal, { includeClient: true }),
      };
      try {
        const owner = structuredClone(identity(call));
        if (input.action === "search" || input.action === "preview") {
          const reference = randomSecret();
          const entry = begin(owner, input, reference);
          pending.set(reference, entry);
          return await entry.run(input, call);
        }
        const entry = pending.get(input.reference);
        if (input.action === "result" || (!entry && input.action === "confirm"))
          return result(owner, input, call);
        if (
          !entry ||
          !isDeepStrictEqual(entry.owner, owner) ||
          entry.digest !== input.digest
        )
          return stopped;
        if (input.action === "cancel") {
          drop(input.reference, entry);
          return { status: "cancellation_requested" };
        }
        if (entry.busy) return input.action === "confirm" ? unknown : stopped;
        if (performance.now() >= entry.expires || entry.stop.signal.aborted) {
          drop(input.reference, entry);
          return stopped;
        }
        return await entry.run(input, call);
      } catch {
        return input.action === "result" || input.action === "confirm"
          ? unknown
          : stopped;
      }
    },
    disconnect(connectionId) {
      for (const [reference, entry] of pending)
        if (entry.owner.connectionId === connectionId) drop(reference, entry);
    },
    dispose() {
      disposed = true;
      for (const [reference, entry] of pending) drop(reference, entry);
    },
  };
}
