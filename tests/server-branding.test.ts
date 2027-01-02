import { backup } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { expect, it, onTestFinished, vi } from "vitest";
import { RendererDatabase } from "@latex-renderer/database";
import {
  AppError,
  brandingKey,
  publicBrand,
  standardName,
  storedBrand,
  validServerName,
} from "@latex-renderer/shared";
import { createAdminApp } from "../apps/admin-api/src/app.js";
import * as service from "../apps/admin-api/src/services/server-brand.js";
import {
  deliveryMessage,
  mailBody,
  mailPrefix,
} from "../apps/admin-api/src/services/notification-transport.js";
import { schoolIcon, readFixtureIcon } from "./fixtures/server-icon.js";

function fixture(file = ":memory:", userId = "user_school") {
  const database = new RendererDatabase(file);
  database.migrate();
  onTestFinished(() => database.close());
  let role = "admin";
  const csrf = vi.fn((request: Request) => {
    if (request.headers.get("X-CSRF-Token") !== "fixture")
      throw new AppError("CSRF", "Missing token", 403);
  });
  const app = createAdminApp({
    database,
    allowedOrigins: new Set(),
    writeEnabled: true,
    browserAuth: {
      authenticate: () =>
        Promise.resolve({
          user: { id: userId, role, status: "active" },
        }),
      requireMutationCsrf: csrf,
    },
    storageRoot: ".",
    maxOutputBytes: 1,
  } as never);
  const post = (body: object, token = "fixture") =>
    app.request("/admin/api/v1/system/branding", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
      body: JSON.stringify({ reason: "school", ...body }),
    });
  return {
    app,
    database,
    post,
    role: (next: string) => {
      role = next;
    },
  };
}

it("enforces the configuration role and CSRF and audits changes atomically", async () => {
  const f = fixture();
  expect((await f.post({ name: "A" }, "")).status).toBe(403);
  f.role("user");
  expect((await f.post({ name: "A" })).status).toBe(403);
  const inspect = vi.spyOn(service, "regenerateIcon");
  try {
    expect(
      (await f.post({ name: "School", icon: schoolIcon().toString("base64") }))
        .status,
    ).toBe(403);
    expect(inspect).not.toHaveBeenCalled();
    f.role("admin");
    inspect.mockImplementationOnce(() => {
      f.role("user");
      return Promise.resolve({ icon: "", touch: "" });
    });
    expect(
      (await f.post({ name: "School", icon: schoolIcon().toString("base64") }))
        .status,
    ).toBe(403);
    expect(f.database.settings.get(brandingKey)).toBeUndefined();
  } finally {
    inspect.mockRestore();
  }
  f.role("admin");
  for (const name of [
    "",
    " ",
    "a\nBcc: mail",
    "a\u202e",
    "a\u2066",
    "a\u0000",
    "\ud800",
    "a\u2029",
    "x".repeat(49),
  ])
    expect((await f.post({ name })).status).toBe(400);
  expect(validServerName("学".repeat(48))).toBe(true);
  expect(validServerName("𠮷".repeat(48))).toBe(true);
  expect(validServerName("𠮷".repeat(49))).toBe(false);
  expect((await f.post({ name: "مدرسة <A> & B" })).status).toBe(200);
  expect(await (await f.app.request("/auth/branding")).json()).toEqual({
    name: "مدرسة <A> & B",
  });
  const audit = vi.spyOn(f.database, "audit").mockImplementationOnce(() => {
    throw new Error("rollback");
  });
  expect((await f.post({ reset: true })).status).toBe(500);
  expect(storedBrand(f.database).name).toContain("<A>");
  audit.mockRestore();
  expect(await (await f.post({ reset: true })).json()).toEqual({
    name: standardName,
  });
  expect(
    f.database.raw
      .prepare("SELECT action FROM audit_logs WHERE target_id=? ORDER BY rowid")
      .all(brandingKey),
  ).toEqual([
    { action: "system.config_updated" },
    { action: "system.config.reset" },
  ]);
});

