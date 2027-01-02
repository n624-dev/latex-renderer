import { writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fontEngines } from "@latex-renderer/contracts";
import {
  texFontFilename,
  type FontBlob,
  type FontInspection,
  type ReviewedFontRecord,
} from "@latex-renderer/contracts/font-supply";
import { fontUploadTimeoutMs } from "@latex-renderer/contracts/font-upload";
import {
  directoryPath,
  matchesFontReview,
  maxFontTransferBytes,
  openFontWorkspace,
  readOwnedFile,
  replyLimit,
  requestLimit,
  unavailable,
} from "@latex-renderer/database/font-handoff";
import { sha256Hex } from "@latex-renderer/shared";
import { withBufferedIntake } from "@latex-renderer/zip-validation";
import type { PreparationInspector } from "./durable-font-preparation.js";
import { validFontSnapshot } from "./font-catalogue.js";
import { dispatchFontFrames } from "./font-dispatch.js";
import { fontContentBudget, licenseBlobs } from "./font-content.js";
import {
  fontPreparationDigest,
  type FontPreparationPlan,
} from "./font-preparation.js";

// Local, independently approved inputs for this operation only. The owner's
// current() remains responsible for live authorization and review expiry.
type Blobs = ReadonlyMap<string, Buffer>;
interface Supply {
  preparationId: string;
  actor: FontPreparationPlan["actor"];
  files: readonly { record: ReviewedFontRecord; inspection: FontInspection }[];
  blobs:
    | Blobs
    | ((
        signal: AbortSignal,
        check: () => void,
        required: ReadonlyMap<string, number>,
        total: number,
      ) => Promise<Blobs>);
}

function directBatch(plan: FontPreparationPlan, supply: Supply) {
  if (
    plan.preparationId !== supply.preparationId ||
    !isDeepStrictEqual(plan.actor, supply.actor) ||
    !plan.files.length ||
    plan.files.length > 16 ||
    supply.files.length !== plan.files.length ||
    !validFontSnapshot(supply.files.map(({ record }) => record))
  )
    throw unavailable();
  const files = plan.files.map((file, index) => {
    const { entry, inspection, output } = file;
    const approved = supply.files[index];
    if (
      !approved ||
      approved.record.member !== null ||
      file.archive ||
      file.memberSha256 !== undefined ||
      !/\.(ttf|otf|otc)$/i.test(entry.filename) ||
      (entry.source.source !== "google-fonts" &&
        entry.source.source !== "github-releases") ||
      !isDeepStrictEqual(approved.record.entry, entry) ||
      approved.record.chargedBytes !== file.chargedBytes ||
      !isDeepStrictEqual(approved.record.output, output) ||
      !inspection ||
      inspection.unpack !== null ||
      inspection.filename !== texFontFilename(entry.filename) ||
      inspection.originalFilename !==
        (/\.otc$/i.test(entry.filename) ? entry.filename : undefined) ||
      !isDeepStrictEqual(inspection.original, entry.original) ||
      !isDeepStrictEqual(inspection.output, output) ||
      !isDeepStrictEqual(approved.inspection, inspection) ||
      !matchesFontReview(entry, inspection.faces, fontEngines(inspection.faces))
    )
      throw unavailable();
    return entry;
  });

  // For direct files the artifact, original and output are identical.
  // Reuse the 64 MiB distinct-content limit including all licence documents.
  const budget = fontContentBudget();
  for (const entry of files) {
    budget.record(entry.original);
    for (const blob of licenseBlobs(entry.license)) budget.record(blob);
  }
  const { required } = budget;
  const total = budget.total();
  if (total > plan.charge) throw unavailable();
  return { files, required, total };
}

// Only copy the supplied bytes while holding a buffered intake slot.
function snapshot({ required }: ReturnType<typeof directBatch>, source: Blobs) {
  if (source.size !== required.size) throw unavailable();
  const blobs = new Map<string, Buffer>();
  for (const [hash, length] of required) {
    const data = source.get(hash);
    if (!Buffer.isBuffer(data) || data.length !== length) throw unavailable();
    const copy = Buffer.from(data);
    if (sha256Hex(copy) !== hash) throw unavailable();
    blobs.set(hash, copy);
  }
  return blobs;
}

