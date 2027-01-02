import { FontUpdates, type RendererDatabase } from "@latex-renderer/database";
import { fontInspectionSchema } from "../../packages/contracts/src/font-supply.js";
import { RendererFontStore } from "../../packages/renderer-core/src/font-store.js";
import { registration } from "../helpers/font-evidence.js";
import { defined } from "../helpers/assert-defined.js";
import { describeBlob, file, inputs, original } from "./font-source.js";

// Generations can share an original. Each still owns its source evidence.
export function fontGeneration(
  db: RendererDatabase,
  root: string,
  owner = "alice",
) {
  const updates = new FontUpdates(db.raw);
  const target = updates.create(owner, file.source.source, "collection");
  updates.configure(target, 0, {
    enabled: true,
    normal: false,
    security: false,
    pin: null,
  });
  const store = new RendererFontStore(db, root, 2 ** 24, 0);
  const revision = () => updates.target(target).revision;
  function prepare(version = 1, bytes = original) {
    const artifact = describeBlob(bytes);
    const pin = {
      ...file.source,
      itemId: "collection",
      version: `${version}-1`,
      artifact,
    };
    const id = `updop_source_${version}`;
    const request = { type: "apply", priority: "normal", pin } as const;
    const proof = Buffer.from(`Source evidence ${version}`);
    const evidence = describeBlob(proof);
    const blobs = new Map(inputs)
      .set(artifact.sha256, bytes)
      .set(evidence.sha256, proof);
    const inspection = fontInspectionSchema.parse({
      original: artifact,
      output: artifact,
      filename: file.filename,
      unpack: null,
      faces: JSON.parse(registration().faces) as unknown,
    });
    const stage = (destination = store) =>
      destination.stageUpdate(
        owner,
        id,
        [
          {
            source: pin,
            version: String(version),
            inspection,
            license: { ...file.license, evidence },
          },
        ],
        (hash) => Buffer.from(defined(blobs.get(hash))),
        new AbortController().signal,
        () => true,
      );
    return { id, request, stage, evidence, proof };
  }
  function start(...args: Parameters<typeof prepare>) {
    const op = prepare(...args);
    updates.start(target, revision(), { id: op.id, ...op.request });
    return op;
  }
  return { updates, target, revision, prepare, start };
}
