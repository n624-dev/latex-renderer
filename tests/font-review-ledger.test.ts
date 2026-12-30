import { readFileSync } from "node:fs";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { storedFontReviews } from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import * as source from "../packages/renderer-core/src/font-review-bundle.js";
import { bundledFontReviews } from "../packages/renderer-core/src/font-review-ledger.js";
import { fontReviewStore } from "../packages/renderer-core/src/font-review-store.js";
import {
  bundle,
  ledger,
  ledgerEntry,
  ledgerReview,
  ledgerTime,
} from "./fixtures/font-review-ledger.js";
import { defined } from "./helpers/assert-defined.js";
import { approvalFor, encode } from "./helpers/font-review.js";
import { authority } from "./helpers/fontsource.js";

const files = vi.hoisted(() => new Map<string, Buffer>());
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    lstatSync(path: Parameters<typeof fs.lstatSync>[0]) {
      const data = files.get(String(path));
      return data
        ? { isFile: () => true, size: data.length }
        : fs.lstatSync(path);
    },
    readFileSync(
      path: Parameters<typeof fs.readFileSync>[0],
      options: Parameters<typeof fs.readFileSync>[1],
    ) {
      return files.get(String(path)) ?? fs.readFileSync(path, options);
    },
  };
});
const deadline = ledgerTime + 60000;
afterEach(() => {
  vi.restoreAllMocks();
  files.clear();
});

function installed(input = bundle()) {
  const clock = vi.spyOn(Date, "now").mockReturnValue(ledgerTime);
  const read = vi.spyOn(source, "readReviewBundle").mockReturnValue(input);
  return { clock, read };
}

it("reads only the matching installed release and package beside the module", () => {
  const { version, commit, bytes } = bundle();
  vi.spyOn(Date, "now").mockReturnValue(ledgerTime);
  const path = (name: string) => new URL("../" + name, import.meta.url).href;
  const manifest = {
    schemaVersion: 1,
    version,
    tag: "v" + version,
    commit,
    repository: "n624-dev/latex-renderer",
    provenance: "github-artifact-attestation",
  };
  const release = path(".latex-renderer-release.json");
  const file = path("packages/renderer-core/font-review-ledger.json");
  files.set(file, bytes);
  files.set(release, encode(manifest));
  files.set(path("package.json"), encode({ version: "9.2.0" }));
  expect(bundledFontReviews(deadline)).toBeUndefined();
  files.set(path("package.json"), encode({ version }));
  expect(bundledFontReviews(deadline)).toBeDefined();
  for (const patch of [
    { validationOnly: true },
    { commit: "main" },
    { tag: "v9.2.0" },
    { schemaVersion: 2 },
  ]) {
    files.set(release, encode({ ...manifest, ...patch }));
    expect(bundledFontReviews(deadline)).toBeUndefined();
  }
  files.set(release, encode(manifest));
  files.set(file, Buffer.alloc(8 * 1024 ** 2 + 1));
  expect(bundledFontReviews(deadline)).toBeUndefined();
});

it("rejects an unpackaged checkout, the shipped empty ledger and ambiguous bytes", () => {
  expect(bundledFontReviews(deadline)).toBeUndefined();
  const { read } = installed();
  const valid = bundle();
  for (const bytes of [
    readFileSync("packages/renderer-core/font-review-ledger.json"),
    Buffer.alloc(0),
    Buffer.from([0xff]),
    valid.bytes.subarray(0, -2),
    Buffer.from(
      valid.bytes
        .toString()
        .replace(
          '{"schemaVersion":1,',
          '{"schemaVersion":2,"schemaVersion":1,',
        ),
    ),
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), valid.bytes]),
  ]) {
    read.mockReturnValue({ ...valid, bytes });
    expect(bundledFontReviews(deadline)).toBeUndefined();
  }
});

it("requires a complete release and a known clock covering the entire operation", () => {
  const { read, clock } = installed();
  const data = ledger();
  for (const patch of [
    { schemaVersion: 2 },
    { extra: true },
    { applicationVersion: "9.2.0" },
    { complete: false },
    { entries: [] },
    { issuedAt: undefined },
    { issuedAt: ledgerTime + 1 },
    { expiresAt: undefined },
    { expiresAt: ledgerTime },
    { expiresAt: deadline - 1 },
    { expiresAt: ledgerTime + 100001 },
    { entries: [ledgerEntry(), ledgerEntry()] },
  ]) {
    read.mockReturnValue(bundle({ ...data, ...patch }));
    expect(bundledFontReviews(deadline)).toBeUndefined();
  }
  read.mockReturnValue(bundle());
  expect(bundledFontReviews(NaN)).toBeUndefined();
  clock.mockReturnValue(NaN);
  expect(bundledFontReviews(deadline)).toBeUndefined();
  clock.mockReturnValue(ledgerTime);
  const active = defined(bundledFontReviews(data.expiresAt));
  clock.mockReturnValue(data.expiresAt);
  expect(active.register.current()).toBeUndefined();
  clock.mockReturnValue(ledgerTime);
  expect(active.register.current()).toBeUndefined();
  const second = defined(bundledFontReviews(deadline));
  clock.mockReturnValue(ledgerTime - 1);
  expect(second.register.current()).toBeUndefined();
});

