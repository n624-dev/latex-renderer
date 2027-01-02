import { isFontFilename } from "@latex-renderer/contracts";
import type { FontFace } from "@latex-renderer/database";
import { AppError } from "@latex-renderer/shared";
import {
  InvalidFont,
  inspectStructure,
  maxFontBytes,
} from "./font-structure.js";

export { maxFontBytes };
function check(valid: unknown, reason: string): asserts valid {
  if (!valid) throw new AppError("INVALID_FONT", reason, 400);
}

export function inspectFont(filename: string, data: Buffer): FontFace[] {
  if (process.getuid?.() === 0 || process.geteuid?.() === 0)
    throw new AppError(
      "FONT_PRIVILEGED",
      "Font inspection requires an unprivileged account",
      503,
    );
  check(data.length <= maxFontBytes, "Font exceeds 32 MiB");
  check(isFontFilename(filename), "Use a simple TTF, OTF or TTC filename");
  try {
    return inspectStructure(filename.slice(-3).toLowerCase(), data);
  } catch (error) {
    if (error instanceof InvalidFont)
      throw new AppError("INVALID_FONT", error.message, 400);
    throw error;
  }
}
