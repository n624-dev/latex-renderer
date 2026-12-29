import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { InvalidPublicationEvidence } from "../deploy/ci/daily-tex-review.mjs";
import { pinnedTexIndexes } from "../deploy/ci/pinned-tex-index.mjs";
import { indexLimit } from "../deploy/ci/tex-index-annotations.mjs";

const hash = (bytes: string) =>
  "sha256:" + createHash("sha256").update(bytes).digest("hex");
const platform = {
  architecture: "amd64" as const,
  manifestDigest: hash("manifest"),
  configDigest: hash("config"),
  digest: hash("0"),
};

it("discards all candidates before any pin lookup when the parent budget is exceeded", async () => {
  const read = vi.fn(() => Promise.resolve(null));
  const indexes = pinnedTexIndexes({ daily: { read } });
  for (let i = 0; i < 65; i++) {
    const tag = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    const bytes = String(i);
    indexes.retain({ digest: hash(bytes), bytes }, tag);
  }
  await expect(indexes.reader([platform])(platform)).rejects.toThrow(
    "TeX publication proof unavailable",
  );
  expect(read).not.toHaveBeenCalled();
});

it("rejects oversized UTF-8 metadata and ambiguous parent bytes without querying pins", async () => {
  const read = vi.fn(() => Promise.resolve(platform.digest));
  for (const values of [["é".repeat(indexLimit / 2 + 1)], ["0", "1"]]) {
    const indexes = pinnedTexIndexes({ period: { read } });
    for (const bytes of values)
      indexes.retain({ digest: platform.digest, bytes }, "monthly-2026-03");
    await expect(indexes.reader([platform])(platform)).rejects.toBeInstanceOf(
      InvalidPublicationEvidence,
    );
  }
  expect(read).not.toHaveBeenCalled();
});
