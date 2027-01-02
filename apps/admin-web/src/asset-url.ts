import { createHash } from "node:crypto";

export function assetHash(content: string): string {
  return assetFingerprint(content).version;
}

// A previous web process can still answer a versioned URL with its own bytes.
export function assetFingerprint(content: string) {
  const digest = createHash("sha256").update(content).digest();
  return {
    version: digest.toString("hex").slice(0, 24),
    integrity: "sha256-" + digest.toString("base64"),
  };
}

// Static hosts match paths without the query string.
export function publicAssetUrl(path: string, content: string): string {
  return path.replace("/assets/", "/assets/" + assetHash(content) + "/");
}
