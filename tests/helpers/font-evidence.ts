import { vi } from "vitest";
import type { RendererDatabase } from "@latex-renderer/database";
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
): FontRegistrationEvidence {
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
export function allowNextFontShare(db: RendererDatabase, ownerId: string) {
  const reserve = db.fonts.reserve.bind(db.fonts);
  const spy = vi.spyOn(db.fonts, "reserve");
  spy.mockImplementation((row) => {
    if (row.userId !== ownerId) return reserve(row);
    spy.mockRestore();
    reserve(row, evidenceFor(row));
  });
}
