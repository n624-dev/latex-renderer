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
  const { AdminHttpError } =
    await import("../apps/admin-cli/src/diagnostics.js");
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
    httpError: (status: number) => new AdminHttpError(status, {}),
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

it.each(["y", "n"])(
  "confirms a write-only key by ID before rotating (%s)",
  async (answer) => {
    const f = await fixture(["key_1", answer]);
    f.request.mockRejectedValue(f.httpError(403));
    const result = f.run("api-keys", "rotate", "--yes");
    if (answer === "y") await result;
    else await expect(result).rejects.toBe(f.cancelled);
    expect(f.request.mock.calls).toEqual([
      ["GET", "/api-keys"],
      ["GET", "/api-keys/key_1"],
    ]);
    expect(f.lines).toContain(
      "This will replace the API key key_1. This cannot be undone.",
    );
    expect(f.lines.join(" ")).not.toContain("fixture-issued-once");
    expect(f.send).toHaveBeenCalledTimes(answer === "y" ? 1 : 0);
    if (answer === "y")
      expect(f.send.mock.calls[0]?.[0].pathname).toMatch(
        /\/api-keys\/key_1\/rotate$/,
      );
  },
);

it("keeps mutation authorization after both reads are denied", async () => {
  const f = await fixture(["user_1", "y"]);
  f.request.mockRejectedValue(f.httpError(403));
  f.send.mockResolvedValueOnce(Response.json({}, { status: 403 }));
  await expect(f.run("users", "disable")).rejects.toMatchObject({
    status: 403,
  });
  expect(f.request.mock.calls).toEqual([
    ["GET", "/users"],
    ["GET", "/users/user_1"],
  ]);
  expect(f.lines).toContain("This will disable the account user_1.");
  expect(f.lines.join(" ")).not.toContain("cannot be undone");
  expect(f.send).toHaveBeenCalledOnce();
});

it.each([401, 404, 409, 500])(
  "stops on detail HTTP %i after list denial",
  async (status) => {
    const f = await fixture(["key_1"]);
    const failure = f.httpError(status);
    f.request
      .mockRejectedValueOnce(f.httpError(403))
      .mockRejectedValueOnce(failure);
    await expect(f.run("api-keys", "rotate")).rejects.toBe(failure);
    expect(f.send).not.toHaveBeenCalled();
  },
);

it.each([
  { ...row, id: "key_2" },
  { ...row, revoked_at: "2020-01-01" },
  { ...row, expires_at: "2020-01-01" },
])(
  "checks the returned ID and eligibility on manual rotation",
  async (item) => {
    const f = await fixture(["key_1"]);
    f.request
      .mockRejectedValueOnce(f.httpError(403))
      .mockResolvedValueOnce(item);
    await expect(f.run("api-keys", "rotate")).rejects.toBe(f.cancelled);
    expect(f.send).not.toHaveBeenCalled();
  },
);

it("rejects invalid and repeated manual IDs before detail lookup", async () => {
  const f = await fixture(["../key", "job_1"]);
  f.request.mockRejectedValue(f.httpError(403));
  await expect(f.run("api-keys", "rotate")).rejects.toBe(f.cancelled);
  await expect(
    f.pickAdmin(f.ctx, "jobs", "bulk-delete", ["job_1"]),
  ).rejects.toBe(f.cancelled);
  expect(f.request.mock.calls).toEqual([
    ["GET", "/api-keys"],
    ["GET", "/jobs"],
  ]);
  expect(f.send).not.toHaveBeenCalled();
});

it.each([
  ["get", "revoked", ["Revoked", "Expired", "Active"]],
  ["revoke", "expired", ["Expired", "Active"]],
  ["rotate", "key_1", ["Active"]],
] as const)(
  "selects eligible keys for %s through the admin menu",
  async (action, id, states) => {
    const f = await fixture([]);
    const { chooseAdminInvocation } =
      await import("../apps/admin-cli/src/menu.js");
    const group = f.program.commands.findIndex((c) => c.name() === "api-keys");
    const operation =
      f.program.commands[group]?.commands.findIndex(
        (c) => c.name() === action,
      ) ?? -1;
    const answers = [String(group + 1), String(operation + 1), "1", "y"];
    f.ctx.io.ask = () => Promise.resolve(answers.shift());
    const invocation = await chooseAdminInvocation(
      f.program,
      {
        write: () => {},
        ask: () => Promise.reject(new Error("Unexpected prompt")),
      },
      false,
      undefined,
      undefined,
      f.ctx,
    );
    expect(invocation).toEqual({ args: ["api-keys", action] });
    f.lines.length = 0;
    await f.run(...(invocation?.args ?? []));
    const rows = f.lines.filter((line) => line.includes("demo"));
    expect(
      rows.map((line) => line.match(/Revoked|Expired|Active/)?.[0]),
    ).toEqual(states);
    expect(f.send).toHaveBeenCalledOnce();
    expect(
      f.send.mock.calls[0]?.[0].pathname.endsWith(
        "/api-keys/" + id + (action === "get" ? "" : "/" + action),
      ),
    ).toBe(true);
  },
);

