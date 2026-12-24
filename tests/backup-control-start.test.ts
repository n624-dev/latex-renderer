import { execFileSync } from "node:child_process";
import { expect, it, vi } from "vitest";
import { handleBackupRequest } from "../deploy/scripts/backup-control.mjs";

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFileSync: vi.fn(() => "ActiveState=activating\nResult=success\n"),
}));

it("starts a waiting scheduled backup when an administrator creates one", async () => {
  const systemctl = vi.mocked(execFileSync);
  const startWaiting = vi.fn(() => true);
  const options = { startWaiting, receiptPath: "/nonexistent/receipt.json" };
  await handleBackupRequest("status\n", options);
  await handleBackupRequest("verify\n", options);
  expect(startWaiting).not.toHaveBeenCalled();
  systemctl.mockClear();
  await expect(handleBackupRequest("create\n", options)).resolves.toMatchObject({
    backup: { active: "activating" },
  });
  expect(systemctl.mock.calls[0]?.[1]).toEqual(["--no-block", "start", "latex-renderer-backup.service"]);
  expect(startWaiting).toHaveBeenCalledOnce();
  expect(startWaiting.mock.invocationCallOrder[0]).toBeGreaterThan(systemctl.mock.invocationCallOrder[0] ?? Infinity);
});
