import { auditMenuOptions, auditText } from "../apps/admin-cli/src/audit.js";
import { Readable } from "node:stream";
import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";
import * as menu from "../apps/admin-cli/src/menu.js";
import {
  loadRenderEngines,
  program,
  runAdminCli,
} from "../apps/admin-cli/src/index.js";
import { chooseAdminInvocation } from "../apps/admin-cli/src/menu.js";
import { locale } from "../apps/admin-cli/src/terminal.js";
import { adminCatalog } from "../apps/admin-web/src/admin-messages.js";
import { defined } from "./helpers/assert-defined.js";

type MenuCommand = Parameters<typeof chooseAdminInvocation>[0];
const requireAdmin = createRequire(
  new URL("../apps/admin-cli/package.json", import.meta.url),
);
const { Command } = requireAdmin("commander") as {
  Command: new () => MenuCommand;
};

function terminal(answers: string[]) {
  return {
    write: vi.fn(),
    ask: vi.fn<(prompt: string, secret?: boolean) => Promise<string>>(() => {
      const value = answers.shift();
      if (value === undefined) throw new Error("Unexpected terminal prompt");
      return Promise.resolve(value);
    }),
  };
}

it("shows server limits before changing a PNG setting through system config", async () => {
  const root = new Command();
  root
    .command("system")
    .command("config")
    .command("set")
    .argument("<key>")
    .argument("<value>")
    .requiredOption("--reason <reason>")
    .requiredOption("--yes");
  const io = terminal([
    "1",
    "1",
    "1",
    "preview_max_dpi",
    "300",
    "Capacity",
    "y",
  ]);
  const limits = "preview_max_dpi 150–1200 DPI";
  const result = await chooseAdminInvocation(root, io, false, undefined, () =>
    Promise.resolve(limits),
  );
  expect(io.write).toHaveBeenCalledWith(limits);
  expect(result?.args).toEqual([
    "system",
    "config",
    "set",
    "--reason=Capacity",
    "--yes",
    "--",
    "preview_max_dpi",
    "300",
  ]);
});