// Internal B11 adapter. A single B3 request must cover the entire plan.
export function directPreparationInspector(
  workerUid: number,
  supply: Supply,
): PreparationInspector {
  return async (plan, caller, stillValid, context) => {
    const { results, blobs } = await inspectDirectBatch(
      workerUid,
      caller,
      () => {
        if (!stillValid()) throw unavailable();
      },
      context,
      () => {
        const batch = directBatch(plan, supply);
        return {
          userId: plan.actor.userId,
          header: Buffer.from(
            "font-preparation-v1 " + fontPreparationDigest(plan) + "\n",
          ),
          files: batch.files,
          async snapshot(signal, check) {
            const source =
              typeof supply.blobs === "function"
                ? await supply.blobs(signal, check, batch.required, batch.total)
                : supply.blobs;
            check();
            return snapshot(batch, source);
          },
        };
      },
    );
    const files = results.map(({ inspection, frame }, index) => {
      const entry = plan.files[index]?.entry;
      if (entry && /\.otc$/i.test(entry.filename))
        inspection.originalFilename = entry.filename;
      if (!isDeepStrictEqual(inspection, plan.files[index]?.inspection))
        throw unavailable();
      return { inspection, frame, member: null };
    });
    return { files, blobs };
  };
}

// A selection shares one slot and one deadline.
async function inspectDirectBatch(
  workerUid: number,
  caller: AbortSignal,
  authorize: () => void,
  context: { storageRoot: string; checkSpace(bytes: number): void },
  prepare: () => {
    userId: string;
    header: Buffer;
    files: readonly { filename: string; original: FontBlob }[];
    snapshot: (
      signal: AbortSignal,
      check: () => void,
    ) => Blobs | Promise<Blobs>;
  },
) {
  const { storageRoot } = context;
  const apiUid = process.geteuid?.() ?? 0;
  if (!apiUid || !Number.isSafeInteger(workerUid) || workerUid <= 0)
    throw unavailable();
  const expires = Date.now() + fontUploadTimeoutMs;
  const deadline = performance.now() + fontUploadTimeoutMs;
  const signal = AbortSignal.any([
    caller,
    AbortSignal.timeout(fontUploadTimeoutMs),
  ]);
  const check = () => {
    signal.throwIfAborted();
    authorize();
    if (Date.now() >= expires || performance.now() >= deadline)
      throw unavailable();
  };
  check();
  const { userId, header, files, snapshot } = prepare();
  const size = files.reduce((total, file) => total + file.original.size, 0);
  if (!files.length || files.length > 16 || size > maxFontTransferBytes)
    throw unavailable();
  const footprint = {
    bytes: header.length + size + requestLimit + replyLimit(files.length),
    inodes: 4,
  };
  check();
  const evidence = await withBufferedIntake(
    storageRoot,
    userId,
    footprint,
    async (workspace) => {
      check();
      context.checkSpace(footprint.bytes);
      check();
      const blobs = await snapshot(signal, check);
      check();
      const inputs = files.map(({ filename, original }) => {
        const bytes = blobs.get(original.sha256);
        if (!bytes || bytes.length !== original.size) throw unavailable();
        return { declaration: { filename: texFontFilename(filename) }, bytes };
      });
      check();
      const directory = await openFontWorkspace(
        storageRoot,
        basename(dirname(workspace)),
        apiUid,
      );
      try {
        check();
        const data = Buffer.concat([
          header,
          ...inputs.map(({ bytes }) => bytes),
        ]);
        const transfer = sha256Hex(data);
        await writeFile(directoryPath(directory) + "upload", data, {
          flag: "wx",
          mode: 0o640,
          signal,
        });
        check();
        const results = await dispatchFontFrames(
          directory,
          workerUid,
          inputs,
          transfer,
          expires,
          signal,
          check,
        );
        check();
        const upload = await readOwnedFile(
          directory,
          "upload",
          apiUid,
          data.length,
        );
        if (!data.equals(upload)) throw unavailable();
        return { results, blobs };
      } finally {
        await directory.close();
      }
    },
  );
  check();
  return evidence;
}
