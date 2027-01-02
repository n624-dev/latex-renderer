import {
  terminalIO,
  targetRows,
  alignColumns,
  writeReviewFields,
  localDate,
  chooseTerminal,
} from "../../../packages/server-setup-core/src/terminal-picker.mjs";
import { Command } from "commander";
import { expect, it, vi } from "vitest";
import { AppError } from "@latex-renderer/shared";
import { terminalWidth } from "../../../packages/server-setup-core/src/text-view.mjs";
import { configureTargetSelection, reviewRetention } from "./targets.js";
import { back, exit, navigation, type Run } from "./picker.js";
import { PassThrough } from "node:stream";
import { readMenuAnswer, type MenuTerminal } from "./menu-terminal.js";
import { pageOf, selectable } from "./menu-results.js";

const createdAt = "2026-12-31T03:30:00Z";
const job = {
  createdAt,
  id: "job_123456",
  status: "succeeded",
  documentName: "報告書",
};
const failed = {
  ...job,
  status: "failed",
  stages: {
    pdf: { status: "succeeded" },
    svg: { status: "failed", attempt: 7 },
  },
};
const page = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
});
function fixture(
  answers: (string | null | undefined)[],
  run: Run = () => Promise.resolve(page([job])),
  interactive = true,
) {
  const lines: string[] = [];
  const io: MenuTerminal = {
    columns: 18,
    write: (line) => lines.push(line),
    ask: (move) => {
      const answer = answers.shift();
      if (answer === "down" || answer === "up") {
        if (!move) throw Error("No choice");
        lines.push(move(answer === "down" ? 1 : -1));
        return Promise.resolve("");
      }
      return Promise.resolve(answer);
    },
  };
  const action = vi.fn();
  const program = new Command()
    .exitOverride()
    .configureOutput({ writeErr: () => {} });
  const jobs = program.command("jobs");
  jobs.command("delete <id>").requiredOption("--yes").action(action);
  jobs
    .command("download <id>")
    .option("--pdf-only")
    .option("--preview-page <pages...>")
    .action(action);
  const projects = program.command("projects");
  projects.command("render <project-id> <revision-id>").action(action);
  projects
    .command("cleanup <project-id> <revision-ids...>")
    .requiredOption("--plan-hash <hash>")
    .requiredOption("--yes")
    .action(action);
  projects.command("cleanup-status <project-id> <plan-hash>").action(action);
  projects
    .command("set-retention <project-id> <change> [revision-id] [job-id]")
    .option("--plan-hash <hash>")
    .action(action);
  projects.command("delete <id>").requiredOption("--yes").action(action);
  program.command("source").command("download <id>").action(action);
  const read = vi.fn(run);
  configureTargetSelection(program, interactive, (resolve) =>
    resolve(io, read, "ZIP"),
  );
  return {
    action,
    lines,
    read,
    io,
    parse: (...args: string[]) => program.parseAsync(args, { from: "user" }),
  };
}
it("keeps explicit IDs, --yes and unattended parsing independent of target selection", async () => {
  const f = fixture([]);
  await f.parse("jobs", "delete", "id", "--yes");
  expect(f.action.mock.calls[0]?.[0]).toBe("id");
  await expect(f.parse("jobs", "delete", "id")).rejects.toMatchObject({
    code: "commander.missingMandatoryOptionValue",
  });
  expect(f.action).toHaveBeenCalledOnce();
  expect(f.read).not.toHaveBeenCalled();
  const non = fixture([], undefined, false);
  await expect(non.parse("jobs", "download")).rejects.toMatchObject({
    code: "commander.missingArgument",
  });
  expect(non.read).not.toHaveBeenCalled();
});
it("filters by connection, stage, attempt and operation", () => {
  const rows = pageOf(
    "jobs list",
    page([
      job,
      failed,
      { ...job, status: "queued" },
      {
        ...failed,
        stages: { ...failed.stages, svg: { status: "failed", attempt: 8 } },
      },
      { ...job, detailAccess: "different_connection" },
      { ...job, status: "expired", detailAccess: "expired", revisionId: null },
    ]),
  ).rows;
  for (const [operation, expected] of Object.entries({
    cancel: [2],
    download: [0, 1, 3],
    retry: [0, 1, 3, 5],
    "retry-svg": [1],
    get: [0, 1, 2, 3],
    manifest: [0, 1, 2, 3],
    delete: [0, 1, 3],
  }))
    expect(
      rows.flatMap((row, i) => (selectable(row, operation) ? [i] : [])),
    ).toEqual(expected);
});
it("uses arrows on later pages and distinguishes untitled jobs on a narrow terminal", async () => {
  vi.stubEnv("NO_COLOR", "1");
  try {
    const f = fixture(["1", "down"], (_cmd, _args, options) =>
      Promise.resolve(
        options?.length
          ? page([job, { ...job, id: "job_654321", documentName: "" }])
          : page([{ ...job, status: "queued" }], "opaque"),
      ),
    );
    await f.parse("jobs", "download");
    expect(f.read.mock.calls[1]).toEqual([
      "jobs list",
      [],
      ["--cursor=opaque"],
    ]);
    expect(f.action.mock.calls[0]?.[0]).toBe("job_654321");
    expect(f.lines.join("")).toContain("> 2. Untitled");
    expect(f.lines.join("")).not.toContain("job_654321");
    expect(f.lines.join("")).not.toContain("\u001b");
    expect(f.lines.every((line) => terminalWidth(line) <= 18)).toBe(true);
  } finally {
    vi.unstubAllEnvs();
  }
});
it("selects the project before its revision and uses an explicit parent directly", async () => {
  const run: Run = (cmd) =>
    Promise.resolve(
      cmd === "projects list"
        ? page([{ id: "p", updatedAt: createdAt, displayName: "Notes" }])
        : {
            id: "p",
            updatedAt: createdAt,
            displayName: "Notes",
            revisionCount: 1,
            revisions: [
              { id: "r", createdAt, displayName: "版", revisionNumber: 1 },
            ],
            revisionsNextCursor: null,
          },
    );
  for (const args of [[], ["p"]]) {
    const f = fixture(["", ""], run);
    await f.parse("projects", "render", ...args);
    expect(f.read.mock.calls.at(-1)).toEqual(["projects get", ["p"], []]);
    expect(f.read).toHaveBeenCalledTimes(args.length ? 1 : 2);
    expect(f.action.mock.calls[0]?.slice(0, 2)).toEqual(["p", "r"]);
  }
});
it("confirms the project name after selection and before deletion", async () => {
  const f = fixture(["", "n"], () =>
    Promise.resolve(
      page([{ id: "project-id", displayName: "Notes", updatedAt: createdAt }]),
    ),
  );
  await expect(f.parse("projects", "delete")).rejects.toBe(back);
  expect(f.action).not.toHaveBeenCalled();
  expect(f.lines.join("\n")).not.toMatch(/[ \t]+$/m);
  expect(f.lines.join(" ")).toContain(
    "ZIP Delete Notes (" +
      localDate(createdAt, "en") +
      ")? This cannot be undone. [y/N]",
  );
  expect(f.lines.join("")).not.toContain("project-id");
});
it("never treats selection or --yes as confirmation of a picked target", async () => {
  for (const answer of [
    "",
    "n",
    "yes",
    "Y",
    "y ",
    " y",
    null,
    undefined,
    "y",
  ]) {
    const f = fixture(["", answer]);
    const result = f.parse("jobs", "delete", "--yes");
    if (answer === "y") await result;
    else await expect(result).rejects.toBe(answer === null ? exit : back);
    expect(f.action).toHaveBeenCalledTimes(answer === "y" ? 1 : 0);
    expect(f.lines.join("\n")).not.toMatch(/[ \t]+$/m);
    expect(f.lines.join(" ")).toContain(
      "Delete 報告書 (" +
        localDate(createdAt, "en") +
        ")? This cannot be undone. [y/N]",
    );
    expect(f.lines.join("")).not.toContain("job_123456");
  }
});
it("allows manual entry on denial, and never submits on an empty list or lost connection", async () => {
  const f = fixture(["1", "source-id"], () =>
    Promise.reject(new AppError("FORBIDDEN", "Denied", 403)),
  );
  await f.parse("source", "download");
  expect(f.action.mock.calls[0]?.[0]).toBe("source-id");
  expect(f.lines.join("")).toContain("No permission");
  const empty = fixture([undefined], () => Promise.resolve(page([])));
  await expect(empty.parse("jobs", "download")).rejects.toBe(back);
  expect(empty.lines).toContain("None");
  expect(empty.action).not.toHaveBeenCalled();
  const lost = fixture(["1", "y"], (_cmd, _args, opts) =>
    opts?.length
      ? Promise.reject(Error("offline"))
      : Promise.resolve(page([], "more")),
  );
  await expect(lost.parse("jobs", "delete")).rejects.toThrow("offline");
  expect(lost.action).not.toHaveBeenCalled();
});
it("wraps up and preserves numeric choices", async () => {
  const { io, read } = fixture(["up", "2"]);
  const { choose } = navigation(io, read);
  await expect(choose("A", ["one", "two"])).rejects.toBe(back);
  expect(await choose("A", ["one", "two"])).toBe(1);
});

