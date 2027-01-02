import { beforeEach, expect, it, vi } from "vitest";
import { handleBackupRequest } from "../deploy/scripts/backup-control.mjs";

const { command, waiting } = vi.hoisted(() => ({
  command: vi.fn<(file: string, args: string[]) => string>(),
  waiting: vi.fn<() => { work: string }[]>(),
}));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFileSync: command,
}));
vi.mock("../deploy/scripts/management-work.mjs", async (original) => ({
  ...(await original<typeof import("../deploy/scripts/management-work.mjs")>()),
  waitingWork: waiting,
}));

const stamp = "2030-01-01T02:27:43.000Z";
const scheduled =
  "LoadState=loaded\nUnitFileState=enabled\nActiveState=active\nNextElapseUSecRealtime=Tue 2030-01-01 02:27:43 UTC\n";
const status = () =>
  handleBackupRequest("status\n", {
    receiptPath: "/nonexistent/latest.json",
    now: new Date("2029-01-01T00:00:00Z"),
  });
let jobs = "";
const timers = new Map<string, string | Error>();
beforeEach(() => {
  jobs = "";
  waiting.mockReturnValue([]);
  timers.clear();
  command.mockImplementation((_file, args) => {
    if (args[0] === "list-jobs") return jobs;
    const unit = args.at(-1) ?? "";
    if (unit.endsWith(".service"))
      return "ActiveState=inactive\nResult=success\n";
    if (!args.join().includes("NextElapseUSecRealtime")) return "";
    const value = timers.get(unit) ?? scheduled;
    if (value instanceof Error) throw value;
    return value;
  });
});

it("reads the next backup time using the four permitted timer properties", async () => {
  expect(await status()).toMatchObject({ nextBackupAt: stamp });
  expect(
    command.mock.calls.map(([file, args]) => [file, ...args]),
  ).toContainEqual([
    "/usr/bin/systemctl",
    "show",
    "--property=LoadState,UnitFileState,ActiveState,NextElapseUSecRealtime",
    "latex-renderer-backup.timer",
  ]);
});

it.each([
  scheduled.replace("enabled", "disabled"),
  scheduled.replace("enabled", "masked-runtime"),
  "LoadState=masked\n",
  "LoadState=not-found\n",
  Object.assign(new Error("missing"), { stdout: "LoadState=not-found\n" }),
  scheduled.replace("ActiveState=active", "ActiveState=inactive"),
  scheduled.replace("ActiveState=active", "ActiveState=failed"),
])("reports an unscheduled verification timer for %s", async (value) => {
  timers.set("latex-renderer-backup-verify.timer", value);
  expect(await status()).toMatchObject({
    nextBackupAt: stamp,
    nextRuns: { backup: stamp, verification: null, cleanup: stamp },
  });
});

it.each([
  new Error("unavailable"),
  "",
  scheduled.replace("2030-01-01", "2030-02-31"),
  scheduled.replace("Tue 2030-01-01 02:27:43 UTC", "n/a"),
])(
  "omits unreadable times without losing service status for %s",
  async (value) => {
    timers.set("latex-renderer-backup.timer", value);
    timers.set(
      "latex-renderer-cleanup.timer",
      scheduled.replace("02:27:43", "03:04:00"),
    );
    const result = await status();
    expect(result).toMatchObject({
      backup: { active: "inactive" },
      nextRuns: { verification: stamp, cleanup: "2030-01-01T03:04:00.000Z" },
    });
    expect(result).toHaveProperty("nextRuns.backup", undefined);
    expect(result).not.toHaveProperty("nextBackupAt");
  },
);

it("prioritizes deferred work and queued starts over calendar times", async () => {
  waiting.mockReturnValue([{ work: "backup" }, { work: "cleanup_follow_up" }]);
  jobs = "  42 latex-renderer-backup-verify.service start waiting\n";
  expect(await status()).toMatchObject({
    nextBackupAt: stamp,
    nextRuns: {
      backup: "waiting",
      verification: "waiting",
      cleanup: "waiting",
    },
  });
  waiting.mockReturnValue([{ work: "image_cleanup" }]);
  jobs = "42 latex-renderer-backup-verify.service start running\n";
  expect(await status()).toMatchObject({
    nextBackupAt: stamp,
    nextRuns: { backup: stamp, verification: stamp, cleanup: stamp },
  });
});

it.each([
  [scheduled.replace("enabled", "disabled"), null],
  [scheduled.replace("2030", "2020"), stamp.replace("2030", "2020")],
  [scheduled.replace(" UTC", " JST"), undefined],
  [new Error("unsupported host command"), undefined],
] as const)(
  "never estimates a time from another timer or the wait for %s",
  async (timer, run) => {
    timers.set("latex-renderer-backup.timer", timer);
    const idle = await status();
    expect(idle).toHaveProperty("nextRuns.backup", run);
    expect(idle).not.toHaveProperty("nextBackupAt");
    jobs = "42 latex-renderer-backup.service start waiting\n";
    const queued = await status();
    expect(queued).toHaveProperty("nextRuns.backup", "waiting");
    expect(queued).not.toHaveProperty("nextBackupAt");
  },
);
