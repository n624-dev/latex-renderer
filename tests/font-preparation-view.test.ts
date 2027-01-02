import { expect, it, onTestFinished, vi } from "vitest";
import {
  fontPreparationViewSchema,
  fontPreparationResultSchema,
} from "../packages/contracts/src/font-preparation.js";
import { createFontPreparationViews } from "../packages/renderer-core/src/font-preparation-view.js";
import { prepareFonts } from "../packages/renderer-core/src/font-preparation.js";
import { defined } from "./helpers/assert-defined.js";
import { reviewedSnapshot } from "./helpers/font-preparation-view.js";

function fixture() {
  const clock = { time: 100 };
  const views = createFontPreparationViews({
    capacity: 2,
    now: () => clock.time,
  });
  onTestFinished(views.dispose);
  const identity = {
    actor: { type: "user", userId: "private-owner", id: "private-owner" },
    credentialId: "secret-credential",
    connectionId: "secret-connection",
  };
  const { review, license, state } = reviewedSnapshot(identity.actor);
  const claim = vi.fn(() => true);
  const attempt = vi.fn(() => Promise.resolve());
  const boundary = { current: () => state, claim, attempt };
  const request = {
    authenticate: () => identity,
    signal: new AbortController().signal,
  };
  const input = {
    ...request,
    preparationId: "internal-preparation",
    expiresAt: 60100,
    boundary,
  };
  const issue = async () =>
    fontPreparationViewSchema.parse(await views.issue(input));
  return {
    clock,
    views,
    identity,
    review,
    license,
    state,
    claim,
    attempt,
    boundary,
    request,
    input,
    issue,
  };
}

it("previews a source without licence data without inventing a grant", async () => {
  const f = fixture();
  f.review.entry.license = null;
  expect((await f.issue()).details.files[0]?.licenseName).toBe("-");
  expect(f.review.entry.license).toBeNull();
});

const rejected = { status: "stopped", reason: "rejected" };
it("returns only the reviewed display fields and the exact planner receipt, once", async () => {
  const f = fixture();
  const raw = await f.views.issue(f.input);
  const view = fontPreparationViewSchema.parse(raw);
  const preview = await prepareFonts(
    f.input.preparationId,
    f.boundary,
    f.input.signal,
  );
  if (typeof preview === "string") throw new Error("Expected a preview");
  expect(raw).toStrictEqual({
    status: "confirmation_required",
    reference: view.reference,
    digest: preview.digest,
    expiresAt: 60100,
    details: {
      engine: "lualatex",
      outputs: ["pdf", "svg"],
      scope: "private",
      thirdPartyRender: true,
      server: true,
      backup: true,
      restore: true,
      embedPdf: true,
      subsetPdf: true,
      selectedFiles: 0,
      batchFaces: 1,
      jobBytes: 6,
      chargedBytes: 4096,
      files: [
        {
          source: "github-releases",
          sourceVersion: "v1",
          filename: "Demo.ttf",
          version: "1",
          faces: [
            {
              index: 0,
              family: "Demo",
              style: "Regular",
              weight: 400,
              requested: true,
            },
          ],
          licenseName: "OFL",
          unpack: true,
          originalBytes: 6,
          outputBytes: 6,
          chargedBytes: 4096,
        },
      ],
    },
  });
  expect(f.claim).not.toHaveBeenCalled();
  const result = await f.views.confirm(structuredClone(view), f.request);
  expect(result).toStrictEqual({
    status: "attempted",
    publication: "unpublished",
  });
  expect(
    fontPreparationResultSchema.safeParse({ ...result, usable: true }).success,
  ).toBe(false);
  expect(await f.views.confirm(view, f.request)).toEqual(rejected);
  expect(f.attempt).toHaveBeenCalledOnce();
});

it.each([
  "connection",
  "credential",
  "actor",
  "digest",
  "expiry",
  "expired",
  "label",
  "extra",
  "input",
  "review",
  "cancel",
  "disconnect",
])("consumes or invalidates the view on %s", async (fault) => {
  const f = fixture();
  const view = await f.issue();
  const original = structuredClone(view);
  const identity = structuredClone(f.identity);
  const digest = f.state.inputDigest;
  switch (fault) {
    case "connection":
      f.identity.connectionId = "other";
      break;
    case "credential":
      f.identity.credentialId = "other";
      break;
    case "actor":
      f.identity.actor.id = f.identity.actor.userId = "other";
      break;
    case "digest":
      view.digest = "0".repeat(64);
      break;
    case "expiry":
      view.expiresAt++;
      break;
    case "expired":
      f.clock.time = view.expiresAt;
      break;
    case "label":
      defined(view.details.files[0]).licenseName = "Different";
      break;
    case "extra":
      Object.assign(defined(view.details.files[0]), { path: "private" });
      break;
    case "input":
      f.state.inputDigest = "d".repeat(64);
      break;
    case "review":
      f.license.copyright = "Changed";
      break;
    case "cancel":
      f.views.cancel(view.reference, f.request.authenticate);
      break;
    case "disconnect":
      f.views.disconnect(f.identity.connectionId);
      break;
  }
  expect(await f.views.confirm(view, f.request)).toEqual(rejected);
  Object.assign(f.identity, identity);
  f.state.inputDigest = digest;
  f.license.copyright = "https://secret.example/private";
  expect(await f.views.confirm(original, f.request)).toEqual(rejected);
  expect(f.claim).not.toHaveBeenCalled();
});