it.each([
  ["\u001b[B\r", 1],
  ["\u001b[A\u001b[A\r", 2],
  ["2\r", 1],
  ["\u001b", -1],
  ["\u0003", -2],
] as const)(
  "handles terminal input %j and releases the terminal",
  async (keys, expected) => {
    const input = new PassThrough();
    const output = new PassThrough();
    const { choose } = navigation(
      { write: () => {}, ask: (move) => readMenuAnswer(input, output, move) },
      vi.fn(),
    );
    const choice = choose("Test", ["A", "B", "C"]);
    input.write(keys);
    if (expected === -2) await expect(choice).rejects.toBe(exit);
    else if (expected === -1) await expect(choice).rejects.toBe(back);
    else expect(await choice).toBe(expected);
    expect(input.listenerCount("keypress")).toBe(0);
    expect(input.isPaused()).toBe(true);
  },
);

it("aligns visible cells and extends only colliding suffixes after sanitization", () => {
  const { labels, targets } = targetRows(
    [
      {
        id: "job_foo123456",
        name: "報告書.tex",
        date: createdAt,
        details: ["変換成功"],
      },
      {
        id: "job_bar123456",
        name: "報告書\x1b[2J.tex",
        date: createdAt.replace("00Z", "01Z"),
        details: ["変換成功"],
      },
      {
        id: "job_unique",
        name: "報告書.tex",
        date: createdAt.replace("03:", "04:"),
        details: ["失敗"],
      },
      {
        id: "job_other",
        name: "a\u202e\nb",
        date: createdAt,
        details: ["失敗"],
      },
    ],
    "ja",
  );
  expect(targets[0]).toMatch(/\[o123456\]$/);
  expect(targets[1]).toMatch(/\[r123456\]$/);
  expect(labels.slice(2).join("")).not.toMatch(/\[|unique|other/);
  expect(labels.join("")).not.toMatch(/\p{Cc}|\p{Cf}/u);
  expect(
    new Set(
      labels.map((line) => terminalWidth(line.split(/変換成功|失敗/)[0] ?? "")),
    ).size,
  ).toBe(1);
});

it("scrolls in both directions within a narrow viewport without changing numeric choices", async () => {
  const items = Array.from({ length: 60 }, (_, i) => "文書 " + String(i + 1));
  const frames: string[][] = [[]];
  let frame = frames[0] ?? [];
  const io: MenuTerminal = {
    columns: 16,
    rows: 8,
    write: (line) => frame.push(line),
    redraw: (height) => {
      expect(height).toBe(frame.length);
      frame = [];
      frames.push(frame);
    },
    ask: (move) => {
      if (!move) throw Error();
      for (let i = 0; i < 55; i++) move(1);
      move(-1);
      return Promise.resolve("12");
    },
  };
  expect(await chooseTerminal(io, "選択", items, "戻る", "ja")).toBe(11);
  expect(frames).toHaveLength(57);
  for (const lines of frames) {
    expect(lines.length).toBeLessThan(8);
    expect(lines.every((line) => terminalWidth(line) <= 16)).toBe(true);
    expect(lines.filter((line) => line.startsWith("> "))).toHaveLength(1);
  }
  expect(frames.at(-2)).toContain("> 56. 文書 56");
  expect(frame).toContain("> 55. 文書 55");
});

it.each(["enter", "escape", "interrupt", "eof", "error", "output", "redraw"])(
  "restores raw mode and listeners on %s",
  async (mode) => {
    const input = Object.assign(new PassThrough(), {
      isRaw: false,
      setRawMode(value: boolean) {
        this.isRaw = value;
      },
    });
    const output = Object.assign(new PassThrough(), { columns: 28, rows: 8 });
    const io = terminalIO(input, output);
    let text = "";
    output.on("data", (chunk: Buffer) => {
      text += chunk.toString();
    });
    if (mode === "redraw")
      io.redraw = () => {
        throw Error("redraw failed");
      };
    const result = chooseTerminal(io, "Test", ["a", "b"], "Back");
    expect(input.isRaw).toBe(true);
    if (mode === "output") output.emit("error", Error("write failed"));
    else if (mode === "error") input.destroy(Error("read failed"));
    else if (mode === "eof") input.end();
    else
      input.write(
        mode === "escape" ? "\x1b" : mode === "interrupt" ? "\x03" : "\x1b[B\r",
      );
    if (mode === "output" || mode === "error" || mode === "redraw")
      await expect(result).rejects.toThrow("failed");
    else if (mode === "interrupt") await expect(result).rejects.toBe(exit);
    else
      expect(await result).toBe(
        mode === "enter" ? 1 : mode === "eof" ? null : undefined,
      );
    if (mode === "enter") {
      expect(text).toContain("> 1. a\n  2. b");
      expect(text).toContain("\x1b[7A\x1b[J");
      expect(text).toContain("  1. a\n> 2. b");
    }
    expect(input.listenerCount("keypress")).toBe(0);
    expect(output.listenerCount("error")).toBe(0);
    expect(input.isRaw).toBe(false);
  },
);

it("erases the frame and each wrapped invalid number or alias before retrying", async () => {
  const answers = ["99", "abcd界界界", "界界界界界界界界", "second"];
  const rows: number[] = [];
  let count = 0;
  const io: MenuTerminal = {
    columns: 5,
    rows: 7,
    write: (line) => {
      expect(terminalWidth(line)).toBeLessThanOrEqual(5);
      count++;
    },
    redraw: (n) => {
      rows.push(n - count);
      count = 0;
    },
    ask: (move) => {
      expect(move?.(0)).toBe("");
      return Promise.resolve(answers.shift());
    },
  };
  expect(
    await chooseTerminal(io, "選択", ["A", "B"], "戻る", "ja", [
      "first",
      "second",
    ]),
  ).toBe(1);
  expect(rows).toEqual([1, 3, 4]);
});

it.each(["\x1b", "\x03", "EOF"])(
  "cancels text, defaults and confirmations on %j",
  async (key) => {
    for (const confirm of [false, true]) {
      const input = new PassThrough();
      const nav = navigation(terminalIO(input, new PassThrough()), vi.fn());
      const result = confirm
        ? nav.confirm("Apply")
        : nav.ask("File", "main.tex");
      if (key === "EOF") input.end("y");
      else input.write("y" + key);
      await expect(result).rejects.toBe(key === "\x1b" ? back : exit);
      expect(input.listenerCount("keypress")).toBe(0);
    }
  },
);

it("uses readline's actual input rows across invalid entries and arrow recovery", async () => {
  const input = new PassThrough();
  const output = Object.assign(new PassThrough(), { columns: 10, rows: 20 });
  const io = terminalIO(input, output);
  const frames: number[] = [];
  let count = 0;
  const write = io.write;
  io.write = (line) => {
    count++;
    write(line);
  };
  io.redraw = (height) => {
    frames.push(height - count);
    count = 0;
  };
  const ask = io.ask;
  const keys = ["99\r", "界界界界界界界界界界界\r", "bad\r", "\x1b[B\r"];
  io.ask = (move) => {
    const pending = ask(move);
    const key = keys.shift();
    if (!key) throw Error("extra read");
    input.write(key);
    return pending;
  };
  expect(
    await chooseTerminal(io, "Pick", ["A", "B"], "Back", "en", ["a", "b"]),
  ).toBe(1);
  expect(frames).toEqual([1, 3, 1, 0]);
  expect(input.listenerCount("keypress")).toBe(0);
});

it.each(["jobs list", "projects jobs"])(
  "requires usable outputs for %s",
  (command) => {
    const rows = pageOf(
      command,
      page([
        ...[
          { status: "expired" },
          { status: "deleting" },
          { status: "deleted" },
          { detailAccess: "expired" },
          { artifactsAvailable: false },
          { expiredAt: "2001-01-01" },
          { retentionExpiresAt: "2001-01-01" },
          { retention: { state: "timed", deadline: "2001-01-01" } },
          { artifacts: [], previews: [] },
          { status: "running", retentionExpiresAt: "2001-01-01" },
        ].map((change) => ({ ...failed, ...change })),
        { ...failed, retention: { state: "none", deadline: null } },
        { ...failed, status: "running" },
        {
          ...job,
          status: "failed",
          artifactsAvailable: true,
          pdfAvailable: false,
        },
      ]),
    ).rows;
    for (const [operation, indices] of Object.entries({
      download: [10, 11, 12],
      "retry-svg": [10],
      compare: [10, 11],
      pin: [10],
      hours: [10],
      inherit: [10],
    }))
      expect(
        rows.flatMap((entry, i) => (selectable(entry, operation) ? [i] : [])),
      ).toEqual(indices);
  },
);
it("stops at a repeated cursor on a filtered page", async () => {
  const f = fixture(["1"], () =>
    Promise.resolve(page([{ ...job, status: "expired" }], "again")),
  );
  await expect(f.parse("jobs", "download")).rejects.toBe(back);
  expect(f.read).toHaveBeenCalledTimes(2);
  expect(f.action).not.toHaveBeenCalled();
});

it.each([{ flags: ["--pdf-only"] }, { flags: ["--preview-page", "1"] }])(
  "requires a PDF for $flags",
  async ({ flags }) => {
    const f = fixture(["1"], () =>
      Promise.resolve(
        page([
          {
            ...failed,
            id: "logs",
            artifactsAvailable: true,
            pdfAvailable: false,
          },
          job,
        ]),
      ),
    );
    await f.parse("jobs", "download", ...flags);
    expect(f.action.mock.calls[0]?.[0]).toBe(job.id);
  },
);

it("does not restore an unavailable recent source after filtering", async () => {
  const f = fixture(["1"], () =>
    Promise.resolve(
      page(
        ["expired", "ready"].map((availability) => ({
          id: availability,
          availability,
          matchedPath: availability + ".tex",
          createdAt,
          size: 1,
        })),
      ),
    ),
  );
  const nav = navigation(f.io, f.read);
  nav.remember("Source", { id: "expired", label: "old.tex" });
  expect(await nav.pick("Source", [], [], undefined, "source download")).toBe(
    "ready",
  );
  expect(f.lines.join("")).not.toContain("old.tex");
});

const hash = "b".repeat(64);
const cleanupPlan = {
  projectId: "project_p",
  planHash: hash,
  entries: [{ revisionId: "r", reasons: [] }],
  estimatedSourceBytes: 5,
  sharedSourceBytes: 2,
};
it("plans the chosen revisions and passes only the confirmed hash to cleanup", async () => {
  const f = fixture(["1", "1", "n", "y"], (command) => {
    if (command === "projects list")
      return Promise.resolve(
        page([
          {
            id: "project_p",
            displayName: "Report",
            updatedAt: createdAt,
            revisionCount: 2,
          },
        ]),
      );
    if (command === "projects get")
      return Promise.resolve({
        id: "project_p",
        displayName: "Report",
        updatedAt: createdAt,
        revisions: [
          { id: "r", displayName: "Chapter", createdAt, revisionNumber: 1 },
        ],
        revisionsNextCursor: null,
      });
    return Promise.resolve(cleanupPlan);
  });
  await f.parse("projects", "cleanup");
  expect(f.read.mock.calls.at(-1)?.slice(0, 2)).toEqual([
    "projects plan-cleanup",
    ["project_p", "r"],
  ]);
  expect(f.lines.join("")).toContain("Chapter");
  expect(f.lines.join("")).toContain(hash);
  expect(f.action.mock.calls[0]?.slice(0, 3)).toEqual([
    "project_p",
    ["r"],
    { planHash: hash, yes: true },
  ]);
});
it.each(["", "n", null, undefined])(
  "never treats --yes as consent to a new cleanup (%j)",
  async (answer) => {
    const f = fixture([answer], () => Promise.resolve(cleanupPlan));
    await expect(
      f.parse("projects", "cleanup", "project_p", "r", "--yes"),
    ).rejects.toBe(answer === null ? exit : back);
    expect(f.read).toHaveBeenCalledOnce();
    expect(f.action).not.toHaveBeenCalled();
  },
);
it.each([
  { projectId: "other" },
  { planHash: "short" },
  { entries: [] },
  { entries: [{ revisionId: "other", reasons: [] }] },
  { entries: [{ revisionId: "r", reasons: ["protected"] }] },
])("does not submit an invalid or blocked plan %j", async (change) => {
  const f = fixture(["y"], () =>
    Promise.resolve({ ...cleanupPlan, ...change }),
  );
  await expect(
    f.parse("projects", "cleanup", "project_p", "r"),
  ).rejects.toBeDefined();
  expect(f.action).not.toHaveBeenCalled();
});
it("does not pair a supplied hash with picked targets or guess a receipt", async () => {
  for (const args of [
    ["cleanup", "project_p", "--plan-hash", hash, "--yes"],
    ["set-retention", "project_p", "pin", "r", "--plan-hash", hash],
    ["cleanup-status", "project_p"],
  ]) {
    const f = fixture(["1", "y"]);
    await expect(f.parse("projects", ...args)).rejects.toMatchObject({
      code: "commander.missingArgument",
    });
    expect(f.read).not.toHaveBeenCalled();
    expect(f.action).not.toHaveBeenCalled();
  }
  const direct = fixture([]);
  await direct.parse(
    "projects",
    "cleanup",
    "project_p",
    "r",
    "s",
    "--plan-hash",
    hash,
    "--yes",
  );
  expect(direct.read).not.toHaveBeenCalled();
  expect(direct.action.mock.calls[0]?.slice(0, 2)).toEqual([
    "project_p",
    ["r", "s"],
  ]);
  const script = fixture([], undefined, false);
  await expect(
    script.parse("projects", "cleanup", "project_p", "r", "--yes"),
  ).rejects.toMatchObject({ code: "commander.missingMandatoryOptionValue" });
  expect(script.action).not.toHaveBeenCalled();
});
it("uses the availability flag before historical stages and keeps expiry checks", () => {
  const rows = pageOf(
    "jobs list",
    page([
      { ...job, status: "failed", pdfAvailable: true },
      { ...failed, pdfAvailable: false },
      { ...job, status: "expired", pdfAvailable: true },
      { ...job, status: "deleting", pdfAvailable: true },
      {
        ...job,
        status: "timeout",
        pdfAvailable: true,
        retentionExpiresAt: "2000-01-01",
      },
      {
        ...job,
        status: "failed",
        pdfAvailable: true,
        artifactsAvailable: false,
      },
    ]),
  ).rows;
  for (const op of ["download-pdf", "compare", "pin", "mark-final"])
    expect(rows.map((row) => selectable(row, op))).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
});
const projectId = "project_" + "a".repeat(32);
const policy = {
  projectId,
  mode: "timed",
  immediate: false,
  keptJobs: [],
  nextCursor: null,
  plan: {
    change: "hours",
    proposedHours: 36,
    immediate: false,
    target: null,
    expiresOnRelease: false,
    planHash: hash,
  },
};
it.each(["y", "n", "", undefined, null])(
  "applies exactly the displayed retention preview only on y (%j)",
  async (answer) => {
    const f = fixture([answer]);
    const send = vi
      .fn<Parameters<typeof reviewRetention>[3]>()
      .mockResolvedValue(policy);
    const request = { change: "hours", hours: 36 };
    const result = reviewRetention(f.io, projectId, request, send);
    if (answer === "y") {
      await result;
      expect(send.mock.calls).toEqual([
        [{ projectId, ...request }],
        [{ projectId, ...request, planHash: hash }],
      ]);
    } else {
      await expect(result).rejects.toBe(back);
      expect(send).toHaveBeenCalledOnce();
    }
    expect(f.lines.join("")).toContain(projectId);
    expect(f.lines.join("")).toContain("36");
    expect(f.lines.join("")).not.toContain(hash);
  },
);
it("does not apply a different retention proposal", async () => {
  const f = fixture(["y"]);
  const send = vi.fn(() => Promise.resolve(policy));
  await expect(
    reviewRetention(f.io, projectId, { change: "hours", hours: 48 }, send),
  ).rejects.toThrow();
  expect(send).toHaveBeenCalledOnce();
});

it("propagates retention conflicts without replanning or retrying", async () => {
  const f = fixture(["y", "y"]);
  const conflict = new AppError("RETENTION_CHANGED", "changed", 409);
  const send = vi
    .fn()
    .mockResolvedValueOnce(policy)
    .mockRejectedValueOnce(conflict);
  await expect(
    reviewRetention(f.io, projectId, { change: "hours", hours: 36 }, send),
  ).rejects.toBe(conflict);
  expect(send).toHaveBeenCalledTimes(2);
});
it("checks manifest and final selection ownership before reusing values", async () => {
  const f = fixture([], () =>
    Promise.resolve({
      jobId: "other",
      pdfSha256: hash,
      projectId: "other",
      selectionRevision: "token",
    }),
  );
  const nav = navigation(f.io, f.read);
  await expect(nav.pdfHash("job")).rejects.toThrow();
  await expect(nav.currentSelection(projectId)).rejects.toThrow();
});

it("uses the local year and removes only constant optional columns", () => {
  const year = new Date().getFullYear();
  expect(localDate(String(year) + "-03-04T12:30:00", "ja")).toBe(
    "3月4日 12:30",
  );
  expect(localDate(String(year - 1) + "-03-04T12:30:00", "ja")).toBe(
    String(year - 1) + "年3月4日 12:30",
  );
  const rows = [
    { id: "a", name: "報告書", details: ["Done", "same"] },
    { id: "b", name: "B", details: ["Failed", "same"] },
  ];
  expect(targetRows(rows, "en").labels).toEqual([
    "報告書  Done",
    "B       Failed",
  ]);
  expect(targetRows(rows.slice(0, 1), "en").labels).toEqual(["報告書"]);
  const restricted = rows.map((row) => ({
    ...row,
    annotation: "Other connection",
  }));
  expect(targetRows(restricted, "en").labels).toEqual([
    "報告書  Other connection  Done",
    "B  Other connection       Failed",
  ]);
  expect(targetRows(restricted.slice(0, 1), "en").labels).toEqual([
    "報告書  Other connection",
  ]);
  expect(
    alignColumns([
      ["one", "Jan 5", "32 B"],
      ["two", "Jan 6", "32 B"],
    ]),
  ).toEqual(["one  Jan 5", "two  Jan 6"]);
});
it.each([40, 80])(
  "isolates untrusted text on every wrapped field line at %i cells",
  (columns) => {
    const lines: string[] = [];
    writeReviewFields({ columns, write: (line) => lines.push(line) }, [
      ["名前", "長".repeat(41) + "\n  権限  owner\r\x1b[2J\u202e\u2069שלום"],
      ["権限", "利用者"],
    ]);
    expect(lines.every((line) => terminalWidth(line) <= columns)).toBe(true);
    expect(lines.filter((line) => line.startsWith("  権限"))).toHaveLength(1);
    expect(lines.join("")).not.toMatch(/[\p{Cc}\u202e]/u);
    expect(lines.join("")).toContain("\u2067שלום\u2069");
    expect(lines.join("").match(/長/g)).toHaveLength(41);
    if (columns === 40)
      expect(lines.slice(-2)).toEqual(["  権限", "    利用者"]);
    else expect(lines.at(-1)).toBe("  権限  利用者");
  },
);
