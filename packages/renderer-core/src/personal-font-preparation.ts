import { isDeepStrictEqual } from "node:util";
import {
  fontCheckRequestSchema,
  fontIdsSchema,
  type FontCheckRequest,
} from "@latex-renderer/contracts";
import { fontBlobSchema } from "@latex-renderer/contracts/font-supply";
import {
  validateFontSelection,
  type RendererDatabase,
} from "@latex-renderer/database";
import { preparationRegistrations } from "@latex-renderer/database/font-handoff";
import { AppError } from "@latex-renderer/shared";
import { fontDocument, fontSelection } from "./font-check.js";
import type { FontPreparationPlan } from "./font-preparation.js";
import type { RendererSourceStore } from "./source-store.js";

type Target = Pick<FontPreparationPlan, "scope" | "thirdParty"> & {
  ownerUserId: string;
};
type Request = Target &
  Pick<FontPreparationPlan, "actor" | "engine" | "selected" | "policy"> & {
    input: FontCheckRequest;
  };

function denied() {
  return new AppError("FORBIDDEN", "Personal font access denied", 403);
}

// Offline only. Reauthenticate on every read. Any additional document
// checks must use the same snapshot as ownership and the full selection.
export function bindPersonalFontPreparation(
  db: RendererDatabase,
  sources: RendererSourceStore,
  read: () => Request | undefined,
  authorize: (target: Target) => Request["actor"] | undefined,
  matchesDocument?: (document: ReturnType<typeof fontDocument>) => boolean,
) {
  function resolve() {
    const request = read();
    if (!request) throw denied();
    const { actor, ownerUserId, scope, thirdParty, engine, selected, policy } =
      request;
    const user = db.users.get(actor.userId);
    if (
      !actor.userId.trim() ||
      !actor.id.trim() ||
      user?.status !== "active" ||
      user.id !== ownerUserId ||
      scope !== "private" ||
      !Object.is(thirdParty, false) ||
      policy !== "confirm" ||
      (engine !== "lualatex" && engine !== "xelatex") ||
      !Array.isArray(request.selected) ||
      selected.length > 16
    )
      throw denied();
    const identity = authorize({ ownerUserId: user.id, scope, thirdParty });
    if (!isDeepStrictEqual(identity, actor)) throw denied();
    let accountVersion: number | undefined;
    if (actor.type === "service_account") {
      const account = db.serviceAccounts.get(actor.id);
      if (account?.status !== "active" || account.owner_user_id !== user.id)
        throw denied();
      accountVersion = account.security_version;
    } else if (actor.type !== "user" || actor.id !== user.id) throw denied();

    const input = fontCheckRequestSchema.parse(request.input);
    const document = fontDocument(db, sources, actor, input);
    if (document.source.owner_user_id !== user.id || document.engine !== engine)
      throw denied();
    const { ids, pins, recorded } = fontSelection(db, user.id, input);
    if (
      !recorded ||
      !fontIdsSchema.safeParse(ids).success ||
      new Set(ids).size !== ids.length ||
      ids.length !== selected.length
    )
      throw denied();
    // Keep the revision's exact pins. A report can omit selected files that
    // match no request, and ordinary selection also accepts shared files.
    validateFontSelection(db, user.id, engine, ids, false, !!pins);
    const { rows, registrationDigest } = preparationRegistrations(db, ids);
    if (rows.length !== selected.length) throw denied();
    for (const [index, row] of rows.entries()) {
      const file = selected[index];
      if (
        !file ||
        file.id !== ids[index] ||
        (pins && !pins.get(file.id)) ||
        row.id !== file.id ||
        row.owner_user_id !== user.id ||
        row.scope !== "private" ||
        row.state !== "ready" ||
        !fontBlobSchema.safeParse(file.output).success ||
        row.sha256 !== file.output.sha256 ||
        row.size !== file.output.size
      )
        throw denied();
    }
    if (matchesDocument && !matchesDocument(document)) throw denied();
    return {
      actor: { ...actor },
      role: user.role,
      userVersion: user.security_version,
      accountVersion,
      input,
      document,
      registrationDigest,
    };
  }

  // Hide missing and inaccessible registrations behind the same failure.
  function snapshot() {
    try {
      return db.readSnapshot(resolve);
    } catch (error) {
      if (error instanceof AppError && error.code === "INSUFFICIENT_SCOPE")
        throw error;
      throw denied();
    }
  }

  if (db.readOnly || db.raw.isTransaction) throw denied();
  const initial = snapshot();
  let invalid = false;
  function requireCurrent() {
    if (invalid) throw denied();
    invalid = true;
    if (!isDeepStrictEqual(initial, snapshot())) throw denied();
    invalid = false;
  }
  return {
    requireCurrent,
    requireInTransaction(store: RendererDatabase) {
      if (store !== db || !db.inWriteTransaction) throw denied();
      requireCurrent();
    },
  };
}