it.each(["reset", "rename"])(
  "keeps a concurrent %s during icon inspection",
  async (change) => {
    const dir = mkdtempSync(join(tmpdir(), "branding-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "shared.db");
    const first = fixture(file);
    const other = fixture(file, "user_other");
    expect((await first.post({ name: "Original" })).status).toBe(200);
    const reset = change === "reset";
    const inspect = vi
      .spyOn(service, "regenerateIcon")
      .mockImplementationOnce(async (_deps, _id, encoded) => {
        const saved = await other.post(
          reset ? { reset: true } : { name: "New school" },
        );
        expect(saved.status).toBe(200);
        return readFixtureIcon(encoded);
      });
    onTestFinished(() => {
      inspect.mockRestore();
    });
    const response = await first.post({
      name: "Original",
      icon: schoolIcon().toString("base64"),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: { code: "BRANDING_CONFLICT" },
    });
    expect(storedBrand(first.database)).toEqual({
      name: reset ? standardName : "New school",
    });
    if (reset) expect(first.database.settings.get(brandingKey)).toBeUndefined();
    expect(
      other.database.raw
        .prepare(
          "SELECT action FROM audit_logs WHERE target_id=? ORDER BY rowid",
        )
        .all(brandingKey),
    ).toEqual([
      { action: "system.config_updated" },
      { action: reset ? "system.config.reset" : "system.config_updated" },
    ]);
  },
);

it("rejects rectangular PNGs sent directly to the reader without browser conversion", async () => {
  for (const shape of ["wide", "tall"] as const)
    await expect(
      readFixtureIcon(schoolIcon(64, 255, shape).toString("base64")),
    ).rejects.toThrow("Rejected PNG");
});

it("rejects forged, damaged, excessive and trailing image data", async () => {
  const bad = schoolIcon();
  bad[40] = 0xff;
  for (const bytes of [
    Buffer.from("<svg/>"),
    bad,
    schoolIcon(1025),
    schoolIcon(16),
    schoolIcon(64, 255, "transparent"),
    Buffer.alloc(45057),
    Buffer.concat([schoolIcon(), Buffer.of(1)]),
  ])
    await expect(readFixtureIcon(bytes.toString("base64"))).rejects.toThrow(
      "Rejected PNG",
    );
});

it("serves only regenerated, hash-matched icons and survives SQLite backup and reopen", async () => {
  const dir = mkdtempSync(join(tmpdir(), "branding-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "source.db"),
    copy = join(dir, "copy.db");
  const f = fixture(file),
    peer = fixture(file);
  const inspect = vi
    .spyOn(service, "regenerateIcon")
    .mockImplementation((_deps, _id, encoded) => readFixtureIcon(encoded));
  onTestFinished(() => {
    inspect.mockRestore();
  });
  const body = {
    name: "Example School",
    icon: schoolIcon().toString("base64"),
  };
  const response = await f.post(body);
  expect(response.status).toBe(200);
  const brand = publicBrand(storedBrand(peer.database));
  expect(await response.json()).toEqual(brand);
  expect(brand.icon).toBeTruthy();
  for (const [path, size] of [
    [brand.icon, 32],
    [brand.touch, 180],
  ] as const) {
    const icon = await peer.app.request(path ?? "/");
    expect(icon.headers.get("cache-control")).toContain("immutable");
    const bytes = Buffer.from(await icon.arrayBuffer());
    expect(path).toContain(createHash("sha256").update(bytes).digest("hex"));
    expect(bytes.readUInt32BE(16)).toBe(size);
    expect(bytes.includes("private school notes")).toBe(false);
  }
  await backup(f.database.raw, copy);
  expect(publicBrand(storedBrand(fixture(copy).database))).toEqual(brand);
  expect((await f.post({ name: "Renamed" })).status).toBe(200);
  expect(publicBrand(storedBrand(peer.database)).icon).toBe(brand.icon);
  expect(
    (await f.post({ ...body, icon: schoolIcon(64, 120).toString("base64") }))
      .status,
  ).toBe(200);
  expect((await peer.app.request(brand.icon ?? "/")).status).toBe(404);
  expect(
    JSON.stringify(
      f.database.raw.prepare("SELECT metadata_json FROM audit_logs").all(),
    ),
  ).not.toContain("iVBOR");
});

it("isolates names in plain text mail and discards injected headers", () => {
  const event = {
    id: "example",
    state: "test",
    kind: "test",
    severity: "info",
    time: "2026-01-01T00:00:00Z",
  } as const;
  const mail = (name: string) =>
    mailBody(deliveryMessage(event, "https://school.example", "en", name));
  expect(mailPrefix("a\r\nBcc: me")).toBe("[Renderer]");
  expect(
    mailPrefix("学".repeat(48))
      .split("\r\n ")
      .every((word) => word.length <= 75 && word.startsWith("=?UTF-8?B?")),
  ).toBe(true);
  expect(mail("مدرسة")).toContain("\u2068مدرسة\u2069");
  expect(mail("x\r\nBcc: x")).not.toContain("Bcc");
});

it("keeps server-facing templates free of product literals", () => {
  for (const path of [
    "admin-web/src/templates-shared",
    "admin-web/src/templates-admin",
    "admin-web/src/templates-app",
    "admin-web/src/admin-english",
    "admin-web/src/editor/index",
    "admin-web/src/policy-pages",
    "admin-api/src/routes/recovery-confirmation",
    "remote-mcp/src/consent-messages",
    "remote-mcp/src/relay-agent",
  ])
    expect(readFileSync("apps/" + path + ".ts", "utf8"), path).not.toContain(
      standardName,
    );
});
