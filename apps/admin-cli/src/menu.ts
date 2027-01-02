import {
  retentionOptions,
  retentionWord,
} from "../../../packages/server-setup-core/src/retention-options.mjs";
import { adminLabels as a, words as t, locale } from "./terminal.js";
import { terminalText } from "../../../packages/server-setup-core/src/text-view.mjs";
import { fontSaveHelp } from "./font-updates.js";
import { fontsourceLabels } from "./system-status.js";
import { auditMenuOptions } from "./audit.js";
import {
  chooseTerminal,
  actionQuestion,
  writeReviewFields,
  menuBack,
  interrupted,
  readMenuAnswer,
  writeMenuLine,
} from "../../../packages/server-setup-core/src/terminal-picker.mjs";
import {
  pickFields,
  roleLabel,
  pickAdmin,
  cancelled,
  type PickerContext,
} from "./picker.js";
import { Writable } from "node:stream";
import { humanText } from "./messages.js";
import type { Command } from "commander";
import { AppError } from "@latex-renderer/shared";
import { terminalDisplayLocale } from "@latex-renderer/shared/locale";

type MenuTerminal = {
  write: (text: string) => void;
  ask: (prompt: string, secret?: boolean) => Promise<string>;
};

export type AdminMenuInvocation = { args: string[]; secret?: string };

// Commander has no public accessor for a registered action handler. A parent
// command with its own handler is an operation as well as a group.
function hasOwnAction(command: Command): boolean {
  return (
    (command as unknown as { _actionHandler?: unknown })._actionHandler != null
  );
}

function tokenizeList(value: string): string[] | undefined {
  const items: string[] = [];
  let item: string | undefined;
  let quote: string | undefined;
  let escaped = false;
  for (const character of value) {
    if (escaped) {
      item = (item ?? "") + character;
      escaped = false;
    } else if (character === "\\" && quote !== "'") {
      escaped = true;
    } else if (character === quote) {
      quote = undefined;
    } else if (
      quote === undefined &&
      (character === '"' || character === "'")
    ) {
      quote = character;
      item ??= "";
    } else if (quote === undefined && /\s/.test(character)) {
      if (item !== undefined) items.push(item);
      item = undefined;
    } else {
      item = (item ?? "") + character;
    }
  }
  if (quote !== undefined || escaped) return undefined;
  if (item !== undefined) items.push(item);
  return items;
}

export async function openAdminMenu(
  program: Command,
  loadRenderEngines: (signal: AbortSignal) => Promise<readonly string[]>,
  loadSettings?: (signal: AbortSignal) => Promise<string>,
  ctx?: PickerContext,
): Promise<AdminMenuInvocation | undefined> {
  let hidden = false;
  const output = new Writable({
    write(chunk: Buffer, _encoding, done) {
      if (hidden) done();
      else process.stdout.write(chunk, done);
    },
  });
  const controller = ctx?.menu?.controller ?? new AbortController();
  const abort = () => controller.abort();
  process.on("SIGINT", abort);
  try {
    return await chooseAdminInvocation(
      program,
      {
        write: (text) => process.stdout.write(text),
        ask: async (prompt, secret = false) => {
          if (secret) process.stdout.write(prompt);
          hidden = secret;
          try {
            const answer = await readMenuAnswer(
              process.stdin,
              output,
              undefined,
              secret ? "" : prompt,
              controller.signal,
            );
            if (answer === undefined && ctx?.menu) throw menuBack;
            if (answer == null) throw cancelled;
            return answer;
          } finally {
            hidden = false;
            if (secret) process.stdout.write("\n");
          }
        },
      },
      terminalDisplayLocale(process.env) === "ja",
      () => loadRenderEngines(controller.signal),
      loadSettings && (() => loadSettings(controller.signal)),
      ctx,
    );
  } catch (error) {
    if (
      !controller.signal.aborted &&
      error !== cancelled &&
      error !== interrupted
    )
      throw error;
    return undefined;
  } finally {
    process.off("SIGINT", abort);
  }
}

