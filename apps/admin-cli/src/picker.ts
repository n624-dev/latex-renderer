import { notificationLabel, humanText } from "./messages.js";
import type { Command } from "commander";
import { adminApiScopes, renderApiScopes } from "@latex-renderer/contracts";
import { AppError } from "@latex-renderer/shared";
import {
  chooseTerminal,
  targetRows,
  confirmTerminal,
  writeMenuLine,
  type MenuTerminal,
} from "../../../packages/server-setup-core/src/terminal-picker.mjs";
import { textView } from "../../../packages/server-setup-core/src/text-view.mjs";
import { record } from "./diagnostics.js";
import { commandLabels } from "./labels.js";
import { formatTerminal } from "../../../packages/server-setup-core/src/terminal-messages.mjs";
import { locale, words as t, keyWords, adminLabels } from "./terminal.js";

type Row = Record<string, unknown>;
type Request = (
  method: string,
  path: string,
  body?: unknown,
) => Promise<unknown>;
export type PickerContext = {
  io: MenuTerminal;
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
function available(row: Row, group: string, action: string) {
  if (group === "api-keys")
    return (
      scalar(row.name).trim() !== "" &&
      row.revoked_at === null &&
      (row.expires_at === null ||
        Date.parse(scalar(row.expires_at)) > Date.now())
    );
  if (group === "users" || group === "service-accounts") {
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
function describe(r: Row, id: string, account?: string) {
  const name =
    scalar(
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
  const before =
    r.prefix !== undefined
      ? [
          account ?? scalar(r.serviceAccountName ?? r.service_account_id),
          scalar(r.prefix),
          scalar(r.kind),
        ]
      : [];
  return {
    id,
    name,
    date,
    before,
    details: [
      translated || status.replace(/^[a-z]/, (letter) => letter.toUpperCase()),
      scalar(r.userLabel),
      scalar(r.role),
      scalar(r.revision),
    ],
  };
}
function actionName(path: string) {
  const extra: Record<string, string> = {
    "notifications get": humanText("notificationGet"),
    "notifications seen": humanText("notificationSeen"),
    "users get": humanText("userUsage"),
    "users requests approve": humanText("approveRequest"),
    "users requests decline": humanText("declineRequest"),
    "api-keys rotate": "Replace an API key",
    "api-keys revoke": "Revoke an API key",
    "service-accounts delete": "Disable an account and revoke its keys",
  };
  return commandLabels()[path] || extra[path] || path;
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
  if (index == null) throw cancelled;
  return index;
}
async function read(io: MenuTerminal, label: string) {
  writeMenuLine(io, label);
  const value = (await io.ask())?.trim();
  if (!value) throw cancelled;
  return value;
}
function denied(error: unknown) {
  return error instanceof AppError && error.status === 403;
}
type Choice = { id: string; label: string; row: Row };
export async function pickAdmin(
  ctx: PickerContext,
  group: string,
  action: string,
  selected: string[] = [],
  optional = false,
  operation = actionName(group + " " + action),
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
        const row = record(
          await request("GET", url + "/" + encodeURIComponent(id)),
        );
        if (row.id !== id || !available(row, group, action)) throw cancelled;
        return {
          id,
          label: targetRows([describe(row, id)], locale).labels[0] ?? id,
          row,
        };
      }
      return { id, label: id, row: {} };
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
      rows.push({ id, row, label: "" });
    }
    const next = scalar(page.nextCursor);
    if (next && seen.has(next)) invalid();
    const { labels } = targetRows(
      rows.map(({ row, id }) =>
        describe(row, id, accounts.get(scalar(row.service_account_id))),
      ),
      locale,
    );
    rows.forEach((row, i) => {
      row.label = labels[i] ?? row.id;
    });
    if (next) labels.push(t.next);
    if (selected.length || optional)
      labels.push(selected.length ? keyWords.save : t.optional);
    const index = await choose(io, operation + "  " + t.pickTarget, labels);
    const row = rows[index];
    if (row) return row;
    if (!next || index !== rows.length) return { id: "", label: "", row: {} };
    seen.add(next);
    cursor = next;
  }
}
async function scopes(io: MenuTerminal) {
  const mode = await choose(io, keyWords.scopes, [
    keyWords.renderingKey,
    keyWords.advancedActions + " / " + keyWords.renderingKey,
    keyWords.advancedActions + " / " + keyWords.adminKeyOwnersOnly,
  ]);
  if (!mode) return ["render:create", "render:read:own"];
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
  writeMenuLine(ctx.io, command.description() || actionName(path));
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
  if (path === "service-accounts create") targets.push(scalar(opts.name));
  if (path === "users requests approve")
    targets.push(scalar(opts.role ?? opts.user));
  const group = path.slice(0, path.lastIndexOf(" "));
  const action = path.slice(path.lastIndexOf(" ") + 1);
  const heading = command.description() || actionName(path);
  let selection: Choice | undefined;
  if (needsId) {
    const ids: string[] = [];
    do {
      const choice = await pickAdmin(ctx, group, action, ids, false, heading);
      if (!choice.id) break;
      selection = choice;
      targets.push(choice.label);
      ids.push(choice.id);
    } while (action === "bulk-delete" && ids.length < 100);
    if (!ids.length) throw cancelled;
    values[0] = action === "bulk-delete" ? ids : ids[0];
  } else if (positional || path === "sources create")
    targets.push(scalar(values[0]));
  if (identity) {
    const id = scalar(values[0]);
    const user =
      selection?.row ??
      record(await ctx.request("GET", "/users/" + encodeURIComponent(id)));
    if (!selection)
      targets.push(targetRows([describe(user, id)], locale).labels[0] ?? id);
    const identities = list(user.identities)
      .map(record)
      .filter((r) => validId(scalar(r.id)));
    const { labels } = targetRows(
      identities.map((r) => describe(r, scalar(r.id))),
      locale,
    );
    const index = await choose(
      io,
      actionName(path) + "  " + t.pickTarget,
      labels,
    );
    values[1] = identities[index]?.id;
    targets.push(labels[index] ?? "");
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
      );
      targets.push(choice.label);
      value = choice.id;
    }
    command.setOptionValue(flag, value);
  }
  if (path === "api-keys create") {
    const issued = command.opts<Record<string, unknown>>();
    targets.push(
      ...[
        missing.includes("serviceAccount") ? undefined : issued.serviceAccount,
        issued.name,
        ...list(issued.scope),
        issued.expiresAt,
      ]
        .map(scalar)
        .filter(Boolean),
    );
  }
  if (yes || path.endsWith(" create")) {
    const operation = heading;
    const removing =
      ["delete", "bulk-delete"].includes(action) &&
      group !== "service-accounts";
    const irreversible = [
      "cancel",
      "revoke",
      "unlink-identity",
      "decline",
      "rotate",
      "delete",
    ].includes(action);
    if (!missing.includes("planHash") && !missing.includes("previewToken"))
      writeMenuLine(io, operation);
    for (const target of targets)
      writeMenuLine(
        io,
        removing || irreversible
          ? formatTerminal(removing ? t.deleteTarget : t.irreversible, {
              target,
              action: operation,
            })
          : target,
      );
    if (path === "notifications seen")
      writeMenuLine(io, humanText("notificationSeen"));
    if (path === "api-keys rotate")
      writeMenuLine(io, keyWords.theOldKeyWillBeRevoked);
    if (
      !(await confirmTerminal(
        io,
        removing ? t.deleteQuestion : t.applyQuestion,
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
    } finally {
      session = undefined;
      for (const restore of reset) restore();
    }
  };
}
