import { afterEach, expect, it, vi } from "vitest";
import { createJobs } from "../apps/admin-web/src/browser/admin/jobs.js";
import type { AdminView } from "../apps/admin-web/src/browser/admin/view.js";
import { adminView, documentWith } from "./helpers/admin-view.js";

afterEach(() => vi.unstubAllGlobals());

it("opens the new administrator Job using the retry route's id response", async () => {
  type RetryDialog = {
    reload: boolean;
    onSubmit: () => Promise<unknown>;
    afterSuccess: (result: unknown) => void;
  };
  const dialogs: RetryDialog[] = [];
  const response = { id: "job_new", retryOfJobId: "job_original" },
    request = vi.fn((path: string) =>
      Promise.resolve(path === "/jobs" ? { items: [] } : response),
    ),
    assign = vi.fn();
  vi.stubGlobal("location", { search: "", assign });
  vi.stubGlobal("crypto", { randomUUID: () => "fixture-idempotency-key" });
  vi.stubGlobal(
    "document",
    documentWith(() => ({ onsubmit: null })),
  );
  await createJobs(
    adminView(request, {
      bindAction(selector, handler) {
        if (selector === "[data-j-retry]")
          handler({ dataset: { jRetry: "job_original" } } as never);
      },
      confirmDialog: ((value: RetryDialog) => {
        dialogs.push(value);
      }) as unknown as AdminView["confirmDialog"],
    }),
  ).jobs();
  const dialog = dialogs[0];
  if (!dialog) throw new Error("Missing retry confirmation");
  expect(dialog.reload).toBe(false);
  const result = await dialog.onSubmit();
  expect(request).toHaveBeenLastCalledWith("/jobs/job_original/retry", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": "fixture-idempotency-key",
    },
    body: "{}",
  });
  dialog.afterSuccess(result);
  expect(assign).toHaveBeenCalledExactlyOnceWith("/admin/jobs/?job=job_new");
});