export async function chooseAdminInvocation(
  program: Command,
  terminal: MenuTerminal,
  japanese: boolean,
  loadRenderEngines?: () => Promise<readonly string[]>,
  loadSettings?: () => Promise<string>,
  ctx?: PickerContext,
): Promise<AdminMenuInvocation | undefined> {
  const message = japanese
    ? {
        title: "LaTeX Renderer 管理",
        exit: "終了",
        back: "戻る",
        runCommand: "このコマンドを実行",
        optional: "任意",
        required: "値を入力してください。\n",
        invalidChoice: "一覧の値を選んでください。\n",
        invalidList:
          "引用符が閉じていないか、末尾のバックスラッシュの後に文字がありません。\n",
        advanced: "任意の設定を指定しますか？ [y/N] ",
        apiKey: "管理用APIキー（非表示）: ",
        password: "パスワード（非表示）: ",
      }
    : locale !== "en"
      ? {
          title: a.administrationLatexRenderer,
          exit: t.exit,
          back: t.back,
          runCommand: a.run,
          optional: t.optional,
          required: t.required + "\n",
          invalidChoice: a.selectAnOption + "\n",
          invalidList: t.invalidList + "\n",
          advanced: t.options + " (" + t.optional + ")? [y/N] ",
          apiKey: a.auditAdminKey + " (" + t.secret + "): ",
          password: a.password + " (" + t.secret + "): ",
        }
      : {
          title: "LaTeX Renderer administration",
          exit: "Exit",
          back: "Back",
          runCommand: "Run this command",
          optional: "optional",
          required: "Enter a value.\n",
          invalidChoice: "Choose a listed value.\n",
          invalidList: "Unclosed quote or trailing backslash.\n",
          advanced: "Set optional fields? [y/N] ",
          apiKey: "Admin API key (hidden): ",
          password: "Password (hidden): ",
        };
  const ask = async (prompt: string) => (await terminal.ask(prompt)).trim();
  const confirm = async (prompt: string) =>
    (await terminal.ask(prompt)) === "y";
  async function select(
    command: Command,
    path: string[],
  ): Promise<{ command: Command; path: string[] } | undefined> {
    if (command.commands.length === 0) return { command, path };
    const resume = ctx?.menu?.parent.shift();
    if (resume) {
      const child = command.commands.find((item) => item.name() === resume);
      if (child) {
        const selected = await select(child, [...path, resume]);
        if (selected) return selected;
      }
    }
    for (;;) {
      if (!ctx)
        terminal.write(
          `\n${path.length === 0 ? message.title : path.join(" ")}\n`,
        );
      const labels: string[] = [];
      for (const [index, child] of command.commands.entries()) {
        const description =
          path.length === 1 && path[0] === "tex" && child.name() === "history"
            ? humanText("texHistory")
            : child.description();
        labels.push([child.name(), description].filter(Boolean).join("  "));
        if (!ctx)
          terminal.write(
            `  ${index + 1}. ${child.name()}${description ? `  ${description}` : ""}\n`,
          );
      }
      // Subcommands keep their numbers; the parent's own operation follows.
      // A parent with positional arguments is only reachable through its
      // subcommands, because its arguments would precede their names.
      const runnable =
        path.length > 0 &&
        hasOwnAction(command) &&
        command.registeredArguments.length === 0;
      if (runnable) {
        const description = command.description();
        labels.push(message.runCommand);
        if (!ctx)
          terminal.write(
            `  ${command.commands.length + 1}. ${message.runCommand}${description ? `  ${description}` : ""}\n`,
          );
      }
      if (!ctx)
        terminal.write(
          `  0. ${path.length === 0 ? message.exit : message.back}\n`,
        );
      const index = ctx
        ? await chooseTerminal(
            ctx.io,
            path.join(" ") || message.title,
            labels,
            path.length ? message.back : message.exit,
            locale,
          )
        : undefined;
      if (index === null) throw cancelled;
      const input = ctx ? String((index ?? -1) + 1) : await ask("> ");
      if (input === "0" || input === "") return undefined;
      if (runnable && input === String(command.commands.length + 1))
        return { command, path };
      const child = /^[1-9]\d*$/.test(input)
        ? command.commands[Number(input) - 1]
        : undefined;
      if (child === undefined) continue;
      const selected = await select(child, [...path, child.name()]);
      if (selected !== undefined) return selected;
    }
  }
  async function field(
    label: string,
    mandatory: boolean,
    variadic: boolean,
    choices?: readonly string[],
  ): Promise<string[]> {
    const prompt = `${label}${mandatory ? "" : ` (${message.optional})`}: `;
    for (;;) {
      const value = await terminal.ask(prompt);
      const trimmed = value.trim();
      if (trimmed === "") {
        if (!mandatory) return [];
        terminal.write(message.required);
        continue;
      }
      if (!variadic) {
        if (choices === undefined || choices.includes(trimmed))
          return [trimmed];
        terminal.write(message.invalidChoice);
        continue;
      }

      const items = tokenizeList(value);
      if (items === undefined) terminal.write(message.invalidList);
      else if (items.includes("")) terminal.write(message.required);
      else return items;
    }
  }
  async function chooseOption(
    label: string,
    options: readonly (readonly [string, string])[],
    required: boolean,
    showWords = false,
  ) {
    if (ctx) {
      const index = await chooseTerminal(
        ctx.io,
        label,
        [
          ...options.map(([word, name]) =>
            showWords ? name + " " + word : name,
          ),
          ...(required ? [] : [message.optional]),
        ],
        message.back,
        locale,
      );
      if (index === undefined && ctx.menu) throw menuBack;
      if (index == null) throw cancelled;
      return options[index]?.[0];
    }
    terminal.write(
      options
        .map(
          ([word, name], index) =>
            `  ${index + 1}. ${name}${showWords ? " " + word : ""}\n`,
        )
        .join(""),
    );
    const [answer] = await field(
      label,
      required,
      false,
      options.flatMap(([word, name], index) => [
        String(index + 1),
        word,
        name,
        name.toLowerCase(),
      ]),
    );
    return (
      options.find(
        ([word, name]) =>
          word === answer || name === answer || name.toLowerCase() === answer,
      )?.[0] ?? options[Number(answer) - 1]?.[0]
    );
  }
  const selection = await select(program, []);
  if (selection === undefined) return undefined;
  const { command: selected, path } = selection;
  if (ctx?.menu) {
    ctx.menu.parent = selected.commands.length ? path : path.slice(0, -1);
    delete ctx.menu.link;
  }

  if (
    loadSettings &&
    ["system config set", "system config reset"].includes(path.join(" "))
  )
    terminal.write(await loadSettings());
  const fields = ctx ? pickFields(selected, path.join(" ")) : undefined;
  const positions: string[] = [];
  for (const item of selected.registeredArguments) {
    if (fields?.positional) continue;
    const key = positions[0];
    const choices =
      key &&
      item.name() === "value" &&
      path[0] === "system" &&
      path[1] === "config"
        ? retentionOptions(key)
        : undefined;
    if (key && choices) {
      const word = await chooseOption(
        item.required ? item.name() : humanText("previewRetentionReset"),
        choices.map(
          (word) =>
            [word, retentionWord(key, word, humanText) ?? word] as const,
        ),
        item.required,
        true,
      );
      if (word) positions.push(word);
    } else
      positions.push(
        ...(await field(item.name(), item.required, item.variadic)),
      );
  }
  // Options registered on a selected subcommand's parent groups (not the
  // program itself) apply to it as well. Each is placed right after the name
  // of the command that defines it, where Commander parses it. A subcommand
  // reads them as its own settings, so they are always asked for rather than
  // behind the optional-fields question: a flag as a yes/no question, and a
  // value that is required unless the option has a default.
  const chain: Command[] = [];
  for (
    let command: Command | null = selected;
    command !== null && command !== program;
    command = command.parent
  )
    chain.unshift(command);
  const flags: string[] = [];
  const filterTargets: string[] = [];
  const flagsByCommand = new Map<Command, string[]>(
    chain.map((command) => [command, []]),
  );
  let secretPrompt: string | undefined;
  const approval = path.join(" ") === "users requests approve";
  const approvalOption =
    approval &&
    (await confirm(
      actionQuestion(a.linkExisting || "Link to an existing account", locale) +
        " [y/N] ",
    ))
      ? "--user"
      : "--role";
  const options = chain.flatMap((command) =>
    command.options
      .filter(
        (option) =>
          !fields?.flags.includes(option.attributeName()) &&
          !option.hidden &&
          option.long !== "--yes" &&
          (!approval || option.long === approvalOption),
      )
      .map((option) => ({ command, option })),
  );
  type MenuOption = (typeof options)[number]["option"];
  const userLimit =
    (path.join(" ") === "system config set" ||
      path.join(" ") === "system config reset") &&
    (positions[0] === "max_user_storage_bytes" ||
      positions[0] === "max_user_active_jobs" ||
      positions[0] === "allow_project_artifact_pinning");
  const alwaysAsked = (command: Command, option: MenuOption) =>
    approval ||
    (userLimit && option.long === "--user") ||
    option.mandatory ||
    command !== selected;
  const valueRequired = (command: Command, option: MenuOption) =>
    approval ||
    option.mandatory ||
    (command !== selected && option.defaultValue === undefined);
  const optional = options.filter(
    ({ command, option }) => !alwaysAsked(command, option),
  );
  const includeOptional =
    optional.length > 0 && (await confirm(message.advanced));
  const push = (command: Command, ...items: string[]) => {
    flags.push(...items);
    flagsByCommand.get(command)?.push(...items);
  };
  for (const { command, option } of options) {
    const flag = option.long ?? option.short;
    if (
      flag === undefined ||
      (!alwaysAsked(command, option) && !includeOptional)
    )
      continue;
    if (
      flag === "--engine" &&
      path[0] === "sources" &&
      path[1] === "create" &&
      !flags.includes("--render")
    )
      continue;
    if (
      ctx &&
      ["--user", "--service-account-id", "--source-id"].includes(flag)
    ) {
      const group =
        flag === "--user"
          ? "users"
          : flag === "--source-id"
            ? "sources"
            : "service-accounts";
      const choice = await pickAdmin(
        ctx,
        group,
        selected.name(),
        [],
        !valueRequired(command, option),
        approval ? "users approve" : group + " filter",
      );
      if (choice.id) {
        if (approval && ctx.menu) ctx.menu.link = choice;
        if (!approval) filterTargets.push(choice.target);
        if (!approval && fields?.enabled) writeMenuLine(ctx.io, choice.target);
        push(command, flag + "=" + choice.id);
      }
      continue;
    }
    if (ctx && approval && flag === "--role") {
      const value = await chooseOption(
        a.role || "Role",
        ["user", "admin", "owner"].map(
          (word) => [word, roleLabel(word)] as const,
        ),
        true,
      );
      if (!value) throw cancelled;
      push(command, flag + "=" + value);
      continue;
    }
    if (path[0] === "audit") {
      if (flag === "--result" || flag === "--view") continue;
      const options = auditMenuOptions(flag);
      if (options.length) {
        const selectedValue = await chooseOption(flag, options, false);
        if (selectedValue) push(command, flag + "=" + selectedValue);
        continue;
      }
    }
    const choices =
      flag === "--engine" && loadRenderEngines
        ? await loadRenderEngines()
        : option.argChoices;
    const details = [option.description, choices?.join(", ")]
      .filter(Boolean)
      .join(", ");
    const label = details ? `${option.flags} (${details})` : option.flags;
    if (!option.required && !option.optional) {
      if (!option.mandatory && !(await confirm(`${label}? [y/N] `))) continue;
      if (flag === "--api-key-stdin") secretPrompt = message.apiKey;
      if (flag === "--password-stdin") secretPrompt = message.password;
      push(command, flag);
      continue;
    }
    const values = await field(
      label,
      valueRequired(command, option),
      option.variadic,
      choices,
    );
    const [value] = values;
    if (value === undefined) continue;
    if (option.variadic) {
      if (values.some((item) => item.startsWith("-")))
        throw new AppError(
          "INVALID_OPTION",
          "List values must not start with a hyphen",
          400,
        );
      // A list after a parent command's name would also take the next
      // command name, so a parent receives one value per option occurrence.
      if (command !== selected)
        push(
          command,
          ...values.map((item) =>
            option.long === undefined ? `${flag}${item}` : `${flag}=${item}`,
          ),
        );
      else push(command, flag, ...values);
    } else if (option.long !== undefined) {
      push(command, `${flag}=${value}`);
    } else {
      // An ancestor command can consume a separate value that looks like a flag.
      push(command, `${flag}${value}`);
    }
  }
  if (ctx && !fields?.enabled) {
    for (const value of [...positions, ...filterTargets])
      writeMenuLine(ctx.io, value);
    const labels: Record<string, string> = {
      role: a.role || "Role",
      "display-name": a.displayName || "Display name",
      email: a.email || "Email",
      authentication: a.authentication || "Authentication",
      "login-name": a.loginName || "Login name",
      subject: t.signInSourceId,
      "preferred-username":
        a.usernameAtTheIdentityProviderOptional || "Username at provider",
      "email-at-provider": a.email || "Email",
    };
    const rows: string[][] = [];
    for (const flag of flags) {
      const match = /^--([^=]+)=([\s\S]*)$/.exec(flag);
      const label =
        match?.[1] && Object.hasOwn(labels, match[1])
          ? labels[match[1]]
          : undefined;
      if (label)
        rows.push([
          label,
          match?.[1] === "role" ? roleLabel(match[2]) : (match?.[2] ?? ""),
        ]);
    }
    writeReviewFields(ctx.io, rows);
  }
  if (userLimit && (!ctx || !filterTargets.length)) {
    const scoped = flags.find((flag) => flag.startsWith("--user="));
    terminal.write(
      (scoped ? terminalText(scoped) : humanText("hostSetting")) + "\n",
    );
  }
  if (
    path[0] === "system" &&
    path[1] === "config" &&
    positions[0] &&
    retentionOptions(positions[0])
  ) {
    const word = positions[1];
    terminal.write(
      (word
        ? `${retentionWord(positions[0], word, humanText) ?? ""} (${word})`
        : humanText("returnToHostDefault")) + "\n",
    );
  }
  if (path.join(" ") === "system set-font-updates")
    terminal.write(fontSaveHelp.join("\n") + "\n");
  if (!fields?.enabled && path.join(" ") === "system confirm-fontsource")
    terminal.write(fontsourceLabels.fontsourceRisk + "\n");
  if (
    !fields?.enabled &&
    path.join(" ") !== "system preview-fontsource" &&
    !(await confirm(
      actionQuestion(
        selected.description() || path.join(" "),
        japanese ? "ja" : locale,
      ) + " [y/N] ",
    ))
  )
    return undefined;
  if (
    !fields?.enabled &&
    selected.options.some((option) => option.long === "--yes")
  )
    push(selected, "--yes");
  const args = [
    ...chain.flatMap((command) => [
      command.name(),
      ...(flagsByCommand.get(command) ?? []),
    ]),
    ...(positions.length === 0 ? [] : ["--", ...positions]),
  ];
  if (secretPrompt === undefined) return { args };
  return { args, secret: await terminal.ask(secretPrompt, true) };
}
