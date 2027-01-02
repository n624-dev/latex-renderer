import { vi } from "vitest";
import type { FontUpdates, RendererDatabase } from "@latex-renderer/database";
import type {
  FontRegistrationEvidence,
  FontRights,
} from "../../packages/contracts/src/font-supply.js";
import { sha256Hex } from "@latex-renderer/shared";

export function blob(text: string) {
  return { sha256: sha256Hex(text), size: Buffer.byteLength(text) };
}

export function evidenceFor(
  row: Parameters<RendererDatabase["fonts"]["reserve"]>[0],
  rights: Partial<FontRights> = {},
): FontRegistrationEvidence & {
  license: NonNullable<FontRegistrationEvidence["license"]>;
} {
  const output = { sha256: row.sha256, size: row.size };
  return {
    fontId: row.id,
    ownerUserId: row.userId,
    version: row.version,
    origin: "manual",
    source: null,
    original: output,
    output,
    unpack: null,
    license: {
      licenseName: row.licenseName,
      licenseText: blob(row.licenseText),
      basis: "declaration",
      evidence: blob("Declaration for " + row.id),
      copyright: "Example",
      reservedNames: ["Sample"],
      documents: [{ role: "notice", name: "NOTICE", blob: blob("Notice") }],
      rights: {
        server: "allow",
        thirdPartyRender: "allow",
        privateUse: "allow",
        sharedUse: "allow",
        distributeOriginal: "allow",
        redistributeInPack: "unknown",
        unpack: "unknown",
        convert: "deny",
        modify: "unknown",
        embedPdf: "allow",
        subsetPdf: "deny",
        deliverSvg: "unknown",
        backup: "allow",
        restore: "allow",
        ...rights,
      },
    },
  };
}

// Supply an independent declaration at the repository boundary. The public
// upload and unsigned import formats cannot provide per-use evidence.
export function attachNextFontEvidence(db: RendererDatabase, ownerId: string) {
  const reserve = db.fonts.reserve.bind(db.fonts);
  const spy = vi.spyOn(db.fonts, "reserve");
  spy.mockImplementation((row) => {
    if (row.userId !== ownerId) return reserve(row);
    spy.mockRestore();
    reserve(row, evidenceFor(row));
  });
}

export function registration(digit = "1", userId = "alice") {
  return {
    id: "font_" + digit.repeat(32),
    userId,
    version: "1",
    filename: "Test.ttf",
    licenseName: "OFL",
    licenseText: "Licence\n",
    ...blob("output"),
    charge: 500,
    faces: JSON.stringify([
      {
        index: 0,
        family: "Test",
        style: "Regular",
        postScriptName: "Test-Regular",
        version: "1",
        weight: 400,
        width: 5,
        slant: "upright",
        variable: false,
        colorTables: [],
        math: false,
        verticalMetrics: false,
        fsType: 0,
        outlines: "truetype",
      },
    ]),
  };
}

export function unpackedRegistration(userId = "alice", digit = "1") {
  const row = {
    ...registration(digit, userId),
    origin: "google-fonts" as const,
  };
  const record = evidenceFor(row, { unpack: "allow" });
  record.origin = row.origin;
  record.source = {
    source: row.origin,
    itemId: "sample",
    version: "c".repeat(40),
    artifact: blob("remote archive"),
  };
  record.original = blob("woff bytes");
  record.unpack = {
    format: "woff2",
    tool: { name: "unpacker", version: "3" },
    options: blob("{}"),
  };
  record.license.basis = "review";
  record.license.documents.push(
    { role: "terms", name: "Terms", blob: blob("Terms") },
    { role: "copyright", name: "Copyright", blob: blob("Notice") },
  );
  const contents = [
    "output",
    "woff bytes",
    "{}",
    row.licenseText,
    "Declaration for " + row.id,
    "Notice",
    "Terms",
  ];
  return { row, record, contents };
}

export type WorkerAdapter = Parameters<FontUpdates["switchSelection"]>[2];
export function fontUpdateWorker(): WorkerAdapter {
  const lease = {
    leaseId: "worker-slot-1",
    runtimeDigest: "sha256:" + "a".repeat(64),
    engine: "lualatex" as const,
    expiresAt: Date.now() + 60_000,
    cacheSha256: blob("cache").sha256,
  };
  return {
    current: () => lease,
    loadAndVerify: ({
      nonce,
      operationId,
      revision,
      fonts,
      runtimeDigest,
      engine,
      leaseId,
      cacheSha256,
    }) =>
      Promise.resolve({
        nonce,
        operationId,
        revision,
        leaseId,
        cacheSha256,
        loaded: fonts.map((face) => ({
          ...face,
          stage: "usable" as const,
          state: "ready" as const,
          runtimeDigest,
          engine,
        })),
      }),
  };
}
