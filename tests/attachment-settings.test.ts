import { afterEach, expect, it, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import { setupTexts } from "../deploy/scripts/setup-messages.mjs";
import { displayLocales } from "@latex-renderer/shared/locale";
import {
  inventoryLine,
  supplementalInventory,
} from "../deploy/scripts/server-settings-inventory.mjs";
import {
  attachmentSettingDefinitions,
  attachmentSettings,
} from "../packages/server-setup-core/src/runtime-settings.mjs";
import {
  parseEnvironmentFile,
  validateProfileValues,
} from "../deploy/scripts/validate-production-profile.mjs";

afterEach(() => vi.unstubAllEnvs());

it("uses the public defaults and shows the same values in the host inventory", () => {
  expect(attachmentSettings({})).toEqual({
    REMOTE_MCP_MAX_ATTACHMENT_IMPORTS: 8,
    REMOTE_MCP_ATTACHMENT_TIMEOUT_MS: 45000,
    PDF_MAX_UPLOADS: 64,
    PDF_MAX_UPLOADS_PER_USER: 8,
    PDF_MAX_PENDING_INSPECTIONS: 64,
    PDF_MAX_PENDING_INSPECTIONS_PER_USER: 16,
    PDF_INSPECTION_TIMEOUT_MS: 50000,
    PDF_INSPECTION_NAVIGATION_TIMEOUT_MS: 65000,
    PDF_INSPECTION_METADATA_TIMEOUT_MS: 85000,
    PDF_INSPECTION_RETRY_DELAY_MS: 30000,
  });
  const rows = supplementalInventory({});
  for (const [environment, value] of Object.entries<number>({
    ...attachmentSettings({}),
  })) {
    const row = rows.find((item) => item.environment === environment);
    if (!row) throw new Error(environment);
    expect(row).toMatchObject({
      default: value,
      effective: value,
      source: "default",
    });
    for (const locale of displayLocales) {
      const catalog = setupTexts(locale);
      const label = catalog[row.reason];
      if (!label) throw new Error(row.reason);
      expect(inventoryLine(row, (key) => catalog[key] ?? key)).toContain(label);
    }
  }
});

it.each(Object.entries(attachmentSettingDefinitions))(
  "validates %s at the bounds and before deployment",
  (key, { maximum }) => {
    for (const value of [1, maximum]) {
      const env = { [key]: String(value) };
      expect(attachmentSettings(env)).toMatchObject({ [key]: value });
      expect(supplementalInventory({ "renderer.env": env })).toContainEqual(
        expect.objectContaining({ environment: key, effective: value }),
      );
    }
    for (const bad of [
      "",
      "0",
      "01",
      "-1",
      "1.2",
      " 2",
      "abc",
      String(maximum + 1),
    ]) {
      expect(() => attachmentSettings({ [key]: bad })).toThrow(key);
      expect(() =>
        validateProfileValues(parseEnvironmentFile(key + "=" + bad)),
      ).toThrow(key);
    }
    expect(
      supplementalInventory({ "renderer.env": { [key]: "0" } }),
    ).toContainEqual(
      expect.objectContaining({
        environment: key,
        effective: null,
        source: "unavailable",
      }),
    );
    vi.stubEnv(key, "0");
    expect(() => new RendererDatabase(":memory:")).toThrow(key);
  },
);

const now = "2026-01-01T00:00:00.000Z";
const later = (ms: number) => new Date(Date.parse(now) + ms).toISOString();

it.each([
  { total: "2", perUser: "1" },
  { total: "8", perUser: "2" },
  { total: undefined, perUser: undefined },
])(
  "counts retained PDFs by user and globally with total $total",
  ({ total, perUser }) => {
    vi.stubEnv("PDF_MAX_UPLOADS", total);
    vi.stubEnv("PDF_MAX_UPLOADS_PER_USER", perUser);
    const db = new RendererDatabase(":memory:");
    try {
      db.migrate();
      const repo = db.pdfInspections;
      const reserve = (user: string, n: number) =>
        repo.reserveUpload(user, sha256Hex(String(n)), sha256Hex("file"), now)
          .upload;
      const first = reserve("owner", 0);
      const count = Number(perUser ?? 8);
      for (let i = 1; i < count; i++) reserve("owner", i);
      const busy = expect.objectContaining({
        code: "PDF_UPLOAD_BUSY",
      }) as Error;
      expect(() => reserve("owner", count)).toThrow(busy);
      for (let i = count; i < Number(total ?? 64); i++) reserve(`other${i}`, i);
      expect(() => reserve("new", 0)).toThrow(busy);
      repo.discardUpload(first.id);
      expect(reserve("new", 0)).toBeDefined();
    } finally {
      db.close();
    }
  },
);

it("accepts sixteen outstanding checks per owner by default", () => {
  const db = new RendererDatabase(":memory:");
  try {
    db.migrate();
    const repo = db.pdfInspections;
    const { upload } = repo.reserveUpload(
      "owner",
      sha256Hex("key"),
      sha256Hex("file"),
      now,
    );
    const completed = repo.completeUpload(upload.id, sha256Hex("pdf"), 10, now);
    const crop = (index: number) =>
      repo.requestUpload(completed, now, {
        page: 1,
        x: index / 40,
        y: 0,
        width: 0.2,
        height: 0.2,
      });
    for (let i = 0; i < 16; i++) expect(crop(i).status).toBe("queued");
    expect(() => crop(16)).toThrow(
      expect.objectContaining({ code: "PDF_INSPECTION_BUSY" }),
    );
    expect(crop(0).status).toBe("queued");
  } finally {
    db.close();
  }
});

it("counts queued and running inspections, keeps retries and frees terminal failures", () => {
  vi.stubEnv("PDF_MAX_PENDING_INSPECTIONS", "2");
  vi.stubEnv("PDF_MAX_PENDING_INSPECTIONS_PER_USER", "1");
  vi.stubEnv("PDF_INSPECTION_METADATA_TIMEOUT_MS", "100000");
  vi.stubEnv("PDF_INSPECTION_RETRY_DELAY_MS", "1234");
  const db = new RendererDatabase(":memory:");
  try {
    db.migrate();
    const repo = db.pdfInspections;
    const upload = (user: string, key: string) => {
      const { upload } = repo.reserveUpload(
        user,
        sha256Hex(key),
        sha256Hex("file"),
        now,
      );
      return repo.completeUpload(upload.id, sha256Hex("pdf"), 10, now);
    };
    const a = upload("alice", "one"),
      b = upload("alice", "two"),
      c = upload("bob", "three"),
      d = upload("carl", "four");
    const first = repo.requestUpload(a, now);
    const busy = expect.objectContaining({
      code: "PDF_INSPECTION_BUSY",
    }) as Error;
    expect(() => repo.requestUpload(b, now)).toThrow(busy);
    expect(repo.claim("worker", now)).toMatchObject({
      id: first.id,
      lease_until: later(135000),
    });
    repo.requestUpload(c, now);
    expect(repo.requestUpload(a, now).id).toBe(first.id);
    expect(() => repo.requestUpload(d, now)).toThrow(busy);
    expect(
      repo.finish(first.id, "worker", { error: "INSUFFICIENT_STORAGE" }, now),
    ).toBe(true);
    expect(repo.get(first.id)?.retry_at).toBe(later(1234));
    expect(() => repo.requestUpload(d, now)).toThrow(busy);
    const next = repo.claim("worker", now);
    if (!next) throw new Error("Missing queued inspection");
    expect(repo.finish(next.id, "worker", { error: "PDF_INVALID" }, now)).toBe(
      true,
    );
    expect(repo.claim("worker", later(1233))).toBeUndefined();
    expect(repo.claim("worker", later(1234))?.id).toBe(first.id);
    expect(repo.requestUpload(d, later(1234)).status).toBe("queued");
  } finally {
    db.close();
  }
});
