import { UpdateManagerClient } from "../apps/admin-api/src/services/update-manager.js";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { sha256Hex } from "@latex-renderer/shared";
import { responseContract } from "./helpers/openapi-response.js";
import { transferFixture } from "./helpers/font-transfer.js";

const bytes = [Buffer.from("first"), Buffer.from("second")];
const local = {
  source: "local",
  files: bytes.map((file, i) => ({
    filename: "Test" + String(i) + ".ttf",
    size: file.length,
    sha256: sha256Hex(file),
  })),
};
const body = new Blob(bytes.map((b) => Uint8Array.from(b)));
const request = { scope: "private", request: local };

it("keeps production gates, sharing, provider permissions and session ownership independent", async () => {
  const f = await transferFixture();
  f.policy();
  const start = (value: object) => f.request("POST", "transfers", value);
  const settings = f.deps.fontFamilyIntake;
  delete f.deps.fontFamilyIntake;
  expect((await start(request)).status).toBe(403);
  expect(await (await f.request("GET", "families")).json()).toMatchObject({
    local: false,
    providers: [],
  });
  f.deps.fontFamilyIntake = settings ?? {};
  expect(await (await f.request("GET", "families")).json()).toMatchObject({
    local: true,
    providers: ["github-releases", "google-fonts"],
  });
  expect((await start({ ...request, scope: "shared" })).status).toBe(403);
  expect(
    (
      await start({
        ...request,
        request: {
          source: "fontsource",
          id: "test",
          version: "1.0.0",
          subset: "latin",
          format: "woff2",
        },
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await start({
        ...request,
        request: {
          source: "google-fonts",
          query: "",
          url: "https://example.invalid",
        },
      })
    ).status,
  ).toBe(400);
  const { transferId } = (await (await start(request)).json()) as {
    transferId: string;
  };
  const path = "transfers/" + transferId;
  expect((await start(request)).status).toBe(429);
  expect(
    (await f.request("GET", path, undefined, await f.session())).status,
  ).toBe(404);
  expect((await f.request("DELETE", path)).status).toBe(200);
  await f.status(transferId, "cancelled");
  expect((await f.request("POST", path + "/files", body)).status).toBe(409);
  expect(f.db.fonts.list("alice")).toEqual([]);
});

it("checks the entire upload, keeps choices server side and publishes only the selected shared group", async () => {
  const f = await transferFixture("admin");
  const conform = responseContract("app");
  const { transferId } = (await conform(
    "POST /fonts/transfers",
    await f.request("POST", "transfers", { ...request, scope: "shared" }),
    202,
  )) as { transferId: string };
  const path = "transfers/" + transferId;
  await conform(
    "POST /fonts/transfers/{transferId}/files",
    await f.request("POST", path + "/files", body),
    202,
  );
  await f.processNext();
  await f.processNext();
  await f.status(transferId, "choose");
  expect(f.inspect).toHaveBeenCalledTimes(2);
  expect(f.db.fonts.list("alice")).toHaveLength(0);
  expect(
    await conform(
      "GET /fonts/transfers/{transferId}",
      await f.request("GET", path),
      200,
    ),
  ).toMatchObject({ choices: [{ names: ["Test"] }, { names: ["Other"] }] });
  expect(
    (await f.request("POST", path + "/selection", { index: 2 })).status,
  ).toBe(409);
  await conform(
    "POST /fonts/transfers/{transferId}/selection",
    await f.request("POST", path + "/selection", { index: 1 }),
    202,
  );
  expect(
    (await f.request("POST", path + "/selection", { index: 0 })).status,
  ).toBe(409);
  await f.status(transferId, "confirm");
  expect(
    await conform(
      "GET /fonts/transfers/{transferId}",
      await f.request("GET", path),
      200,
    ),
  ).toMatchObject({
    sharing: {
      names: ["Other"],
      fsTypes: [2],
      shareTerms: [
        {
          filename: "Test1.ttf",
          share: "unknown",
          faces: [
            {
              family: "Other",
              style: "Regular",
              fsType: 2,
              licenseName: "Example",
              licenseText: "<terms>",
            },
          ],
        },
      ],
    },
  });
  expect(f.db.fonts.list("owner")).toHaveLength(0);
  await conform(
    "POST /fonts/transfers/{transferId}/selection",
    await f.request("POST", path + "/selection", { confirm: true }),
    202,
  );
  await f.processNext();
  const view = await f.status(transferId, "added");
  expect(f.load).toHaveBeenCalledOnce();
  expect(f.db.fonts.list("owner")).toMatchObject([
    { id: view.fontId, scope: "shared", filename: "Test1.ttf" },
  ]);
  expect(
    await conform(
      "GET /fonts/families",
      await f.request("GET", "families?scope=shared"),
      200,
    ),
  ).toMatchObject({
    items: [
      { id: view.fontId, automaticActive: false, automaticReason: "manual" },
    ],
  });
  expect(
    await conform(
      "DELETE /fonts/transfers/{transferId}",
      await f.request("DELETE", path),
      200,
    ),
  ).toMatchObject({ state: "added" });
}, 15000);

it("rejects duplicate final names before offering a local group or reserving storage", async () => {
  const f = await transferFixture();
  const files = local.files.map((file, i) => ({
    ...file,
    filename: i ? "test.ttf" : "Test.ttf",
  }));
  const { transferId } = (await (
    await f.request("POST", "transfers", {
      scope: "private",
      request: { source: "local", files },
    })
  ).json()) as { transferId: string };
  await f.request("POST", "transfers/" + transferId + "/files", body);
  await f.processNext();
  await f.processNext();
  expect(await f.status(transferId, "failed")).toMatchObject({
    error: "FONT_FILENAME_CONFLICT",
  });
  expect(f.load).not.toHaveBeenCalled();
  expect(f.db.fonts.pendingBytes()).toBe(0);
  expect(f.db.fonts.list("alice")).toEqual([]);
}, 12000);

it.each(["short", "replaced", "cancel"])(
  "leaves no local registrations on %s",
  async (fault) => {
    const f = await transferFixture();
    const { transferId } = (await (
      await f.request("POST", "transfers", request)
    ).json()) as { transferId: string };
    const path = "transfers/" + transferId;
    await f.request(
      "POST",
      path + "/files",
      fault === "cancel"
        ? body
        : new Blob([fault === "short" ? "short" : "firstother!"]),
    );
    if (fault === "cancel") {
      await f.processNext();
      await f.processNext();
      await f.status(transferId, "choose");
      await f.request("DELETE", path);
    }
    await f.status(transferId, fault === "cancel" ? "cancelled" : "failed");
    expect(f.db.fonts.pendingBytes()).toBe(0);
    expect(f.db.fonts.list("alice")).toEqual([]);
    expect(f.load).not.toHaveBeenCalled();
  },
  12000,
);

it.each(["session", "bytes", "load", "runtime"])(
  "rechecks local staging after a change to %s",
  async (fault) => {
    const f = await transferFixture();
    const { transferId } = (await (
      await f.request("POST", "transfers", {
        scope: "private",
        request: { source: "local", files: local.files.slice(0, 1) },
      })
    ).json()) as { transferId: string };
    await f.request(
      "POST",
      "transfers/" + transferId + "/files",
      new Blob(["first"]),
    );
    await f.processNext();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    if (fault === "runtime")
      writeFileSync(
        join(f.deps.storageRoot, "renderer.env"),
        "RENDERER_IMAGE=private",
      );
    f.hook.mockImplementation(() => {
      if (fault === "session")
        f.db.raw.exec(
          "UPDATE users SET security_version=security_version+1 WHERE id='alice'",
        );
      if (fault === "bytes")
        writeFileSync(
          join(f.deps.storageRoot, "fonts", sha256Hex("first")),
          "other",
        );
      if (fault === "load") throw new Error("incomplete load");
    });
    await f.processNext();
    if (fault === "session") {
      await vi.waitFor(() => expect(f.db.fonts.pendingBytes()).toBe(0), {
        timeout: 3500,
      });
      expect((await f.request("GET", "transfers/" + transferId)).status).toBe(
        401,
      );
    } else await f.status(transferId, "failed");
    if (fault === "runtime") {
      expect(f.load).not.toHaveBeenCalled();
      expect(warn.mock.calls).toContainEqual(["font-ci runtime"]);
    } else {
      expect(f.hook).toHaveBeenCalledOnce();
      if (fault === "load")
        expect(warn.mock.calls).toContainEqual(["font-ci receipt"]);
    }
    expect(f.db.fonts.pendingBytes()).toBe(0);
    expect(f.db.fonts.list("alice")).toEqual([]);
  },
  15000,
);

it.each(["user", "admin"] as const)(
  "uses the service startup wiring for %s uploads without downloads or helpers",
  async (role) => {
    const manager = new UpdateManagerClient(
      "/run/latex-renderer/missing.sock",
      "x".repeat(32),
    );
    const state = vi
      .spyOn(manager, "state")
      .mockRejectedValue(new Error("offline"));
    const f = await transferFixture(role, (deps) => {
      if (role === "admin") deps.updateManager = manager;
      writeFileSync(join(deps.storageRoot, "debian.json"), "{", {
        mode: 0o640,
      });
    });
    await f.runtime?.tick();
    const scope = role === "admin" ? "shared" : "private";
    expect(
      await (await f.request("GET", "families?scope=" + scope)).json(),
    ).toMatchObject({ local: true, providers: [] });
    expect(
      (
        await f.request("POST", "transfers", {
          scope,
          request: { source: "google-fonts", query: "Test" },
        })
      ).status,
    ).toBe(403);
    if (role === "user")
      expect(
        (await f.request("POST", "transfers", { ...request, scope: "shared" }))
          .status,
      ).toBe(403);
    const start = () =>
      f.request("POST", "transfers", {
        scope,
        request: { ...local, files: local.files.slice(0, 1) },
      });
    const response = await start();
    expect(response.status).toBe(202);
    const { transferId } = (await response.json()) as { transferId: string };
    const path = "transfers/" + transferId;
    expect(
      (await f.request("POST", path + "/files", new Blob(["first"]))).status,
    ).toBe(202);
    await f.processNext();
    if (role === "admin") {
      await f.status(transferId, "confirm");
      expect(f.db.fonts.list("owner")).toEqual([]);
      expect(
        (await f.request("POST", path + "/selection", { confirm: true }))
          .status,
      ).toBe(202);
    }
    await f.processNext();
    const view = await f.status(transferId, "added");
    expect(f.db.fonts.list("alice")).toMatchObject([
      { id: view.fontId, scope, filename: "Test0.ttf" },
    ]);
    expect(f.db.fonts.list("owner")).toHaveLength(role === "admin" ? 1 : 0);
    expect(f.inspect).toHaveBeenCalledOnce();
    expect(f.load).toHaveBeenCalledOnce();
    expect(f.fetched).not.toHaveBeenCalled();
    expect(state).not.toHaveBeenCalled();
    const bad = (await (await start()).json()) as { transferId: string };
    await f.request(
      "POST",
      "transfers/" + bad.transferId + "/files",
      new Blob(["wrong"]),
    );
    expect(await f.status(bad.transferId, "failed")).toMatchObject({
      error: "FONT_FETCH_UNSAFE",
    });
    expect(f.inspect).toHaveBeenCalledOnce();
    expect(f.db.fonts.pendingBytes()).toBe(0);
  },
  15000,
);