it("keeps localized states and disambiguates sanitized names in narrow confirmations", async () => {
  vi.resetModules();
  const f = await fixture(["", "n"], "ja");
  f.ctx.io = { ...f.ctx.io, columns: 24 };
  const name = "Report\u001b[31m\u202e";
  f.request.mockResolvedValueOnce({
    items: [
      { ...row, name, expires_at: "2020-01-01" },
      { ...row, id: "key_2" },
    ],
  });
  await expect(f.run("api-keys", "revoke")).rejects.toBe(f.cancelled);
  const text = f.lines.join("");
  expect(text).toContain("期限切れ");
  expect(text).toContain("有効");
  expect(text).toContain(
    "Report（Editorial、1月5日 10:00） [key_1]のAPIキーを失効させます。",
  );
  expect(text).not.toContain("\u001b");
  expect(text).not.toContain("\u202e");
  for (const line of f.lines)
    expect(terminalWidth(line)).toBeLessThanOrEqual(24);
  expect(f.send).not.toHaveBeenCalled();
  vi.resetModules();
});

it("confirms the manual user and identity separately without reading a secret", async () => {
  const f = await fixture(["user_1", "identity_1", "n"]);
  f.request.mockRejectedValue(f.httpError(403));
  await expect(
    f.run("users", "unlink-identity", "--reason", "review"),
  ).rejects.toBe(f.cancelled);
  expect(f.lines.join(" ")).toContain("from user_1.");
  expect(f.lines).toContain("identity_1");
  expect(f.send).not.toHaveBeenCalled();
});

it("can finish a manual batch and checks each job before sending it once", async () => {
  const f = await fixture(["job_1", "2", "job_2", "1", "y"]);
  f.request.mockRejectedValue(f.httpError(403));
  await f.run("jobs", "bulk-delete");
  expect(f.lines).toContain(
    "This will delete the job job_1. This cannot be undone.",
  );
  expect(f.lines).toContain(
    "This will delete the job job_2. This cannot be undone.",
  );
  expect(f.send).toHaveBeenCalledOnce();
  expect(JSON.parse(f.send.mock.calls[0]?.[1].body ?? "")).toEqual({
    ids: ["job_1", "job_2"],
  });
});

it("keeps an expired manual key eligible for revocation and uses its verified name", async () => {
  const f = await fixture(["key_1", "n"]);
  f.request
    .mockRejectedValueOnce(f.httpError(403))
    .mockResolvedValueOnce({ ...row, expires_at: "2020-01-01" });
  await expect(f.run("api-keys", "revoke")).rejects.toBe(f.cancelled);
  expect(f.lines).toContain(
    "This will revoke the API key Report (Editorial, Jan 5 10:00). This cannot be undone.",
  );
  expect(f.send).not.toHaveBeenCalled();
});

it("excludes keys for disabled service accounts from rotation", async () => {
  const f = await fixture([]);
  f.request
    .mockResolvedValueOnce({ items: [row] })
    .mockResolvedValueOnce({ status: "disabled" });
  await expect(f.run("api-keys", "rotate")).rejects.toBe(f.cancelled);
  expect(f.send).not.toHaveBeenCalled();
});

