import type { RendererClient } from "@latex-renderer/api-client";
import { renderEngineSchema } from "@latex-renderer/client-core";
import { AppError } from "@latex-renderer/shared";
import { Option, type Command } from "commander";
import { humanText } from "./messages.js";

export function selectFont(id: string, ids: string[] = []) {
  if (!/^font_[a-f0-9]{32}$/.test(id))
    throw new AppError("FONT_NOT_FOUND", humanText("fontMissing"), 400);
  if (ids.length >= 16)
    throw new AppError("FONT_LIMIT", humanText("fontLimit"), 400);
  if (ids.includes(id))
    throw new AppError("FONT_CONFLICT", humanText("fontConflict"), 400);
  return [...ids, id];
}

function invalidFontSample(): never {
  throw new AppError(
    "CLI_USAGE_ERROR",
    `--characters — ${humanText("fontSample")}`,
    400,
  );
}

export function registerFontCheck(
  fonts: Command,
  check: (input: Parameters<RendererClient["checkFonts"]>[0]) => Promise<void>,
  job: (id: string) => Promise<void>,
) {
  fonts
    .command("check")
    .description(humanText("checkFonts"))
    .argument("<source-project-or-job>")
    .argument("[revision]")
    .option("--diagnosis", humanText("fontDiagnosis"))
    .option(
      "--characters <text>",
      humanText("fontSample"),
      (value: string, previous?: string) => {
        if (previous !== undefined || !value.length || value.length > 32)
          invalidFontSample();
        return value;
      },
    )
    .option("--entrypoint <path>", humanText("texEntrypoint"))
    .addOption(
      new Option(
        "--engine <engine>",
        humanText("compileATexDocumentWithThis"),
      ).choices(renderEngineSchema.options),
    )
    .option("--font <id>", humanText("selectFont"), selectFont)
    .action(
      (
        id: string,
        revisionId: string | undefined,
        options: {
          entrypoint?: string;
          engine?: string;
          font?: string[];
          diagnosis?: boolean;
          characters?: string;
        },
      ) => {
        const sourceOptions =
          options.engine !== undefined ||
          options.entrypoint !== undefined ||
          options.font !== undefined;
        if (/^job_[a-f0-9]{32}$/.test(id)) {
          if (
            revisionId !== undefined ||
            sourceOptions ||
            options.diagnosis ||
            options.characters !== undefined
          )
            throw new AppError(
              "CLI_USAGE_ERROR",
              humanText("fontJobOnly"),
              400,
            );
          return job(id);
        }
        if (revisionId !== undefined && sourceOptions)
          throw new AppError("FONT_REVISION", humanText("fontSourceOnly"), 400);
        const { characters, diagnosis } = options;
        if (characters !== undefined && !diagnosis) invalidFontSample();
        if (
          (id.startsWith("project_") && !revisionId) ||
          (id.startsWith("source_") && revisionId !== undefined)
        )
          throw new AppError(
            "CLI_USAGE_ERROR",
            `${humanText("checkFonts")} — fonts check <sourceId> | fonts check <projectId> <revisionId>`,
            400,
          );
        const input =
          revisionId !== undefined
            ? { projectId: id, revisionId }
            : {
                sourceId: id,
                entrypoint: options.entrypoint ?? "main.tex",
                engine: renderEngineSchema.parse(options.engine ?? "lualatex"),
                fontIds: options.font,
              };
        return check(
          diagnosis
            ? {
                ...input,
                diagnosis: characters === undefined ? {} : { characters },
              }
            : input,
        );
      },
    );
}
