import { expect, it } from "vitest";
import { createEditorAssets } from "../apps/admin-web/src/editor-assets.js";

it("serves PDF worker HEAD metadata without creating a response body", async () => {
  const worker = "pdf/pdf.worker.mjs";
  const request = new Request(`https://editor.example.test/${worker}`, {
    method: "HEAD",
    headers: { "Accept-Encoding": "gzip" },
  });
  const response = await createEditorAssets().serve(worker, request);
  const body = response.body;
  // Release any stream opened by a regression before failing the assertion.
  await body?.cancel();
  expect(response.status).toBe(200);
  expect(body).toBeNull();
});
