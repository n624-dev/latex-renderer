import { dateHtml } from "../format.js";
import { keyPermissions, type Scope } from "../../key-permissions.js";
import { statusBadge } from "../status.js";
import { patchReadout } from "@latex-renderer/client-core/browser-refresh";
import {
  dailyHeader,
  dailyList,
  watchDaily,
  rowMenu,
  listDate,
  menuButton,
  identityCheck,
  blockDialog,
} from "./view.js";
import { ApiKeyReceiptUncertainError } from "@latex-renderer/shared/api-key-receipt";
import {
  isApiKeyRow,
  isServiceAccountRow,
  readPage,
} from "./list-responses.js";
import { reviewContentAccess } from "./content-access.js";
import type { AdminView } from "./view.js";
import { formText, requireElement, required } from "./view.js";

interface IssuedCredential {
  apiKey: string;
}

const readOwnScope = "render:read:own";

export function createKeys({
  adminMessage,
  bindAction,
  bindPagedChoices,
  confirmDialog,
  credentialDialog,
  details,
  err,
  esc,
  fmt,
  formDialog,
  jsonBody,
  me,
  nextPage,
  ok,
  out,
  request,
}: AdminView) {
  let keysGeneration = 0;

  function invalidateKeys() {
    keysGeneration++;
  }

  function showIssuedCredential(result: IssuedCredential) {
    credentialDialog(result.apiKey);
    void keys(() => {
      err.textContent = adminMessage("apiKeyIssued");
    });
  }

  async function issueCredential(
    dialog: HTMLDialogElement,
    path: string,
    body: unknown,
    guidance: string,
  ): Promise<IssuedCredential> {
    const generation = keysGeneration;
    try {
      return (await request(
        path,
        { method: "POST", ...jsonBody(body) },
        guidance,
      )) as IssuedCredential;
    } catch (error) {
      if (
        error instanceof ApiKeyReceiptUncertainError &&
        generation === keysGeneration
      ) {
        ok.textContent = "";
        err.textContent = error.message;
        if (dialog.open) {
          blockDialog(dialog, error.message);
          const warning = requireElement<HTMLElement>(
            dialog,
            ".notice[role=alert]",
          );
          warning.insertAdjacentHTML(
            "beforeend",
            `<div class="actions"><a href="/admin/api-keys/" class="btn" target="_blank" rel="noopener">${esc(adminMessage("dailyCheckKeys"))}</a><a href="/admin/audit-logs/" class="btn" target="_blank" rel="noopener">${esc(adminMessage("dailyAudit"))}</a></div>`,
          );
          warning.tabIndex = -1;
          warning.focus();
        }
        void keys(() => {});
      }
      throw error;
    }
  }

  function keys(onError?: () => void): Promise<void> {
    const generation = ++keysGeneration;
    return renderKeys(generation).catch((error: unknown) => {
      if (generation !== keysGeneration) return;
      if (!onError) throw error;
      onError();
    });
  }

  async function renderKeys(generation: number) {
    const params = new URLSearchParams(location.search);
    const keyApi = new URLSearchParams();
    const cursor = params.get("cursor");
    if (cursor) keyApi.set("cursor", cursor);
    const filter = params.get("query");
    if (filter) keyApi.set("query", filter);
    const [keyPage, accountPage] = await Promise.all([
      request("/api-keys" + (keyApi.size ? "?" + keyApi.toString() : "")),
      request("/service-accounts"),
    ]);
    if (generation !== keysGeneration) return;
    const k = readPage(
      keyPage,
      isApiKeyRow,
      adminMessage("theServerReturnedAnInvalidResponse"),
    );
    const a = readPage(
      accountPage,
      isServiceAccountRow,
      adminMessage("theServerReturnedAnInvalidResponse"),
    );
    const { renderScopes, adminScopes } = keyPermissions(adminMessage);
    // Keep all grants for existing keys. Only offer permissions with a live tool.
    const issueScopes = renderScopes.filter(
      ([scope]) => scope !== "render:fonts:prepare",
    );
    const scopeFields = (items: readonly Scope[], kind: "render" | "admin") =>
      `<fieldset data-key-kind="${kind}"><legend>${esc(adminMessage("keyPermissions"))}</legend>${items.map(([value, label, selected]) => `<label class="check"><input type="checkbox" name="scope" value="${value}" ${selected ? "checked" : ""}><span>${esc(value === "render:fonts:prepare" ? adminMessage("findMyFonts") : label)}${value === "admin:*" ? `<small>${esc(adminMessage("contentReview"))}</small>` : ""}</span></label>`).join("")}</fieldset>`;
    const requestedAccount = params.get("account");
    if (
      requestedAccount &&
      !a.items.some((account) => account.id === requestedAccount)
    ) {
      const account = await request(
        "/service-accounts/" + encodeURIComponent(requestedAccount),
      );
      if (generation !== keysGeneration) return;
      if (!isServiceAccountRow(account) || account.id !== requestedAccount)
        throw new Error(adminMessage("theServerReturnedAnInvalidResponse"));
      a.items.push(account);
    }
    if (
      requestedAccount &&
      !a.items.some((x) => x.id === requestedAccount && x.status === "active")
    )
      throw new Error(adminMessage("theSpecifiedServiceAccountIsDisabled"));
    const accountOptions = () =>
      a.items
        .filter((x) => x.status === "active")
        .map(
          (x) =>
            `<option value="${esc(x.id)}" ${x.id === requestedAccount ? "selected" : ""}>${esc(x.name)}</option>`,
        )
        .join("");
    type Key = (typeof k.items)[number] & {
      expires_at?: string | null;
      scopes_json?: string;
    };
    function canReadOwn(key: Key) {
      if (key.kind !== "render" || typeof key.scopes_json !== "string")
        return false;
      try {
        const scopes: unknown = JSON.parse(key.scopes_json);
        return (
          Array.isArray(scopes) &&
          scopes.includes(readOwnScope) &&
          scopes.every((scope) =>
            renderScopes.some(([value]) => value === scope),
          )
        );
      } catch {
        return false;
      }
    }
    const accountName = (x: Key) =>
      a.items.find((account) => account.id === x.service_account_id)?.name ||
      adminMessage("unknown");
    function state(x: Key) {
      if (x.revoked_at !== null)
        return badgeFor("disabled", adminMessage("revokedState"));
      if (x.expires_at && Date.parse(x.expires_at) <= Date.now())
        return badgeFor("expired", adminMessage("dailyExpired"));
      return badgeFor("active", adminMessage("enabled"));
    }
    const badgeFor = statusBadge;
    const list = dailyList<Key>(adminMessage, k.items, [
      [adminMessage("name"), "main", (x) => esc(x.name)],
      [adminMessage("status"), "", state],
      [
        adminMessage("keyPrefix"),
        "sub r1",
        (x) => `<code>${esc(x.prefix)}…</code>`,
      ],
      [
        adminMessage("serviceAccount"),
        "sub named",
        (x) =>
          `<span data-key-account="${esc(x.service_account_id)}">${esc(accountName(x))}</span>`,
      ],
      [
        adminMessage("expires"),
        "sub num named",
        (x) =>
          x.expires_at
            ? dateHtml(listDate(x.expires_at))
            : esc(adminMessage("neverExpires")),
      ],
      [
        adminMessage("lastUsed"),
        "sub num named",
        (x) => dateHtml(listDate(x.last_used_at)),
      ],
      [
        adminMessage("actions"),
        "act",
        (x) =>
          rowMenu(
            adminMessage,
            x.name,
            menuButton("k-detail", x.id, adminMessage("details")) +
              (me.role === "owner" &&
              x.kind === "admin" &&
              x.canReviewContentAccess === true
                ? menuButton(
                    "content-access",
                    x.id,
                    adminMessage("contentPermission"),
                  )
                : "") +
              (x.revoked_at !== null
                ? ""
                : (me.role === "owner" || x.kind === "render"
                    ? menuButton("k-rotate", x.id, adminMessage("rotate"))
                    : "") +
                  "<hr>" +
                  menuButton(
                    "k-revoke",
                    x.id,
                    adminMessage("revokeApiKey"),
                    true,
                  )),
          ),
      ],
    ]);
    dailyHeader(
      out,
      `<button data-primary class="primary" id="key-create">${esc(adminMessage("issueApiKey"))}</button>`,
    );
    out.innerHTML = list.html + nextPage(k.nextCursor);
    const summary = (id: string, rotating = false) => {
      const x = k.items.find((item) => item.id === id);
      if (!x) throw new Error(adminMessage("dailyChanged"));
      const note =
        rotating && canReadOwn(x)
          ? `<p>${esc(adminMessage("renderReadOwnNote"))}</p>`
          : "";
      return `<strong>${esc(x.name)}</strong><dl class="details"><dt>${esc(adminMessage("keyPrefix"))}</dt><dd>${esc(x.prefix)}…</dd><dt>${esc(adminMessage("serviceAccount"))}</dt><dd>${esc(accountName(x))}</dd><dt>${esc(adminMessage("lastUsed"))}</dt><dd>${x.last_used_at ? `<time>${esc(fmt(x.last_used_at))}</time>` : "—"}</dd></dl>${note}`;
    };
    watchDaily(out, adminMessage, {
      mode: "return",
      sources: [
        identityCheck(me),
        {
          url:
            "/admin/api/v1/api-keys" +
            (keyApi.size ? "?" + keyApi.toString() : ""),
          change(value) {
            const page = readPage(
              value,
              isApiKeyRow,
              adminMessage("theServerReturnedAnInvalidResponse"),
            );
            return list.update(
              page.items,
              !cursor && !k.nextCursor && !page.nextCursor,
            );
          },
        },
        {
          url: "/admin/api/v1/service-accounts",
          change(value) {
            const page = readPage(
              value,
              isServiceAccountRow,
              adminMessage("theServerReturnedAnInvalidResponse"),
            );
            const dialog =
              document.querySelector<HTMLDialogElement>("dialog[open]");
            const selected = dialog?.querySelector<HTMLSelectElement>(
              "select[name=account]",
            )?.value;
            if (
              dialog &&
              selected &&
              page.items.some((x) => x.id === selected && x.status !== "active")
            )
              blockDialog(
                dialog,
                adminMessage("theSpecifiedServiceAccountIsDisabled"),
              );
            for (const item of page.items) {
              const previous = a.items.find((x) => x.id === item.id);
              if (previous) Object.assign(previous, item);
              else a.items.push(item);
            }
            let applied = true;
            for (const field of out.querySelectorAll<HTMLElement>(
              "[data-key-account]",
            )) {
              const account = a.items.find(
                (x) => x.id === field.dataset.keyAccount,
              );
              if (
                account &&
                field.textContent !== account.name &&
                !patchReadout(field, account.name)
              )
                applied = false;
            }
            return applied;
          },
        },
      ],
    });
    requireElement<HTMLButtonElement>(document, "#key-create").onclick = () => {
      const kindField =
        "<label>" +
        esc(adminMessage("keyType")) +
        '<select name="kind" id="dialog-key-kind"><option value="render">' +
        esc(adminMessage("renderingKey")) +
        "</option>" +
        (me.role === "owner"
          ? '<option value="admin">' +
            esc(adminMessage("adminKeyOwnersOnly")) +
            "</option>"
          : "") +
        "</select></label>";
      const accountPicker =
        '<div class="wide stack"><label>' +
        esc(adminMessage("searchServiceAccounts")) +
        '<input data-account-query maxlength="200" autocomplete="off"></label><div class="actions">' +
        '<button type="button" class="secondary" data-account-search>' +
        esc(adminMessage("search")) +
        "</button>" +
        '<button type="button" class="secondary" data-account-next>' +
        esc(adminMessage("nextPage")) +
        "</button></div>" +
        '<p data-account-error role="status"></p></div>' +
        "<label>" +
        esc(adminMessage("serviceAccount")) +
        '<select name="account" required autofocus>' +
        accountOptions() +
        "</select></label>";
      const dialog = formDialog({
        title: adminMessage("issueApiKey"),
        description: adminMessage("theNewKeyAppearsOnlyOnce"),
        fields:
          accountPicker +
          "<label>" +
          esc(adminMessage("name")) +
          '<input name="name" required maxlength="100"></label>' +
          kindField +
          scopeFields(issueScopes, "render") +
          (me.role === "owner" ? scopeFields(adminScopes, "admin") : "") +
          "<label>" +
          esc(adminMessage("expires")) +
          '<input name="expiresAt" type="datetime-local"></label>',
        submitLabel: adminMessage("issue"),
        successMessage: adminMessage("apiKeyIssued"),
        wide: true,
        reload: false,
        afterSuccess: showIssuedCredential,
        onSubmit: async (f, d) => {
          if (isLoading()) throw new Error(adminMessage("processing"));
          const scopes = f.getAll("scope").map(String),
            expires = formText(f, "expiresAt", "");
          if (!scopes.length)
            throw new Error(adminMessage("selectAtLeastOneScope"));
          const account = formText(f, "account"),
            name = formText(f, "name");
          return issueCredential(
            d,
            `/service-accounts/${encodeURIComponent(account)}/api-keys`,
            {
              name,
              scopes,
              expiresAt: expires ? new Date(expires).toISOString() : null,
            },
            adminMessage("apiKeyCreateReceiptUncertain", {
              name,
              account:
                account +
                " (" +
                (requireElement<HTMLSelectElement>(d, "[name=account]")
                  .selectedOptions[0]?.textContent ?? "") +
                ")",
            }),
          );
        },
      });
      const isLoading = bindPagedChoices(dialog, {
        endpoint: "/service-accounts",
        isItem: isServiceAccountRow,
        initialCursor: a.nextCursor,
        prefix: "account",
        select: requireElement<HTMLSelectElement>(dialog, '[name="account"]'),
        label: (account) => account.name,
        emptyLabel: adminMessage("noData"),
      });
      const kind = requireElement<HTMLSelectElement>(
        dialog,
        "#dialog-key-kind",
      );
      const readOwn = requireElement<HTMLInputElement>(
        dialog,
        `input[name="scope"][value="${readOwnScope}"]`,
      );
      const note = document.createElement("small");
      note.textContent = adminMessage("renderReadOwnNote");
      required(readOwn.nextElementSibling, "scope label").append(note);
      const syncNote = () => {
        note.hidden = !readOwn.checked || readOwn.disabled;
      };
      readOwn.onchange = syncNote;
      const syncKind = () => {
        for (const field of dialog.querySelectorAll<HTMLFieldSetElement>(
          "[data-key-kind]",
        )) {
          const active = field.dataset.keyKind === kind.value;
          field.hidden = !active;
          for (const input of field.querySelectorAll("input"))
            input.disabled = !active;
        }
        syncNote();
      };
      kind.onchange = syncKind;
      syncKind();
    };
    bindAction("[data-k-rotate]", (button) => {
      const id = String(button.dataset.kRotate);
      return confirmDialog({
        title: adminMessage("rotateApiKey"),
        summary:
          summary(id, true) +
          `<div class="notice warning">${esc(adminMessage("theOldKeyWillBeRevoked"))}</div>`,
        submitLabel: adminMessage("rotate"),
        danger: true,
        successMessage: adminMessage("apiKeyRotated"),
        reload: false,
        afterSuccess: showIssuedCredential,
        onSubmit: (_form, dialog) =>
          issueCredential(
            dialog,
            `/api-keys/${encodeURIComponent(id)}/rotate`,
            {},
            adminMessage("apiKeyRotateReceiptUncertain", { id }),
          ),
      });
    });
    bindAction("[data-content-access]", (b) => {
      const row = required(
        k.items.find((item) => item.id === b.dataset.contentAccess),
        "key row",
      );
      return reviewContentAccess(
        { request, jsonBody, confirmDialog, adminMessage, esc },
        "admin_key",
        row.id,
        row.name,
      );
    });
    bindAction("[data-k-revoke]", (b) =>
      confirmDialog({
        title: adminMessage("revokeApiKey"),
        summary:
          summary(String(b.dataset.kRevoke)) +
          '<div class="notice warning">' +
          esc(adminMessage("thisApiKeyWillBeRevoked")) +
          "</div>",
        submitLabel: adminMessage("revokeApiKey"),
        danger: true,
        successMessage: adminMessage("apiKeyRevoked"),
        onSubmit: () =>
          request("/api-keys/" + String(b.dataset.kRevoke) + "/revoke", {
            method: "POST",
            ...jsonBody({}),
          }),
      }),
    );
    bindAction("[data-k-detail]", (b) => {
      const x: Key | undefined = k.items.find(
        (item) => item.id === b.dataset.kDetail,
      );
      if (!x) return;
      const scopes: unknown = x.scopes_json ? JSON.parse(x.scopes_json) : [];
      details(
        {
          ...x,
          serviceAccount: accountName(x),
          scopes,
          status: x.revoked_at
            ? adminMessage("revokedState")
            : x.expires_at && Date.parse(x.expires_at) <= Date.now()
              ? adminMessage("dailyExpired")
              : adminMessage("enabled"),
        },
        x.name,
      );
    });
  }
  return { keys, invalidateKeys };
}
