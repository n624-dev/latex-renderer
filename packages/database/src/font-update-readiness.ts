import type { DatabaseSync } from "node:sqlite";
import { fontEngines, jobResponseSchema } from "@latex-renderer/contracts";
import {
  fontAvailabilitySchema,
  fontBlobSchema,
  type FontAvailability,
} from "@latex-renderer/contracts/font-supply";
import { newId } from "@latex-renderer/shared";
import { registrationBlobs } from "./font-evidence.js";
import type { FontFace } from "./repositories/fonts.js";
import { verifyStorageFile } from "./storage-file.js";

type Usable = Extract<FontAvailability, { stage: "usable" }>;
interface Lease {
  leaseId: string;
  expiresAt: number;
  runtimeDigest: string;
  engine: Usable["engine"];
  cacheSha256: string;
}

interface Challenge extends Lease {
  nonce: string;
  operationId: string;
  revision: number;
  fonts: Pick<Usable, "id" | "output" | "scope" | "faceIndex">[];
}

// Only an authenticated Worker adapter may implement this boundary. B14
// metadata has neither registration IDs nor a fresh load challenge.
export interface FontUpdateWorker {
  // Recheck authorization, current Runtime, prepared cache and Worker lease.
  current(): Lease | undefined;
  loadAndVerify(
    request: Challenge,
    signal: AbortSignal,
  ): Promise<{
    nonce: string;
    operationId: string;
    revision: number;
    leaseId: string;
    cacheSha256: string;
    loaded: Usable[];
  }>;
}

function requireFresh(value: unknown): asserts value {
  if (!value) throw new Error("Invalid or stale font Worker evidence");
}

// A repair loads private candidate bytes before replacing any storage file.
// Switching an update also requires the published-file checks below.
export async function verifyFontLoad(
  db: DatabaseSync,
  operationId: string,
  revision: number,
  ids: string[],
  worker: FontUpdateWorker,
  caller?: AbortSignal,
) {
  const lease = structuredClone(worker.current());
  requireFresh(
    lease &&
      typeof lease.leaseId === "string" &&
      lease.leaseId.trim() &&
      Number.isSafeInteger(lease.expiresAt),
  );
  const { leaseId, expiresAt, runtimeDigest, engine, cacheSha256 } = lease;
  fontBlobSchema.shape.sha256.parse(cacheSha256);
  jobResponseSchema.shape.runtimeDigest.unwrap().unwrap().parse(runtimeDigest);
  const timeout = 300_000;
  const started = Date.now();
  const deadline = performance.now() + timeout;
  const expiry = AbortSignal.timeout(
    Math.min(timeout, Math.max(0, expiresAt - started)),
  );
  const signal = caller ? AbortSignal.any([caller, expiry]) : expiry;
  const check = () => {
    const current = worker.current();
    const now = Date.now();
    requireFresh(
      current &&
        current.leaseId === leaseId &&
        current.expiresAt === expiresAt &&
        current.runtimeDigest === runtimeDigest &&
        current.engine === engine &&
        current.cacheSha256 === cacheSha256 &&
        now >= started &&
        now < expiresAt &&
        now - started < timeout &&
        performance.now() < deadline &&
        !signal.aborted,
    );
  };
  check();
  const expected = ids.flatMap((id) => {
    const row = db
      .prepare(
        "SELECT sha256,size,scope,faces_json FROM font_versions WHERE id=? AND state='ready'",
      )
      .get(id);
    requireFresh(row);
    const faces = JSON.parse(String(row.faces_json)) as FontFace[];
    requireFresh(fontEngines(faces)?.includes(engine));
    const scope = row.scope;
    requireFresh(scope === "private" || scope === "shared");
    const output = fontBlobSchema.parse({ sha256: row.sha256, size: row.size });
    return faces.map(
      ({ index }) => ({ id, scope, output, faceIndex: index }) as const,
    );
  });
  requireFresh(expected.length);
  const nonce = newId("load");
  const result = await worker.loadAndVerify(
    {
      ...lease,
      nonce,
      operationId,
      revision,
      fonts: structuredClone(expected),
    },
    signal,
  );
  check();
  requireFresh(
    result.nonce === nonce &&
      result.operationId === operationId &&
      result.revision === revision &&
      result.leaseId === leaseId &&
      result.cacheSha256 === cacheSha256 &&
      Array.isArray(result.loaded) &&
      result.loaded.length === expected.length,
  );
  for (const [i, face] of expected.entries()) {
    const loaded = fontAvailabilitySchema.parse(result.loaded[i]);
    requireFresh(
      loaded.stage === "usable" &&
        loaded.id === face.id &&
        loaded.scope === face.scope &&
        loaded.faceIndex === face.faceIndex &&
        loaded.output.sha256 === face.output.sha256 &&
        loaded.output.size === face.output.size &&
        loaded.runtimeDigest === runtimeDigest &&
        loaded.engine === engine,
    );
  }

  const confirm = () => {
    for (const { id, scope, faceIndex } of expected)
      if (faceIndex === 0)
        requireFresh(
          db
            .prepare(
              "SELECT 1 FROM font_versions WHERE id=? AND state='ready' AND scope=?",
            )
            .get(id, scope),
        );
    check();
  };
  return { check, confirm };
}

export async function verifyFontUpdate(
  db: DatabaseSync,
  root: string,
  operationId: string,
  revision: number,
  ids: string[],
  worker: FontUpdateWorker,
) {
  const { check, confirm } = await verifyFontLoad(
    db,
    operationId,
    revision,
    ids,
    worker,
  );
  // Recheck durable inputs after the asynchronous load. Never keep a SQLite
  // cursor or write lock open across storage or Worker I/O.
  const blobs = new Map<string, number>();
  for (const id of ids)
    for (const { sha256, size } of registrationBlobs(db, id)) {
      requireFresh(!blobs.has(sha256) || blobs.get(sha256) === size);
      blobs.set(sha256, size);
    }
  for (const [sha256, size] of blobs) {
    check();
    await verifyStorageFile(root, "fonts/" + sha256, { sha256, size }, "Font");
  }
  return confirm;
}
