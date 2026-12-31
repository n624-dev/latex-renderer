import { terminalDisplayLocale } from "@latex-renderer/shared/locale";
import {
  chooseTerminal,
  terminalIO,
  readMenuAnswer,
  writeMenuLine,
} from "../../../packages/server-setup-core/src/terminal-picker.mjs";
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
  const io = terminalIO();
  const locale = terminalDisplayLocale(process.env);
  const actions = [
    humanText("connectionAdd"),
    humanText("connectionDefault"),
    humanText("connectionImport"),
    humanText("connectionRemove"),
  ];
  const ask = async (prompt: string) => {
    const answer = await readMenuAnswer(
      process.stdin,
      output,
      undefined,
      prompt,
    );
    if (answer == null) controller.abort();
    controller.signal.throwIfAborted();
    return answer?.trim() ?? "";
  };
  try {
    for (;;) {
      controller.signal.throwIfAborted();
      const connections = await store.list();
      const labels = connections.map(
        ({ name, origin, default: selected }) =>
          (selected ? "* " : "") + name + "  " + origin,
      );
      labels.forEach((label) => writeMenuLine(io, label));
      const index = await chooseTerminal(
        io,
        humanText("manageConnections"),
        actions,
        humanText("connectionExit"),
        locale,
      );
      if (index == null) return;
      const action = String(index + 1);
      let name: string | undefined;
      if ((action === "2" || action === "4") && connections.length) {
        const target = await chooseTerminal(
          io,
          actions[index] ?? "",
          labels,
          humanText("connectionExit"),
          locale,
        );
        if (target == null) return;
        name = connections[target]?.name;
      } else name = await ask(humanText("connectionName") + ": ");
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
  }
}
