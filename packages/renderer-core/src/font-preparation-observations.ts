import { lstatSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  fontCheckRequestSchema,
  type FontCheckRequest,
} from "@latex-renderer/contracts";
import {
  fontAvailabilitySchema,
  type FontAvailability,
} from "@latex-renderer/contracts/font-supply";
import {
  catalogueKey,
  validateFontSelection,
  verifyStorageFile,
  type RendererDatabase,
} from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import {
  fontDocument,
  fontSelection,
  inspectDocumentFonts,
} from "./font-check.js";
import type { FontPreparationSnapshot } from "./font-preparation.js";
import { fontReviewStore } from "./font-review-store.js";
import { localFontDiagnosis } from "./local-font-diagnosis.js";
import type { RendererSourceStore } from "./source-store.js";

type Snapshot = FontPreparationSnapshot;
type Context = Pick<
  Snapshot,
  | "actor"
  | "origin"
  | "phase"
  | "runtimeDigest"
  | "enabledSources"
  | "outputs"
  | "scope"
  | "thirdParty"
  | "policy"
  | "scopes"
  | "administrator"
  | "remainingBytes"
> & {
  input: FontCheckRequest;
  deadline: number;
};

interface Owner {
  database: RendererDatabase;
  environmentRoot: string;
  rendererVersion: string;
  reviews: RendererDatabase;
  register: Parameters<typeof fontReviewStore>[1];
  // All three callbacks belong to the same authenticated local operation.
  current(): Context | undefined;
  authorize: Parameters<ReturnType<typeof fontReviewStore>["forActor"]>[0];
  availability(
    actor: Snapshot["actor"],
    candidate: Snapshot["report"]["candidates"][number],
    engine: Snapshot["report"]["engine"],
    runtimeDigest: string,
  ): FontAvailability | undefined;
}

// Cheap invalidation of already verified files, including replacements at the
// same path. Never read a ZIP or hash font contents under the admission lock.
function stamp(path: string) {
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isFile()) throw new Error("Missing font preparation input");
  return [path, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs];
}

export function preparationInputDigest(
  input: FontCheckRequest,
  {
    source,
    entrypoint,
  }: Pick<ReturnType<typeof fontDocument>, "source" | "entrypoint">,
  {
    actor,
    selected,
    runtimeDigest,
    report,
    outputs,
    scope,
    thirdParty,
  }: Pick<
    Snapshot,
    | "actor"
    | "selected"
    | "runtimeDigest"
    | "report"
    | "outputs"
    | "scope"
    | "thirdParty"
  >,
) {
  return sha256Hex(
    JSON.stringify([
      actor,
      input,
      source.id,
      source.sha256,
      entrypoint,
      selected,
      runtimeDigest,
      report,
      outputs,
      scope,
      thirdParty,
    ]),
  );
}

export function preparationSelection(
  db: RendererDatabase,
  actor: Snapshot["actor"],
  input: FontCheckRequest,
  engine: ReturnType<typeof fontDocument>["engine"],
) {
  const { ids, recorded } = fontSelection(db, actor.userId, input);
  if (!recorded || new Set(ids).size !== ids.length) return;
  validateFontSelection(db, actor.userId, engine, ids);
  let selectedFaceCount = 0;
  const selected = ids.map((id) => {
    const { sha256, size, faces } = db.fonts.inspect(actor.userId, id);
    selectedFaceCount += faces.length;
    return { id, output: { sha256, size } };
  });
  return { selected, selectedFaceCount };
}

