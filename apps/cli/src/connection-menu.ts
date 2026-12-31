import { terminalDisplayLocale } from "@latex-renderer/shared/locale";
import {
  chooseTerminal,
  interrupted,
  menuBack,
  terminalIO,
  readMenuAnswer,
  writeMenuLine,
} from "../../../packages/server-setup-core/src/terminal-picker.mjs";
import { Writable, type Readable } from "node:stream";
import {
  terminalMessages,
  formatTerminal,
} from "../../../packages/server-setup-core/src/terminal-messages.mjs";
import { AppError } from "@latex-renderer/shared";
import { humanText } from "./messages.js";
import { clientConnections } from "@latex-renderer/setup-core";

export async function connectionMenu(
  stdin: Readable & { isTTY?: boolean } = process.stdin,
  stdout: Writable & { isTTY?: boolean; columns?: number } = process.stdout,
  connectionsStore?: Pick<
    ReturnType<typeof clientConnections>,
    "list" | "select" | "remove" | "target" | "save" | "migrate"
  >,
): Promise<void> {
  if (!stdin.isTTY || !stdout.isTTY)
    throw new AppError(
      "TERMINAL_REQUIRED",
      "Open a terminal or use a connection subcommand",
      400,
    );
  const store = connectionsStore ?? clientConnections();
  let hidden = false;
  const output = new Writable({
    write(chunk: Buffer, _encoding, done) {
      if (hidden) done();
      else stdout.write(chunk, done);
    },
  });
  const controller = new AbortController();
  const io = terminalIO(stdin, stdout);
  const locale = terminalDisplayLocale(process.env);
  const words = terminalMessages(locale);
  const actions = [
    humanText("connectionAdd"),
    humanText("connectionDefault"),
    humanText("connectionImport"),
    humanText("connectionRemove"),
  ];
  const ask = async (prompt: string) => {
    const answer = await readMenuAnswer(stdin, output, undefined, prompt);
    if (answer === undefined) throw menuBack;
    if (answer === null) controller.abort();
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
      try {
        const action = String(index + 1);
        let name: string | undefined;
        if ((action === "2" || action === "4") && connections.length) {
          const target = await chooseTerminal(
            io,
            actions[index] ?? "",
            labels,
            words.back,
            locale,
          );
          if (target === null) return;
          if (target === undefined) continue;
          name = connections[target]?.name;
        } else name = await ask(humanText("connectionName") + ": ");
        if (!name) continue;
        if (action === "2") await store.select(name);
        else if (action === "4") {
          const current = connections.find((item) => item.name === name);
          writeMenuLine(
            io,
            formatTerminal(words.irreversible, {
              target: name + "  " + (current?.origin ?? ""),
              action: actions[3] ?? "",
            }),
          );
          if (
            (await ask(humanText("removeConnection", { name }) + " [y/N] ")) ===
            "y"
          )
            await store.remove(name);
        } else {
          const url = await ask(humanText("connectionUrl") + ": ");
          if (!url) continue;
          const { origin } = await store.target(name, url);
          writeMenuLine(io, name + "  " + origin);
          if (connections.some((item) => item.name === name)) {
            writeMenuLine(
              io,
              formatTerminal(words.irreversible, {
                target: name + "  " + origin,
                action: humanText("confirmReplace"),
              }),
            );
            if ((await ask(words.applyQuestion + " [y/N] ")) !== "y") continue;
          }
          if (action === "3") {
            if (
              (await ask(humanText("useSavedKey", { origin }) + " [y/N] ")) ===
              "y"
            )
              await store.migrate(name, origin);
          } else {
            stdout.write(humanText("hiddenApiKey") + ": ");
            hidden = true;
            let key: string;
            try {
              key = await ask("");
            } finally {
              hidden = false;
              stdout.write("\n");
            }
            if (key) await store.save(name, origin, key);
          }
        }
      } catch (error) {
        if (error === menuBack) continue;
        if (controller.signal.aborted || error === interrupted) return;
        if (!(error instanceof AppError)) throw error;
        stdout.write(error.message + "\n");
      }
    }
  } catch (error) {
    if (!controller.signal.aborted && error !== interrupted) throw error;
  }
}
