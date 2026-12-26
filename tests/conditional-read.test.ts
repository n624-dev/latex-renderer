import { rmSync } from "node:fs";
import { expect, it, onTestFinished, vi } from "vitest";
import { AppError } from "@latex-renderer/shared";
import { assertion, createAppApiFixture, mutation } from "./helpers/app-api.js";
import { AdminSystemService } from "../apps/admin-api/src/services/system.js";

function fixture() {
  const { app, database, root } = createAppApiFixture();
  onTestFinished(() => {
    database.close();
    rmSync(root, { recursive: true, force: true });
    vi.restoreAllMocks();
  });
  function get(path: string, tag?: string, user = "user") {
    return app.request(path, {
      headers: {
        ...assertion(user),
        "X-Background-Refresh": "1",
        ...(tag ? { "If-None-Match": tag } : {}),
      },
    });
  }
  function role(value: string) {
    database.raw
      .prepare("UPDATE users SET role=? WHERE id='user_one'")
      .run(value);
  }
  return { app, get, role };
}

it("validates ownership, origin and CSRF independently of a matching condition", async () => {
  const { get, app } = fixture(),
    path = "/app/api/v1/projects";
  const first = await get(path),
    tag = first.headers.get("ETag") ?? "";
  expect(tag).toMatch(/^W\/"[\w-]+"$/);
  const same = await get(path, `"other,tag", ${tag.slice(2)}`);
  expect(same.status).toBe(304);
  expect(same.body).toBeNull();
  expect(same.headers.get("ETag")).toBe(tag);
  expect(same.headers.get("Cache-Control")).toContain("private, no-store");
  expect(same.headers.get("CDN-Cache-Control")).toBe("no-store");
  expect((await get(path, tag, "other")).status).toBe(200);
  expect((await get(path + "?pageSize=5", tag)).status).toBe(200);
  expect(
    (await app.request(path, { headers: { "If-None-Match": "*" } })).status,
  ).toBe(401);
  const headers = {
    ...assertion("user"),
    "X-Background-Refresh": "1",
    "If-None-Match": tag,
  };
  expect(
    (
      await app.request(path, {
        headers: { ...headers, Origin: "https://other.test" },
      })
    ).status,
  ).toBe(403);
  expect((await app.request(path, { method: "POST", headers })).status).toBe(
    403,
  );
  const created = await app.request(path, {
    method: "POST",
    headers: mutation("user"),
    body: JSON.stringify({ displayName: "Example" }),
  });
  const { id } = (await created.json()) as { id: string };
  expect((await get(path, tag)).status).toBe(200);
  const detail = path + "/" + id;
  const owned = await get(detail);
  expect(owned.status).toBe(200);
  expect(
    (await get(detail, owned.headers.get("ETag") ?? "", "other")).status,
  ).toBe(404);
});

it("scopes identical job lists by role, preserves errors and leaves session bootstrap alone", async () => {
  const { get, role } = fixture(),
    path = "/admin/api/v1/jobs";
  role("owner");
  const tag = (await get(path)).headers.get("ETag") ?? "";
  expect((await get(path, tag)).status).toBe(304);
  expect((await get("/admin/api/v1/session", "*")).status).toBe(200);
  role("admin");
  expect((await get(path, tag)).status).toBe(200);
  expect((await get("/admin/api/v1/updates/state", "*")).status).toBe(503);
  role("user");
  expect((await get(path, tag)).status).toBe(403);
});

it("does not mask limits or changes to freshness when clocks advance", async () => {
  const { get, role } = fixture(),
    path = "/admin/api/v1/system/status";
  role("owner");
  let tick = 0,
    waitSeconds: number | null = null,
    fresh = true;
  const status = vi
    .spyOn(AdminSystemService.prototype, "status")
    .mockImplementation(() =>
      Promise.resolve({
        health: { checkedAt: String(++tick) },
        rendering: {
          admission: {
            ageSeconds: tick,
            waitSeconds,
            fresh,
            checkedAt: "fixed",
          },
        },
      } as never),
    );
  const tag = (await get(path)).headers.get("ETag") ?? "";
  expect((await get(path, tag)).status).toBe(304);
  waitSeconds = 4;
  const waiting = await get(path, tag);
  expect(waiting.status).toBe(200);
  waitSeconds = 9;
  expect((await get(path, waiting.headers.get("ETag") ?? "")).status).toBe(200);
  waitSeconds = null;
  fresh = false;
  expect((await get(path, tag)).status).toBe(200);
  status.mockRejectedValueOnce(
    new AppError("RATE_LIMITED", "Rate limited", 429),
  );
  expect((await get(path, "*")).status).toBe(429);
  expect(status).toHaveBeenCalledTimes(6);
});
