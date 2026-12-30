import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { DEFAULT_RESOURCE_LIMITS, sha256Hex } from "@latex-renderer/shared";
import type { FontInspection } from "@latex-renderer/contracts/font-supply";
import type { WorkerConfig } from "../../apps/renderer-worker/src/config.js";
import type { FontPackLoadClaim } from "../../apps/renderer-worker/src/font-pack-load.js";
import {
  checkLuaGroups,
  packApproval,
  requireCleanJournal,
  scratch,
  storageRoot,
  verifyPackLoad,
} from "../../deploy/ci/test-hosts/font-load-proof.mjs";
import { absent, config, proof, results } from "./restricted-font.js";

type Approval = {
  target: Pick<FontPackLoadClaim, "runtimeDigest" | "engine" | "recipeSha256">;
  inspections: FontInspection[];
  imagesSha256: string;
  challenge: string;
  inputSha256: string;
};

function compiled(path: string, digest: string) {
  assert.equal(sha256Hex(readFileSync(path)), digest);
  return pathToFileURL(resolve(path)).href;
}

export async function restrictedPackLoad() {
  const runtime = JSON.parse(readFileSync(proof + "runtime.json", "utf8")) as {
    image: string;
    imagesSha256: string;
    packLoadSha256: string;
    packCacheSha256: string;
    recoverySha256: string;
  };
  const images = readFileSync(proof + "images.json");
  assert.equal(runtime.imagesSha256, sha256Hex(images));
  assert.equal(runtime.image, config.image);
  assert.deepEqual(
    [
      config.containerUid,
      config.containerGid,
      config.jobTimeoutMs,
      config.apparmorProfile,
    ],
    [10000, 10000, 60000, undefined],
  );
  const approval = JSON.parse(
    readFileSync(scratch + "b14-approval.json", "utf8"),
  ) as Approval;
  const request = packApproval(
    JSON.parse(images.toString()),
    runtime,
  ) as Approval;
  assert(isDeepStrictEqual(approval, request));
  const { withFontLease, fontLeaseId } = (await import(
    compiled(
      "apps/renderer-worker/dist/font-recovery.js",
      runtime.recoverySha256,
    )
  )) as typeof import("../../apps/renderer-worker/src/font-recovery.js");
  const { fontPackLoadUnderLease } = (await import(
    compiled(
      "apps/renderer-worker/dist/font-pack-load.js",
      runtime.packLoadSha256,
    )
  )) as typeof import("../../apps/renderer-worker/src/font-pack-load.js");
  const { generateVerifiedCache } = (await import(
    compiled(
      "packages/renderer-core/dist/font-pack-cache.js",
      runtime.packCacheSha256,
    )
  )) as typeof import("../../packages/renderer-core/src/font-pack-cache.js");
  const settings: WorkerConfig = {
    ...DEFAULT_RESOURCE_LIMITS,
    ...config,
    storageRoot,
    workerId: "guest-b14",
    databasePath: scratch + "unused",
    rendererEnvironmentFile: scratch + "b14.env",
    imageManagerStatePath: scratch + "b14-state.json",
    runtimeActivationJournal: scratch + "b14-activation",
    maxOutputBytes: 1024,
    maxOutputFileCount: 10,
    maxOutputDirectoryCount: 10,
    maxLogBytes: 1024,
    maxSvgObjects: 10,
    maxSvgBytes: 1024,
    maxSvgTotalBytes: 1024,
    svgConversionTimeoutSeconds: 1,
  };
  requireCleanJournal();
  await absent();
  let receipt: unknown;
  let held: Parameters<typeof fontLeaseId>[1] | undefined;
  await withFontLease(settings, async (journal) => {
    held = journal;
    const leaseId = fontLeaseId(settings, journal);
    assert(leaseId);
    const signal = AbortSignal.timeout(settings.jobTimeoutMs);
    const claim: FontPackLoadClaim = {
      operationId: "updop_guest_b14",
      targetId: 14,
      revision: 1,
      workerId: settings.workerId,
      leaseId,
      expiresAt: Date.now() + settings.jobTimeoutMs,
      ...approval.target,
      inspections: approval.inspections,
      challenge: approval.challenge,
    };
    const current = () =>
      !signal.aborted &&
      Date.now() < claim.expiresAt &&
      fontLeaseId(settings, journal) === leaseId &&
      config.image === claim.runtimeDigest &&
      isDeepStrictEqual(
        JSON.parse(readFileSync(scratch + "b14-approval.json", "utf8")),
        approval,
      )
        ? claim
        : undefined;
    const generate = fontPackLoadUnderLease(
      settings,
      journal,
      claim,
      current,
      signal,
    );
    const originals = request.inspections.map((file) => file.original);
    let observed:
      | Pick<
          Awaited<ReturnType<typeof generate>>,
          "runtimeDigest" | "engine" | "loaded" | "cache"
        >
      | undefined;
    const result = await generateVerifiedCache(
      request.target,
      request.inspections,
      (hash) => {
        const file = request.inspections.find(
          (item) => item.output.sha256 === hash,
        );
        assert(file);
        const bytes = readFileSync(
          "tests/fixtures/managed-fonts/" + file.filename,
        );
        assert.equal(bytes.length, file.original.size);
        assert.equal(sha256Hex(bytes), hash);
        return bytes;
      },
      async (input, caller) => {
        assert.equal(input.inputSha256, approval.inputSha256);
        const reply = await generate(input, caller);
        observed = {
          runtimeDigest: reply.runtimeDigest,
          engine: reply.engine,
          loaded: reply.loaded,
          cache: reply.cache,
        };
        return reply;
      },
      signal,
      () => {
        assert(current());
      },
      request.challenge,
    );
    assert(observed);
    assert.equal(result.inputSha256, approval.inputSha256);
    checkLuaGroups(result.bytes, originals);
    const measured = {
      size: result.bytes.length,
      sha256: sha256Hex(result.bytes),
    };
    assert.deepEqual(result.cache, measured);
    requireCleanJournal();
    await absent();
    assert(current());
    receipt = {
      ...observed,
      measured,
      approval: "fixture-only",
      imagesSha256: request.imagesSha256,
      recipeSha256: request.target.recipeSha256,
      inputSha256: result.inputSha256,
      originals,
      removed: true,
    };
  });
  assert(held && !fontLeaseId(settings, held));
  requireCleanJournal();
  await absent();
  verifyPackLoad(approval, receipt);
  writeFileSync(results + "b14.json", JSON.stringify(receipt), { flag: "wx" });
}
