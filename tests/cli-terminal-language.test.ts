import { spawnSync } from "node:child_process";
import { expect, it, vi } from "vitest";
import { ticketCommand } from "../deploy/scripts/ticket-key-command.mjs";
import {
  restoreCommand,
  restoreMenu,
} from "../deploy/scripts/restore-command.mjs";
import { setupTexts } from "../deploy/scripts/setup-messages.mjs";
import {
  displayLocales,
  terminalDisplayLocale,
} from "../packages/shared/src/locale.js";
import { menuText } from "../apps/cli/src/menu-messages.js";
import { reviewFiles } from "../apps/cli/src/preflight.js";
import { recoveryMessages } from "../apps/cli/src/terminal.js";
import {
  formatTerminal,
  terminalMessages,
} from "../packages/server-setup-core/src/terminal-messages.mjs";
import {
  terminalWidth,
  wrapTerminal,
} from "../packages/server-setup-core/src/text-view.mjs";
import { actionQuestion } from "../packages/server-setup-core/src/terminal-picker.mjs";
import { pickerMessages } from "../apps/admin-cli/src/picker-messages.js";
import { adminKeys } from "../apps/admin-cli/src/web-keys.js";
import { adminCatalog } from "../apps/admin-web/src/admin-messages.js";
import { renderRecoveryMessage } from "../packages/client-core/src/index.js";

const separators = /\u00b7|[\u2190-\u21ff]|[-=]>/u;
const slots = (message: string) =>
  message.match(/\{\w+\}|--[a-z-]+/g)?.sort() ?? [];
it.each(displayLocales)(
  "keeps terminal keys and placeholders in %s",
  (locale) => {
    const en = terminalMessages("en"),
      catalog = terminalMessages(locale);
    if (locale !== "en") expect(catalog.usage).not.toBe(en.usage);
    expect(Object.keys(catalog).sort()).toEqual(Object.keys(en).sort());
    for (const [key, value] of Object.entries(catalog)) {
      expect(value.trim(), key).not.toBe("");
      expect(value, key).not.toMatch(separators);
      expect(value, key).not.toContain("{undefined}");
      expect(slots(value), key).toEqual(slots(en[key as keyof typeof en]));
    }
    for (const key of [
      "keyInUse",
      "planHelp",
      "deniedList",
      "approvalHelp",
      "archiveHelp",
      "pickHelp",
      "listOneOffSources",
      "sourceFileName",
      "sourceProject",
      "sourceDate",
      "jobDownload",
      "jobBundle",
      "showOutputRetention",
      "outputHours",
      "immediateCleanup",
      "reviewedPlanHash",
      "planRetention",
      "applyRetention",
    ] as const) {
      expect(catalog[key], key).toMatch(/[.。]$/u);
      if (locale !== "en") expect(catalog[key], key).not.toBe(en[key]);
    }
    for (const line of [
      catalog.inputDownload,
      catalog.inputGrant,
      catalog.includeInput,
    ])
      expect(line).toMatch(/[.。]$/u);
    const setup = setupTexts(locale);
    for (const key of ["backupConfirm", "relayDisable", "relayEnable"]) {
      const label = setup[key];
      if (!label) throw Error("Missing " + key);
      if (locale !== "en") expect(label).not.toBe(setupTexts("en")[key]);
      expect(actionQuestion(label, locale).match(/[?？]/gu)).toHaveLength(1);
    }
    expect(
      actionQuestion(catalog.applySettings, locale).match(/[?？]/gu),
    ).toHaveLength(1);
    const prompts = pickerMessages[locale];
    expect(Object.keys(prompts).sort()).toEqual(
      Object.keys(pickerMessages.en).sort(),
    );
    for (const operation of Object.keys(prompts) as (keyof typeof prompts)[]) {
      const words: readonly string[] = prompts[operation];
      const reference: readonly string[] = pickerMessages.en[operation];
      expect(words.map(slots), operation).toEqual(reference.map(slots));
      if (words[1])
        expect(words[1].match(/[?？]/gu), operation).toHaveLength(1);
      for (const text of words) {
        expect(text.trim(), operation).not.toBe("");
        expect(text, operation).not.toMatch(separators);
        if (locale !== "en") expect(reference, operation).not.toContain(text);
      }
    }
    const web = adminCatalog(locale);
    for (const key of adminKeys) {
      expect(web[key].trim(), key).not.toBe("");
      expect(slots(web[key]), key).toEqual(slots(adminCatalog("en")[key]));
    }
  },
);

