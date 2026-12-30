import { isDeepStrictEqual } from "node:util";
import {
  allowsFontAcquisition,
  fontSupplyReviewSchema,
  type FontDispatch,
  type FontSupplyReview,
} from "@latex-renderer/contracts/font-supply";
import { sha256Hex } from "@latex-renderer/shared";
import { planFontArchive } from "./font-archive-inspection.js";
import { unavailable } from "./font-inspection-result.js";
import { maxSupplyMetadata } from "./font-supply-inspection.js";

// Read from the trusted operation owner on each side. The slot supplies
// neither the review nor the decision to continue using it.
export type CurrentFontSupply = () => FontSupplyReview | undefined;
export const supplyPrefixBytes = 65 + 32 + 32;

export function bindFontSupply(current: CurrentFontSupply) {
  const review = fontSupplyReviewSchema.parse(current());
  const { entry, member, output } = review.supply;
  const { artifact, source } = entry.source;
  const archive = member === null ? undefined : planFontArchive(review.supply);
  const web = /\.woff2?$/i.test(entry.filename);
  if (archive) {
    if (
      !allowsFontAcquisition(review.supply) ||
      (source === "debian-main" && !member?.startsWith("usr/share/fonts/")) ||
      artifact.sha256 === output.sha256 ||
      (web && entry.faces.length !== 1)
    )
      throw unavailable();
  } else if (
    entry.source.source === "debian-main" ||
    !web ||
    entry.faces.length !== 1 ||
    new Set(entry.engines).size !== entry.engines.length ||
    entry.license?.basis !== "review" ||
    entry.license.rights.unpack !== "allow" ||
    !isDeepStrictEqual(entry.source.artifact, entry.original) ||
    output.sha256 === entry.original.sha256
  )
    throw unavailable();
  const kind = archive ? "font-archive-v1" : "font-supply-v1";
  const filename = archive
    ? source === "debian-main"
      ? "artifact.deb"
      : "artifact.zip"
    : entry.filename;
  const header = Buffer.from(
    kind + " " + sha256Hex(JSON.stringify(review)) + "\n",
  );
  const responseLimit = archive?.limit ?? maxSupplyMetadata + output.size;
  const check = () => {
    if (!isDeepStrictEqual(review, current())) throw unavailable();
    const now = Date.now();
    if (now < review.observedAt || now >= review.expiresAt) throw unavailable();
  };
  check();
  return {
    review,
    check,
    header,
    kind,
    archive,
    file: { ...artifact, filename },
    checkRequest(request: FontDispatch) {
      const [file] = request.files;
      if (
        !("kind" in request) ||
        request.kind !== kind ||
        request.files.length !== 1 ||
        request.expires > review.expiresAt ||
        file?.filename !== filename ||
        file.sha256 !== artifact.sha256 ||
        file.size !== artifact.size
      )
        throw unavailable();
    },
    replyLimit: supplyPrefixBytes + responseLimit,
    replyPrefix: (digest: string, response: Buffer, options: Buffer | null) => {
      if (
        response.length > responseLimit ||
        (web ? !options?.length : options !== null)
      )
        throw unavailable();
      // An unchanged SFNT or collection has no unpack recipe.
      return supplyReplyPrefix(digest, response, options ?? Buffer.alloc(0));
    },
  };
}

// Worker ownership authenticates the result. Check both the exact reader
// bytes and the Worker recipe, including fields without a catalogue pin.
export function supplyReplyPrefix(
  digest: string,
  response: Buffer,
  options: Buffer | null,
) {
  if (!options) throw unavailable();
  return Buffer.concat([
    Buffer.from(digest + "\n"),
    Buffer.from(sha256Hex(response), "hex"),
    Buffer.from(sha256Hex(options), "hex"),
  ]);
}