const pending = {
  id: "req_01",
  displayName: "Demo",
  email: "one@example.test",
  provider: "oidc",
  requestedAt: "2026-01-05T10:00:00",
};
const destination = {
  id: "user_1",
  display_name: "Sample",
  email: "link@example.test",
  status: "active",
};
it.each(["ja", "en"])(
  "records the exact %s approval review and refuses the link",
  async (language) => {
    vi.resetModules();
    const f = await fixture(["2", "n"], language);
    f.request
      .mockResolvedValueOnce({
        items: [
          pending,
          {
            ...pending,
            id: "req_02",
            email: "two@example.test",
            requestedAt: "2026-01-05T11:00:00",
          },
        ],
      })
      .mockResolvedValueOnce(destination);
    await expect(
      f.run("users", "requests", "approve", "--user", "user_1", "--yes"),
    ).rejects.toBe(f.cancelled);
    expect(f.request.mock.calls).toEqual([
      ["GET", "/users/requests"],
      ["GET", "/users/user_1"],
    ]);
    expect(f.send).not.toHaveBeenCalled();
    const screen = f.lines.join("\n") + "\n";
    const expected = readFileSync(
      new URL(
        "./fixtures/cli-pick/approval-" + language + ".txt",
        import.meta.url,
      ),
      "utf8",
    );
    if (
      screen !== expected ||
      /[\p{Cc}\p{Cf}]|fixture-|lra_|lrk_|[a-f0-9]{32}|Bearer|https?:/iu.test(
        screen.replaceAll("\n", ""),
      ) ||
      screen.match(/\S+@\S+/g)?.length !== 4
    )
      throw Error("Unexpected approval screen");
    f.output.mockRestore();
    process.stdout.write(
      "CLI_PICK_BEGIN approval-" +
        language +
        "\n" +
        screen +
        "CLI_PICK_END approval-" +
        language +
        "\n",
    );
    vi.resetModules();
  },
  30000,
);

it.each([null, "one@example.test"])(
  "checks both external identities when email is %j",
  async (email) => {
    const f = await fixture(["2", "n"]);
    f.ctx.io = { ...f.ctx.io, columns: 18, rows: 80 };
    const entries = [
      { ...pending, email },
      { ...pending, email, id: "req_02", displayName: "Demo\u202e" },
    ];
    f.request.mockResolvedValueOnce({ items: entries });
    for (const entry of entries)
      f.request.mockResolvedValueOnce({
        ...entry,
        issuer: "https://id.example.test",
        subject: "person_" + entry.id,
      });
    await expect(
      f.run("users", "requests", "approve", "--role", "admin"),
    ).rejects.toBe(f.cancelled);
    expect(f.request.mock.calls.slice(1)).toEqual(
      entries.map((item) => ["GET", "/users/requests/" + item.id]),
    );
    const text = f.lines.join("");
    expect(text.split("person_req_02")).toHaveLength(3);
    expect(text).toContain("person_req_01");
    expect(text).toContain("Role  admin");
    expect(text).not.toContain("\u202e");
    expect(f.lines.every((line) => terminalWidth(line) <= 18)).toBe(true);
    expect(f.send).not.toHaveBeenCalled();
  },
);
it.each([
  { id: "other" },
  { subject: "\u202e" },
  { issuer: "" },
  { provider: "other" },
  { displayName: "other" },
  { email: "other@example.test" },
  { requestedAt: "later" },
])("rejects mismatched or unidentifiable detail %j", async (change) => {
  const f = await fixture(["1", "y"]);
  const item = { ...pending, email: null };
  f.request.mockResolvedValueOnce({ items: [item] }).mockResolvedValueOnce({
    ...item,
    issuer: "issuer",
    subject: "demo",
    ...change,
  });
  await expect(
    f.run("users", "requests", "approve", "--role", "owner", "--yes"),
  ).rejects.toMatchObject({ code: "INVALID_ADMIN_RESPONSE" });
  expect(f.send).not.toHaveBeenCalled();
});
it("does not fall back to ID-only approval after two denials", async () => {
  const f = await fixture(["req_01", "y"]);
  f.request.mockRejectedValue(f.httpError(403));
  await expect(
    f.run("users", "requests", "approve", "--role", "admin"),
  ).rejects.toMatchObject({ status: 403 });
  expect(f.send).not.toHaveBeenCalled();
});
it("checks the menu link destination again before approval", async () => {
  const f = await fixture([]);
  const { chooseAdminInvocation } =
    await import("../apps/admin-cli/src/menu.js");
  const answers: string[] = [];
  let parent = f.program;
  for (const word of ["users", "requests", "approve"]) {
    const index = parent.commands.findIndex((c) => c.name() === word);
    answers.push(String(index + 1));
    const child = parent.commands[index];
    if (!child) throw Error("Missing command");
    parent = child;
  }
  answers.push("2", "1", "y");
  f.ctx.menu = { parent: [] };
  f.ctx.io.ask = () => Promise.resolve(answers.shift());
  f.request
    .mockResolvedValueOnce({
      items: [
        { ...destination, id: "user_0", email: "first@example.test" },
        destination,
      ],
    })
    .mockResolvedValueOnce({ items: [pending] })
    .mockResolvedValueOnce({ ...destination, email: "changed@example.test" });
  const invocation = await chooseAdminInvocation(
    f.program,
    { write: () => {}, ask: () => Promise.resolve("y") },
    false,
    undefined,
    undefined,
    f.ctx,
  );
  expect(invocation?.args).toContain("--user=user_1");
  await expect(f.run(...(invocation?.args ?? []))).rejects.toMatchObject({
    code: "INVALID_ADMIN_RESPONSE",
  });
  expect(f.send).not.toHaveBeenCalled();
});
it.each([
  ["users", "disable"],
  ["service-accounts", "delete"],
  ["users", "set-password"],
  ["users", "update"],
  ["users", "unlink-identity"],
] as const)(
  "distinguishes sanitized duplicates for %s %s",
  async (group, action) => {
    const unlink = action === "unlink-identity";
    const f = await fixture(["2", ...(unlink ? ["2"] : []), "n"]);
    const identities = ["id_001", "id_002"].map((id) => ({
      id,
      provider: "oidc",
      issuer: "example",
      subject: id + "-subject",
      preferred_username: "Demo",
    }));
    f.request.mockResolvedValueOnce({
      items: ["user_1", "user_2"].map((id, i) => ({
        ...destination,
        id,
        display_name: i ? "Demo" : "Demo\x1b[31m",
        identities,
      })),
    });
    const flags =
      action === "set-password"
        ? ["--login-name", "login", "--password-stdin", "--reason", "test"]
        : unlink
          ? ["--reason", "test"]
          : action === "update"
            ? ["--role", "owner"]
            : [];
    await expect(f.run(group, action, ...flags)).rejects.toBe(f.cancelled);
    const text = f.lines.join("");
    expect(text).toContain("[user_1]");
    expect(text.split("[user_2]")).toHaveLength(3);
    if (group === "users")
      expect(text.split(destination.email)).toHaveLength(4);
    if (unlink) expect(text.split("id_002-subject")).toHaveLength(3);
    expect(f.send).not.toHaveBeenCalled();
  },
);

