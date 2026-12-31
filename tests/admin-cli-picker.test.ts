import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import type { PickerContext } from "../apps/admin-cli/src/picker.js";
import { terminalWidth } from "../packages/server-setup-core/src/text-view.mjs";

const row = {
  id: "key_1",
  name: "Report",
  service_account_id: "account_1",
  prefix: "demo",
  kind: "render",
  created_at: "2026-01-05T10:00:00",
  expires_at: null,
  revoked_at: null,
};
const planHash = "c".repeat(64);
const limits = { maxAgeDays: 7, maxGenerations: 2, maxTotalBytes: 0 };
const origin = "https://menu.example.test";
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function fixture(answers: (string | undefined)[], language = "en") {
  vi.stubEnv("LC_ALL", language);
  vi.stubEnv("LANGUAGE", "");
  vi.stubEnv("NO_COLOR", "1");
  vi.stubEnv("LATEX_RENDER_BASE_URL", origin);
  vi.stubEnv("LATEX_RENDER_TRUSTED_ADMIN_ORIGINS", origin);
  vi.stubEnv("LATEX_RENDER_ADMIN_API_KEY", "fixture-key");
  vi.stubEnv("CF_ACCESS_CLIENT_ID", "");
  vi.stubEnv("CF_ACCESS_CLIENT_SECRET", "");
  const { program, runAdminCli } =
    await import("../apps/admin-cli/src/index.js");
  const { installPicker, cancelled, pickAdmin } =
    await import("../apps/admin-cli/src/picker.js");
  const lines: string[] = [];
  const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const error = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  const send = vi.fn<
    (url: URL, options: { body: string }) => Promise<Response>
  >(() =>
    Promise.resolve(
      Response.json({ id: "key_2", apiKey: "fixture-issued-once" }),
    ),
  );
  vi.stubGlobal("fetch", send);
  const request = vi.fn<PickerContext["request"]>((_method, path) => {
    if (path === "/service-accounts/account_1")
      return Promise.resolve({ name: "Editorial" });
    if (path === "/service-accounts")
      return Promise.resolve({
        items: [{ id: "account_1", name: "Editorial", status: "active" }],
      });
    if (path === "/system/retention")
      return Promise.resolve({
        applied: false,
        planHash,
        entries: [{ id: "job_1", proposedRetention: "tomorrow" }],
      });
    return Promise.resolve({
      items: [
        { ...row, id: "revoked", revoked_at: "2020-01-01" },
        { ...row, id: "expired", expires_at: "2020-01-01" },
        row,
      ],
    });
  });
  const backup = vi.fn<PickerContext["backup"]>(() =>
    Promise.resolve({
      previewToken: planHash,
      archives: [{ name: "old" }],
      proposedPlan: { delete: ["old"] },
    }),
  );
  const ctx: PickerContext = {
    request,
    backup,
    limits: () => limits,
    io: {
      columns: 110,
      write: (line) => lines.push(line),
      ask: (move) => {
        lines.push((move?.(0) ?? "> ").trimEnd());
        if (!answers.length) throw new Error("Unexpected prompt");
        return Promise.resolve(answers.shift());
      },
    },
  };
  const parse = installPicker(program);
  return {
    run: (...args: string[]) => parse(ctx, args),
    runAdminCli,
    program,
    request,
    backup,
    output,
    error,
    lines,
    ctx,
    send,
    cancelled,
    pickAdmin,
  };
}
it.each(["ja", "en"])(
  "matches the %s terminal selection and confirmation with synthetic metadata",
  async (language) => {
    vi.resetModules();
    const f = await fixture(["", "n"], language);
    await expect(f.run("api-keys", "rotate", "--yes")).rejects.toBe(
      f.cancelled,
    );
    expect(f.send).not.toHaveBeenCalled();
    expect(f.lines.join("\n") + "\n").toBe(
      readFileSync(
        new URL("./fixtures/cli-pick/" + language + ".txt", import.meta.url),
        "utf8",
      ),
    );
    f.output.mockRestore();
    process.stdout.write(
      [
        "CLI_PICK_BEGIN admin-" + language,
        ...f.lines,
        "CLI_PICK_END admin-" + language,
        "",
      ].join("\n"),
    );
  },
  30000,
);
it("sends one rotation and prints the issued value only in the receipt", async () => {
  const f = await fixture(["", "y"]);
  await f.run("api-keys", "rotate");
  expect(f.send).toHaveBeenCalledOnce();
  expect(f.send.mock.calls[0]?.[0].href).toMatch(/\/api-keys\/key_1\/rotate$/);
  expect(f.lines.join(" ")).not.toContain("fixture-issued-once");
  expect(f.error).not.toHaveBeenCalled();
  expect(
    f.output.mock.calls
      .map(([s]) => String(s))
      .join("")
      .split("fixture-issued-once"),
  ).toHaveLength(2);
});
it.each([
  ["1", ["render:create", "render:read:own"]],
  ["2", ["render:create"]],
] as const)(
  "creates with account and purpose %s after review",
  async (mode, scopes) => {
    const f = await fixture([
      "",
      "Report",
      mode,
      ...(mode === "2" ? ["1", "13"] : []),
      "y",
    ]);
    await f.run("api-keys", "create");
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.send.mock.calls[0]?.[0].href).toMatch(
      /\/service-accounts\/account_1\/api-keys$/,
    );
    expect(JSON.parse(f.send.mock.calls[0]?.[1].body ?? "")).toEqual({
      name: "Report",
      scopes,
    });
  },
);
it.each(["", "yes", "Y", " y", undefined, "y"])(
  "checks the retention hash before sending the apply request, %j",
  async (answer) => {
    const f = await fixture([answer]);
    const result = f.run(
      "system",
      "apply-retention",
      "outputs",
      "--reason",
      "cleanup",
      "--yes",
    );
    if (answer === "y") await result;
    else await expect(result).rejects.toBe(f.cancelled);
    expect(f.request).toHaveBeenCalledWith("POST", "/system/retention", {
      kind: "outputs",
      userId: undefined,
      cursor: undefined,
    });
    expect(f.lines.join(" ")).toContain("job_1");
    expect(f.lines.join(" ")).not.toContain(planHash);
    expect(f.send).toHaveBeenCalledTimes(answer === "y" ? 1 : 0);
    if (answer === "y")
      expect(JSON.parse(f.send.mock.calls[0]?.[1].body ?? "")).toEqual({
        kind: "outputs",
        reason: "cleanup",
        planHash,
      });
  },
);
it("passes the hidden backup token once and never retries a conflict", async () => {
  const f = await fixture(["y"]);
  f.send.mockResolvedValueOnce(
    Response.json({ error: { code: "STALE_PREVIEW" } }, { status: 409 }),
  );
  await expect(
    f.run(
      "backup",
      "retention",
      "--max-age-days",
      "7",
      "--max-generations",
      "2",
      "--max-total-bytes",
      "0",
      "set",
      "--reason",
      "cleanup",
    ),
  ).rejects.toMatchObject({ status: 409 });
  expect(f.backup).toHaveBeenCalledWith(
    "GET",
    "/backups/retention?maxAgeDays=7&maxGenerations=2&maxTotalBytes=0",
  );
  expect(f.lines.join(" ")).toContain("old");
  expect(f.lines.join(" ")).not.toContain(planHash);
  expect(f.send).toHaveBeenCalledOnce();
  expect(JSON.parse(f.send.mock.calls[0]?.[1].body ?? "")).toEqual({
    ...limits,
    reason: "cleanup",
    previewToken: planHash,
  });
});
it("pages through history, handles narrow Japanese labels and refuses empty and interrupted lists", async () => {
  const f = await fixture(["1", ""]);
  f.ctx.io = { ...f.ctx.io, columns: 12 };
  f.request
    .mockResolvedValueOnce({ items: [], nextCursor: "page+" })
    .mockResolvedValueOnce({
      items: [{ id: "op_1", type: "環境の更新", status: "done" }],
    });
  expect(await f.pickAdmin(f.ctx, "tex", "operation")).toMatchObject({
    id: "op_1",
  });
  expect(f.request).toHaveBeenLastCalledWith(
    "GET",
    "/tex-environment/operations?cursor=page%2B",
  );
  for (const line of f.lines) {
    expect(terminalWidth(line)).toBeLessThanOrEqual(12);
    expect(line).not.toContain("\u001b");
  }
  f.request.mockResolvedValueOnce({ items: [] });
  await expect(f.run("api-keys", "revoke")).rejects.toBe(f.cancelled);
  f.request.mockRejectedValueOnce(new Error("offline"));
  await expect(f.run("notifications", "seen")).rejects.toThrow("offline");
  expect(f.send).not.toHaveBeenCalled();
});
it("uses the same picker from the numbered admin menu without constructing a yes flag", async () => {
  const f = await fixture([]);
  const { chooseAdminInvocation } =
    await import("../apps/admin-cli/src/menu.js");
  const answers = [
    String(f.program.commands.findIndex((c) => c.name() === "api-keys") + 1),
    String(
      (f.program.commands
        .find((c) => c.name() === "api-keys")
        ?.commands.findIndex((c) => c.name() === "rotate") ?? -1) + 1,
    ),
  ];
  f.ctx.io.ask = () => Promise.resolve(answers.shift());
  expect(
    await chooseAdminInvocation(
      f.program,
      {
        write: () => {},
        ask: () => Promise.reject(new Error("Unexpected ID prompt")),
      },
      false,
      undefined,
      undefined,
      f.ctx,
    ),
  ).toEqual({ args: ["api-keys", "rotate"] });
});
it("keeps explicit targets, redirected input and JSON on the original path", async () => {
  const f = await fixture([]);
  await expect(f.run("api-keys", "rotate", "key_1")).rejects.toMatchObject({
    code: "commander.missingMandatoryOptionValue",
  });
  await f.run("api-keys", "rotate", "key_1", "--yes");
  expect(f.send).toHaveBeenCalledOnce();
  for (const flags of [[], ["--json"], ["--format=json"]]) {
    const input = Object.assign(Readable.from([]), { isTTY: flags.length > 0 });
    expect(
      await f.runAdminCli(
        ["node", "admin", "api-keys", "rotate", ...flags],
        input,
      ),
    ).not.toBe(0);
  }
  expect(f.request).not.toHaveBeenCalled();
  expect(f.send).toHaveBeenCalledOnce();
});

