import { connectionMenu } from "../apps/cli/src/connection-menu.js";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { program } from "../apps/admin-cli/src/index.js";
import { choose, setupTerminal } from "../deploy/scripts/server-host-cui.mjs";
import { runSetupBackupCui } from "../deploy/scripts/server-setup-cui.mjs";
import {
  installPicker,
  type PickerContext,
  cancelled,
} from "../apps/admin-cli/src/picker.js";
import {
  terminalIO,
  interrupted,
  menuBack,
} from "../packages/server-setup-core/src/terminal-picker.mjs";
import { navigation, exit, back } from "../apps/cli/src/picker.js";

function streams(key: string) {
  const input = Object.assign(new PassThrough(), {
    isRaw: false,
    setRawMode(raw: boolean) {
      this.isRaw = raw;
    },
  });
  const output = Object.assign(new PassThrough(), { columns: 30, rows: 12 });
  const send = () => {
    if (key === "EOF") input.end("y");
    else input.write(key);
  };
  const restored = () => {
    expect(input.isRaw).toBe(false);
    expect(input.listenerCount("keypress")).toBe(0);
    expect(input.listenerCount("error")).toBe(0);
    expect(output.listenerCount("error")).toBe(0);
  };
  return { input, output, send, restored };
}
it.each(["\x1b", "\x03", "EOF"])(
  "leaves client selections without an implicit choice on %j",
  async (key) => {
    const { input, output, send, restored } = streams(key);
    const nav = navigation(terminalIO(input, output), vi.fn());
    const pending = nav.choose("Select", ["Demo"]);
    send();
    await expect(pending).rejects.toBe(key === "\x1b" ? back : exit);
    restored();
  },
);
it.each(["\x1b", "\x03", "EOF"])(
  "cancels admin selection, text and confirmation on %j",
  async (key) => {
    for (const phase of ["select", "text", "confirm"]) {
      const { input, output, send, restored } = streams(key);
      const root = program.createCommand();
      const apply = vi.fn();
      root
        .command("users")
        .command("disable")
        .argument("<id>")
        .requiredOption("--yes")
        .action(apply);
      root
        .command("api-keys")
        .command("create")
        .requiredOption("--service-account <id>")
        .requiredOption("--name <name>")
        .requiredOption("--scope <scope...>")
        .action(apply);
      const io = terminalIO(input, output);
      const ask = io.ask;
      let reads = 0;
      io.ask = (move) => {
        if (++reads > 2) throw Error("extra prompt");
        const result = ask(move);
        if (phase === "confirm" && reads === 1) input.write("1\r");
        else send();
        return result;
      };
      const request = vi.fn(() =>
        Promise.resolve({
          items: [{ id: "user_1", display_name: "Sample", status: "active" }],
        }),
      );
      const ctx: PickerContext = {
        io,
        request,
        backup: request,
        limits: () => ({}),
        menu: { parent: [] },
      };
      const pending = installPicker(root)(
        ctx,
        phase === "text"
          ? ["api-keys", "create", "--service-account", "demo"]
          : ["users", "disable", "--yes"],
      );
      await expect(pending).rejects.toBe(
        key === "\x1b" ? menuBack : key === "\x03" ? interrupted : cancelled,
      );
      expect(apply).not.toHaveBeenCalled();
      expect(reads).toBe(phase === "confirm" ? 2 : 1);
      restored();
    }
  },
);
it.each(["\x1b", "\x03", "EOF"])(
  "leaves a server picker, default and PRUNE confirmation safely on %j",
  async (key) => {
    for (const phase of ["select", "default", "confirm"]) {
      const { input, output, send, restored } = streams(key);
      const controller = new AbortController();
      const { picker, question } = setupTerminal(
        input,
        output,
        output,
        controller,
      );
      const ask = vi.fn((prompt: string) => {
        const result = question(prompt);
        send();
        return result;
      });
      const io = { picker, ask, print: () => {} };
      if (phase === "select") {
        const pending = choose(io, ["Demo"], "Choose");
        send();
        if (key === "\x1b") {
          expect(await pending).toBe(-1);
          const again = choose(io, ["Demo"], "Choose");
          input.write("1\r");
          expect(await again).toBe(0);
        } else
          await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      } else {
        const retention = vi
          .fn()
          .mockResolvedValueOnce({
            status: "review",
            freeBytes: 1,
            schedule: "backupSchedule",
            candidates: phase === "default" ? { maxAgeDays: 7 } : {},
          })
          .mockResolvedValueOnce({
            previewToken: "preview",
            proposedPlan: { delete: [], warnings: [] },
          });
        const pending = runSetupBackupCui(retention, io);
        if (key === "\x1b") await expect(pending).rejects.toBe(menuBack);
        else
          await expect(pending).rejects.toMatchObject({ name: "AbortError" });
        expect(retention).toHaveBeenCalledTimes(phase === "default" ? 1 : 2);
        expect(ask).toHaveBeenCalledOnce();
      }
      expect(controller.signal.aborted).toBe(key !== "\x1b");
      restored();
    }
  },
);

it.each(["\x1b", "\x03", "EOF"])(
  "backs out of a connection removal or exits on %j",
  async (key) => {
    const keys = ["4\r", "1\r", key, ...(key === "\x1b" ? ["0\r"] : [])];
    const input = Object.assign(new PassThrough(), {
      isTTY: true,
      isRaw: false,
      setRawMode(raw: boolean) {
        this.isRaw = raw;
        if (raw)
          queueMicrotask(() => {
            const next = keys.shift();
            if (!next || next === "EOF") input.end();
            else input.write(next);
          });
      },
    });
    const output = Object.assign(new PassThrough(), {
      isTTY: true,
      columns: 30,
    });
    const mutation = vi.fn(() => Promise.reject(Error("unexpected change")));
    const list = vi.fn(() =>
      Promise.resolve([
        { name: "demo", origin: "https://example.test", default: true },
      ]),
    );
    await connectionMenu(input, output, {
      list,
      remove: mutation,
      select: mutation,
      save: mutation,
      migrate: mutation,
      target: mutation,
    });
    expect(keys).toEqual([]);
    expect(list).toHaveBeenCalledTimes(key === "\x1b" ? 2 : 1);
    expect(mutation).not.toHaveBeenCalled();
    expect(input.isRaw).toBe(false);
    expect(input.listenerCount("keypress")).toBe(0);
  },
);
