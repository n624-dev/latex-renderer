import { expect, it, vi } from "vitest";
import { relayCommand } from "../deploy/scripts/relay-https-command.mjs";
import { ticketCommand } from "../deploy/scripts/ticket-key-command.mjs";
import type { TicketRequest } from "../deploy/scripts/ticket-key-change.mjs";

const approval = "a".repeat(64);
for (const [command, args, format] of [
  [relayCommand, ["enable"], ["--json"]],
  [relayCommand, ["disable"], ["--json"]],
  [ticketCommand, ["rotate", "--reason", "routine"], ["--format", "json"]],
  [
    ticketCommand,
    ["remove", "v1", "--reason", "routine"],
    ["--format", "json"],
  ],
] as const) {
  it(
    "only applies the displayed " + args[0] + " plan on literal y",
    async () => {
      for (const answer of [undefined, "", "n", "Y", "yes", " y", "y ", "y"]) {
        const run = vi.fn((input: TicketRequest) =>
          Promise.resolve(
            input.approval
              ? { action: input.action }
              : { ...input, units: ["service"], approval },
          ),
        );
        const print = vi.fn();
        const review = vi.fn(() => {
          const screen = String(print.mock.calls[0]?.[0]);
          expect(screen).not.toContain(approval);
          expect(screen).toContain(
            args[0] === "enable" || args[0] === "disable"
              ? "service"
              : "routine",
          );
          return Promise.resolve(answer);
        });
        const code = await command([...args], print, run, review);
        expect(review).toHaveBeenCalledOnce();
        expect(code).toBe(answer === "y" ? 0 : 2);
        expect(run).toHaveBeenCalledTimes(answer === "y" ? 2 : 1);
        if (answer === "y")
          expect(run.mock.calls[1]?.[0]).toEqual({
            ...run.mock.calls[0]?.[0],
            approval,
          });
      }
    },
  );
  it(
    "preserves explicit and machine requests and never retries a stale " +
      args[0] +
      " approval",
    async () => {
      const review = vi.fn(() => Promise.resolve("y"));
      const run = vi.fn((input: TicketRequest) =>
        Promise.resolve(
          input.approval
            ? { error: "restoreChanged" }
            : { ...input, units: [], approval },
        ),
      );
      const print = vi.fn();
      expect(await command([...args, ...format], print, run, review)).toBe(0);
      expect(JSON.parse(String(print.mock.calls[0]?.[0]))).toMatchObject({
        approval,
      });
      expect(
        await command([...args, "--approval", approval], print, run, review),
      ).toBe(4);
      expect(review).not.toHaveBeenCalled();
      expect(run).toHaveBeenCalledTimes(2);
      expect(await command([...args], print, run, review)).toBe(4);
      expect(review).toHaveBeenCalledOnce();
      expect(run).toHaveBeenCalledTimes(4);
    },
  );
}

it("only offers removable signing keys and still checks the reviewed approval", async () => {
  const lines: string[] = [];
  const io = {
    write: (line: string) => lines.push(line),
    ask: () => Promise.resolve(""),
  };
  const run = vi.fn((input: TicketRequest) =>
    Promise.resolve(
      input.action === "status"
        ? {
            activeKid: "current",
            verification: [
              {
                kid: "pending",
                removable: false,
                removeAfter: "2030-01-01T00:35:00Z",
                revokedUntil: null,
              },
              {
                kid: "old",
                removable: true,
                removeAfter: null,
                revokedUntil: null,
              },
            ],
          }
        : input.approval
          ? { error: "restoreChanged" }
          : { ...input, approval },
    ),
  );
  const args = ["remove", "--reason", "routine"];
  const review = vi.fn(() => Promise.resolve("y"));
  expect(
    await ticketCommand(
      [...args, "--format", "json"],
      vi.fn(),
      run,
      review,
      io,
    ),
  ).toBe(2);
  expect(
    await ticketCommand(
      [...args, "--approval", approval],
      vi.fn(),
      run,
      review,
      io,
    ),
  ).toBe(2);
  expect(run).not.toHaveBeenCalled();
  expect(await ticketCommand(args, vi.fn(), run, review, io)).toBe(4);
  expect(lines.join("\n")).toContain("2030-01-01T00:35:00Z");
  expect(lines.join("\n")).toContain("current");
  expect(lines.filter((line) => /^[ >] [1-9]\d*\./.test(line))).toEqual([
    "> 1. old",
  ]);
  expect(run.mock.calls.map(([input]) => input)).toEqual([
    { action: "status" },
    { action: "remove", kid: "old", reason: "routine", approval: "" },
    { action: "remove", kid: "old", reason: "routine", approval },
  ]);
});
