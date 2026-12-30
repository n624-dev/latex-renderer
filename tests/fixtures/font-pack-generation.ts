import type { OfflinePackEvidence } from "../../packages/renderer-core/src/font-pack-evidence.js";
import { FontUpdates, type RendererDatabase } from "@latex-renderer/database";
import {
  fontInspectionSchema,
  type FontInspection,
} from "../../packages/contracts/src/font-supply.js";
import { RendererFontStore } from "../../packages/renderer-core/src/font-store.js";
import { assembleOfficialFontPack } from "../../packages/renderer-core/src/official-font-pack.js";
import { defined } from "../helpers/assert-defined.js";
import { registration } from "../helpers/font-evidence.js";
import {
  contents,
  created,
  describeBlob,
  file as reviewedFile,
  good,
  release,
  reviewed,
  runtime,
  verifyFixture,
} from "./official-font-pack.js";

type AdditionalMember = {
  entry: typeof reviewedFile;
  inspection: FontInspection;
  bytes: Buffer;
};

// Select a second registration. Only the first owns the stored pack index.
export function additionalPackMember() {
  const { filename, sha256, size, faces } = registration();
  const original = { sha256, size };
  const inspection = fontInspectionSchema.parse({
    filename,
    original,
    output: original,
    unpack: null,
    faces: JSON.parse(faces) as unknown,
  });
  const { index, family, style, postScriptName, weight } = defined(
    inspection.faces[0],
  );
  const entry = {
    ...reviewedFile,
    filename,
    original,
    source: { ...reviewedFile.source, itemId: "second", artifact: original },
    license: {
      ...reviewedFile.license,
      rights: {
        ...reviewedFile.license.rights,
        thirdPartyRender: "allow" as const,
        sharedUse: "allow" as const,
        distributeOriginal: "allow" as const,
      },
    },
    faces: [{ index, family, style, postScriptName, weight }],
  };
  return { entry, inspection, bytes: Buffer.from("output") };
}

type PackOperation = {
  stage: (
    isCurrent?: () => boolean,
    destination?: RendererFontStore,
  ) => ReturnType<RendererFontStore["stageUpdate"]>;
  read: (hash: string) => Buffer;
  source: OfflinePackEvidence;
  inspections: FontInspection[];
  id: string;
  current: ReturnType<typeof release>;
  blobs: typeof contents;
  evidence: ReturnType<typeof describeBlob>;
};

// A dependency and root share an inspection but have different signed reviews.
export function packGeneration(
  db: RendererDatabase,
  root: string,
  owner = "alice",
  standalone = false,
) {
  const updates = new FontUpdates(db.raw);
  const item = standalone ? good.pin.subject.id : "collection";
  const target = updates.create(owner, "official-pack", item);
  updates.configure(target, 0, {
    enabled: true,
    normal: false,
    security: false,
    pin: null,
  });
  const store = new RendererFontStore(db, root, 2 ** 24, 0);
  const revision = () => updates.target(target).revision;
  const [face] = fontInspectionSchema.shape.faces.parse(
    JSON.parse(registration().faces),
  );
  function prepare(
    version = 1,
    additional: readonly AdditionalMember[] = [],
    rootBytes?: Buffer,
  ) {
    const file = rootBytes
      ? {
          ...reviewedFile,
          original: describeBlob(rootBytes),
          version: String(version),
          source: {
            ...reviewedFile.source,
            version: `${version}-1`,
            artifact: describeBlob(rootBytes),
          },
        }
      : reviewedFile;
    const inspection = fontInspectionSchema.parse({
      original: file.original,
      output: file.original,
      filename: file.filename,
      unpack: null,
      faces: [{ ...face, ...file.faces[0] }],
    });
    const id = standalone
      ? `updop_dependency_${version}`
      : `updop_pack_${version}`;
    const pack = { id: item, version: `${version}.0.0` };
    const review = Buffer.from(`Other review ${version}`);
    const evidence = describeBlob(review);
    const blobs = new Map(contents).set(evidence.sha256, review);
    if (rootBytes) blobs.set(file.original.sha256, rootBytes);
    for (const { entry, bytes } of additional)
      blobs.set(entry.original.sha256, bytes);
    const entries = additional.map(({ entry }) => entry);
    const built = assembleOfficialFontPack(
      {
        ...reviewed,
        pack,
        dependencies: standalone ? [] : [good.pin.subject],
        files: standalone
          ? [file, ...entries]
          : [{ ...file, license: { ...file.license, evidence } }, ...entries],
      },
      created,
      blobs,
    );
    blobs.set(describeBlob(built.inventory).sha256, built.inventory);
    const current: ReturnType<typeof release> = release(
      built.manifest,
      {},
      pack,
    );
    const releases = standalone ? [current] : [current, good];
    const source: OfflinePackEvidence = {
      pins: releases.map((r) => r.pin),
      packs: new Map(releases.map((r) => [r.pin.subject.id, r.detached])),
      verify: verifyFixture,
      runtimeDigest: runtime,
    };
    const request = {
      type: "apply",
      priority: "normal",
      pin: built.subject,
      files: [file, ...entries],
    } as const;
    const read = (hash: string) => Buffer.from(defined(blobs.get(hash)));
    const stage = (
      operationId: string,
      isCurrent: () => boolean = () => true,
      destination = store,
    ) =>
      destination.stageUpdate(
        owner,
        operationId,
        [
          { ...file, inspection },
          ...additional.map(({ entry, inspection }) => ({
            ...entry,
            inspection,
          })),
        ],
        read,
        new AbortController().signal,
        isCurrent,
        source,
      );
    const inspections = [
      inspection,
      ...additional.map((item) => item.inspection),
    ];
    function bind(id: string): PackOperation {
      return {
        stage: stage.bind(null, id),
        read,
        source,
        id,
        current,
        blobs,
        evidence,
        inspections,
      };
    }
    return { id, request, read, source, bind };
  }
  function start(...args: Parameters<typeof prepare>) {
    const { id, request, bind } = prepare(...args);
    updates.start(target, revision(), { id, ...request });
    return bind(id);
  }
  return { target, updates, revision, store, start, prepare };
}
