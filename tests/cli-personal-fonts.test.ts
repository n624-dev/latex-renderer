import { expect, it, vi } from "vitest";
import { personalFontCommand } from "../apps/cli/src/personal-fonts.js";
import type { PersonalFontClient } from "../packages/client-core/src/personal-fonts.js";
import { privatePlan } from "./fixtures/personal-fonts.js";
import { personalFontMessages as messages } from "../packages/client-core/src/personal-font-messages.js";

const sourceId = "source_" + "a".repeat(32);
const font = "font_" + "b".repeat(32);
const projectId = "project_" + "c".repeat(32);
const revisionId = "revision_" + "d".repeat(32);
function terminal() {
  const plan = privatePlan();
  const client = {
    preview: vi.fn<PersonalFontClient["preview"]>().mockResolvedValue(plan),
    confirm: vi
      .fn<PersonalFontClient["confirm"]>()
      .mockResolvedValue({ status: "attempted", publication: "unpublished" }),
    cancel: vi
      .fn<PersonalFontClient["cancel"]>()
      .mockResolvedValue({ status: "cancellation_requested" }),
    result: vi
      .fn<PersonalFontClient["result"]>()
      .mockResolvedValue("committed"),
  };
  const lines: string[] = [];
  let answer: ((value: string | null) => void) | undefined;
  const io = {
    columns: 200,
    write(line: string) {
      lines.push(line);
    },
    ask(signal: AbortSignal) {
      return new Promise<string | null>((resolve) => {
        answer = resolve;
        signal.addEventListener(
          "abort",
          () => {
            answer = undefined;
            resolve(null);
          },
          { once: true },
        );
      });
    },
  };
  const run = (args: string[]) =>
    personalFontCommand(client, io, "en").parseAsync(["check", ...args], {
      from: "user",
    });
  async function enter(key: string | null, prompt: string) {
    await vi.waitFor(() => {
      expect(answer).toBeDefined();
      expect(lines.at(-1)).toBe(prompt);
    });
    answer?.(key);
  }
  return { client, plan, lines, run, enter };
}
const m = messages.en;
it("uses ordered CLI selections and requires distinct preview, confirmation and result choices", async () => {
  const t = terminal();
  const run = t.run([
    sourceId,
    "--font",
    font,
    "--entrypoint",
    "private.tex",
    "--diagnosis",
    "--characters",
    "字",
  ]);
  await t.enter("1", "1  " + m.preview);
  await vi.waitFor(() => expect(t.lines).toContain("2  " + m.confirm));
  await t.enter("2", "0  " + m.cancel);
  await vi.waitFor(() => expect(t.lines).toContain(m.unknown));
  expect(t.client.preview.mock.calls[0]?.[0]).toEqual({
    sourceId,
    entrypoint: "private.tex",
    engine: "lualatex",
    fontIds: [font],
    diagnosis: { characters: "字" },
  });
  expect(t.client.confirm.mock.calls[0]?.[0]).toBe(t.plan);
  expect(t.client.result).not.toHaveBeenCalled();
  expect(t.lines).not.toContain(m.committed);
  await t.enter("3", "0  " + m.cancel);
  await run;
  expect(t.client.confirm).toHaveBeenCalledTimes(1);
  expect(t.client.result.mock.calls[0]?.[0]).toBe(t.plan);
  expect(t.lines.at(-1)).toBe(m.committed);
  expect(t.lines.join("\n")).not.toMatch(
    /private.tex|字|source_|font_|R{43}|a{64}/,
  );
});

it("does not confirm on blank input, EOF or cancellation of a saved revision", async () => {
  for (const answer of ["", null, "0"]) {
    const t = terminal();
    const run = t.run([projectId, revisionId]);
    await t.enter("1", "1  " + m.preview);
    await vi.waitFor(() => expect(t.lines).toContain("2  " + m.confirm));
    await t.enter(answer, "0  " + m.cancel);
    await run;
    expect(t.client.preview.mock.calls[0]?.[0]).toEqual({
      projectId,
      revisionId,
    });
    expect(t.client.confirm).not.toHaveBeenCalled();
    expect(t.client.cancel).toHaveBeenCalledExactlyOnceWith(t.plan.reference);
    expect(t.client.result).not.toHaveBeenCalled();
  }
});

it("lets the owner cancel an in-flight confirmation and explicitly check the unknown outcome", async () => {
  const t = terminal();
  t.client.confirm.mockImplementation(
    () => new Promise<never>(() => undefined),
  );
  t.client.result.mockRejectedValue(new Error("secret"));
  const run = t.run([sourceId]);
  await t.enter("1", "1  " + m.preview);
  await vi.waitFor(() => expect(t.lines).toContain("2  " + m.confirm));
  await t.enter("2", "0  " + m.cancel);
  await vi.waitFor(() => expect(t.client.confirm).toHaveBeenCalledTimes(1));
  await t.enter("0", "0  " + m.cancel);
  await t.enter("3", "3  " + m.result);
  await vi.waitFor(() =>
    expect(t.lines.filter((line) => line === m.unknown)).toHaveLength(2),
  );
  await t.enter(null, "3  " + m.result);
  await run;
  expect(t.client.cancel).toHaveBeenCalledTimes(1);
  expect(t.client.confirm.mock.calls[0]?.[1]?.aborted).toBe(true);
  expect(t.client.result).toHaveBeenCalledTimes(1);
  expect(t.lines).not.toContain(m.committed);
  expect(t.lines.join("")).not.toContain("secret");
});
