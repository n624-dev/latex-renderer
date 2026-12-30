import type { DatabaseSync } from "node:sqlite";
import { sha256Hex } from "@latex-renderer/shared";
import type { ReviewedFontRecord } from "../../packages/contracts/src/font-supply.js";
import { blob, evidenceFor, registration } from "./font-evidence.js";

export const now = 100;
const windowMs = { observedAt: 90, expiresAt: 110 };
export const repository = { repository: "foundry/demo", repositoryId: 12 };
export const redirectPath = "github-production-release-asset/12/ab-cd";
export const encode = (input: unknown) => Buffer.from(JSON.stringify(input));
export function approvalFor(input: { record: ReviewedFontRecord }): {
  pin: ReviewedFontRecord["entry"]["source"];
  sha256: string;
} & Partial<typeof repository> {
  const pin = structuredClone(input.record.entry.source);
  const binding = { pin, sha256: sha256Hex(encode(input)) };
  return pin.source === "github-releases"
    ? { ...binding, ...repository }
    : binding;
}
export function record(web: boolean): ReviewedFontRecord {
  const original = blob(web ? "woff2" : "member");
  return {
    path: web
      ? "@fontsource/demo@1.2.3/files/demo-latin-400-normal.woff2"
      : "foundry/demo/releases/download/v1/demo.zip",
    member: web ? null : "fonts/Exact.ttf",
    releaseAssetPath: web ? null : redirectPath,
    chargedBytes: 4096,
    output: web ? blob("output") : original,
    entry: {
      filename: web ? "Demo.woff2" : "Demo.ttf",
      version: "1",
      original,
      source: {
        source: web ? "fontsource" : "github-releases",
        version: web ? "1.2.3" : "v1",
        itemId: "demo",
        artifact: web ? original : blob("zip"),
      },
      faces: [
        {
          index: 0,
          family: "Demo",
          style: "Regular",
          weight: 400,
          postScriptName: "Demo-Regular",
        },
      ],
      engines: ["lualatex"],
      license: {
        ...evidenceFor(registration(), { unpack: "allow" }).license,
        basis: "review",
      },
    },
  };
}
export function release() {
  const row = record(false);
  const artifact = row.entry.source.artifact;
  return {
    ...windowMs,
    record: row,
    metadata: {
      ...repository,
      responseSha256: sha256Hex("release"),
      releaseId: 34,
      tag: "v1",
      commit: "a".repeat(40),
      immutable: true,
      draft: false,
      prerelease: false,
      assets: [
        {
          id: 56,
          name: "demo.zip",
          state: "uploaded",
          digest: "sha256:" + artifact.sha256,
          size: artifact.size,
          redirectPath,
        },
      ],
    },
  };
}

// Each review is valid alone. Only the union with release() can conflict.
export function otherRelease(kind: "destination" | "member" | "distinct") {
  const input = release();
  input.record.entry.source.itemId = "other";
  if (kind !== "member") input.record.member = "fonts/Other.ttf";
  if (kind === "destination") {
    const artifact = blob("different archive");
    input.record.entry.source.artifact = artifact;
    input.metadata.assets = input.metadata.assets.map((asset) => ({
      ...asset,
      digest: "sha256:" + artifact.sha256,
      size: artifact.size,
    }));
  }
  return input;
}

// Simulate a row from an independent snapshot, bypassing live admission.
export function insertArchivedReview(
  db: DatabaseSync,
  input: ReturnType<typeof release>,
  revoked = false,
) {
  const { pin, sha256 } = approvalFor(input);
  db.prepare(
    `INSERT INTO font_catalogue_reviews
    (source,item_id,version,artifact_sha256,artifact_size,review_sha256,review,revoked)
    VALUES (?,?,?,?,?,?,?,?)`,
  ).run(
    pin.source,
    pin.itemId,
    pin.version,
    pin.artifact.sha256,
    pin.artifact.size,
    sha256,
    encode(input),
    Number(revoked),
  );
}

export function fontsource(variable = false) {
  const row = record(true);
  const selection = {
    subset: "latin",
    language: "en",
    weight: 400,
    weightRange: variable ? [100, 900] : null,
    style: "normal",
    variable,
  };
  const pkg = variable ? "@fontsource-variable/demo" : "@fontsource/demo";
  const path = variable
    ? "files/demo-latin-wght-normal.woff2"
    : "files/demo-latin-400-normal.woff2";
  row.path = pkg + "@1.2.3/" + path;
  return {
    ...windowMs,
    record: row,
    metadata: {
      selection,
      api: {
        responseSha256: sha256Hex("api"),
        responseSize: 3,
        origin: "https://api.fontsource.org",
        id: "demo",
        family: "Demo",
        version: "1.2.3",
        variants: [{ ...selection, path }],
      },
      distribution: {
        packageSha256: sha256Hex("distribution"),
        package: pkg,
        version: "1.2.3",
        files: [{ ...selection, path, ...row.entry.original }],
      },
    },
  };
}