it("refuses identical provider identities even with different request IDs", async () => {
  const f = await fixture(["1", "y"]);
  const entries = [pending, { ...pending, id: "req_02" }];
  f.request.mockResolvedValueOnce({ items: entries });
  for (const entry of entries)
    f.request.mockResolvedValueOnce({
      ...entry,
      issuer: "issuer",
      subject: "same",
    });
  await expect(
    f.run("users", "requests", "approve", "--role", "user"),
  ).rejects.toMatchObject({ code: "INVALID_ADMIN_RESPONSE" });
  expect(f.send).not.toHaveBeenCalled();
});
it("submits only the reviewed request and role after a positive answer", async () => {
  const f = await fixture(["2", "y"]);
  f.request.mockResolvedValueOnce({
    items: [pending, { ...pending, id: "req_02", email: "two@example.test" }],
  });
  f.send.mockResolvedValueOnce(Response.json({ id: "req_02" }));
  await f.run("users", "requests", "approve", "--role", "user");
  expect(f.lines.join("").split("two@example.test")).toHaveLength(3);
  expect(f.send).toHaveBeenCalledOnce();
  expect(f.send.mock.calls[0]?.[0].pathname).toMatch(
    /\/users\/requests\/req_02\/approve$/,
  );
  expect(JSON.parse(f.send.mock.calls[0]?.[1].body ?? "")).toEqual({
    role: "user",
  });
});

it("shows the selected same-name menu account again at the final decision", async () => {
  const f = await fixture(["2", "1", "n"]);
  f.ctx.menu = { parent: [] };
  f.request
    .mockResolvedValueOnce({
      items: [
        { ...destination, id: "user_0", email: "first@example.test" },
        destination,
      ],
    })
    .mockResolvedValueOnce({ items: [pending] })
    .mockResolvedValueOnce(destination);
  const choice = await f.pickAdmin(f.ctx, "users", "approve");
  f.ctx.menu.link = choice;
  await expect(
    f.run("users", "requests", "approve", "--user", choice.id),
  ).rejects.toBe(f.cancelled);
  const text = f.lines.join("\n");
  expect(text.split("link@example.test")).toHaveLength(3);
  expect(text.split("first@example.test")).toHaveLength(2);
  expect(text).toContain("grant it all the rights");
  expect(f.send).not.toHaveBeenCalled();
});

it("keeps a known user ID visible if only the identity must be entered after denial", async () => {
  const f = await fixture(["identity_1", "n"]);
  f.request.mockRejectedValue(f.httpError(403));
  await expect(
    f.run("users", "unlink-identity", "user_1", "--reason", "review"),
  ).rejects.toBe(f.cancelled);
  expect(f.lines.join("")).toContain("user_1");
  expect(f.lines).toContain("identity_1");
  expect(f.send).not.toHaveBeenCalled();
});
