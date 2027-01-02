import { expect, it, vi } from "vitest";
import { googleFontFamily } from "../packages/renderer-core/src/google-fonts.js";
import { fixture } from "./fixtures/google-fonts.js";
import { defined } from "./helpers/assert-defined.js";

vi.mock("node:dns/promises", () => ({ lookup: vi.fn() }));

const acquire = () => "acquire" as const;

it("keeps versions and review decisions separate across preparation", () => {
  const old = fixture();
  const next = fixture("b".repeat(40));
  const first = googleFontFamily(old.approved());
  expect(first.forActor(acquire).matches("Test").complete).toBe(false);
  const saved = first.forActor(acquire, true);
  const before = saved.matches("Test");
  expect(before.complete).toBe(true);
  expect(before.entries.map((e) => e.filename)).toEqual([
    "Regular.ttf",
    "Bold.ttf",
  ]);
  const pin = defined(before.entries[0]).source;
  const replacement = defined(next.review.styles[0]).record.entry;
  defined(replacement.license).rights.backup = "unknown";
  const candidate = first.update(next.approved());
  const view = candidate.forActor(acquire, true);
  expect(view.matches("Test-Regular").entries).toEqual([replacement]);
  expect(view.reviewed(replacement.source)?.entry).toEqual(replacement);
  expect(view.reviewed(pin)).toBeUndefined();
  expect(saved.reviewed(pin)?.entry.license?.rights.backup).toBe("allow");
  expect(() => candidate.update(old.approved())).toThrow();
  expect(() => first.update(old.approved())).toThrow();
  replacement.source.itemId = "other";
  expect(() => first.update(next.approved())).toThrow();
  expect(saved.matches("Test")).toEqual(before);
});

it("rejects changed approval, missing evidence and truncated snapshots", () => {
  const { approved, review } = fixture();
  const input = approved();
  const license = defined(defined(review.styles[0]).record.entry.license);
  license.rights.sharedUse = "allow";
  expect(() => googleFontFamily(input)).toThrow();
  const changed = approved();
  review.styles.pop();
  expect(() => googleFontFamily(changed)).toThrow();
  review.complete = false;
  expect(() => googleFontFamily(approved())).toThrow();
  review.complete = true;
  input.evidence.clear();
  expect(() => googleFontFamily(approved())).toThrow();
});

it("rejects conflicting coordinates, mixed commits, path changes and declarations even with a new digest", () => {
  const { approved, review } = fixture();
  const { record, inspection } = defined(review.styles[1]);
  const reject = () => expect(() => googleFontFamily(approved())).toThrow();
  defined(record.entry.faces[0]).weight = defined(inspection.faces[0]).weight =
    400;
  reject();
  defined(record.entry.faces[0]).weight = defined(inspection.faces[0]).weight =
    700;
  record.entry.source.version = "c".repeat(40);
  reject();
  record.entry.source.version = review.commit;
  review.licenseFile = "https://example.org/file";
  reject();
  review.licenseFile = "OFL.txt";
  const license = defined(record.entry.license);
  const notice = license.documents.pop();
  reject();
  license.documents.push(defined(notice));
  defined(record.entry.license).basis = "declaration";
  reject();
});

it("refuses unapproved pins and cancellation before a transfer", async () => {
  const { approved, review } = fixture();
  const view = googleFontFamily(approved()).forActor(acquire, true);
  const pin = defined(review.styles[0]).record.entry.source;
  const inspect = vi.fn();
  await expect(
    view.prepare(
      { ...pin, version: "d".repeat(40) },
      new AbortController().signal,
      inspect,
    ),
  ).rejects.toThrow();
  await expect(
    view.prepare(pin, AbortSignal.abort(), inspect),
  ).rejects.toThrow();
  expect(inspect).not.toHaveBeenCalled();
});
