export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  // Web Crypto accepts ArrayBuffer views and snapshots their bytes itself.
  const input =
    bytes.buffer instanceof ArrayBuffer
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : new Uint8Array(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
}

export { formatBytes } from "../format.js";
