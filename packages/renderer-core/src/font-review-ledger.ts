import { isDeepStrictEqual } from "node:util";
import { fontUploadTimeoutMs } from "@latex-renderer/contracts/font-upload";
import {
  allowsFontAcquisition,
  fontReviewLedgerSchema,
} from "@latex-renderer/contracts/font-supply";
import { catalogueKey, validFontSnapshot } from "@latex-renderer/database";
import {
  inspectionFrame,
  maxInspectionResponseBytes,
} from "@latex-renderer/database/font-handoff";
import { sha256Hex } from "@latex-renderer/shared";
import { githubReleaseRecord } from "./font-github-releases.js";
import { fontContentBudget } from "./font-pack-inventory.js";
import { matchesSupplyInspection } from "./font-preparation-staging.js";
import { readReviewBundle } from "./font-review-bundle.js";
import type { ExpectedInspection } from "./font-review-store.js";

type Ledger = ReturnType<typeof fontReviewLedgerSchema.parse>;
type Entry = Ledger["entries"][number];

function checkedRecord(item: Entry, raw: Entry, ledger: Ledger) {
  const { pin, review, evidence, inspection, frameSha256 } = item;
  const record = githubReleaseRecord(
    Buffer.from(review),
    item,
    ledger.issuedAt,
    ledger.expiresAt,
  );
  const license = record?.entry.license;
  if (
    !record ||
    !license ||
    !isDeepStrictEqual(record.entry.source, pin) ||
    !allowsFontAcquisition(record) ||
    !matchesSupplyInspection(record, record.member !== null, inspection)
  )
    return;

  // B3 preserves face field order. Use the approved wire order before
  // schema normalization, never a frame supplied by the running inspector.
  const frame = inspectionFrame(
    inspection.filename.slice(-3).toLowerCase(),
    inspection.output,
    raw.inspection.faces,
  );
  if (
    Buffer.byteLength(frame) > maxInspectionResponseBytes ||
    sha256Hex(frame) !== frameSha256
  )
    return;
  const documents = [
    license.licenseText,
    license.evidence,
    ...license.documents.map((d) => d.blob),
  ];
  if (
    documents.length !== evidence.length ||
    new Set(evidence).size !== evidence.length
  )
    return;
  const budget = fontContentBudget();
  budget.record(record.entry.original);
  budget.record(record.output);
  if (inspection.unpack) budget.record(inspection.unpack.options);
  for (const [index, blob] of documents.entries()) {
    const text = evidence[index];
    if (
      !text?.trim() ||
      Buffer.byteLength(text) !== blob.size ||
      sha256Hex(text) !== blob.sha256
    )
      return;
    budget.record(blob);
  }
  if (budget.total() > record.chargedBytes) return;
  return record;
}

// One instance per operation on each service. Neither its source nor
// approval data is a caller parameter. A failed refresh ends this instance.
export function bundledFontReviews(deadline: number) {
  try {
    const { version, commit, bytes } = readReviewBundle();
    const text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes);
    const input: unknown = JSON.parse(text);
    if (JSON.stringify(input) + "\n" !== text) return;
    const ledger = fontReviewLedgerSchema.parse(input);
    let last = Date.now();
    if (
      ledger.applicationVersion !== version ||
      !Number.isSafeInteger(last) ||
      !Number.isSafeInteger(deadline) ||
      ledger.issuedAt > last ||
      last >= deadline ||
      deadline - last > fontUploadTimeoutMs ||
      deadline > ledger.expiresAt
    )
      return;

    const records = [];
    const index = new Map<string, Entry>();
    const approvals: Pick<
      Entry,
      "pin" | "sha256" | "repository" | "repositoryId"
    >[] = [];
    for (const [i, item] of ledger.entries.entries()) {
      const raw = (input as Ledger).entries[i];
      if (!raw) return;
      const record = checkedRecord(item, raw, ledger);
      if (!record) return;
      records.push(record);
      const { pin, sha256, repository, repositoryId } = item;
      index.set(catalogueKey(pin), item);
      approvals.push({ pin, sha256, repository, repositoryId });
    }
    if (!validFontSnapshot(records)) return;
    const sha256 = sha256Hex(
      JSON.stringify([version, commit, sha256Hex(bytes)]),
    );
    let stopped = false;
    function clock() {
      const now = Date.now();
      if (
        stopped ||
        !Number.isSafeInteger(now) ||
        now < last ||
        now >= deadline
      ) {
        stopped = true;
        return NaN;
      }
      last = now;
      return now;
    }
    function live() {
      if (stopped) return false;
      try {
        const current = readReviewBundle();
        if (
          current.version === version &&
          current.commit === commit &&
          current.bytes.equals(bytes) &&
          Number.isSafeInteger(clock())
        )
          return true;
      } catch {
        // A missing release or unreadable member invalidates this operation.
      }
      stopped = true;
      return false;
    }
    if (!live()) return;
    const expected: ExpectedInspection = (pin, digest) => {
      const item = index.get(catalogueKey(pin));
      if (
        !item ||
        item.sha256 !== digest ||
        !isDeepStrictEqual(item.pin, pin) ||
        !live()
      )
        return;
      return {
        inspection: structuredClone(item.inspection),
        frameSha256: item.frameSha256,
      };
    };
    const register = Object.freeze({
      ledger: Object.freeze({ sha256, deadline, expected }),
      now: clock,
      current: () =>
        live()
          ? { complete: true, approvals: structuredClone(approvals) }
          : undefined,
    });
    return { register, expected };
  } catch {
    return;
  }
}