export async function buildPreparationObservations(
  owner: Owner,
  sources: RendererSourceStore,
): Promise<{ current: () => Snapshot | undefined } | undefined> {
  const {
    database: db,
    reviews,
    register,
    rendererVersion,
    environmentRoot,
  } = owner;
  try {
    const initial = owner.current();
    if (!initial) return;
    const context = structuredClone(initial);
    const enabledSources = context.enabledSources ?? [];
    if (
      context.origin !== "document" ||
      context.phase !== "preparation" ||
      enabledSources.length !== 1 ||
      enabledSources[0] !== "github-releases" ||
      !Number.isSafeInteger(context.deadline) ||
      !db.raw.location() ||
      reviews === db ||
      reviews.raw.location() !== db.raw.location() ||
      db.raw.isTransaction
    )
      return;
    const { actor, runtimeDigest, deadline } = context;
    const input = fontCheckRequestSchema.parse(context.input);
    const view = fontReviewStore(reviews, register).forActor(
      (pin) => owner.authorize(pin),
      ["github-releases"],
    );
    function binding() {
      const { source, engine, entrypoint, paths } = fontDocument(
        db,
        sources,
        actor,
        input,
      );
      const selection = preparationSelection(db, actor, input, engine);
      if (!selection) return;
      const { selected, selectedFaceCount } = selection;
      return {
        source,
        engine,
        entrypoint,
        paths,
        selected,
        selectedFaceCount,
        files: [
          stamp(sources.sourcePath(source)),
          stamp(join(environmentRoot, "engines.json")),
          stamp(join(environmentRoot, "document-requirements.json")),
          ...selected.map(({ output }) =>
            stamp(join(sources.storageRoot, "fonts", output.sha256)),
          ),
        ],
      };
    }
    const before = db.readSnapshot(binding);
    if (!before) return;
    await verifyStorageFile(
      sources.storageRoot,
      before.source.storage_key,
      before.source,
      "Source",
    );
    const check = await inspectDocumentFonts(
      { database: db, environmentRoot, rendererVersion },
      sources,
      actor.userId,
      { ...input, diagnosis: input.diagnosis ?? {} },
      before,
    );
    const { report, local } = check;
    if (
      !check.verifiedEngine ||
      !isDeepStrictEqual(check.selected, before.selected) ||
      runtimeDigest !== local.runtimeDigest ||
      !runtimeDigest ||
      report.truncated ||
      report.selectionIssues.length
    )
      return;
    const { selected, selectedFaceCount } = before;
    const {
      scopes,
      administrator,
      phase,
      origin,
      policy,
      scope,
      thirdParty,
      outputs,
      remainingBytes,
    } = context;
    const inputDigest = preparationInputDigest(input, before, {
      actor,
      selected,
      runtimeDigest,
      report,
      outputs,
      scope,
      thirdParty,
    });
    function refresh(): Snapshot | undefined {
      if (
        owner.database !== db ||
        owner.reviews !== reviews ||
        owner.register !== register ||
        owner.rendererVersion !== rendererVersion ||
        owner.environmentRoot !== environmentRoot ||
        !isDeepStrictEqual(context, owner.current()) ||
        !isDeepStrictEqual(before, binding()) ||
        !check.registrationsCurrent()
      )
        return;
      const readiness = new Map<number, FontAvailability>();
      for (const [index, candidate] of report.candidates.entries()) {
        if (!candidate.selected) continue;
        const ready = fontAvailabilitySchema.parse(
          owner.availability(
            { ...actor },
            structuredClone(candidate),
            report.engine,
            runtimeDigest,
          ),
        );
        if (
          ready.stage !== "usable" ||
          !isDeepStrictEqual(
            ready.output,
            selected.find((f) => f.id === candidate.id)?.output,
          )
        )
          return;
        readiness.set(index, ready);
      }
      // Match all names and resolve full pins within one fresh review snapshot.
      const catalogue = view.releaseCatalogue(
        report.items.map((item) => item.name ?? ""),
        deadline,
      );
      if (
        !catalogue ||
        catalogue.pages.length !== report.items.length ||
        catalogue.pages.some((page) => !page.complete)
      )
        return;
      const requests = new Map(local.requests);
      for (const [i, page] of catalogue.pages.entries())
        requests.set(i, { ...requests.get(i), catalogue: page });
      const evidence = { runtimeDigest, requests, readiness };
      const reviewed: Snapshot["reviewed"] = (pin) => {
        const review = catalogue.reviews.get(catalogueKey(pin));
        if (review && isDeepStrictEqual(review.entry.source, pin))
          return structuredClone(review);
      };
      const diagnosis = localFontDiagnosis(report, evidence);
      for (const { state, guidance } of diagnosis.items) {
        if (state === "available") continue;
        if (guidance?.action !== "acquire" || !reviewed(guidance.entry.source))
          return;
      }
      const now = register.now();
      if (
        !Number.isSafeInteger(now) ||
        now >= deadline ||
        !isDeepStrictEqual(context, owner.current())
      )
        return;
      return {
        ...structuredClone({
          actor,
          scopes,
          administrator,
          phase,
          origin,
          enabledSources,
          ...(policy && { policy }),
          scope,
          thirdParty,
          outputs,
          remainingBytes,
          inputDigest,
          runtimeDigest,
          report,
          local: evidence,
          selected,
          selectedFaceCount,
          deadline,
        }),
        reviewed,
      };
    }
    function current() {
      try {
        return db.readSnapshot(refresh);
      } catch {
        return;
      }
    }
    return current() ? { current } : undefined;
  } catch {
    return;
  }
}
