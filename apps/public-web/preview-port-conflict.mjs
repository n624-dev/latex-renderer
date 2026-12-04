import { stripVTControlCharacters } from "node:util";

/** @param {string} output */
export function isAddressInUse(output) {
  return /\b(?:Address already in use|EADDRINUSE)\b/.test(
    stripVTControlCharacters(output),
  );
}
