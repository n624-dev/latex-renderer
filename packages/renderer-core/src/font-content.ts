import { AppError } from "@latex-renderer/shared";
import type {
  FontBlob,
  FontLicenseEvidence,
} from "@latex-renderer/contracts/font-supply";
export function licenseBlobs(license: FontLicenseEvidence | null) {
  return license
    ? [
        license.licenseText,
        license.evidence,
        ...license.documents.map((d) => d.blob),
      ]
    : [];
}
const maxContentBytes = 64 * 1024 ** 2;

export function fontContentBudget(context?: "family") {
  const required = new Map<string, number>();
  let total = 0;
  function record({ sha256, size }: FontBlob) {
    if (required.has(sha256) && required.get(sha256) !== size)
      throw new Error("Inconsistent font blob size");
    if (!required.has(sha256)) {
      required.set(sha256, size);
      total += size;
      if (total > maxContentBytes) {
        if (context === "family")
          throw new AppError(
            "FONT_LIMIT",
            "Font files and their stored originals exceed 64 MiB",
            422,
            { unit: "bytes", limit: maxContentBytes, count: total },
          );
        throw new RangeError("Oversized font contents");
      }
    }
  }
  return { record, required, total: () => total };
}
