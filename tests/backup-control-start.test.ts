import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  const writeState = vi
    .fn<(path: string, state: object) => Promise<void>>()
    .mockResolvedValue();
  const options = {
    startWaiting,
    writeState,
    receiptPath: "/nonexistent/receipt.json",
  };
  await handleBackupRequest("status\n", options);
  await handleBackupRequest("verify\n", options);
  expect(startWaiting).not.toHaveBeenCalled();
  expect(writeState).not.toHaveBeenCalled();
  systemctl.mockClear();
  await expect(handleBackupRequest("create\n", options)).resolves.toMatchObject(
    {
      backup: { active: "activating" },
    },
  );
  expect(systemctl.mock.calls[0]?.[1]).toEqual([
    "--no-block",
    "start",
    "latex-renderer-backup.service",
  ]);
  expect(startWaiting).toHaveBeenCalledOnce();
  // A backup records its wait before it reads the request, so the signal comes last.
  expect(writeState).toHaveBeenCalledWith("/nonexistent/requested.json", {
    requestedAt: expect.any(String) as string,
  });
  const [started, recorded, signaled] = [
    systemctl,
    writeState,
    startWaiting,
  ].map((mock) => mock.mock.invocationCallOrder[0] ?? NaN) as [
    number,
    number,
    number,
  ];
  expect(started).toBeLessThan(recorded);
  expect(recorded).toBeLessThan(signaled);

  using log = vi.spyOn(console, "error").mockImplementation(() => {});
  writeState.mockRejectedValueOnce(new Error("Read-only file system"));
  await handleBackupRequest("create\n", options);
  expect(log).toHaveBeenCalledOnce();
  expect(startWaiting).toHaveBeenCalledTimes(2);
});
it.each(["create", "verify"])(
  "pairs %s receipts by systemd invocation, even after the service has exited",
  async (type) => {
    const root = await mkdtemp(join(tmpdir(), "backup-events-"));
    const id = "a".repeat(32),
      other = "b".repeat(32);
    const status = () =>
      handleBackupRequest("status\n", {
        receiptPath: join(root, "latest.json"),
      });
    try {
      const marker = (key: string, result: string) =>
        writeFile(join(root, `audit-${type}-${key}-${result}`), "");
      await marker(id, "start");
      await marker(other, "success");
      // A start without a result stays visible, a result without a start does not.
      expect(await status()).toMatchObject({
        auditOperations: [
          { id: "backup_" + type + "_" + id, status: "unconfirmed" },
        ],
      });
      await marker(id, "exit-code");
      await marker(other, "start");
      const value = await status();
      expect(value).toMatchObject({
        auditOperations: expect.arrayContaining([
          expect.objectContaining({
            type,
            id: "backup_" + type + "_" + id,
            status: "failed",
          }),
          expect.objectContaining({
            type,
            id: "backup_" + type + "_" + other,
            status: "succeeded",
          }),
        ]) as unknown,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
