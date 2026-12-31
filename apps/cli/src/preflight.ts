import { back, exit } from "./picker.js";
import { missingFilesHint } from "./terminal.js";
import { AppError } from "@latex-renderer/shared";
import type {
  ReviewFiles,
  MissingReference,
} from "@latex-renderer/client-core";
import type { Command } from "commander";
import { menuText as t, resultSeparator } from "./menu-messages.js";
import { humanText } from "./messages.js";
import {
  terminalText,
  writeMenuLine,
  type MenuTerminal,
} from "./menu-terminal.js";

export type FileOptions = { checkFiles?: boolean; addFile?: string[] };
export function fileOptions(command: Command) {
  return command
    .option("--check-files", t.checkFiles)
    .option(
      "--add-file <path=local>",
      t.addFile,
      (value: string, previous?: string[]) => [...(previous ?? []), value],
    );
}

function describe(item: MissingReference) {
  return terminalText(
    `${item.path} (${item.source}:${item.line})` +
      (item.existing ? resultSeparator + item.existing : "") +
      (item.extensions.length ? " (" + item.extensions.join(" ") + ")" : ""),
  );
}

export function reviewFiles(
  options: FileOptions,
  io?: MenuTerminal,
  json = false,
): ReviewFiles | undefined {
  if (io)
    return async (items) => {
      if (!items.length) return;
      const write = (value: string) => writeMenuLine(io, value);
      write(t.missing);
      for (const item of items) {
        write(describe(item));
        if (!item.canAdd || item.existing) continue;
        write(
          t.addFile + resultSeparator + t.localFile + " [" + t.optional + "]",
        );
        const local = await io.ask();
        if (local === null) throw exit;
        if (local === undefined) throw back;
        if (local.trim()) return { path: item.path, local: local.trim() };
      }
      write(t.continueRender + " [y/N]");
      const answer = await io.ask();
      if (answer === null) throw exit;
      if (answer === undefined) throw back;
      if (!/^y(es)?$/i.test(answer.trim()))
        throw new AppError("CANCELED", t.back, 400);
    };
  if (!options.checkFiles && !options.addFile) return;
  const pending = (options.addFile ?? []).map((value) => {
    const separator = value.indexOf("=");
    return {
      path: value.slice(0, separator),
      local: separator > 0 ? value.slice(separator + 1) : "",
    };
  });
  return (items) => {
    const index = pending.findIndex(
      (choice) =>
        choice.local && items.some((item) => item.path === choice.path),
    );
    if (index >= 0) return pending.splice(index, 1)[0];
    if (pending.length)
      throw new AppError(
        "CLI_USAGE_ERROR",
        humanText("invalidAuthoringInput"),
        400,
      );
    if (!items.length) return;
    // Preserve the original diagnostic in JSON, including its file list.
    if (json)
      throw new AppError(
        "MISSING_FILES",
        t.missing +
          resultSeparator +
          "--add-file <path=local>\n" +
          items.map(describe).join("\n"),
        400,
        { missingFiles: items },
      );
    const files = items.map(({ path, source, line, existing, extensions }) =>
      terminalText(
        [`${path} (${source}:${line})`, existing, ...extensions]
          .filter(Boolean)
          .join(", "),
      ),
    );
    throw new AppError(
      "MISSING_FILES",
      [missingFilesHint(), ...files].join("\n"),
      400,
      { missingFiles: items },
    );
  };
}