it("rejects the entire ledger on any missing or inconsistent GitHub evidence", () => {
  const { read } = installed();
  const item = ledgerEntry();
  const { pin, inspection, evidence } = item;
  const input = ledgerReview();
  input.record.entry.license = null;
  const duplicate = ledgerReview();
  const documents = defined(duplicate.record.entry.license).documents;
  documents.push(defined(documents[0]));
  for (const patch of [
    { repositoryId: 13 },
    { repository: "other/demo" },
    { sha256: sha256Hex("wrong") },
    { pin: { ...pin, source: "fontsource" } },
    { pin: { ...pin, artifact: { ...pin.artifact, size: 1 } } },
    { review: undefined },
    { review: JSON.stringify(input), ...approvalFor(input) },
    {
      review: JSON.stringify(duplicate),
      ...approvalFor(duplicate),
      evidence: [...evidence, "Notice"],
    },
    { evidence: evidence.slice(0, 2) },
    { evidence: [...evidence, "extra"] },
    { evidence: ["changed", ...evidence.slice(1)] },
    { inspection: undefined },
    { inspection: { ...inspection, faces: [] } },
    { inspection: { ...inspection, filename: "Other.ttf" } },
    { frameSha256: undefined },
    { frameSha256: sha256Hex("other") },
  ]) {
    read.mockReturnValue(
      bundle({
        ...ledger(),
        entries: [ledgerEntry("Other"), { ...item, ...patch }],
      }),
    );
    expect(bundledFontReviews(deadline)).toBeUndefined();
  }
});

it("keeps full pin, review hash and expectations local and stops on a failed refresh", () => {
  const { read } = installed();
  const api = defined(bundledFontReviews(deadline));
  const worker = defined(bundledFontReviews(deadline));
  expect(worker.register).not.toBe(api.register);
  const { pin, sha256, inspection, frameSha256 } = ledgerEntry();
  const result = defined(api.expected(pin, sha256));
  result.inspection.filename = "Untrusted.ttf";
  defined(defined(api.register.current()).approvals[0]).pin.itemId =
    "untrusted";
  for (const side of [api, worker]) {
    expect(side.expected(pin, sha256)).toEqual({ inspection, frameSha256 });
    expect(
      side.expected({ ...pin, artifact: { ...pin.artifact, size: 1 } }, sha256),
    ).toBeUndefined();
    expect(side.expected(pin, sha256Hex("other"))).toBeUndefined();
  }
  read.mockImplementationOnce(() => {
    throw new Error("Unavailable");
  });
  expect(worker.expected(pin, sha256)).toBeUndefined();
  expect(worker.register.current()).toBeUndefined();
  expect(api.register.current()).toBeDefined();
  read.mockReturnValue(bundle(ledger([ledgerEntry("Other")])));
  expect(api.register.current()).toBeUndefined();
});

it("withdraws by omission without rewriting 070 or suppressing unrelated complete reviews", () => {
  const demo = ledgerEntry(),
    other = ledgerEntry("Other");
  const prior = bundle(ledger([demo, other]));
  const { read } = installed(prior);
  const file = authority();
  const peer = file.open();
  onTestFinished(() => peer.close());
  const open = () => {
    const { register, expected } = defined(bundledFontReviews(deadline));
    const store = fontReviewStore(file.db, register);
    const view = fontReviewStore(peer, register).forActor(
      () => "acquire",
      ["github-releases"],
    );
    return { store, view, expected };
  };
  const old = open();
  old.store.add(demo.pin, Buffer.from(demo.review));
  expect(old.view.reviewed(demo.pin)).toBeUndefined();
  old.store.add(other.pin, Buffer.from(other.review));
  expect(old.view.release(demo.pin)).toBeDefined();
  const history = storedFontReviews(file.db.raw);

  const version = "9.2.0-rc.2";
  read.mockReturnValue(
    bundle({ ...ledger([other]), applicationVersion: version }, version),
  );
  expect(old.view.release(demo.pin)).toBeUndefined();
  const next = open();
  expect(next.view.matches("Demo")).toEqual({ complete: true, entries: [] });
  expect(next.view.reviewed(demo.pin)).toBeUndefined();
  expect(next.expected(demo.pin, demo.sha256)).toBeUndefined();
  expect(next.view.release(demo.pin)).toBeUndefined();
  expect(() => next.store.add(demo.pin, Buffer.from(demo.review))).toThrow();
  expect(next.view.release(other.pin)).toBeDefined();
  const page = defined(next.view.releaseCatalogue(["Demo", "Other"], deadline));
  expect([...page.reviews.values()].map((r) => r.reviewSha256)).toEqual([
    other.sha256,
  ]);
  expect(storedFontReviews(file.db.raw)).toEqual(history);

  // A changed review for a still-listed key is not a withdrawal.
  const changed = ledgerReview();
  changed.metadata.commit = "b".repeat(40);
  const replacement = {
    ...demo,
    review: encode(changed).toString(),
    sha256: approvalFor(changed).sha256,
  };
  read.mockReturnValue(bundle(ledger([replacement, other])));
  expect(open().view.release(other.pin)).toBeUndefined();
  read.mockReturnValue(prior);
  const restored = open();
  expect(restored.view.release(demo.pin)).toBeDefined();
  restored.store.revoke(demo.pin, demo.sha256);
  expect(restored.view.release(demo.pin)).toBeUndefined();
  expect(restored.view.release(other.pin)).toBeUndefined();
  read.mockReturnValue(
    bundle({ ...ledger([other]), applicationVersion: version }, version),
  );
  expect(open().view.release(other.pin)).toBeDefined();
  file.db.raw.exec("DROP TRIGGER immutable_catalogue_review");
  expect(open().view.release(other.pin)).toBeUndefined();
});
