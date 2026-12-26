import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { AppError } from "@latex-renderer/shared";
import { humanText } from "./messages.js";
import { clientConnections } from "@latex-renderer/setup-core";

export async function connectionMenu(): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new AppError(
      "TERMINAL_REQUIRED",
      "Open a terminal or use a connection subcommand",
      400,
    );
  const store = clientConnections();
  let hidden = false;
  const output = new Writable({
    write(chunk: Buffer, _encoding, done) {
      if (hidden) done();
      else process.stdout.write(chunk, done);
    },
  });
  const controller = new AbortController();
  const terminal = createInterface({
    input: process.stdin,
    output,
    terminal: true,
    historySize: 0,
  });
  terminal.on("SIGINT", () => controller.abort());
  terminal.on("close", () => controller.abort());
  const ask = async (prompt: string) =>
    (await terminal.question(prompt, { signal: controller.signal })).trim();
  try {
    for (;;) {
      controller.signal.throwIfAborted();
      const connections = await store.list();
      for (const { name, origin, default: selected } of connections)
        process.stdout.write(`${selected ? "*" : " "} ${name}  ${origin}\n`);
      const action = await ask(`\n${humanText("connectionMenu")}\n> `);
      if (action === "0" || action === "") return;
      if (!["1", "2", "3", "4"].includes(action)) continue;
      const name = await ask(humanText("connectionName") + ": ");
      if (!name) continue;
      try {
        if (action === "2") await store.select(name);
        else if (action === "4") {
          if (
            (await ask(humanText("removeConnection", { name }) + " [y/N] ")) ===
            "y"
          )
            await store.remove(name);
        } else {
          const url = await ask(humanText("connectionUrl") + ": ");
          if (!url) continue;
          const { origin } = await store.target(name, url);
          if (action === "3") {
            if (
              (await ask(humanText("useSavedKey", { origin }) + " [y/N] ")) ===
              "y"
            )
              await store.migrate(name, origin);
          } else {
            process.stdout.write(humanText("hiddenApiKey") + ": ");
            hidden = true;
            let key: string;
            try {
              key = await ask("");
            } finally {
              hidden = false;
              process.stdout.write("\n");
            }
            if (key) await store.save(name, origin, key);
          }
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        if (!(error instanceof AppError)) throw error;
        process.stdout.write(error.message + "\n");
      }
    }
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    terminal.close();
  }
}
