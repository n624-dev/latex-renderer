import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import { sha256Hex } from "@latex-renderer/shared";
import type { ReviewedFontRecord } from "@latex-renderer/contracts/font-supply";
import { prepareFontSupply } from "../../apps/renderer-worker/src/font-supply-inspection.js";
import type { FontsourceOperation } from "../../packages/renderer-core/src/font-fontsource-operation.js";
import { defined } from "./assert-defined.js";

export function authority() {
  const dir = mkdtempSync(join(tmpdir(), "fontsource-"));
  const path = join(dir, "db");
  const open = () => new RendererDatabase(path);
  let db = open();
  db.migrate();
  db.users.insertInvitation({
    id: "owner",
    role: "owner",
    displayName: "Owner",
    createdBy: "test",
    timestamp: "date",
  });
  onTestFinished(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    path,
    open,
    get db() {
      return db;
    },
    restart() {
      db.close();
      db = open();
      db.migrate();
    },
  };
}

export function sourceFixture(
  db: RendererDatabase,
  row: ReviewedFontRecord,
  variable = false,
) {
  const { entry, output } = row;
  const selection = {
    subset: "latin",
    language: "en",
    style: "normal",
    weight: 400,
    variable,
    weightRange: variable ? [100, 900] : null,
  };
  const pkg = variable ? "@fontsource-variable/demo" : "@fontsource/demo";
  const path = variable
    ? "files/demo-latin-wght-normal.woff2"
    : "files/demo-latin-400-normal.woff2";
  row.path = pkg + "@1.2.3/" + path;
  if (variable) entry.engines = ["lualatex"];
  const face = defined(entry.faces[0]);
  const url = { woff2: "https://cdn.jsdelivr.net/npm/" + row.path };
  const detail = {
    id: "demo",
    family: face.family,
    version: entry.version,
    npmVersion: "1.2.3",
    weights: [400],
    styles: ["normal"],
    subsets: ["latin"],
    variable,
    variants: { "400": { normal: { latin: { url } } } },
  };
  const response = JSON.stringify(detail);
  const metadata = {
    selection,
    api: {
      origin: "https://api.fontsource.org",
      id: "demo",
      family: face.family,
      version: "1.2.3",
      responseSha256: sha256Hex(response),
      responseSize: Buffer.byteLength(response),
      variants: [{ ...selection, path }],
    },
    distribution: {
      package: pkg,
      version: "1.2.3",
      packageSha256: sha256Hex("package"),
      files: [{ ...selection, path, ...entry.original }],
    },
  };
  const encode = () =>
    Buffer.from(
      JSON.stringify({ observedAt: 10, expiresAt: 20, record: row, metadata }),
    );
  const inspect = vi.fn<FontsourceOperation["inspect"]>((supply, original) => {
    const plan = prepareFontSupply(supply, original);
    plan.checkInput(original);
    const frame = {
      format: "ttf",
      size: output.size,
      sha256: output.sha256,
      faceCount: 1,
      faces: [
        {
          ...face,
          variable,
          ...(variable
            ? { axes: [{ tag: "wght", min: 100, default: 400, max: 900 }] }
            : {}),
          width: 5,
          slant: "upright",
          version: "1",
          colorTables: [],
          math: false,
          verticalMetrics: false,
          fsType: 0,
          outlines: "truetype",
        },
      ],
    };
    const header = [
      "1",
      "woff2",
      original.length,
      sha256Hex(original),
      process.versions.node,
      defined(process.versions.brotli),
      "ttf",
      "7:" + "e".repeat(64),
    ].join(" ");
    const reply = Buffer.from(
      header + "\n" + JSON.stringify(frame) + "\nlossless",
    );
    return Promise.resolve(plan.verify(original, reply));
  });
  const grant = {
    operationId: "op",
    reviewSha256: sha256Hex(encode()),
    trigger: "admin-selection",
    adminId: "owner",
    securityVersion: 1,
    rendering: false,
    fromDocument: false,
  } as const;
  const operation: FontsourceOperation = {
    db,
    review: encode(),
    now: () => 15,
    current: () => grant,
    inspect,
  };
  function approve(body: string) {
    metadata.api.responseSha256 = sha256Hex(body);
    metadata.api.responseSize = Buffer.byteLength(body);
    operation.review = encode();
    operation.current = () => ({
      ...grant,
      reviewSha256: sha256Hex(operation.review),
    });
  }
  return { row, operation, inspect, grant, approve, detail, response };
}