it.each([
  "automatic",
  "manual",
  "shared",
  "owner",
  "url",
  "path",
  "credential",
  "exception",
])("returns no private data or capability on %s", async (fault) => {
  const f = fixture();
  switch (fault) {
    case "automatic":
      f.state.policy = "automatic";
      break;
    case "manual":
      f.state.policy = "manual";
      break;
    case "shared":
      f.state.scope = "shared";
      break;
    case "owner":
      f.state.actor.id = f.state.actor.userId = "other";
      f.state.policy = "manual";
      break;
    case "url":
      f.license.licenseName = "https://secret.example";
      break;
    case "path":
      defined(f.review.entry.faces[0]).style = "/home/private";
      break;
    case "credential":
      f.license.licenseName = "Bearer secret";
      break;
    case "exception":
      f.boundary.current = () => {
        throw new Error("secret");
      };
      break;
  }
  expect(await f.views.issue(f.input)).toStrictEqual({
    status: "stopped",
    reason:
      fault === "manual"
        ? "manual"
        : ["url", "path", "credential"].includes(fault)
          ? "incomplete"
          : "unavailable",
  });
  expect(f.claim).not.toHaveBeenCalled();
});

it("distinguishes failed and interrupted attempts without disclosing exceptions", async () => {
  const f = fixture();
  f.attempt.mockRejectedValueOnce(new Error("https://secret.example/private"));
  expect(await f.views.confirm(await f.issue(), f.request)).toStrictEqual({
    status: "unknown",
    reason: "failed",
  });
  f.attempt.mockImplementationOnce(() => {
    f.views.disconnect(f.identity.connectionId);
    return Promise.resolve();
  });
  expect(await f.views.confirm(await f.issue(), f.request)).toStrictEqual({
    status: "unknown",
    reason: "cancelled",
  });
});

it("counts existing files and all collection faces including unrequested ones", async () => {
  const f = fixture();
  f.review.entry.filename = "Demo.ttc";
  f.review.entry.faces.push({
    index: 1,
    family: "Other",
    style: "Bold",
    postScriptName: "Other-Bold",
    weight: 700,
  });
  const files = Array.from({ length: 16 }, (_, i) => ({
    id: "font_" + i.toString(16).repeat(32),
    output: { sha256: i.toString(16).repeat(64), size: 10 },
  }));
  f.state.selected = files.slice(1);
  f.state.selectedFaceCount = 30;
  const view = await f.issue();
  expect(view.details.batchFaces).toBe(32);
  expect(defined(view.details.files[0]).faces).toMatchObject([
    { requested: true },
    { requested: false },
  ]);
  f.state.selected = files;
  expect(await f.views.issue(f.input)).toEqual({
    status: "stopped",
    reason: "unavailable",
  });
  expect(await f.views.confirm(view, f.request)).toEqual(rejected);
  expect(f.claim).not.toHaveBeenCalled();
});

it("checks the combined load even when the Job plan fits 64 MiB", async () => {
  const f = fixture();
  const size = 32 * 1024 ** 2 - f.review.output.size;
  const output = { size, sha256: "e".repeat(64) };
  f.state.selected = [{ id: "font_" + "1".repeat(32), output }];
  expect(await f.views.issue(f.input)).toEqual({
    status: "stopped",
    reason: "incomplete",
  });
  f.state.selectedFaceCount = 31;
  const view = await f.issue();
  expect(view.details).toMatchObject({
    jobBytes: 32 * 1024 ** 2,
    batchFaces: 32,
    selectedFiles: 1,
  });
  f.state.selectedFaceCount = 32;
  expect(await f.views.confirm(view, f.request)).toEqual(rejected);
  expect(await f.views.issue(f.input)).toEqual({
    status: "stopped",
    reason: "load_limit",
  });
  f.state.selectedFaceCount = 1;
  output.size++;
  expect(await f.views.issue(f.input)).toEqual({
    status: "stopped",
    reason: "load_limit",
  });
  expect(f.claim).not.toHaveBeenCalled();
});
