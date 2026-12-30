import { isDeepStrictEqual } from "node:util";
import type { RendererDatabase } from "@latex-renderer/database";
import {
  preparationFiles,
  preparationRegistrations,
  unavailable,
  type PreparationLoadApproval as Approval,
  type PreparationLoadBatch,
} from "@latex-renderer/database/font-handoff";
import type { FontPreparationPlan } from "./font-preparation.js";

export interface PreparationLoadCheck {
  // Independent live authorization for this prospective selection.
  current(): Approval | undefined;
  check(
    batch: PreparationLoadBatch,
    signal: AbortSignal,
    recheck: () => Promise<void>,
  ): Promise<void>;
}

function approvedExpiry(
  approval: Approval | undefined,
  plan: FontPreparationPlan,
  digest: string,
) {
  if (
    !approval ||
    approval.preparationId !== plan.preparationId ||
    approval.planDigest !== digest ||
    !isDeepStrictEqual(approval.actor, plan.actor) ||
    !isDeepStrictEqual(approval.selected, plan.selected) ||
    !Number.isSafeInteger(approval.expiresAt) ||
    approval.expiresAt <= Date.now()
  )
    throw unavailable();
  return approval.expiresAt;
}

// Read under the reservation lock, then compare under a fresh lock on use.
// Keep the original selection and the newly reserved suffix separate.
export function preparationInventory(
  db: RendererDatabase,
  plan: FontPreparationPlan,
  ids: string[],
) {
  const selected = plan.selected.map(({ id }) => id);
  const all = [...selected, ...ids];
  if (
    !ids.length ||
    ids.length !== plan.files.length ||
    new Set(all).size !== all.length
  )
    throw unavailable();
  const { rows, registrationDigest } = preparationRegistrations(db, all);
  const linked = db.raw
    .prepare(`SELECT 1 FROM font_update_registrations WHERE font_id=?
    UNION ALL SELECT 1 FROM job_fonts WHERE font_id=?
    UNION ALL SELECT 1 FROM revision_fonts WHERE font_id=? LIMIT 1`);
  let expiresAt = Infinity;
  for (const [i, row] of rows.entries()) {
    const id = all[i];
    if (!id) throw unavailable();
    if (i >= selected.length) {
      const file = plan.files[i - selected.length];
      if (
        !file?.inspection ||
        row.state !== "staging" ||
        row.scope !== "private" ||
        row.owner_user_id !== plan.actor.userId ||
        row.origin !== file.entry.source.source ||
        row.sha256 !== file.output.sha256 ||
        row.size !== file.output.size ||
        row.faces_json !== JSON.stringify(file.inspection.faces) ||
        !row.record_json ||
        linked.get(id, id, id) ||
        typeof row.created_at !== "string" ||
        !(Date.parse(row.created_at) <= Date.now()) ||
        typeof row.expires_at !== "string" ||
        !(Date.parse(row.expires_at) > Date.now())
      )
        throw unavailable();
      expiresAt = Math.min(expiresAt, Date.parse(row.expires_at));
    }
  }
  return {
    expiresAt,
    verifyFiles: preparationFiles(db, all),
    registrationDigest,
  };
}

// No registration IDs or authority are issued here. Only the successful
// store transaction can supply the one-shot continuation.
export function preparationLoadGuard(
  db: RendererDatabase,
  root: string,
  plan: FontPreparationPlan,
  digest: string,
  receiver: PreparationLoadCheck,
  caller: AbortSignal,
  claimExpiry: number,
  inventory: ReturnType<typeof preparationInventory>,
  check: () => void,
) {
  const lifetime = new AbortController();
  const close = () => lifetime.abort();
  const confirm = () => {
    caller.throwIfAborted();
    const expiry = approvedExpiry(receiver.current(), plan, digest);
    check();
    return expiry;
  };
  const approvalExpiry = db.transaction(confirm);
  const expiresAt = Math.min(approvalExpiry, claimExpiry, inventory.expiresAt);
  const signal = AbortSignal.any([
    caller,
    lifetime.signal,
    AbortSignal.timeout(Math.max(0, expiresAt - Date.now())),
  ]);
  function validateLocked() {
    if (!db.raw.isTransaction) throw unavailable();
    signal.throwIfAborted();
    if (confirm() !== approvalExpiry || Date.now() >= expiresAt)
      throw unavailable();
    signal.throwIfAborted();
  }
  const validate = () => db.transaction(validateLocked);
  async function recheck() {
    try {
      validate();
      await inventory.verifyFiles(root, signal);
      validate();
    } catch (error) {
      close();
      throw error;
    }
  }
  return { expiresAt, signal, validate, validateLocked, recheck, close };
}