it.each(["🇩🇪", "👩‍💻", "👍🏽", "1️⃣"])(
  "wraps %s as a single two-cell grapheme next to text and options",
  (symbol) => {
    const mixed = `日${symbol}本`;
    expect(terminalWidth(mixed)).toBe(6);
    expect(wrapTerminal(mixed, 4)).toBe(`日${symbol}\n本`);
    expect(wrapTerminal(mixed, 3)).toBe(`日\n${symbol}\n本`);
    expect(wrapTerminal(`--name${symbol}`, 7)).toBe(`--name\n${symbol}`);
    expect(wrapTerminal(mixed, undefined)).toBe(mixed);
  },
);

it("counts terminal cells and preserves flags, indentation and explicit breaks", () => {
  expect(terminalWidth("文A한e\u0301")).toBe(6);
  const text =
    "  描画設定を変更します。--approvalを指定してください。\n\n  한국어 설정";
  const lines = wrapTerminal(text, 14).split("\n");
  expect(lines.every((line) => terminalWidth(line) <= 14)).toBe(true);
  expect(lines.join("")).toContain("--approval");
  expect(lines).toContain("");
  expect(lines.filter(Boolean).every((line) => line.startsWith("  "))).toBe(
    true,
  );
  expect(wrapTerminal("文".repeat(42), 80)).toBe("文".repeat(40) + "\n文文");
  expect(wrapTerminal("文".repeat(42), undefined)).toBe("文".repeat(42));
});

function run(
  entry: string,
  locale: string,
  args: string[],
  columns?: number,
  fixture = false,
) {
  const tty =
    columns === undefined
      ? []
      : [
          "--import",
          "data:text/javascript," +
            encodeURIComponent(
              `Object.defineProperties(process.stdout,{isTTY:{value:true},columns:{value:${columns}}});`,
            ),
        ];
  if (fixture)
    tty.push(
      "--import",
      "data:text/javascript," +
        encodeURIComponent(
          "globalThis.fetch=async()=>Response.json({apiKey:null});",
        ),
    );
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", ...tty, entry, ...args],
    {
      env: {
        ...process.env,
        LATEX_RENDER_ADMIN_API_KEY: "fixture-private-value",
        LATEX_RENDER_BASE_URL: undefined,
        LATEX_RENDER_ADMIN_API_URL: undefined,
        CF_ACCESS_CLIENT_ID: undefined,
        CF_ACCESS_CLIENT_SECRET: undefined,
        LC_ALL: locale,
        LANGUAGE: "",
        N624_SETUP_LOCALE: locale,
        NO_COLOR: "1",
        FORCE_COLOR: undefined,
      },
      encoding: "utf8",
      input: "",
      timeout: 20000,
    },
  );
  expect(result.error).toBeUndefined();
  return result;
}
const admin = "apps/admin-cli/src/index.ts";
const document = "apps/cli/src/index.ts";
const server = "deploy/scripts/n624-latex-server.mjs";

