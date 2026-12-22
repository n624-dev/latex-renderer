import { createHash } from "node:crypto";

export function assetHash(content: string): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 24);
}

// Keep paths stable across deployments and rollbacks.
export function publicAssetUrl(path: string, content: string): string {
  return path + "?v=" + assetHash(content);
}