it("offers only the verified Runtime engines and rejects unlisted menu choices", async () => {
  const sources = program.commands.find(
    (command) => command.name() === "sources",
  );
  if (!sources) throw new Error("Missing sources command");
  const render = sources.commands.find(
    (command) => command.name() === "render",
  );
  if (!render) throw new Error("Missing render command");
  const io = terminal([
    String(program.commands.indexOf(sources) + 1),
    String(sources.commands.indexOf(render) + 1),
    "source_fixture",
    "y",
    "key_fixture",
    "",
    "platex",
    "uplatex",
    "xelatex",
    "n",
    "",
    "y",
  ]);
  const origin = "https://menu.example.test";
  const fetch = vi.fn<typeof globalThis.fetch>(() =>
    Promise.resolve(
      Response.json({
        engineVerification: "verified",
        engines: ["lualatex", "pdflatex", "xelatex"],
      }),
    ),
  );
  vi.stubEnv("LATEX_RENDER_BASE_URL", origin);
  vi.stubEnv("LATEX_RENDER_TRUSTED_ADMIN_ORIGINS", origin);
  vi.stubEnv("LATEX_RENDER_ADMIN_API_KEY", "fixture-key");
  vi.stubEnv("CF_ACCESS_CLIENT_ID", "");
  vi.stubEnv("CF_ACCESS_CLIENT_SECRET", "");
  vi.stubGlobal("fetch", fetch);
  try {
    const invocation = await chooseAdminInvocation(
      program,
      io,
      false,
      loadRenderEngines,
    );
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      new URL("/admin/api/v1/jobs/render-capabilities", origin),
      expect.anything(),
    );
    const enginePrompts = io.ask.mock.calls
      .map(([prompt]) => prompt)
      .filter((prompt) => prompt.startsWith("--engine"));
    expect(enginePrompts).toEqual(
      Array<string>(3).fill(
        "--engine <engine> (lualatex, pdflatex, xelatex) (optional): ",
      ),
    );
    expect(io.write).toHaveBeenCalledWith("Choose a listed value.\n");
    expect(invocation?.args).toEqual([
      "sources",
      "render",
      "--api-key-id=key_fixture",
      "--engine=xelatex",
      "--yes",
      "--",
      "source_fixture",
    ]);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it("keeps secrets out of command arguments and requires explicit confirmation", async () => {
  const program = new Command();
  const run = vi.fn();
  program
    .command("auth")
    .command("login")
    .requiredOption("--api-key-stdin")
    .action(run);
  const cancelled = terminal(["1", "1", ""]);
  expect(
    await chooseAdminInvocation(program, cancelled, false),
  ).toBeUndefined();
  expect(cancelled.ask).toHaveBeenCalledTimes(3);
  expect(run).not.toHaveBeenCalled();

  const accepted = terminal(["1", "1", "y", "fixture-secret"]);
  const invocation = await chooseAdminInvocation(program, accepted, false);
  expect(invocation).toEqual({
    args: ["auth", "login", "--api-key-stdin"],
    secret: "fixture-secret",
  });
  expect(accepted.ask).toHaveBeenLastCalledWith(expect.any(String), true);
  if (invocation === undefined)
    throw new Error("Expected a selected operation");
  await program.parseAsync(invocation.args, { from: "user" });
  expect(run).toHaveBeenCalledTimes(1);
});

it("explains job access and private font preparation in issuance help and the scope prompt", async () => {
  const keys = defined(program.commands.find((c) => c.name() === "api-keys"));
  const create = defined(keys.commands.find((c) => c.name() === "create"));
  const io = terminal([
    String(program.commands.indexOf(keys) + 1),
    String(keys.commands.indexOf(create) + 1),
    "n",
    "account",
    "example",
    "render:create",
    "n",
  ]);
  await chooseAdminInvocation(program, io, false);
  const prompt = io.ask.mock.calls.find(([label]) =>
    label.startsWith("--scope"),
  );
  const note = adminCatalog(locale).renderReadOwnNote;
  for (const text of [defined(prompt)[0], create.helpInformation()]) {
    expect(text).toContain("render:read:own");
    for (const scope of [
      "render:create",
      "render:project:read",
      "render:fonts:read",
      "render:fonts:write",
    ])
      expect(text.replace(/\s/g, "")).toContain(scope);
    expect(text.replace(/\s/g, "")).toContain(note.replace(/\s/g, ""));
    expect(text.replace(/\s/g, "")).toContain(
      (
        "(render:fonts:prepare)" + adminCatalog(locale).preparePrivateFonts
      ).replace(/\s/g, ""),
    );
  }
  expect(io.ask).toHaveBeenCalledTimes(7);
});

it("passes variadic fields, literal arguments, and confirmed changes to Commander", async () => {
  const program = new Command();
  const run = vi.fn();
  program
    .command("api-keys")
    .command("create")
    .argument("<name>")
    .requiredOption("--scope <scope...>")
    .requiredOption("--yes")
    .action(run);
  const io = terminal([
    "1",
    "1",
    "--literal-name",
    "render:create render:read:own",
    "y",
  ]);
  const invocation = await chooseAdminInvocation(program, io, true);
  if (invocation === undefined)
    throw new Error("Expected a selected operation");
  await program.parseAsync(invocation.args, { from: "user" });
  expect(run).toHaveBeenCalledWith(
    "--literal-name",
    {
      scope: ["render:create", "render:read:own"],
      yes: true,
    },
    expect.anything(),
  );
});

it("passes quoted and escaped variadic positional values to Commander", async () => {
  const program = new Command();
  const run = vi.fn();
  program.command("read").argument("<paths...>").action(run);
  const io = terminal(["1", String.raw`a "b c" 'd e' f\ g`, "y"]);

  const invocation = await chooseAdminInvocation(program, io, false);
  if (invocation === undefined)
    throw new Error("Expected a selected operation");
  await program.parseAsync(invocation.args, { from: "user" });
  expect(run).toHaveBeenCalledWith(
    ["a", "b c", "d e", "f g"],
    {},
    expect.anything(),
  );
});

it("passes quoted and escaped variadic option values to Commander", async () => {
  const program = new Command();
  const run = vi.fn();
  program.command("read").requiredOption("--file <path...>").action(run);
  const io = terminal([
    "1",
    String.raw`dir/"path with spaces.pdf" "a\"b" 'c\d' tail\ `,
    "y",
  ]);

  const invocation = await chooseAdminInvocation(program, io, false);
  if (invocation === undefined)
    throw new Error("Expected a selected operation");
  await program.parseAsync(invocation.args, { from: "user" });
  expect(run).toHaveBeenCalledWith(
    { file: ["dir/path with spaces.pdf", 'a"b', "c\\d", "tail "] },
    expect.anything(),
  );
});

it.each([
  {
    input: '"unclosed',
    japanese: false,
    message: "Unclosed quote or trailing backslash.\n",
  },
  {
    input: "trailing\\",
    japanese: true,
    message:
      "引用符が閉じていないか、末尾のバックスラッシュの後に文字がありません。\n",
  },
  { input: '""', japanese: false, message: "Enter a value.\n" },
])(
  "asks again after invalid list input $input",
  async ({ input, japanese, message }) => {
    const program = new Command();
    const run = vi.fn();
    program.command("read").requiredOption("--file <path...>").action(run);
    const io = terminal(["1", input, '"valid path.pdf"', "y"]);

    const invocation = await chooseAdminInvocation(program, io, japanese);
    expect(io.write).toHaveBeenCalledWith(message);
    expect(io.ask).toHaveBeenNthCalledWith(2, "--file <path...>: ");
    expect(io.ask).toHaveBeenNthCalledWith(3, "--file <path...>: ");
    if (invocation === undefined)
      throw new Error("Expected a selected operation");
    await program.parseAsync(invocation.args, { from: "user" });
    expect(run).toHaveBeenCalledWith(
      { file: ["valid path.pdf"] },
      expect.anything(),
    );
  },
);

it("rejects a variadic option value that starts with a hyphen after tokenization", async () => {
  const program = new Command();
  program.command("read").requiredOption("--file <path...>");
  const io = terminal(["1", 'valid.pdf "-invalid path.pdf"']);

  await expect(chooseAdminInvocation(program, io, false)).rejects.toThrow(
    "List values must not start with a hyphen",
  );
});

it("passes a trimmed non-variadic option value to Commander", async () => {
  const program = new Command();
  const run = vi.fn();
  program.command("read").requiredOption("--file <path>").action(run);
  const value = 'dir/"path with spaces.pdf"\\';
  const io = terminal(["1", `  ${value} `, "y"]);

  const invocation = await chooseAdminInvocation(program, io, false);
  if (invocation === undefined)
    throw new Error("Expected a selected operation");
  await program.parseAsync(invocation.args, { from: "user" });
  expect(run).toHaveBeenCalledWith({ file: value }, expect.anything());
});

it("retries blank input and trims a mandatory non-variadic positional value", async () => {
  const program = new Command();
  const run = vi.fn();
  program.command("read").argument("<path>").action(run);
  const io = terminal(["1", "   ", "  path with spaces.pdf  ", "y"]);

  const invocation = await chooseAdminInvocation(program, io, false);
  expect(io.write).toHaveBeenCalledWith("Enter a value.\n");
  if (invocation === undefined)
    throw new Error("Expected a selected operation");
  await program.parseAsync(invocation.args, { from: "user" });
  expect(run).toHaveBeenCalledWith(
    "path with spaces.pdf",
    {},
    expect.anything(),
  );
});

it.each(["=value", "-value", "--", "--json"])(
  "passes %s as a short-only option value",
  async (value) => {
    const program = new Command().option("--json");
    const run = vi.fn();
    program
      .command("read")
      .requiredOption("-x <required>")
      .requiredOption("-o [optional]")
      .action(run);
    const io = terminal(["1", value, value, "y"]);

    const invocation = await chooseAdminInvocation(program, io, false);
    if (invocation === undefined)
      throw new Error("Expected a selected operation");
    expect(invocation.args).toEqual(["read", `-x${value}`, `-o${value}`]);
    await program.parseAsync(invocation.args, { from: "user" });
    expect(run).toHaveBeenCalledWith({ x: value, o: value }, expect.anything());
    expect(program.opts()).toEqual({});
  },
);

it("shows upcoming runs in the backup status menu", async () => {
  const origin = "https://menu.example.test";
  vi.stubEnv("LATEX_RENDER_BASE_URL", origin);
  vi.stubEnv("LATEX_RENDER_TRUSTED_ADMIN_ORIGINS", origin);
  vi.stubEnv("LATEX_RENDER_ADMIN_API_KEY", "fixture-key");
  vi.stubEnv("CF_ACCESS_CLIENT_ID", "");
  vi.stubEnv("CF_ACCESS_CLIENT_SECRET", "");
  vi.stubGlobal("fetch", () =>
    Promise.resolve(
      Response.json({
        nextRuns: {
          backup: "waiting",
          verification: null,
          cleanup: "2030-01-01T03:02:00.000Z",
        },
      }),
    ),
  );
  const original = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const open = vi
    .spyOn(menu, "openAdminMenu")
    .mockResolvedValue({ args: ["backup", "status"] });
  try {
    Object.defineProperty(process.stdout, "isTTY", {
      value: true,
      configurable: true,
    });
    const input = Object.assign(Readable.from([]), { isTTY: true });
    expect(await runAdminCli(["node", "admin"], input)).toBe(0);
    const printed = stdout.mock.calls.map(([value]) => String(value)).join("");
    expect(printed).toContain("Next backup: Waiting for other work to finish");
    expect(printed).toContain("Next backup verification: Not scheduled");
    expect(printed).toContain("Next system cleanup: 2030-01-01T03:02:00.000Z");
  } finally {
    if (original) Object.defineProperty(process.stdout, "isTTY", original);
    else Reflect.deleteProperty(process.stdout, "isTTY");
    open.mockRestore();
    stdout.mockRestore();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it("runs backup retention status, preview and confirmed limits from the menu", async () => {
  const backup = program.commands.find(
    (command) => command.name() === "backup",
  );
  const retention = backup?.commands.find(
    (command) => command.name() === "retention",
  );
  const set = retention?.commands.find((command) => command.name() === "set");
  if (!backup || !retention || !set)
    throw new Error("Missing backup retention commands");
  const openBackup = String(program.commands.indexOf(backup) + 1);
  const openRetention = String(backup.commands.indexOf(retention) + 1);
  const runRetention = String(retention.commands.length + 1);
  const origin = "https://menu.example.test";
  const fetch = vi.fn<typeof globalThis.fetch>(() =>
    Promise.resolve(Response.json({ fixture: true })),
  );
  vi.stubEnv("LATEX_RENDER_BASE_URL", origin);
  vi.stubEnv("LATEX_RENDER_TRUSTED_ADMIN_ORIGINS", origin);
  vi.stubEnv("LATEX_RENDER_ADMIN_API_KEY", "fixture-key");
  vi.stubEnv("CF_ACCESS_CLIENT_ID", "");
  vi.stubEnv("CF_ACCESS_CLIENT_SECRET", "");
  vi.stubGlobal("fetch", fetch);
  const stdout = vi
    .spyOn(process.stdout, "write")
    .mockImplementation(() => true);
  const runMenu = async (answers: string[], japanese = false) => {
    const io = terminal(answers);
    const invocation = await chooseAdminInvocation(program, io, japanese);
    if (invocation === undefined)
      throw new Error("Expected a selected operation");
    fetch.mockClear();
    await program.parseAsync(invocation.args, { from: "user" });
    const [url, init] = fetch.mock.calls[0] ?? [];
    return {
      io,
      args: invocation.args,
      request: {
        method: init?.method,
        url:
          url instanceof Request
            ? url.url
            : url instanceof URL
              ? url.href
              : url,
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as unknown)
            : undefined,
      },
    };
  };
  try {
    const status = await runMenu([
      openBackup,
      openRetention,
      runRetention,
      "n",
      "y",
    ]);
    expect(status.io.write).toHaveBeenCalledWith(
      `  ${runRetention}. Run this command  ${retention.description()}\n`,
    );
    expect(status.args).toEqual(["backup", "retention"]);
    expect(status.request).toMatchObject({
      method: "GET",
      url: `${origin}/admin/api/v1/backups/retention`,
    });

    const preview = await runMenu(
      [openBackup, openRetention, runRetention, "y", "7", "2", "0", "y"],
      true,
    );
    expect(preview.io.write).toHaveBeenCalledWith(
      `  ${runRetention}. このコマンドを実行  ${retention.description()}\n`,
    );
    expect(preview.args).toEqual([
      "backup",
      "retention",
      "--max-age-days=7",
      "--max-generations=2",
      "--max-total-bytes=0",
    ]);
    expect(preview.request).toMatchObject({
      method: "GET",
      url: `${origin}/admin/api/v1/backups/retention?maxAgeDays=7&maxGenerations=2&maxTotalBytes=0`,
    });

    // Declining optional fields still asks for the limits the action needs.
    const declined = await runMenu([
      openBackup,
      openRetention,
      String(retention.commands.indexOf(set) + 1),
      "n",
      "8",
      "3",
      "1024",
      "monthly cleanup",
      "y",
    ]);
    expect(declined.args).toEqual([
      "backup",
      "retention",
      "--max-age-days=8",
      "--max-generations=3",
      "--max-total-bytes=1024",
      "set",
      "--reason=monthly cleanup",
      "--yes",
    ]);
    expect(declined.request).toEqual({
      method: "POST",
      url: `${origin}/admin/api/v1/backups/retention`,
      body: {
        maxAgeDays: 8,
        maxGenerations: 3,
        maxTotalBytes: 1024,
        reason: "monthly cleanup",
      },
    });

    const previewToken = "a".repeat(64);
    const confirmed = await runMenu([
      openBackup,
      openRetention,
      String(retention.commands.indexOf(set) + 1),
      "y",
      "7",
      "2",
      "0",
      "weekly cleanup",
      previewToken,
      "y",
    ]);
    expect(confirmed.io.ask).toHaveBeenCalledWith(
      expect.stringMatching(/^--max-age-days <days> \([^)]*\): $/),
    );
    expect(confirmed.args).toEqual([
      "backup",
      "retention",
      "--max-age-days=7",
      "--max-generations=2",
      "--max-total-bytes=0",
      "set",
      "--reason=weekly cleanup",
      `--preview-token=${previewToken}`,
      "--yes",
    ]);
    expect(confirmed.request).toEqual({
      method: "POST",
      url: `${origin}/admin/api/v1/backups/retention`,
      body: {
        maxAgeDays: 7,
        maxGenerations: 2,
        maxTotalBytes: 0,
        reason: "weekly cleanup",
        previewToken,
      },
    });
  } finally {
    stdout.mockRestore();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it("places parent options after their command and keeps leaf-only menus unchanged", async () => {
  const program = new Command();
  const groupRun = vi.fn();
  const leafRun = vi.fn();
  const group = program
    .command("group")
    .description("Show the group")
    .option("--limit <count>")
    .action(groupRun);
  group
    .command("leaf")
    .argument("<name>")
    .requiredOption("--yes")
    .action(leafRun);
  const plain = new Command();
  plain.command("group").command("leaf").action(leafRun);

  const io = terminal(["1", "1", "--name", "", "5", "y"]);
  const invocation = await chooseAdminInvocation(program, io, false);
  expect(io.write).toHaveBeenCalledWith(
    "  2. Run this command  Show the group\n",
  );
  expect(io.write).toHaveBeenCalledWith("Enter a value.\n");
  expect(invocation?.args).toEqual([
    "group",
    "--limit=5",
    "leaf",
    "--yes",
    "--",
    "--name",
  ]);
  if (invocation === undefined)
    throw new Error("Expected a selected operation");
  await program.parseAsync(invocation.args, { from: "user" });
  expect(leafRun).toHaveBeenCalledWith(
    "--name",
    { yes: true },
    expect.anything(),
  );
  expect(groupRun).not.toHaveBeenCalled();
  expect(group.opts()).toEqual({ limit: "5" });

  const plainIo = terminal(["1", "2", "1", "y"]);
  expect(await chooseAdminInvocation(plain, plainIo, false)).toEqual({
    args: ["group", "leaf"],
  });
  expect(plainIo.write).not.toHaveBeenCalledWith(
    expect.stringContaining("Run this command"),
  );
});

it("passes a parent's list option once per value so the subcommand name stays intact", async () => {
  const program = new Command();
  const leafRun = vi.fn();
  const group = program
    .command("group")
    .option("--tag <tags...>")
    .action(vi.fn());
  group.command("leaf").action(leafRun);
  const io = terminal(["1", "1", 'a "b c"', "y"]);

  const invocation = await chooseAdminInvocation(program, io, false);
  expect(invocation?.args).toEqual(["group", "--tag=a", "--tag=b c", "leaf"]);
  if (invocation === undefined)
    throw new Error("Expected a selected operation");
  await program.parseAsync(invocation.args, { from: "user" });
  expect(leafRun).toHaveBeenCalledOnce();
  expect(group.opts()).toEqual({ tag: ["a", "b c"] });
});

it("offers a parent with positional arguments only through its subcommands", async () => {
  const program = new Command();
  const leafRun = vi.fn();
  const group = program.command("group").argument("[name]").action(vi.fn());
  group.command("leaf").action(leafRun);
  const io = terminal(["1", "2", "1", "y"]);

  expect(await chooseAdminInvocation(program, io, false)).toEqual({
    args: ["group", "leaf"],
  });
  expect(io.write).not.toHaveBeenCalledWith(
    expect.stringContaining("Run this command"),
  );
});

it.each(["set", "reset"])(
  "asks for the user before confirming a %s of a per-user limit",
  async (action) => {
    const choices: string[] = [];
    let command: MenuCommand = program;
    for (const name of ["system", "config", action]) {
      const child: MenuCommand = defined(
        command.commands.find((c) => c.name() === name),
      );
      choices.push(String(command.commands.indexOf(child) + 1));
      command = child;
    }
    const args = ["max_user_active_jobs", ...(action === "set" ? ["3"] : [])];
    const io = terminal([...choices, ...args, "Review", "user_target", "y"]);
    expect(await chooseAdminInvocation(program, io, false)).toEqual({
      args: [
        "system",
        "config",
        action,
        "--reason=Review",
        "--user=user_target",
        "--yes",
        "--",
        ...args,
      ],
    });
  },
);

it("confirms an existing retention page with its user, cursor and review key", async () => {
  const choices: string[] = [];
  let command: MenuCommand = program;
  for (const name of ["system", "apply-retention"]) {
    const child: MenuCommand = defined(
      command.commands.find((c) => c.name() === name),
    );
    choices.push(String(command.commands.indexOf(child) + 1));
    command = child;
  }
  const hash = "a".repeat(64);
  const io = terminal([
    ...choices,
    "outputs",
    "y",
    "user_target",
    "job_1",
    hash,
    "Capacity",
    "y",
  ]);
  expect((await chooseAdminInvocation(program, io, false))?.args).toEqual([
    "system",
    "apply-retention",
    "--user=user_target",
    "--cursor=job_1",
    "--plan-hash=" + hash,
    "--reason=Capacity",
    "--yes",
    "--",
    "outputs",
  ]);
});

function mockSettingRequest(response: unknown) {
  const origin = "https://menu.example.test";
  vi.stubEnv("LATEX_RENDER_BASE_URL", origin);
  vi.stubEnv("LATEX_RENDER_TRUSTED_ADMIN_ORIGINS", origin);
  vi.stubEnv("LATEX_RENDER_ADMIN_API_KEY", "fixture-key");
  vi.stubEnv("CF_ACCESS_CLIENT_ID", "");
  vi.stubEnv("CF_ACCESS_CLIENT_SECRET", "");
  const fetch = vi.fn<typeof globalThis.fetch>(() =>
    Promise.resolve(Response.json(response)),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const namedSettings = [
  ["project_output_mode", "latest", 4],
  ["allow_project_artifact_pinning", "deny", 0],
] as const;

it.each(namedSettings)(
  "preserves numeric JSON and displays names with --format text for %s",
  async (key, word, value) => {
    const fetch = mockSettingRequest({});
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const confirm = ["--reason", "Review", "--yes"];
    const setting = {
      key,
      value,
      minimum: key === "project_output_mode" ? 1 : 0,
    };
    const preview = { key, currentValue: 1, proposedValue: value };
    try {
      for (const [args, response, field] of [
        [["set", key, word, ...confirm], setting, "value"],
        [["reset", key, ...confirm], setting, "value"],
        [["preview", key, word], preview, "proposedValue"],
        [["preview", key], preview, "proposedValue"],
      ] as const) {
        for (const flags of [
          [],
          ["--json"],
          ["--format", "json"],
          ["--format", "text"],
        ]) {
          stdout.mockClear();
          fetch.mockResolvedValueOnce(Response.json(response));
          const argv = ["node", "admin", "system", "config", ...args, ...flags];
          expect(await runAdminCli(argv, Readable.from([]))).toBe(0);
          const output = stdout.mock.calls
            .map(([chunk]) => String(chunk))
            .join("");
          if (flags.includes("text")) {
            expect(output).toContain(field + ": " + word);
          } else {
            expect(JSON.parse(output)).toEqual(response);
          }
        }
      }
      expect(fetch).toHaveBeenCalledTimes(16);
    } finally {
      stdout.mockRestore();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  },
);

it.each(namedSettings)(
  "selects %s by word and sends its stored value",
  async (key, word, value) => {
    const choices: string[] = [];
    let command: MenuCommand = program;
    for (const name of ["system", "config", "set"]) {
      const child: MenuCommand = defined(
        command.commands.find((c) => c.name() === name),
      );
      choices.push(String(command.commands.indexOf(child) + 1));
      command = child;
    }
    const io = terminal([
      ...choices,
      key,
      word,
      ...(word === "deny" ? ["Review", "user_target"] : ["", "Review"]),
      "y",
    ]);
    const invocation = defined(await chooseAdminInvocation(program, io, false));
    expect(invocation.args.slice(-2)).toEqual([key, word]);
    expect(io.write).toHaveBeenCalledWith(expect.stringContaining(" " + word));
    const fetch = mockSettingRequest({ key, value });
    const stdout = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    const original = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    const open = vi.spyOn(menu, "openAdminMenu").mockResolvedValue(invocation);
    try {
      Object.defineProperty(process.stdout, "isTTY", {
        value: true,
        configurable: true,
      });
      const input = Object.assign(Readable.from([]), { isTTY: true });
      expect(await runAdminCli(["node", "admin"], input)).toBe(0);
      expect(
        JSON.parse(fetch.mock.calls[0]?.[1]?.body as string),
      ).toMatchObject({
        key,
        value,
      });
      expect(stdout).toHaveBeenCalledWith(
        expect.stringContaining("value: " + word),
      );
      await program.parseAsync(["system", "config", "preview", key, word], {
        from: "user",
      });
      const target = fetch.mock.calls[1]?.[0];
      expect(target instanceof Request ? target.url : String(target)).toContain(
        `value=${value}`,
      );
    } finally {
      if (original) Object.defineProperty(process.stdout, "isTTY", original);
      else Reflect.deleteProperty(process.stdout, "isTTY");
      open.mockRestore();
      stdout.mockRestore();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  },
);

it("reads stored system, user and setup choice changes in audit history", () => {
  const entry = {
    id: "event",
    action: "system.config_updated",
    actor_type: "system",
    target_type: "system_setting",
    target_id: "project_output_mode",
    created_at: "2026-12-24",
    result: "success",
  };
  const items = [
    { ...entry, metadata_json: '{"oldValue":2,"newValue":5}' },
    {
      ...entry,
      target_id: "allow_project_artifact_pinning",
      metadata_json: '{"currentValue":1,"proposedValue":0}',
    },
    {
      ...entry,
      action: "server.settings.applied",
      target_id: "server-settings",
      metadata_json:
        '{"changes":[{"name":"operator.projectOutputMode","before":1,"after":3}]}',
    },
  ];
  const text = auditText({ items, page: 1, pageSize: 50, total: 3 }, "en");
  expect(text).toContain("final → all");
  expect(text).toContain("allow → deny");
  expect(text).toContain("timed → individual");
});

it("runs the system configuration overview from the menu", async () => {
  const system = program.commands.find(
    (command) => command.name() === "system",
  );
  const config = system?.commands.find(
    (command) => command.name() === "config",
  );
  if (!system || !config) throw new Error("Missing system config command");
  const origin = "https://menu.example.test";
  const fetch = vi.fn<typeof globalThis.fetch>(() =>
    Promise.resolve(Response.json({ items: [] })),
  );
  vi.stubEnv("LATEX_RENDER_BASE_URL", origin);
  vi.stubEnv("LATEX_RENDER_TRUSTED_ADMIN_ORIGINS", origin);
  vi.stubEnv("LATEX_RENDER_ADMIN_API_KEY", "fixture-key");
  vi.stubEnv("CF_ACCESS_CLIENT_ID", "");
  vi.stubEnv("CF_ACCESS_CLIENT_SECRET", "");
  vi.stubGlobal("fetch", fetch);
  const stdout = vi
    .spyOn(process.stdout, "write")
    .mockImplementation(() => true);
  try {
    const run = String(config.commands.length + 1);
    const io = terminal([
      String(program.commands.indexOf(system) + 1),
      String(system.commands.indexOf(config) + 1),
      run,
      "y",
    ]);
    const invocation = await chooseAdminInvocation(program, io, false);
    expect(io.write).toHaveBeenCalledWith(
      `  ${run}. Run this command  ${config.description()}\n`,
    );
    expect(invocation).toEqual({ args: ["system", "config"] });
    if (invocation === undefined)
      throw new Error("Expected a selected operation");
    await program.parseAsync(invocation.args, { from: "user" });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url instanceof URL ? url.href : url).toBe(
      `${origin}/admin/api/v1/system/config`,
    );
    expect(init?.method).toBe("GET");
  } finally {
    stdout.mockRestore();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it("asks for every parent option but lets one with a default stay blank", async () => {
  const program = new Command();
  const leafRun = vi.fn();
  const group = program
    .command("group")
    .option("--format <format>", "Output format", "text")
    .option("--limit <count>")
    .option("--verbose")
    .action(vi.fn());
  group.command("leaf").action(leafRun);
  // Blank default, blank required value (asked again), limit, verbose flag.
  const io = terminal(["1", "1", "", "", "5", "y", "y"]);

  const invocation = await chooseAdminInvocation(program, io, false);
  expect(io.ask.mock.calls.map(([prompt]) => prompt)).toEqual([
    "> ",
    "> ",
    "--format <format> (Output format) (optional): ",
    "--limit <count>: ",
    "--limit <count>: ",
    "--verbose? [y/N] ",
    "group leaf? [y/N] ",
  ]);
  expect(io.write).toHaveBeenCalledWith("Enter a value.\n");
  expect(invocation?.args).toEqual(["group", "--limit=5", "--verbose", "leaf"]);
  if (invocation === undefined)
    throw new Error("Expected a selected operation");
  await program.parseAsync(invocation.args, { from: "user" });
  expect(leafRun).toHaveBeenCalledOnce();
  expect(group.opts()).toEqual({ format: "text", limit: "5", verbose: true });
});

it("selects TeX history from the registered command and cancels before dispatch", async () => {
  const tex = program.commands.find((command) => command.name() === "tex");
  if (!tex) throw new Error("Missing TeX menu");
  const choices = [
    String(program.commands.indexOf(tex) + 1),
    String(
      tex.commands.findIndex((command) => command.name() === "history") + 1,
    ),
  ];
  const io = terminal([...choices, "y"]);
  expect(await chooseAdminInvocation(program, io, false)).toEqual({
    args: ["tex", "history"],
  });
  expect(io.write).toHaveBeenCalledWith(expect.stringContaining("history"));
  expect(
    await chooseAdminInvocation(program, terminal([...choices, ""]), false),
  ).toBeUndefined();
});

it("uses the history endpoint without root, limits terminal fields and preserves JSON", async () => {
  const origin = "https://menu.example.test";
  const secret = "fixture-private-value";
  const body = {
    items: [
      {
        id: "imgop_one",
        type: "apply",
        startedAt: "2026-12-19T00:00:00Z",
        updateReason: "security",
        status: "failed",
        log: secret,
      },
    ],
  };
  const fetch = vi.fn<typeof globalThis.fetch>(() =>
    Promise.resolve(Response.json(body)),
  );
  vi.stubEnv("LATEX_RENDER_BASE_URL", origin);
  vi.stubEnv("LATEX_RENDER_TRUSTED_ADMIN_ORIGINS", origin);
  vi.stubEnv("LATEX_RENDER_ADMIN_API_KEY", secret);
  vi.stubEnv("CF_ACCESS_CLIENT_ID", "");
  vi.stubEnv("CF_ACCESS_CLIENT_SECRET", "");
  vi.stubGlobal("fetch", fetch);
  const original = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  const columns = Object.getOwnPropertyDescriptor(process.stdout, "columns");
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  const open = vi
    .spyOn(menu, "openAdminMenu")
    .mockResolvedValue({ args: ["tex", "history"] });
  const cli = ["node", "admin"];
  const input = Object.assign(Readable.from([]), { isTTY: true });
  try {
    Object.defineProperty(process.stdout, "isTTY", {
      value: true,
      configurable: true,
    });
    Object.defineProperty(process.stdout, "columns", {
      value: 20,
      configurable: true,
    });
    expect(await runAdminCli(cli, input)).toBe(0);
    expect(fetch).toHaveBeenCalledWith(
      new URL("/admin/api/v1/tex-environment/operations", origin),
      expect.objectContaining({ method: "GET" }),
    );
    const printed = stdout.mock.calls.map(([value]) => String(value)).join("");
    expect(printed).toContain("updateReason: security");
    expect(printed).toContain("status: failed");
    expect(printed).not.toContain(secret);
    fetch.mockResolvedValueOnce(
      Response.json({ error: { message: secret } }, { status: 403 }),
    );
    expect(await runAdminCli(cli, input)).not.toBe(0);
    expect(JSON.stringify(stderr.mock.calls)).not.toContain(secret);
    stdout.mockClear();
    expect(
      await runAdminCli(
        [...cli, "tex", "history", "--json"],
        Readable.from([]),
      ),
    ).toBe(0);
    expect(
      JSON.parse(stdout.mock.calls.map(([value]) => String(value)).join("")),
    ).toEqual(body);
    expect(open).toHaveBeenCalledTimes(2);
  } finally {
    for (const [key, descriptor] of [
      ["isTTY", original],
      ["columns", columns],
    ] as const) {
      if (descriptor) Object.defineProperty(process.stdout, key, descriptor);
      else Reflect.deleteProperty(process.stdout, key);
    }
    open.mockRestore();
    stdout.mockRestore();
    stderr.mockRestore();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it("lists open notifications, reads details and confirms a shared seen mark", async () => {
  const index = program.commands.findIndex(
    (child) => child.name() === "notifications",
  );
  const group = program.commands[index];
  if (!group) throw new Error("Missing notifications menu");
  const choose = (action: string, ...answers: string[]) => {
    const item = group.commands.findIndex((child) => child.name() === action);
    return chooseAdminInvocation(
      program,
      terminal([String(index + 1), String(item + 1), ...answers]),
      false,
    );
  };
  expect(await choose("list", "n", "y")).toEqual({
    args: ["notifications", "list"],
  });
  expect(await choose("list", "y", "y", "y")).toEqual({
    args: ["notifications", "list", "--all"],
  });
  expect(await choose("get", "fixture", "y")).toEqual({
    args: ["notifications", "get", "--", "fixture"],
  });
  expect(await choose("seen", "fixture", "n")).toBeUndefined();
  expect(await choose("seen", "fixture", "y")).toEqual({
    args: ["notifications", "seen", "--yes", "--", "fixture"],
  });
});

it("asks for exactly one role or existing ID before confirming approval", async () => {
  const group = program.commands.findIndex(
    (command) => command.name() === "users",
  );
  const requests = defined(program.commands[group]).commands.findIndex(
    (command) => command.name() === "requests",
  );
  const approve = defined(
    defined(program.commands[group]).commands[requests],
  ).commands.findIndex((command) => command.name() === "approve");
  const choose = (...answers: string[]) =>
    chooseAdminInvocation(
      program,
      terminal([
        String(group + 1),
        String(requests + 1),
        String(approve + 1),
        "request_fixture",
        ...answers,
      ]),
      false,
    );
  expect(await choose("n", "user", "y")).toEqual({
    args: [
      "users",
      "requests",
      "approve",
      "--role=user",
      "--yes",
      "--",
      "request_fixture",
    ],
  });
  expect(await choose("y", "user_target", "y")).toEqual({
    args: [
      "users",
      "requests",
      "approve",
      "--user=user_target",
      "--yes",
      "--",
      "request_fixture",
    ],
  });
  expect(await choose("n", "admin", "n")).toBeUndefined();
});

it("offers named audit actions and four outcome choices", async () => {
  const index = program.commands.findIndex((c) => c.name() === "audit");
  const actions = auditMenuOptions("--action");
  const entry = actions.findIndex(([name]) => name === "render.completed");
  const io = terminal([
    String(index + 1),
    "1",
    "y",
    "",
    "",
    String(entry + 1),
    "",
    "",
    "2",
    "",
    "",
    "y",
  ]);
  const invocation = await chooseAdminInvocation(program, io, false);
  expect(auditMenuOptions("--outcome")).toHaveLength(4);
  expect(io.write.mock.calls.flat().join("")).toContain(actions[entry]?.[1]);
  expect(invocation?.args).toEqual([
    "audit",
    "list",
    "--action=render.completed",
    "--outcome=failed",
  ]);
});

it("checks Fontsource files without a prompt and explains the gap before a single approval", async () => {
  const system = defined(program.commands.find((c) => c.name() === "system"));
  const select = (name: string) => [
    String(program.commands.indexOf(system) + 1),
    String(system.commands.findIndex((c) => c.name() === name) + 1),
  ];
  const review = terminal(select("preview-fontsource"));
  expect((await chooseAdminInvocation(program, review, false))?.args).toEqual([
    "system",
    "preview-fontsource",
  ]);
  const token = "d".repeat(64);
  for (const reply of ["n", "y"]) {
    const io = terminal([...select("confirm-fontsource"), token, reply]);
    const invocation = await chooseAdminInvocation(program, io, false);
    expect(io.write).toHaveBeenCalledWith(
      adminCatalog(locale).fontsourceRisk + "\n",
    );
    expect(invocation?.args).toEqual(
      reply === "n"
        ? undefined
        : ["system", "confirm-fontsource", "--preview-token=" + token, "--yes"],
    );
  }
});

it("explains saving and weekly requirements before confirming all three font preferences", async () => {
  const system = defined(program.commands.find((c) => c.name() === "system"));
  for (const reply of ["n", "y"]) {
    const io = terminal([
      String(program.commands.indexOf(system) + 1),
      String(
        system.commands.findIndex((c) => c.name() === "set-font-updates") + 1,
      ),
      "42",
      "7",
      "on",
      "off",
      "on",
      "Review",
      reply,
    ]);
    const result = await chooseAdminInvocation(program, io, false);
    expect(io.write).toHaveBeenCalledWith(
      [
        adminCatalog(locale).fontSaveOnly,
        adminCatalog(locale).fontAuthorization,
        adminCatalog(locale).fontWeeklyOwners,
        "",
      ].join("\n"),
    );
    expect(result?.args).toEqual(
      reply === "n"
        ? undefined
        : [
            "system",
            "set-font-updates",
            "--expected-revision=7",
            "--enabled=on",
            "--normal-updates=off",
            "--security-updates=on",
            "--reason=Review",
            "--yes",
            "--",
            "42",
          ],
    );
  }
});
