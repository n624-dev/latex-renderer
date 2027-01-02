import { join, dirname } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { fontBackupRows } from "../deploy/scripts/backup-boundary.mjs";
import { debianFontSource } from "../packages/renderer-core/src/font-debian-source.js";
import { authority } from "./helpers/fontsource.js";
import { debianFixture } from "./helpers/debian-font.js";

vi.mock("../deploy/scripts/verify-detached.mjs", () => ({
  verifyCleartextSignature: vi.fn(),
  verifyDetachedSignature: () => ({
    primaryFingerprint: "A".repeat(40),
    signerFingerprint: "B".repeat(40),
    signedAt: new Date(now - 1000).toISOString(),
    hashAlgorithm: "8",
    expiresAt: 0,
  }),
}));
const now = Date.UTC(2026, 11, 29, 1);
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(now);
});
afterEach(() => {
  vi.restoreAllMocks();
});

it("rejects a competing older or conflicting release after reading the full index", () => {
  const state = authority();
  const other = state.open();
  try {
    const { policy, metadata, date, stanza } = debianFixture(now);
    const reader = debianFontSource({ ...policy, database: state.db.raw });
    const writer = debianFontSource({ ...policy, database: other.raw });
    reader.refresh(metadata());
    const view = reader.forActor(() => "acquire");
    const newer = metadata(undefined, date + 2000);
    const pending = metadata(undefined, date + 1000);
    function* chunks() {
      writer.refresh(newer);
      yield pending.packages.bytes;
    }
    expect(() =>
      reader.refresh({
        ...pending,
        packages: { path: pending.packages.path, chunks: chunks() },
      }),
    ).toThrow();
    expect(() => view.matches("ProofAxis")).toThrow();
    const replay = debianFontSource({ ...policy, database: state.db.raw });
    expect(() =>
      replay.refresh(
        metadata(
          Buffer.from(stanza.replace("Example", "Another")),
          date + 2000,
        ),
      ),
    ).toThrow();
    expect(replay.refresh(newer).releaseSha256).toBe(
      sha256Hex(newer.release.bytes),
    );
    expect(
      state.db.raw
        .prepare("SELECT release_date,release_sha256 FROM font_debian_releases")
        .all(),
    ).toEqual([
      {
        release_date: date + 2000,
        release_sha256: sha256Hex(newer.release.bytes),
      },
    ]);
    expect(() =>
      state.db.raw.exec("UPDATE font_debian_releases SET release_date=1"),
    ).toThrow();
    expect(() =>
      state.db.raw.exec("DELETE FROM font_debian_releases"),
    ).toThrow();
    expect(() =>
      state.db.raw
        .prepare("INSERT OR REPLACE INTO font_debian_releases VALUES (?,?,?)")
        .run(policy.codename, date + 2000, "0".repeat(64)),
    ).toThrow();
  } finally {
    other.close();
  }
});

it("uses the later of the restored release and the policy floor", () => {
  const state = authority();
  const { policy, metadata, date } = debianFixture(now);
  const source = debianFontSource({ ...policy, database: state.db.raw });
  source.refresh(metadata());
  const path = join(dirname(state.path), "restored.db");
  state.db.raw.prepare("VACUUM INTO ?").run(path);
  source.refresh(metadata(undefined, date + 2000));
  const restored = new RendererDatabase(path);
  try {
    restored.migrate();
    expect(fontBackupRows(restored.raw)).toEqual([]);
    const oldPolicy = debianFontSource({ ...policy, database: restored.raw });
    expect(() => oldPolicy.refresh(metadata(undefined, date - 1000))).toThrow();
    expect(oldPolicy.refresh(metadata()).date).toBe(date);
    const strict = debianFontSource({
      ...policy,
      database: restored.raw,
      minimumReleaseDate: date + 2000,
    });
    expect(() => strict.refresh(metadata())).toThrow();
    expect(() => strict.refresh(metadata(undefined, date + 1000))).toThrow();
    expect(strict.refresh(metadata(undefined, date + 2000)).date).toBe(
      date + 2000,
    );
    expect(() => oldPolicy.refresh(metadata())).toThrow();
    restored.raw.exec("DROP TRIGGER retain_font_debian_release");
    expect(() => fontBackupRows(restored.raw)).toThrow(
      /Incomplete font backup schema/,
    );
  } finally {
    restored.close();
  }
});