it.each(["en", "ja"] as const)(
  "explains source search, bundles and retention in %s",
  (locale) => {
    const t = terminalMessages(locale);
    for (const [entry, args, sentences] of [
      [
        document,
        ["source", "list"],
        [t.listOneOffSources, t.sourceFileName, t.sourceProject, t.sourceDate],
      ],
      [
        document,
        ["jobs", "download"],
        [t.jobDownload, t.jobBundle, t.pickHelp],
      ],
      [document, ["projects", "retention"], [t.showOutputRetention]],
      [
        document,
        ["projects", "set-retention"],
        [
          "cleanup",
          t.immediateCleanup,
          t.outputHours,
          t.reviewedPlanHash,
          formatTerminal(t.planHelp, { option: "--plan-hash" }),
        ],
      ],
      [
        document,
        ["projects", "cleanup"],
        [formatTerminal(t.planHelp, { option: "--plan-hash" })],
      ],
      [
        admin,
        ["system", "set-font-updates"],
        [
          adminCatalog(locale).fontPreferences,
          adminCatalog(locale).fontWeekly,
          adminCatalog(locale).fontSaveOnly,
          adminCatalog(locale).fontAuthorization,
          adminCatalog(locale).fontWeeklyOwners,
        ],
      ],
      [
        admin,
        ["system", "font-updates"],
        [
          adminCatalog(locale).fontUpdates,
          adminCatalog(locale).fontUpdatesOff,
          adminCatalog(locale).fontAuthorization,
          adminCatalog(locale).fontWeeklyOwners,
          adminCatalog(locale).fontSafety,
          adminCatalog(locale).fontRetirementCheck,
          adminCatalog(locale).fontArchiveCheck,
          adminCatalog(locale).fontDelivery,
        ],
      ],
      [admin, ["system", "plan-retention"], [t.planRetention]],
      [
        admin,
        ["system", "apply-retention"],
        [t.applyRetention, t.reviewedPlanHash],
      ],
    ] as const) {
      const { status, stdout, stderr } = run(entry, locale, [
        ...args,
        "--help",
      ]);
      expect(status, stderr).toBe(0);
      for (const sentence of sentences)
        expect(stdout.replace(/\s+/g, "")).toContain(
          sentence.replace(/\s+/g, ""),
        );
    }
  },
  90000,
);

it.each(["ja", "zh-CN", "ko", "de", "fr"] as const)(
  "shows localized help in %s with unchanged options",
  (locale) => {
    const t = terminalMessages(locale);
    for (const [entry, args, flag] of [
      [admin, ["users", "create"], "--password-stdin"],
      [document, ["projects", "mark-final"], "--expected-selection-revision"],
      [server, ["setup"], "--ingress"],
    ] as const) {
      const { status, stdout, stderr } = run(entry, locale, [
        ...args,
        "--help",
      ]);
      expect(status, stderr).toBe(0);
      expect(stdout).toContain(t.usage + ":");
      expect(stdout).toContain(flag);
      expect(stdout).not.toMatch(separators);
      expect(stdout).not.toMatch(/\{[a-zA-Z][a-zA-Z0-9]*\}/);
      expect(stdout).not.toMatch(
        /undefined|display help for command|Keep an exact saved|Supply at least|Automatic \(recommended\)/,
      );
      if (entry === admin) {
        expect(stdout).toContain(t.required);
        expect(stdout).toContain(t.example + ": n624-latex admin users create");
      }
    }
  },
  90000,
);

it("explains how to include the input files in the admin download", () => {
  const t = terminalMessages("ja");
  for (const resource of ["sources", "jobs"]) {
    const help = run(admin, "ja", [resource, "download", "--help"]);
    expect(help.status, help.stderr).toBe(0);
    expect(help.stdout.replace(/\s/g, "")).toContain(
      t.inputGrant.replace(/\s/g, ""),
    );
    expect(help.stdout).toContain(
      resource === "jobs" ? "--include-source" : "--file",
    );
  }
  const invalid = run(
    admin,
    "ja",
    [
      "jobs",
      "download",
      "job_" + "a".repeat(32),
      "--reason",
      "Support",
      "--output",
      "bundle.zip",
    ],
    undefined,
    true,
  );
  expect(invalid.status).not.toBe(0);
  expect(invalid.stderr).toContain(
    formatTerminal(t.requires, {
      option: "--reason",
      required: "--include-source",
    }),
  );
}, 90000);

it.each([
  { input: false, output: false, interactive: false },
  { input: false, output: true, interactive: false },
  { input: true, output: false, interactive: false },
  { input: true, output: true, interactive: true },
])(
  "shows server help for stdin TTY=$input and stdout TTY=$output",
  ({ input, output, interactive }) => {
    const result = run(
      "--input-type=module",
      "en",
      [
        "-e",
        `
          import { restoreCommand } from "./deploy/scripts/restore-command.mjs";
          import { ticketCommand } from "./deploy/scripts/ticket-key-command.mjs";
          Object.defineProperty(process.stdin, "isTTY", { value: ${input} });
          await restoreCommand(["--help"], console.log);
          await ticketCommand(["--help"], console.log);
        `,
      ],
      output ? 120 : undefined,
    );
    expect(result.status, result.stderr).toBe(0);
    const help = result.stdout;
    if (interactive) {
      expect(help).toContain("server restore preview [ARCHIVE]");
      expect(help).toContain("server restore apply [ARCHIVE] [--approval ID]");
      expect(help).toContain(terminalMessages("en").archiveHelp);
      expect(help).toContain("server ticket-keys remove [KID] --reason TEXT");
    } else {
      expect(help).toContain("server restore preview ARCHIVE");
      expect(help).toContain("server restore apply ARCHIVE --approval ID");
      expect(help).not.toContain(terminalMessages("en").archiveHelp);
      expect(help).toContain("server ticket-keys remove KID --reason TEXT");
    }
    expect(help).toContain("server restore recover");
  },
  30000,
);

