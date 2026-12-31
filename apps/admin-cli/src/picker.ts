import { notificationLabel, humanText } from "./messages.js";
import type { Command } from "commander";
import { adminApiScopes, renderApiScopes } from "@latex-renderer/contracts";
import { AppError } from "@latex-renderer/shared";
import {
  chooseTerminal,
  terminalText,
  menuBack,
  targetRows,
  confirmTerminal,
  writeMenuLine,
  type MenuTerminal,
} from "../../../packages/server-setup-core/src/terminal-picker.mjs";
import { textView } from "../../../packages/server-setup-core/src/text-view.mjs";
import { record } from "./diagnostics.js";
import { pickerMessages, pickerPrompt } from "./picker-messages.js";
import { formatTerminal } from "../../../packages/server-setup-core/src/terminal-messages.mjs";
import { locale, words as t, keyWords, adminLabels } from "./terminal.js";

const messages = pickerMessages[locale];
type Row = Record<string, unknown>;
type Request = (
  method: string,
  path: string,
  body?: unknown,
) => Promise<unknown>;
export type PickerContext = {
  io: MenuTerminal;
  menu?: { parent: string[]; link?: Choice; controller?: AbortController };
  request: Request;
  backup: Request;
  limits: (options: Record<string, string>) => Record<string, number>;
};
export const cancelled = new Error("cancelled");
const paths: Record<string, string> = {
  users: "/users",
  "users requests": "/users/requests",
  "service-accounts": "/service-accounts",
  "api-keys": "/api-keys",
  jobs: "/jobs",
  sources: "/sources",
  notifications: "/notifications",
  tex: "/tex-environment/operations",
  system: "/system/font-updates",
  "ticket-keys": "/system/ticket-keys",
  render: "/jobs/render-targets",
};
const options: Record<string, string[]> = {
  "service-accounts create": ["user"],
  "api-keys create": ["serviceAccount", "name", "scope"],
  "sources create": ["key"],
  "sources reference": ["apiKeyId"],
  "sources render": ["apiKeyId"],
  "system apply-retention": ["planHash"],
  "backup retention set": ["previewToken"],
  "system set-font-updates": ["expectedRevision"],
};
export function pickFields(command: Command, path: string) {
  const group = path.slice(0, path.lastIndexOf(" "));
  const positional =
    Boolean(paths[group]) &&
    ["id", "ids", "kid"].includes(command.registeredArguments[0]?.name() ?? "");
  const flags = options[path] ?? [];
  return { positional, flags, enabled: positional || flags.length > 0 };
}
function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function scalar(value: unknown) {
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : "";
}
function validId(id: string) {
  return /^[a-zA-Z0-9_][a-zA-Z0-9._:-]*$/.test(id);
}
function keyState(row: Row) {
  if (row.revoked_at !== null) return "revoked";
  if (
    row.expires_at !== null &&
    !(Date.parse(scalar(row.expires_at)) > Date.now())
  )
    return "expired";
  return "active";
}
function available(row: Row, group: string, action: string) {
  if (group === "api-keys") {
    if (action === "get") return true;
    if (action === "revoke") return row.revoked_at === null;
    return scalar(row.name).trim() !== "" && keyState(row) === "active";
  }
  if (group === "users" || group === "service-accounts") {
    if (group === "users" && action === "approve" && row.status === "disabled")
      return false;
    if (action === "enable") return row.status === "disabled";
    if (["disable", "create"].includes(action)) return row.status === "active";
  }
  if (group === "notifications" && action === "seen")
    return !row.seenAt && !row.closedAt;
  if (group === "sources") {
    if (action === "delete") return row.deletable === true;
    if (action !== "get") return row.status === "ready";
  }
  if (group === "jobs") {
    const closed = [
      "failed",
      "timeout",
      "canceled",
      "rejected",
      "succeeded",
      "expired",
    ].includes(scalar(row.status));
    if (action === "cancel")
      return [
        "reserved",
        "uploading",
        "queued",
        "validating",
        "running",
      ].includes(scalar(row.status));
    const stages = record(row.stages);
    const pdf = record(stages.pdf).status === "succeeded";
    if (action === "download") return row.status === "succeeded" || pdf;
    if (action === "retry-svg") {
      const svg = record(stages.svg);
      const failed = ["failed", "timeout", "canceled"];
      return (
        failed.includes(scalar(row.status)) &&
        pdf &&
        failed.includes(scalar(svg.status)) &&
        typeof svg.attempt === "number" &&
        svg.attempt < 8
      );
    }
    if (["delete", "bulk-delete", "retry"].includes(action)) return closed;
  }
  return true;
}
function visible(value: unknown) {
  return typeof value === "string" ? terminalText(value).trim() : "";
}
function describe(r: Row, id: string, account?: string, group?: string) {
  const name =
    scalar(
      (group === "users requests"
        ? r.displayName
        : group === "users"
          ? r.display_name
          : undefined) ??
        r.name ??
        r.display_name ??
        r.displayName ??
        r.documentName ??
        r.entrypoint ??
        list(r.entrypoints)[0] ??
        r.apiKeyName ??
        notificationLabel(r.cause) ??
        r.cause ??
        r.preferred_username ??
        r.provider ??
        r.type,
    ) || t.untitled;
  const date = scalar(
    r.created_at ??
      r.createdAt ??
      r.startedAt ??
      r.openedAt ??
      r.requestedAt ??
      r.linked_at,
  );
  const status = scalar(r.status);
  const key =
    (
      {
        active: "enabled",
        ready: "enabled",
        timeout: "timedOut",
        done: "succeeded",
      } as Record<string, string>
    )[status] ?? status;
  const translated = [
    "enabled",
    "disabled",
    "running",
    "failed",
    "succeeded",
    "reserved",
    "uploading",
    "queued",
    "validating",
    "timedOut",
    "canceled",
    "rejected",
    "deleted",
    "deleting",
    "expired",
  ].includes(key)
    ? adminLabels[key as keyof typeof adminLabels]
    : undefined;
  const identity = group === "users requests" || group === "identity";
  const info = identity
    ? [
        visible(group === "identity" ? r.email_at_provider : r.email) || "—",
        visible(r.provider),
        ...(r.issuer || r.subject
          ? [
              (adminLabels.identityIssuer || "Issuer") +
                " " +
                visible(r.issuer),
              (adminLabels.identitySubject || "Subject") +
                " " +
                visible(r.subject),
            ]
          : []),
      ]
    : group === "users"
      ? [visible(r.email) || "—"]
      : group === "service-accounts"
        ? [visible(r.owner_user_id), visible(r.client_type)].filter(Boolean)
        : [];
  const context = info.length
    ? info.join(locale === "ja" ? "、" : ", ")
    : (account ?? scalar(r.serviceAccountName ?? r.service_account_id));
  const before = info.length
    ? info
    : r.prefix !== undefined
      ? [context, scalar(r.prefix), scalar(r.kind)]
      : context
        ? [context]
        : [];
  const state =
    account === undefined
      ? undefined
      : {
          revoked: adminLabels.revokedState || "Revoked",
          expired: adminLabels.dailyExpired || "Expired",
          active: adminLabels.enabled || "Active",
        }[keyState(r)];
  return {
    id,
    name,
    date,
    before,
    context,
    details: [
      state ||
        translated ||
        status.replace(/^[a-z]/, (letter) => letter.toUpperCase()),
      scalar(r.userLabel),
      scalar(r.role),
      scalar(r.revision),
    ],
  };
}
function prompt(path: string) {
  if (path === "jobs bulk-delete") return messages["jobs delete"];
  if (
    [
      "service-accounts enable",
      "service-accounts disable",
      "service-accounts update",
    ].includes(path)
  )
    path = path.replace("service-accounts", "users");
  return pickerPrompt(locale, path);
}
function invalid(): never {
  throw new AppError(
    "INVALID_ADMIN_RESPONSE",
    adminLabels.theServerReturnedAnInvalidResponse ||
      "The server returned an invalid response.",
    502,
  );
}
async function choose(io: MenuTerminal, title: string, items: string[]) {
  if (!items.length) {
    writeMenuLine(io, t.empty);
    throw cancelled;
  }
  const index = await chooseTerminal(io, title, items, t.back, locale);
  if (index === undefined) throw menuBack;
  if (index === null) throw cancelled;
  return index;
}
async function read(io: MenuTerminal, label: string) {
  writeMenuLine(io, label);
  const answer = await io.ask();
  if (answer === undefined) throw menuBack;
  const value = answer?.trim();
  if (!value) throw cancelled;
  return value;
}
function denied(error: unknown) {
  return error instanceof AppError && error.status === 403;
}
type Choice = { id: string; target: string; row: Row; manual?: boolean };
// Request IDs and times cannot establish which external account receives access.
async function identifyRequests(
  rows: Choice[],
  request: Request,
  manual: boolean,
) {
  const emails = rows.map(({ row }) =>
    visible(row.email).normalize("NFKC").toLowerCase(),
  );
  const identities = new Set<string>();
  for (const [i, choice] of rows.entries()) {
    const { row, id } = choice;
    const email = emails[i];
    if (
      row.id !== id ||
      !visible(row.provider) ||
      visible(row.provider) !== row.provider ||
      !visible(row.displayName)
    )
      invalid();
    if (
      !manual &&
      email &&
      /^[^\s@]+@[^\s@]+$/u.test(email) &&
      visible(row.email) === row.email &&
      emails.indexOf(email) === emails.lastIndexOf(email)
    )
      continue;
    const detail = manual
      ? row
      : record(
          await request("GET", "/users/requests/" + encodeURIComponent(id)),
        );
    if (
      detail.id !== id ||
      ["displayName", "provider", "email", "requestedAt"].some(
        (key) => (detail[key] ?? null) !== (row[key] ?? null),
      )
    )
      invalid();
    const fields = [detail.provider, detail.issuer, detail.subject];
    if (fields.some((value) => !visible(value) || visible(value) !== value))
      invalid();
    const key = JSON.stringify(
      fields.map((value) =>
        visible(value).normalize("NFKC").replace(/\s+/gu, " "),
      ),
    );
    if (identities.has(key)) invalid();
    identities.add(key);
    choice.row = detail;
  }
}
async function linkTarget(ctx: PickerContext, id: string) {
  if (!validId(id)) invalid();
  const user = record(
    await ctx.request("GET", "/users/" + encodeURIComponent(id)),
  );
  const prior = ctx.menu?.link;
  if (
    user.id !== id ||
    user.status === "disabled" ||
    !visible(user.display_name) ||
    (prior &&
      (prior.id !== id ||
        prior.row.display_name !== user.display_name ||
        prior.row.email !== user.email ||
        prior.row.role !== user.role))
  )
    invalid();
  const target = targetRows([describe(user, id, undefined, "users")], locale)
    .targets[0];
  const account = [target, visible(user.role), "[" + id + "]"]
    .filter(Boolean)
    .join(" ");
  return formatTerminal(
    adminLabels.confirmLink ||
      "Link this sign-in to {account} and grant it all the rights of that account.",
    { account },
  );
}
export async function pickAdmin(
  ctx: PickerContext,
  group: string,
  action: string,
  selected: string[] = [],
  optional = false,
  operation = group + " " + action,
): Promise<Choice> {
  const { io, request } = ctx;
  let url = paths[group];
  if (!url) throw cancelled;
  if (group === "notifications" && action === "get") url += "?all=true";
  const accounts = new Map<string, string>();
  const disabled = new Set<string>();
  let mayReadAccounts = true;
  let cursor = "";
  const seen = new Set<string>();
  for (;;) {
    let page: Row;
    let manual = false;
    try {
      page = record(
        await request(
          "GET",
          url + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""),
        ),
      );
    } catch (error) {
      if (!denied(error)) throw error;
      const id = await read(io, t.deniedList);
      if (!validId(id) || selected.includes(id)) throw cancelled;
      if (
        group === "api-keys" ||
        group === "users" ||
        group === "users requests" ||
        group === "service-accounts" ||
        [
          "delete",
          "bulk-delete",
          "unlink-identity",
          "set-password",
          "disable",
          "cancel",
          "decline",
        ].includes(action)
      ) {
        let row: Row;
        try {
          row = record(
            await request("GET", url + "/" + encodeURIComponent(id)),
          );
        } catch (detailError) {
          if (!denied(detailError) || action === "approve") throw detailError;
          return { id, target: id, row: {}, manual: true };
        }
        if (row.id !== id || !available(row, group, action)) throw cancelled;
        manual = true;
        page = { items: [row] };
      } else return { id, target: id, row: {}, manual: true };
    }
    let items = page.items;
    if (group === "system") items = page.targets;
    if (group === "ticket-keys")
      items = list(page.verificationKids)
        .filter((id) => id !== page.activeKid)
        .map((id) => ({ id, name: id }));
    if (!Array.isArray(items)) invalid();
    const rows: Choice[] = [];
    for (const item of list(items)) {
      const row = record(item);
      const id = scalar(row.id ?? row.apiKeyId);
      if (
        !validId(id) ||
        selected.includes(id) ||
        !available(row, group, action)
      )
        continue;
      const account = scalar(row.service_account_id);
      if (
        group === "api-keys" &&
        mayReadAccounts &&
        validId(account) &&
        !accounts.has(account)
      ) {
        try {
          const info = record(
            await request(
              "GET",
              "/service-accounts/" + encodeURIComponent(account),
            ),
          );
          if (info.id !== undefined && info.id !== account) invalid();
          if (info.status === "disabled") disabled.add(account);
          accounts.set(account, scalar(info.name) || account);
        } catch (error) {
          if (
            !denied(error) &&
            !(error instanceof AppError && error.status === 404)
          )
            throw error;
          if (denied(error)) mayReadAccounts = false;
          accounts.set(account, account);
        }
      }
      if (action === "rotate" && disabled.has(account)) continue;
      rows.push({ id, row, target: "" });
    }
    if (group === "users requests") {
      if (
        page.nextCursor ||
        (page.count !== undefined && page.count !== items.length)
      )
        invalid();
      if (
        rows.length !== items.length ||
        new Set(rows.map((r) => r.id)).size !== rows.length
      )
        invalid();
      await identifyRequests(rows, request, manual);
    }
    const next = scalar(page.nextCursor);
    if (next && seen.has(next)) invalid();
    const { labels, targets } = targetRows(
      rows.map(({ row, id }) =>
        describe(
          row,
          id,
          group === "api-keys"
            ? (accounts.get(scalar(row.service_account_id)) ??
                scalar(row.serviceAccountName ?? row.service_account_id))
            : undefined,
          group,
        ),
      ),
      locale,
    );
    rows.forEach((row, i) => {
      row.target = targets[i] ?? row.id;
    });
    if (manual) {
      if (!rows[0]) throw cancelled;
      return rows[0];
    }
    if (next) labels.push(t.next);
    if (selected.length || optional)
      labels.push(selected.length ? keyWords.save : t.optional);
    const index = await choose(
      io,
      prompt(operation)?.[0] ?? t.pickTarget,
      labels,
    );
    const row = rows[index];
    if (row) return row;
    if (!next || index !== rows.length) return { id: "", target: "", row: {} };
    seen.add(next);
    cursor = next;
  }
}
async function scopes(io: MenuTerminal) {
  for (;;) {
    const mode = await choose(io, keyWords.scopes, [
      keyWords.renderingKey,
      keyWords.advancedActions + " / " + keyWords.renderingKey,
      keyWords.advancedActions + " / " + keyWords.adminKeyOwnersOnly,
    ]);
    if (!mode) return ["render:create", "render:read:own"];
    try {
      const selected: string[] = [];
      const all = mode === 1 ? renderApiScopes : adminApiScopes;
      for (;;) {
        const remaining = all.filter((v) => !selected.includes(v));
        const index = await choose(io, keyWords.scopes, [
          ...remaining,
          ...(selected.length ? [keyWords.save] : []),
        ]);
        const value = remaining[index];
        if (!value) return selected;
        if (value === "admin:*") return [value];
        selected.push(value);
      }
    } catch (error) {
      if (error !== menuBack) throw error;
    }
  }
}
async function preview(ctx: PickerContext, command: Command, path: string) {
  const options = command.optsWithGlobals<Record<string, string>>();
  const backup = path === "backup retention set";
  const limits = backup ? ctx.limits(options) : {};
  const query = new URLSearchParams(
    Object.entries(limits).map(([key, value]) => [key, String(value)]),
  );
  const result = record(
    backup
      ? await ctx.backup("GET", "/backups/retention?" + query.toString())
      : await ctx.request("POST", "/system/retention", {
          kind: scalar((command.processedArgs as unknown[])[0]),
          userId: options.user,
          cursor: options.cursor,
        }),
  );
  const token = backup ? result.previewToken : result.planHash;
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) invalid();
  if (
    backup
      ? !list(result.archives).length ||
        !Array.isArray(record(result.proposedPlan).delete)
      : result.applied !== false || !Array.isArray(result.entries)
  )
    invalid();
  const content = { ...result };
  delete content.planHash;
  delete content.previewToken;
  writeMenuLine(ctx.io, command.description());
  const view = backup
    ? { limits, proposedPlan: result.proposedPlan }
    : {
        ...content,
        kind: scalar((command.processedArgs as unknown[])[0]),
        userId: options.user ?? humanText("hostSetting"),
      };
  for (const line of textView(view).trimEnd().split("\n"))
    writeMenuLine(ctx.io, line);
  return token;
}
export async function resolveAdmin(
  ctx: PickerContext,
  command: Command,
  path: string,
) {
  const { io } = ctx;
  const { positional, flags } = pickFields(command, path);
  const values = command.processedArgs as unknown[];
  const opts = command.opts<Record<string, unknown>>();
  const needsId =
    positional &&
    (values[0] === undefined ||
      (Array.isArray(values[0]) && !values[0].length));
  const yes = command.options.some((o) => o.long === "--yes");
  const missing = flags.filter((flag) => opts[flag] === undefined);
  const identity = path === "users unlink-identity" && values[1] === undefined;
  if (!needsId && !identity && !missing.length) {
    if (yes && !opts.yes)
      command.error("error: required option '--yes' not specified", {
        code: "commander.missingMandatoryOptionValue",
      });
    return;
  }
  const targets: string[] = [];

  const group = path.slice(0, path.lastIndexOf(" "));
  const action = path.slice(path.lastIndexOf(" ") + 1);

  let selection: Choice | undefined;
  if (needsId) {
    const ids: string[] = [];
    do {
      const choice = await pickAdmin(ctx, group, action, ids);
      if (!choice.id) break;
      selection = choice;
      targets.push(choice.target);
      ids.push(choice.id);
      if (
        choice.manual &&
        action === "bulk-delete" &&
        ids.length < 100 &&
        (await choose(io, messages["jobs delete"][0], [
          keyWords.save,
          t.manual,
        ])) === 0
      )
        break;
    } while (action === "bulk-delete" && ids.length < 100);
    if (!ids.length) throw cancelled;
    values[0] = action === "bulk-delete" ? ids : ids[0];
  } else if (positional || path === "sources create")
    targets.push(scalar(values[0]));
  if (identity) {
    const id = scalar(values[0]);
    let user = selection?.row;
    if (!selection) {
      if (!validId(id)) throw cancelled;
      try {
        user = record(
          await ctx.request("GET", "/users/" + encodeURIComponent(id)),
        );
        if (user.id !== id) throw cancelled;
        targets[0] =
          targetRows([describe(user, id, undefined, "users")], locale)
            .targets[0] ?? id;
      } catch (error) {
        if (!denied(error)) throw error;
      }
    }
    if (selection?.manual || !user) {
      const identityId = await read(io, messages.identity[0] + "  " + t.manual);
      if (!validId(identityId)) throw cancelled;
      values[1] = identityId;
      targets.push(identityId);
    } else {
      const identities = list(user.identities)
        .map(record)
        .filter((r) => validId(scalar(r.id)));
      const choices = targetRows(
        identities.map((r) => describe(r, scalar(r.id), undefined, "identity")),
        locale,
      );
      const index = await choose(io, messages.identity[0], choices.labels);
      values[1] = identities[index]?.id;
      targets.push(choices.targets[index] ?? "");
    }
  }
  for (const flag of missing) {
    let value: unknown;
    if (flag === "planHash" || flag === "previewToken")
      value = await preview(ctx, command, path);
    else if (flag === "expectedRevision") {
      if (!selection)
        command.error(
          "error: required option '--expected-revision <revision>' not specified",
          { code: "commander.missingMandatoryOptionValue" },
        );
      value = scalar(selection.row.revision);
      if (!value) throw cancelled;
    } else if (flag === "name") value = await read(io, keyWords.name);
    else if (flag === "scope") value = await scopes(io);
    else {
      const choice = await pickAdmin(
        ctx,
        flag === "serviceAccount"
          ? "service-accounts"
          : flag === "user"
            ? "users"
            : "render",
        action,
        [],
        false,
        flag === "apiKeyId" ? "render " + action : path,
      );
      targets.push(choice.target);
      value = choice.id;
    }
    command.setOptionValue(flag, value);
  }
  if (path === "service-accounts create") targets.unshift(scalar(opts.name));
  if (path === "users requests approve") {
    if (Boolean(opts.role) === Boolean(opts.user)) throw cancelled;
    writeMenuLine(io, humanText("providerEmail"));
    if (opts.user) targets.push(await linkTarget(ctx, scalar(opts.user)));
  }
  if (group.startsWith("users") && opts.role)
    targets.push((adminLabels.role || "Role") + "  " + scalar(opts.role));
  if (path === "users set-password") targets.push(scalar(opts.loginName));
  if (path === "users update")
    targets.push(
      scalar(opts.displayName),
      opts.clearEmail
        ? (adminLabels.email || "Email") + " —"
        : scalar(opts.email),
    );
  if (path === "service-accounts update")
    targets.push(scalar(opts.name), scalar(opts.clientType));
  if (path === "api-keys create" && !missing.includes("serviceAccount")) {
    const id = scalar(opts.serviceAccount);
    if (!validId(id)) throw cancelled;
    try {
      const account = record(
        await ctx.request("GET", "/service-accounts/" + encodeURIComponent(id)),
      );
      if (account.id !== id || account.status !== "active") invalid();
      targets.push(scalar(account.name));
    } catch (error) {
      if (!denied(error)) throw error;
    }
  }
  if (path === "api-keys create") {
    const issued = command.opts<Record<string, unknown>>();
    targets.unshift(scalar(issued.name));
    targets.push(
      ...[
        missing.includes("serviceAccount") ? undefined : issued.serviceAccount,
        ...list(issued.scope),
        issued.expiresAt,
      ]
        .map(scalar)
        .filter(Boolean),
    );
  }
  if (yes || path.endsWith(" create")) {
    const removing =
      ["delete", "bulk-delete"].includes(action) &&
      group !== "service-accounts";
    const statement = prompt(path)?.[1];
    if (targets.length) {
      if (!statement) invalid();
      const primary = action === "bulk-delete" ? targets : [targets.shift()];
      for (const target of primary) {
        if (!target) throw cancelled;
        writeMenuLine(io, formatTerminal(statement, { target }));
      }
    }
    if (action !== "bulk-delete")
      for (const detail of targets) if (detail) writeMenuLine(io, detail);
    if (path === "api-keys rotate")
      writeMenuLine(io, keyWords.theOldKeyWillBeRevoked);
    if (
      !(await confirmTerminal(
        io,
        removing ? t.deleteQuestion : t.applyQuestion,
        Boolean(ctx.menu),
      ))
    )
      throw cancelled;
    if (yes) command.setOptionValue("yes", true);
  }
}

