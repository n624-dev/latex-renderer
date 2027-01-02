import { Command } from "commander";
import {
  reviewPersonalFonts,
  type PersonalFontClient,
  type FontReview,
} from "@latex-renderer/client-core/personal-fonts";
import { terminalDisplayLocale } from "@latex-renderer/shared/locale";
import { registerFontCheck } from "./font-check.js";
import { writeMenuLine, type MenuTerminal } from "./menu-terminal.js";

type ReviewTerminal = Omit<MenuTerminal, "ask"> & {
  // A change of prompt ends the previous read, including during a request.
  ask(signal: AbortSignal): Promise<string | null | undefined>;
};
const keys = { preview: "1", confirm: "2", result: "3", cancel: "0" };

// A separate command tree for the offline harness. Never attach it to program.
export function personalFontCommand(
  client: PersonalFontClient,
  io: ReviewTerminal,
  language = terminalDisplayLocale(process.env),
) {
  const fonts = new Command("fonts").exitOverride();
  registerFontCheck(
    fonts,
    async (input) => {
      let finish!: () => void;
      const done = new Promise<void>((resolve) => {
        finish = resolve;
      });
      function show({ lines, actions, signal }: FontReview) {
        for (const line of lines) writeMenuLine(io, line);
        if (!actions.length) return finish();
        for (const { action, label } of actions)
          io.write(keys[action] + "  " + label);
        void Promise.resolve()
          .then(() => (signal.aborted ? null : io.ask(signal)))
          .then((answer) => {
            if (signal.aborted) return;
            const choice = actions.find(
              ({ action }) => keys[action] === answer,
            );
            if (choice) choice.run();
            else finish();
          })
          .catch(() => {
            if (!signal.aborted) finish();
          });
      }
      const close = reviewPersonalFonts(client, language, () => input, show);
      try {
        await done;
      } finally {
        close();
      }
    },
    () => Promise.reject(new TypeError()),
  );
  return fonts;
}