it.each(displayLocales)(
  "shows key and restore advice in %s",
  async (locale) => {
    vi.stubEnv("N624_SETUP_LOCALE", locale);
    try {
      const output: string[] = [];
      const print = (line: string) => {
        output.push(line);
      };
      const review = vi.fn(() => Promise.resolve(undefined));
      await ticketCommand(["--help"], print, undefined, review);
      await restoreCommand(["--help"], print, undefined, review);
      expect(review).not.toHaveBeenCalled();
      const [keys = "", restore = ""] = output;
      const t = terminalMessages(locale);
      const unwrapped = (line: string) => line.replace(/\s/g, "");
      expect(unwrapped(keys)).toContain(unwrapped(t.leak));
      expect(unwrapped(keys)).toContain(unwrapped(t.approvalHelp));
      expect(unwrapped(restore)).toContain(unwrapped(t.archiveHelp));
      expect(keys).not.toMatch(separators);
      expect(restore).not.toMatch(separators);
      if (locale !== "en")
        expect(unwrapped(restore)).toContain(
          unwrapped(
            formatTerminal(t.restore, { command: "server restore recover" }),
          ),
        );
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

it.each(displayLocales)(
  "reports owner readiness errors in the restore command and menu in %s",
  async (locale) => {
    vi.stubEnv("N624_SETUP_LOCALE", locale);
    try {
      const host = {
        lock() {
          throw Object.assign(new Error("private detail"), {
            code: "OWNER_NOT_READY",
          });
        },
      };
      const print = vi.fn();
      const message = setupTexts(locale).OWNER_NOT_READY;
      expect(await restoreCommand(["preview", "archive"], print, host)).toBe(1);
      expect(print).toHaveBeenCalledWith(
        JSON.stringify({ code: "OWNER_NOT_READY", message }),
      );
      print.mockClear();
      expect(await restoreMenu({ ask: () => "archive", print }, host)).toEqual({
        applied: false,
      });
      expect(print).toHaveBeenCalledWith(message);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

it("wraps Japanese descriptions on narrow terminals", () => {
  const { stdout, status } = run(
    admin,
    "ja",
    ["users", "create", "--help"],
    44,
  );
  expect(status).toBe(0);
  expect(stdout).toContain("--password-stdin");
  for (const line of stdout.split("\n"))
    expect(terminalWidth(line), line).toBeLessThanOrEqual(44);
}, 30000);

it.each([admin, document])(
  "keeps JSON parser failures unchanged for %s",
  (entry) => {
    const args = ["--json", "auth", "login"];
    const english = run(entry, "C", args);
    const translated = run(entry, "ja", args);
    expect(english.status).toBe(1);
    expect(translated.status).toBe(english.status);
    expect(translated.stderr).toBe(english.stderr);
    expect(translated.stdout).toBe(english.stdout);
    expect(JSON.parse(translated.stdout || translated.stderr)).toHaveProperty(
      "error",
    );
    const human = run(entry, "ja", args.slice(1));
    expect(human.stderr.replace(/\s/g, "")).toContain(
      formatTerminal(terminalMessages("ja").missing, {
        option: "--api-key-stdin",
      }).replace(/\s/g, ""),
    );
  },
  90000,
);

it("substitutes named values once, in the order chosen by the translation", () => {
  expect(
    formatTerminal("{path} {command}", { command: "get {path}", path: "$&" }),
  ).toBe("$& get {path}");
});

it("keeps missing file details and separates the human hint from JSON", () => {
  const items = [
    {
      path: "fig",
      source: "main.tex",
      line: 2,
      extensions: [".pdf", ".png"],
      canAdd: true,
    },
  ];
  const human = reviewFiles({ checkFiles: true });
  const json = reviewFiles({ checkFiles: true }, undefined, true);
  const locale = terminalDisplayLocale(process.env);
  const expectedSeparator =
    locale === "fr" ? " : " : ["ja", "zh-CN"].includes(locale) ? "：" : ": ";
  expect(() => human?.(items)).toThrow(
    /--add-file <path=local>.*\nfig \(main.tex:2\), \.pdf, \.png$/,
  );
  expect(() => json?.(items)).toThrow(
    expect.objectContaining({
      code: "MISSING_FILES",
      status: 400,
      message: `${menuText.missing}${expectedSeparator}--add-file <path=local>\nfig (main.tex:2) (.pdf .png)`,
      details: { missingFiles: items },
    }),
  );
});

it("explains conflicting admin options without a menu label", () => {
  const args = [
    "users",
    "update",
    "example",
    "--yes",
    "--email",
    "a@example.org",
    "--clear-email",
  ];
  const { status, stderr } = run(admin, "de", args, undefined, true);
  expect(status).toBe(1);
  expect(stderr.replace(/\s+/g, " ")).toContain(
    formatTerminal(terminalMessages("de").fieldUpdate, {
      set: "--email",
      clear: "--clear-email",
    }),
  );
  expect(stderr).not.toMatch(separators);
}, 30000);

it.each(displayLocales)(
  "gives complete recovery instructions in %s",
  (locale) => {
    const t = terminalMessages(locale);
    const labels = recoveryMessages(t);
    const key = "example-retry-key";
    const command =
      "n624-latex jobs retry job_example --idempotency-key " + key;
    const guidance = renderRecoveryMessage(
      {
        admissionUncertain: true,
        retryOfJobId: "job_example",
        idempotencyKey: key,
      },
      "n624-latex",
      labels,
    );
    expect(guidance).toBe(formatTerminal(t.replay, { command }));
    expect(guidance).toContain(command);
    expect(
      renderRecoveryMessage(
        {
          admissionUncertain: true,
          projectId: "project_example",
          idempotencyKey: key,
        },
        "n624-latex",
        labels,
      ),
    ).toBe(formatTerminal(t.draftRetry, { option: "--idempotency-key", key }));
    expect(
      renderRecoveryMessage(
        { jobId: "job_example", lastStatus: "running" },
        "n624-latex",
        labels,
      ),
    ).toBe(
      formatTerminal(t.checkJob, {
        command: "n624-latex jobs get job_example",
        status: "running",
      }),
    );
    expect(
      renderRecoveryMessage(
        { jobId: "job_example", lastStatus: null },
        "n624-latex",
        labels,
      ),
    ).toBe(
      formatTerminal(t.run, { command: "n624-latex jobs get job_example" }),
    );
  },
);

it.each(["created", "rotated"])(
  "localizes uncertain key receipt for %s without changing JSON",
  (action) => {
    const args =
      action === "created"
        ? [
            "api-keys",
            "create",
            "--service-account",
            "fixture",
            "--name",
            "private-name",
            "--scope",
            "render:create",
          ]
        : ["api-keys", "rotate", "private-id", "--yes"];
    const human = run(admin, "ja", args, undefined, true);
    expect(human.status).toBe(1);
    expect(human.stderr).toContain("API_KEY_RECEIPT_UNCERTAIN");
    expect(human.stderr.replaceAll("\n", "")).toContain("監査ログ");
    expect(human.stderr).not.toMatch(separators);
    expect(human.stderr.replace(/\s+/g, " ")).toContain(
      "audit list --action api_key." + action,
    );
    expect(human.stderr.replace(/\s+/g, " ")).toContain(
      "api-keys revoke <id> --yes",
    );
    expect(human.stderr).not.toMatch(
      /fixture-private-value|private-name|private-id/,
    );
    const json = run(admin, "ja", ["--json", ...args], undefined, true);
    expect(json.stderr).toBe(
      run(admin, "C", ["--json", ...args], undefined, true).stderr,
    );
    expect(json.stderr).toContain("API key receipt is uncertain.");
  },
  90000,
);