// Restrict optional operands to a single interactive parse. Commander restores
// values between parses, but the argument and option definitions are shared.
export function installPicker(root: Command) {
  let session: PickerContext | undefined;
  const commands = new Map<Command, string>();
  function visit(parent: Command, prefix = "") {
    for (const command of parent.commands) {
      const path = (prefix + " " + command.name()).trim();
      if (pickFields(command, path).enabled) commands.set(command, path);
      visit(command, path);
    }
  }
  visit(root);
  root.hook("preAction", async (_, leaf) => {
    const path = commands.get(leaf);
    if (session && path) await resolveAdmin(session, leaf, path);
  });
  return async (ctx: PickerContext, args: string[]) => {
    const reset: Array<() => void> = [];
    try {
      session = ctx;
      for (const [command, path] of commands) {
        const { positional, flags } = pickFields(command, path);
        if (positional)
          for (const arg of command.registeredArguments) {
            arg.argOptional();
            reset.push(() => arg.argRequired());
          }
        for (const option of command.options)
          if (
            option.mandatory &&
            (option.long === "--yes" || flags.includes(option.attributeName()))
          ) {
            option.makeOptionMandatory(false);
            reset.push(() => option.makeOptionMandatory());
          }
      }
      await root.parseAsync(args, { from: "user" });
    } catch (error) {
      if (error === menuBack && !ctx.menu) throw cancelled;
      throw error;
    } finally {
      session = undefined;
      for (const restore of reset) restore();
    }
  };
}