it.each([
  [
    "users",
    "disable",
    { id: "user_1", display_name: "Mori", status: "active" },
  ],
  [
    "service-accounts",
    "delete",
    { id: "account_1", name: "Editorial", status: "disabled" },
  ],
  [
    "jobs",
    "cancel",
    { id: "job_1", entrypoint: "report.tex", status: "queued" },
  ],
  [
    "sources",
    "delete",
    { id: "src_1", entrypoints: ["report.tex"], deletable: true },
  ],
  [
    "notifications",
    "seen",
    { id: "alert_1", cause: "storage_low", seenAt: null, closedAt: null },
  ],
] as const)(
  "requires a second decision on %s %s",
  async (group, action, item) => {
    const f = await fixture(["", "n"]);
    f.request.mockResolvedValueOnce({ items: [item] });
    await expect(f.run(group, action, "--yes")).rejects.toBe(f.cancelled);
    const name = {
      users: "Mori",
      "service-accounts": "Editorial",
      jobs: "report.tex",
      sources: "report.tex",
      notifications: "Storage nearly full",
    }[group];
    expect(
      f.lines.filter((line) => line.includes(name)).length,
    ).toBeGreaterThanOrEqual(2);
    expect(f.lines.join(" ")).not.toContain(item.id);
    expect(f.send).not.toHaveBeenCalled();
  },
);
it("does not post a missing or invalid plan and never repeats an expired one", async () => {
  const f = await fixture(["y"]);
  const run = () =>
    f.run("system", "apply-retention", "sources", "--reason", "review");
  f.request.mockResolvedValueOnce({ entries: [], applied: false });
  await expect(run()).rejects.toMatchObject({ code: "INVALID_ADMIN_RESPONSE" });
  expect(f.send).not.toHaveBeenCalled();
  f.send.mockResolvedValueOnce(
    Response.json(
      { error: { code: "RETENTION_PLAN_CHANGED" } },
      { status: 409 },
    ),
  );
  await expect(run()).rejects.toMatchObject({ status: 409 });
  expect(f.send).toHaveBeenCalledOnce();
  expect(f.request).toHaveBeenCalledTimes(2);
});
it("keeps the selected notification ID and uses only open unseen items", async () => {
  const f = await fixture(["", "y"]);
  f.request.mockResolvedValueOnce({
    items: [
      { id: "seen", cause: "storage_low", seenAt: "2026-01-01" },
      { id: "open", cause: "storage_low", seenAt: null },
    ],
  });
  await f.run("notifications", "seen");
  expect(f.request).toHaveBeenCalledWith("GET", "/notifications");
  expect(f.send.mock.calls[0]?.[0].pathname).toMatch(
    /\/notifications\/open\/seen$/,
  );
});
it("does not expose a malformed receipt or retry an uncertain rotation", async () => {
  const f = await fixture(["", "y"]);
  f.send.mockResolvedValueOnce(
    new Response("fixture-interrupted-value", { status: 502 }),
  );
  await expect(f.run("api-keys", "rotate")).rejects.toThrow(/api_key\.rotated/);
  expect(f.send).toHaveBeenCalledOnce();
  expect(f.lines.join(" ")).not.toContain("fixture-interrupted-value");
  expect(f.output).not.toHaveBeenCalled();
  expect(f.error).not.toHaveBeenCalled();
});
