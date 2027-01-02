import { dateHtml, settingDuration } from "../format.js";
import { record, nullable, isNumber } from "./response-fields.js";
import {
  retentionWord,
  retentionCode,
  readableRetentionRow,
} from "../../../../../packages/server-setup-core/src/retention-options.mjs";
import { browserFetch } from "../request-error.js";
import { bindPassword, passwordError, passwordField } from "./password.js";
import { statusBadge } from "../status.js";
import {
  identityText,
  settingInput,
  projectPinningHelp,
  retentionSelect,
  copyText,
  dailyHeader,
  dailyList,
  searchForm,
  watchDaily,
  rowMenu,
  listDate,
  menuButton,
  identityCheck,
  blockDialog,
} from "./view.js";
import { normalizeBrowserLoginConfiguration } from "../auth-configuration.js";
import type { ApiKeyRow, LinkedIdentity, UserRow } from "./list-responses.js";
import {
  hasText,
  isPendingRequest,
  isApiKeyRow,
  isServiceAccountRow,
  isUserRow,
  readPage,
} from "./list-responses.js";
import { reviewContentAccess } from "./content-access.js";
import type { AdminView } from "./view.js";
import { formText, requireElement, required } from "./view.js";

export function createUsers({
  adminMessage,
  bindAction,
  bindPagedChoices,
  bytes,
  confirmDialog,
  details,
  displayLabel,
  esc,
  fmt,
  formDialog,
  jsonBody,
  linkageLabel,
  me,
  nextPage,
  out,
  request,
  table,
  userDetails,
}: AdminView) {
  const handlePasswordError = (form: HTMLFormElement, error: unknown) =>
    passwordError(form, error, adminMessage);
  const userLabel = (user: UserRow) =>
    user.display_name + (user.email ? " (" + user.email + ")" : "");
  const userSearch = (prefix: string, label: string, initial = "") =>
    `<div class="wide stack"><label>${esc(label)}<input data-${prefix}-query value="${esc(initial.slice(0, 200))}" maxlength="200" autocomplete="off"></label>
    <div class="actions"><button type="button" class="secondary" data-${prefix}-search>${esc(adminMessage("search"))}</button>
    <button type="button" class="secondary" data-${prefix}-next>${esc(adminMessage("nextUsers"))}</button></div>
    <p data-${prefix}-error role="status"></p></div>`;
  async function users() {
    out.replaceChildren();
    dailyHeader(out);
    const response = await browserFetch("/auth/config", {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!response.ok)
      throw new Error(adminMessage("couldNotRetrieveSignInSettings"));
    const invalid = adminMessage("theServerReturnedAnInvalidResponse");
    function loginConfig(value: unknown) {
      try {
        return normalizeBrowserLoginConfiguration(value);
      } catch {
        throw new Error(invalid);
      }
    }
    const config = loginConfig(
      await response.json().catch(() => {
        throw new Error(invalid);
      }),
    );
    const passwordEnabled = config.methods.some(
        (method) => method.id === "password",
      ),
      oidc = config.methods.find((method) => method.id === "oidc"),
      external = config.backend === "cloudflare-access" || Boolean(oidc);
    const providerName = (provider: string) =>
      provider === "oidc" && oidc && oidc.displayName !== "OIDC"
        ? oidc.displayName
        : displayLabel(provider);
    const params = new URLSearchParams(location.search),
      api = new URLSearchParams(),
      query = params.get("query") || "";
    if (query) api.set("query", query);
    const cursor = params.get("cursor");
    if (cursor) api.set("cursor", cursor);
    const d = readPage(
      await request("/users" + (api.size ? "?" + api.toString() : "")),
      isUserRow,
      adminMessage("theServerReturnedAnInvalidResponse"),
    );
    const pending = me.requestCount
      ? readPage(await request("/users/requests"), isPendingRequest, invalid)
          .items
      : [];
    const roles =
      "<label>" +
      esc(adminMessage("role")) +
      '<select name="role"><option value="user">' +
      esc(adminMessage("user")) +
      '</option><option value="admin">' +
      esc(adminMessage("administrator")) +
      "</option>" +
      (me.role === "owner"
        ? '<option value="owner">' + esc(adminMessage("owner")) + "</option>"
        : "") +
      "</select></label>";
    const roleFields =
      roles +
      `<div class="notice warning" data-icon="warning" data-owner-warning hidden>${esc(adminMessage("ownersCanPerformAllAdministrativeActions"))}</div>`;
    function bindRole(form: HTMLFormElement | HTMLFieldSetElement) {
      const role = requireElement<HTMLSelectElement>(form, '[name="role"]');
      const warning = requireElement<HTMLElement>(form, "[data-owner-warning]");
      const sync = () => {
        warning.hidden = role.disabled || role.value !== "owner";
      };
      role.onchange = sync;
      sync();
      return (linking: boolean) => {
        role.disabled = linking;
        required(role.parentElement, "role label").hidden = linking;
        sync();
      };
    }
    type Pending = (typeof pending)[number];
    function isolated(value: string) {
      // Give long ASCII tokens their own short layout runs. This keeps bidi
      // reordering separate from emergency line breaking and adds no text
      // to the identifier when it is selected or copied.
      const text = esc(identityText(value)).replace(
        /[A-Za-z0-9]{24,}/g,
        (token) => {
          const runs: string[] = [];
          for (let i = 0; i < token.length; i += 8)
            runs.push("<span>" + token.slice(i, i + 8) + "</span>");
          return runs.join("<wbr>");
        },
      );
      return '<bdi dir="ltr">' + text + "</bdi>";
    }
    const applicant = (row: Pending) =>
      row.displayName === row.provider
        ? providerName(row.provider)
        : row.displayName;
    const requestInfo = (
      row: Pending,
      technical?: Pick<LinkedIdentity, "issuer" | "subject">,
    ) =>
      `<dl class="details request-info">
        <dt>${esc(adminMessage("requestApplicant"))}</dt><dd>${isolated(applicant(row))}</dd>
        <dt>${esc(adminMessage("email"))}</dt><dd>${isolated(row.email ?? adminMessage("emailNotSet"))}</dd>
        <dt>${esc(adminMessage("signInSource"))}</dt><dd>${isolated(providerName(row.provider))}${technical ? " (" + isolated(technical.issuer) + ")" : ""}</dd>
        ${
          technical
            ? `<dt>${esc(adminMessage("signInSourceId"))}</dt><dd>${isolated(technical.subject)}</dd>
        <dt>${esc(adminMessage("requestTime"))}</dt><dd><time>${esc(fmt(row.requestedAt))}</time></dd>`
            : ""
        }
      </dl>`;
    const requests = pending.length
      ? `<section class="gap pending-requests" data-dated aria-labelledby="pending-title"><h2 id="pending-title">${esc(adminMessage("sign_in_pending"))} (${pending.length})</h2>${table(
          pending.map((row, index) => ({ ...row, index })),
          [
            [adminMessage("displayName"), (row) => applicant(row)],
            [
              adminMessage("email"),
              (row) => row.email ?? adminMessage("emailNotSet"),
            ],
            [adminMessage("signInSource"), (row) => providerName(row.provider)],
            [
              adminMessage("requestTime"),
              (row) => fmt(row.requestedAt),
              "date",
            ],
          ],
          ({ index }) =>
            `<button data-review="${index}" class="primary">${esc(adminMessage("approveRequest"))}</button><button data-reject="${index}">${esc(adminMessage("declineRequest"))}</button><button data-technical="${index}">${esc(adminMessage("details"))}</button>`,
        )}</section>`
      : "";
    dailyHeader(
      out,
      `<button class="${pending.length ? "secondary" : "primary"}" data-primary id="user-create">${esc(adminMessage("createUser"))}</button>`,
    );
    const list = dailyList(
      adminMessage,
      d.items,
      [
        [
          adminMessage("displayName"),
          "main",
          (x) =>
            esc(x.display_name) +
            (x.id === me.userId
              ? ` <small>${esc(adminMessage("dailySelf"))}</small>`
              : ""),
        ],
        [
          adminMessage("status"),
          "",
          (x) => statusBadge(x.status, displayLabel(x.status)),
        ],
        [adminMessage("role"), "sub", (x) => esc(displayLabel(x.role))],
        [
          adminMessage("email"),
          "sub",
          (x) => esc(x.email || adminMessage("emailNotSet")),
        ],
        [adminMessage("loginMethods"), "sub hide", (x) => esc(linkageLabel(x))],
        [
          adminMessage("lastSignIn"),
          "sub when num",
          (x) =>
            esc(
              x.last_login_at
                ? listDate(x.last_login_at)
                : adminMessage("dailyNever"),
            ),
        ],
        [
          adminMessage("actions"),
          "act",
          (x) => {
            const active = x.status === "active";
            return rowMenu(
              adminMessage,
              x.display_name,
              menuButton("u-detail", x.id, adminMessage("details")) +
                (me.role === "owner" &&
                active &&
                (x.role === "admin" || x.role === "owner")
                  ? menuButton(
                      "content-access",
                      x.id,
                      adminMessage("contentPermission"),
                    )
                  : "") +
                menuButton("u-limits", x.id, adminMessage("userLimits")) +
                (x.role === "owner" && me.role !== "owner"
                  ? ""
                  : menuButton("u-edit", x.id, adminMessage("edit")) +
                    (me.role === "owner" && passwordEnabled
                      ? menuButton(
                          "u-password",
                          x.id,
                          adminMessage("changePassword"),
                        )
                      : "") +
                    (me.role === "owner" && x.identities?.length
                      ? menuButton(
                          "u-unlink",
                          x.id,
                          adminMessage("unlinkExternalSignIn"),
                          true,
                        )
                      : "") +
                    "<hr>" +
                    menuButton(
                      "u-status",
                      x.id,
                      adminMessage(active ? "disable" : "enable"),
                      active,
                      `data-active="${active}"`,
                    )),
            );
          },
        ],
      ],
      {
        empty: query
          ? adminMessage("dailyNoUsers", { query })
          : adminMessage("noData"),
      },
    );
    out.innerHTML =
      requests +
      searchForm(
        adminMessage,
        "users",
        query,
        [adminMessage("displayName"), adminMessage("email")].join(
          /^(ja|zh)/.test(document.documentElement.lang) ? "、" : ", ",
        ),
      ) +
      list.html +
      nextPage(d.nextCursor);
    watchDaily(out, adminMessage, {
      mode: "return",
      sources: [
        identityCheck(me),
        {
          url: "/auth/config",
          change(value) {
            if (JSON.stringify(loginConfig(value)) === JSON.stringify(config))
              return;
            const dialog =
              document.querySelector<HTMLDialogElement>("dialog[open]");
            if (dialog) {
              blockDialog(dialog, adminMessage("dailyChanged"));
              return false;
            }
            requireElement<HTMLButtonElement>(document, "#refresh").click();
          },
        },
        ...(external
          ? [
              {
                url: "/admin/api/v1/users/requests",
                change(value: unknown) {
                  const ids = (rows: { id: string }[]) =>
                    rows.map((row) => row.id).join();
                  const { items } = readPage(value, isPendingRequest, invalid);
                  if (ids(items) === ids(pending)) return;
                  // Keep an open form and text being typed.
                  if (
                    document.querySelector("dialog[open]") ||
                    document.activeElement?.matches("input,select,textarea")
                  )
                    return false;
                  requireElement<HTMLButtonElement>(
                    document,
                    "#refresh",
                  ).click();
                },
              },
            ]
          : []),
        {
          url: "/admin/api/v1/users" + (api.size ? "?" + api.toString() : ""),
          change(value) {
            const page = readPage(
              value,
              isUserRow,
              adminMessage("theServerReturnedAnInvalidResponse"),
            );
            return list.update(
              page.items,
              !query && !cursor && !page.nextCursor && !d.nextCursor,
            );
          },
        },
      ],
    });
    const path = (id: string) => "/users/requests/" + encodeURIComponent(id);
    bindAction("[data-technical]", async (b) => {
      const row = required(pending[Number(b.dataset.technical)], "request");
      const data = await request(path(row.id));
      if (!hasText(data, "issuer", "subject")) throw new Error(invalid);
      details(
        data,
        adminMessage("accessRequestDetails"),
        requestInfo(row, data),
      );
    });
    bindAction("[data-reject]", (b) => {
      const row = required(pending[Number(b.dataset.reject)], "request");
      formDialog({
        title: adminMessage("declineRequestTitle"),
        fields: requestInfo(row),
        danger: true,
        submitLabel: adminMessage("declineRequest"),
        onSubmit: () =>
          request(path(row.id) + "/decline", {
            method: "POST",
            ...jsonBody({}),
          }),
      });
    });
    bindAction("[data-review]", async (b) => {
      const row = required(pending[Number(b.dataset.review)], "request");
      const data = await request(path(row.id));
      if (!b.isConnected || document.querySelector("dialog[open]")) return;
      if (
        !isPendingRequest(data) ||
        !hasText(data, "issuer", "subject") ||
        !data.issuer ||
        !data.subject ||
        data.id !== row.id ||
        data.provider !== row.provider ||
        data.requestedAt !== row.requestedAt ||
        data.email !== row.email ||
        data.displayName !== row.displayName
      )
        throw new Error(invalid);
      const conflict = row.emailConflict || data.emailConflict;
      const candidates = new Map<string, UserRow>();
      // Search results are suggestions only. Re-read both records before linking.
      const eligible = (user: UserRow) =>
        !user.identities?.some(
          (identity) => identity.provider.replace("_", "-") === row.provider,
        );
      let loading = () => false;
      const dialog = formDialog({
        title: adminMessage("approveRequestTitle"),
        fields:
          requestInfo(row, data) +
          (conflict
            ? `<div class="notice warning" data-icon="warning">${esc(adminMessage("duplicateEmail"))}</div>`
            : "") +
          (me.role === "owner"
            ? `<label class="check"><input type="checkbox" name="existing">${esc(adminMessage("linkExisting"))}</label>
              <fieldset data-link hidden disabled>
                ${userSearch("link", adminMessage("searchUsers"), conflict ? (data.email ?? "") : "")}
                <label>${esc(adminMessage("linkTarget"))}<select name="userId" required><option value="">${esc(adminMessage("selectAnOption"))}</option></select></label>
                <dl class="details" data-link-role hidden><dt>${esc(adminMessage("role"))}</dt><dd aria-live="polite"></dd></dl>
                <label class="check notice warning" hidden><input type="checkbox" name="confirmLink" required disabled><span></span></label>
              </fieldset>`
            : "") +
          roleFields +
          `<p data-new-account>${esc(adminMessage("approvalCreatesAccount"))}</p>`,
        submitLabel: adminMessage("approveRequest"),
        onSubmit: async (f, active) => {
          const linking = f.has("existing");
          if (linking && loading()) throw new Error(adminMessage("loading"));
          if (
            linking &&
            (!f.get("userId") || f.get("confirmLink") !== f.get("userId"))
          )
            throw new Error(adminMessage("selectAnOption"));
          if (linking) {
            const id = formText(f, "userId");
            const selected = candidates.get(id);
            const [account, latest] = await Promise.all([
              request("/users/" + encodeURIComponent(id)),
              request(path(row.id)),
            ]);
            if (
              !active.open ||
              active.dataset.blocked ||
              active.dataset.stale ||
              active.dataset.changed ||
              active.hasAttribute("data-paused") ||
              !check?.checked ||
              !confirm.checked ||
              confirm.value !== id ||
              select.value !== id ||
              !selected ||
              !isUserRow(account) ||
              account.id !== id ||
              account.status !== "active" ||
              !eligible(account) ||
              account.role !== selected.role ||
              account.display_name !== selected.display_name ||
              account.email !== selected.email ||
              !isPendingRequest(latest) ||
              !hasText(latest, "issuer", "subject") ||
              latest.id !== data.id ||
              latest.provider !== data.provider ||
              latest.issuer !== data.issuer ||
              latest.subject !== data.subject ||
              latest.requestedAt !== data.requestedAt ||
              latest.displayName !== data.displayName ||
              latest.email !== data.email ||
              latest.emailConflict !== data.emailConflict
            ) {
              confirm.checked = false;
              throw new Error(adminMessage("dailyChanged"));
            }
          }
          return request(path(row.id) + "/approve", {
            method: "POST",
            ...jsonBody(
              linking
                ? { userId: formText(f, "userId") }
                : { role: formText(f, "role") },
            ),
          });
        },
      });
      const setLinking = bindRole(
        requireElement<HTMLFormElement>(dialog, "form"),
      );
      const check = dialog.querySelector<HTMLInputElement>('[name="existing"]');
      if (!check) return;
      const group = requireElement<HTMLFieldSetElement>(dialog, "[data-link]");
      const select = requireElement<HTMLSelectElement>(
        group,
        '[name="userId"]',
      );
      const confirm = requireElement<HTMLInputElement>(
        group,
        '[name="confirmLink"]',
      );
      const label = required(confirm.parentElement, "confirmation label");
      const role = requireElement<HTMLElement>(group, "[data-link-role]");

      // Remember collisions across searches and pages while this dialog is open.
      const firstAccount = new Map<string, string | null>();
      select.onchange = () => {
        const permission = candidates.get(select.value)?.role;
        role.hidden = !permission;
        requireElement(role, "dd").textContent = permission
          ? displayLabel(permission)
          : "";
        confirm.checked = false;
        confirm.value = select.value;
        label.hidden = confirm.disabled = !select.value;
        const message = requireElement(label, "span");
        message.replaceChildren();
        if (select.value) {
          const account = document.createElement("bdi");
          account.textContent = required(
            select.selectedOptions[0],
            "selected user",
          ).textContent;
          const [before, after] =
            adminMessage("confirmLink").split("{account}");
          message.append(before ?? "", account, after ?? "");
        }
      };
      loading = bindPagedChoices(dialog, {
        endpoint: "/users",
        isItem: isUserRow,
        initialCursor: null,
        prefix: "link",
        select,
        include: eligible,
        clearOnLoad: true,
        label: (user, page) => {
          candidates.set(user.id, user);
          const key = JSON.stringify([user.display_name, user.email || ""]);
          const first = firstAccount.get(key);
          const duplicate =
            (first !== undefined && first !== user.id) ||
            page.some(
              (other) =>
                other.id !== user.id &&
                other.display_name === user.display_name &&
                (other.email || "") === (user.email || ""),
            );
          firstAccount.set(key, duplicate ? null : user.id);
          return (
            identityText(userLabel(user)) +
            (duplicate ? " [" + identityText(user.id) + "]" : "")
          );
        },
        emptyLabel: adminMessage("noEligibleUsers"),
      });
      check.onchange = () => {
        setLinking(check.checked);
        requireElement<HTMLElement>(dialog, "[data-new-account]").hidden =
          check.checked;
        group.hidden = group.disabled = !check.checked;
        if (check.checked) {
          requireElement<HTMLButtonElement>(
            group,
            "[data-link-search]",
          ).click();
          requireElement<HTMLInputElement>(group, "[data-link-query]").focus();
        }
      };
    });
    requireElement<HTMLButtonElement>(document, "#user-create").onclick =
      () => {
        const fields = `<label>${esc(adminMessage("displayName"))}<input name="displayName" required maxlength="200"></label>
          <label>${esc(adminMessage("emailOptional"))}<input name="email" type="email" maxlength="320"></label>${roleFields}`;
        const site = new URL("/app/", config.publicOrigin ?? location.origin)
          .href;
        const dialog = formDialog({
          title: adminMessage("createUser"),
          fields: `${
            passwordEnabled && external
              ? `<label>${esc(adminMessage("loginMethods"))}<select required autofocus name="authenticationType">
          <option value="">${esc(adminMessage("selectAnOption"))}</option>
          <option value="password">${esc(adminMessage("passwordSignIn"))}</option>
          <option value="external">${esc(adminMessage("externalSignIn"))}</option></select></label>`
              : `<input type="hidden" name="authenticationType" value="${passwordEnabled ? "password" : "external"}">`
          }
          ${
            passwordEnabled
              ? `<fieldset data-method="password" ${external ? "hidden disabled" : ""}>
              <label>${esc(adminMessage("loginName"))}<input name="loginName" required pattern="[a-z0-9][a-z0-9._\\-]{2,63}" autocomplete="off" ${external ? "" : "autofocus"}></label>
              ${passwordField(adminMessage("initialPassword"), adminMessage)}${fields}</fieldset>`
              : ""
          }
          ${
            external
              ? `<fieldset data-method="external" ${passwordEnabled ? "hidden disabled" : ""}><div class="stack gap">
              <p>${esc(config.requestsEnabled === false ? adminMessage("requestsDisabled") : adminMessage("requestGuide"))}</p>
              <label>${esc(adminMessage("siteAddress"))}<input data-site-address readonly value="${esc(site)}"></label>
              <div class="actions"><button type="button" data-copy-address${passwordEnabled ? "" : " autofocus"}>${esc(adminMessage("copyCredential"))}</button><span role="status"></span></div>
            </div>
          <details data-alternative><summary class="btn">${esc(adminMessage("requestAdvanced"))}</summary>
          <fieldset disabled>
              <dl class="details after-block"><dt>${esc(adminMessage("identityProvider"))}</dt><dd>${esc(providerName(oidc ? "oidc" : "cloudflare-access"))}</dd></dl>
              ${fields}
              <label>${esc(adminMessage("externalUserIdentifierSubject"))}<input name="subject" required maxlength="500" autocomplete="off"></label>
              <label>${esc(adminMessage("usernameAtTheIdentityProviderOptional"))}<input name="preferredUsername" maxlength="500" autocomplete="off"></label></fieldset></details></fieldset>`
              : ""
          }`,
          submitLabel: adminMessage("create"),
          successMessage: adminMessage("userCreated"),
          onError: handlePasswordError,
          onSubmit: (f) => {
            const type = formText(f, "authenticationType");
            if (
              submit.hidden ||
              !(type === "password"
                ? passwordEnabled
                : type === "external" && external)
            )
              throw new Error(adminMessage("selectAValidSignInMethod"));
            const authentication =
              type === "password"
                ? {
                    type,
                    loginName: formText(f, "loginName"),
                    password: formText(f, "password"),
                  }
                : {
                    type,
                    subject: formText(f, "subject"),
                    preferredUsername:
                      formText(f, "preferredUsername", "") || undefined,
                  };
            return request("/users", {
              method: "POST",
              ...jsonBody({
                email: formText(f, "email", "").trim() || null,
                displayName: formText(f, "displayName"),
                role: formText(f, "role"),
                authentication,
              }),
            });
          },
        });
        const method = requireElement<HTMLInputElement | HTMLSelectElement>(
          dialog,
          "[name=authenticationType]",
        );
        const groups =
          dialog.querySelectorAll<HTMLFieldSetElement>("[data-method]");
        for (const group of groups) bindRole(group);
        const manual = dialog.querySelector("details");
        const submit = requireElement<HTMLButtonElement>(
          dialog,
          "[type=submit]",
        );
        const syncMethod = () => {
          for (const group of groups)
            group.hidden = group.disabled =
              group.dataset.method !== method.value;
          if (manual)
            requireElement<HTMLFieldSetElement>(manual, "fieldset").disabled =
              !manual.open;
          const ready =
            method.value === "password" ||
            (method.value === "external" && !!manual?.open);
          submit.hidden = !ready;
          submit.toggleAttribute("data-invalid", !ready);
          submit.disabled =
            !ready ||
            dialog.dataset.busy === "true" ||
            !!dialog.dataset.blocked ||
            !!dialog.dataset.changed ||
            !!dialog.dataset.stale;
        };
        method.onchange = syncMethod;
        if (manual) manual.ontoggle = syncMethod;
        syncMethod();
        bindPassword(dialog, adminMessage);
        const copy = dialog.querySelector<HTMLButtonElement>(
          "[data-copy-address]",
        );
        if (copy)
          copy.onclick = () =>
            copyText(copy, site, adminMessage, {
              feedback: {
                status: requireElement<HTMLElement>(
                  dialog,
                  "[data-copy-address] + [role=status]",
                ),
                input: requireElement<HTMLInputElement>(
                  dialog,
                  "[data-site-address]",
                ),
              },
            });
      };
    bindAction("[data-u-detail]", (b) =>
      details(
        userDetails(
          required(
            d.items.find((x) => x.id === b.dataset.uDetail),
            "user details row",
          ),
        ),
        adminMessage("userDetails"),
      ),
    );
    bindAction("[data-u-limits]", async (button) => {
      const userId = required(button.dataset.uLimits, "user ID");
      const retentionLabels = {
        artifact_retention_hours: adminMessage("oneOffArtifactRetention"),
        project_artifact_retention_hours: adminMessage(
          "projectArtifactRetention",
        ),
        source_retention_hours: adminMessage("oneOffSourceRetention"),
        preview_retention_hours: adminMessage("renderPreviewRetention"),
        log_retention_hours: adminMessage("renderLogRetention"),
        allow_project_artifact_pinning: adminMessage("pinningSetting"),
      };
      type Limit = {
        key: "max_user_active_jobs" | "max_user_storage_bytes";
        used: number;
        value: number;
        hostValue: number;
        override: number | null;
        source: "host" | "user";
        minimum: number;
        maximum: number;
      };
      type RetentionLimit = Omit<Limit, "key" | "used" | "source"> & {
        key: keyof typeof retentionLabels;
        source: "user" | "database" | "host" | "default";
        unit: string;
      };
      const user = (await request(
        "/users/" + encodeURIComponent(userId),
      )) as UserRow & { limits: Limit[]; retention?: RetentionLimit[] };
      if (
        !isUserRow(user) ||
        user.id !== userId ||
        !Array.isArray(user.limits) ||
        (user.retention !== undefined &&
          (!Array.isArray(user.retention) ||
            user.retention.some(
              (x) =>
                !record(x) ||
                !hasText(x, "key", "source") ||
                !["user", "host", "database", "default"].includes(x.source) ||
                !nullable(x.override, isNumber) ||
                !Object.hasOwn(retentionLabels, x.key) ||
                ![x.minimum, x.maximum, x.value, x.hostValue].every(
                  Number.isSafeInteger,
                ),
            ))) ||
        user.limits.some(
          (x) =>
            !record(x) ||
            !hasText(x, "key", "source") ||
            !["user", "host"].includes(x.source) ||
            !nullable(x.override, isNumber) ||
            !["max_user_active_jobs", "max_user_storage_bytes"].includes(
              x.key,
            ) ||
            ![x.used, x.value, x.hostValue, x.minimum, x.maximum].every(
              Number.isSafeInteger,
            ),
        )
      )
        throw new Error(adminMessage("theServerReturnedAnInvalidResponse"));
      const owner = me.role === "owner";
      const editable = owner || user.role !== "owner";
      const hours = settingDuration("hour");
      const limits = [
        ...user.limits.map((limit) => {
          const storage = limit.key === "max_user_storage_bytes";
          const label = adminMessage(
            storage
              ? "storageQuotaPerUser"
              : "concurrentConversionLimitPerUser",
          );
          const format = storage ? bytes : String;
          const maximum = owner
            ? limit.maximum
            : Math.min(limit.maximum, limit.value, limit.hostValue);
          return {
            ...limit,
            label,
            format,
            maximum,
            storage,
            unit: "",
            canReset: owner || limit.hostValue <= limit.value,
          };
        }),
        ...(user.retention ?? []).map((limit) => {
          const flag = limit.key === "allow_project_artifact_pinning";
          const unit = flag ? "" : adminMessage("hourUnit");
          return {
            ...limit,
            label: retentionLabels[limit.key],
            format: (n: number) =>
              retentionWord(limit.key, n, adminMessage) ??
              (flag ? String(n) : hours(n)),
            used: null,
            storage: false,
            unit,
            maximum: flag && !owner ? limit.value : limit.maximum,
            canReset: !flag || owner || limit.override === 1,
          };
        }),
      ];
      const dialog = details(
        [
          ...user.limits,
          ...(user.retention ?? []).map((row) =>
            readableRetentionRow(row, adminMessage),
          ),
        ],
        adminMessage("userLimits") + ": " + userLabel(user),
        table(
          limits,
          [
            [adminMessage("settings"), (x) => x.label],
            [
              adminMessage("limitUsage"),
              (x) => (x.used === null ? "" : x.format(x.used)),
            ],
            [adminMessage("effectiveValue"), (x) => x.format(x.value)],
            [
              adminMessage("configurationSource"),
              (x) =>
                adminMessage(
                  x.source === "database"
                    ? "adminOverride"
                    : x.source === "default"
                      ? "builtInDefault"
                      : x.source === "user"
                        ? "perUserSetting"
                        : "hostSetting",
                ) +
                (x.override !== null && x.override !== x.value
                  ? " (" + x.format(x.override).replaceAll(" ", "\u00a0") + ")"
                  : ""),
            ],
            [adminMessage("hostDefault"), (x) => x.format(x.hostValue)],
          ],
          editable
            ? (x) =>
                (x.maximum >= x.minimum
                  ? `<button data-limit-edit="${esc(x.key)}">${esc(adminMessage("edit"))}</button>`
                  : "") +
                (x.override !== null && x.canReset
                  ? `<button data-limit-reset="${esc(x.key)}">${esc(adminMessage("returnToHostDefault"))}</button>`
                  : "")
            : "",
        ),
      );
      dialog.classList.add("user-limits");
      for (const b of dialog.querySelectorAll<HTMLButtonElement>(
        "[data-limit-edit],[data-limit-reset]",
      )) {
        b.onclick = () => {
          const x = required(
            limits.find(
              (row) =>
                row.key === (b.dataset.limitEdit ?? b.dataset.limitReset),
            ),
            "limit",
          );
          const description = userLabel(user) + ": " + x.label;
          const summary = `<dl class="kv wide"><dt>${esc(adminMessage("effectiveValue"))}</dt><dd>${esc(x.format(x.value))}</dd><dt>${esc(adminMessage("hostDefault"))}</dt><dd>${esc(x.format(x.hostValue))}</dd></dl>${projectPinningHelp(x.key, adminMessage)}`;
          const body = (form: FormData) => ({
            userId,
            key: x.key,
            reason: formText(form, "reason"),
          });
          if (b.dataset.limitReset) {
            confirmDialog({
              title: adminMessage("confirmHostDefault"),
              description,
              summary,
              reason: true,
              submitLabel: adminMessage("returnToHostDefault"),
              successMessage: adminMessage("settingReset"),
              onSubmit: (f) =>
                request("/system/config/reset", {
                  method: "POST",
                  ...jsonBody(body(f)),
                }),
            });
            return;
          }
          const scale = x.storage && x.value % 1024 ** 2 === 0 ? 1024 ** 2 : 1;
          const unit = x.storage
            ? scale === 1
              ? "B"
              : "MiB"
            : x.key === "max_user_active_jobs"
              ? adminMessage("jobs")
              : x.unit;
          const min = Math.ceil(x.minimum / scale),
            max = Math.floor(x.maximum / scale);
          const pinning = x.key === "allow_project_artifact_pinning";
          const input = settingInput(adminMessage, unit, min, max);
          formDialog({
            title: pinning
              ? x.label
              : adminMessage("editSetting", { setting: x.label }),
            description: pinning ? userLabel(user) : description,
            successMessage: adminMessage("settingsUpdated"),
            fields:
              summary +
              `<label class="wide">${esc(input.label)}
              ${
                retentionSelect(x.key, x.value, max, adminMessage) ??
                `<input type="number" required autofocus name="value" min="${min}" max="${max}" value="${Math.min(x.value / scale, max)}">
              <small>${x.unit ? `${esc(adminMessage("newJobsOnly"))} ${esc(input.range)}` : esc(adminMessage("ownerRequiredToIncreaseLimit", { min, max, unit }))}</small>`
              }</label>
              <label class="wide">${esc(adminMessage("reasonForThisActionSavedIn"))}<input name="reason" required maxlength="500">
              <small>${esc(adminMessage("doNotEnterSecretsOrApi"))}</small></label>`,
            onSubmit: (f) =>
              request("/system/config", {
                method: "PATCH",
                ...jsonBody({
                  ...body(f),
                  value:
                    retentionCode(x.key, formText(f, "value")) ??
                    Number(formText(f, "value")) * scale,
                }),
              }),
          });
        };
      }
    });
    bindAction("[data-content-access]", (b) => {
      const row = required(
        d.items.find((item) => item.id === b.dataset.contentAccess),
        "user row",
      );
      return reviewContentAccess(
        { request, jsonBody, confirmDialog, adminMessage, esc },
        "user",
        row.id,
        row.display_name,
      );
    });
    bindAction("[data-u-edit]", (b) => {
      const x = required(
          d.items.find((v) => v.id === b.dataset.uEdit),
          "user row",
        ),
        roleField =
          me.role === "owner"
            ? "<label>" +
              esc(adminMessage("role")) +
              '<select name="role"><option value="user"' +
              (x.role === "user" ? " selected" : "") +
              (">" +
                esc(adminMessage("user")) +
                '</option><option value="admin"') +
              (x.role === "admin" ? " selected" : "") +
              (">" +
                esc(adminMessage("administrator")) +
                '</option><option value="owner"') +
              (x.role === "owner" ? " selected" : "") +
              (">" + esc(adminMessage("owner")) + "</option></select></label>")
            : "",
        dialog = formDialog({
          title: adminMessage("editUser"),
          description: userLabel(x),
          fields:
            "<label>" +
            esc(adminMessage("emailOptional")) +
            '<input name="email" type="email" maxlength="320" value="' +
            esc(x.email ?? "") +
            ('"></label><label>' +
              esc(adminMessage("displayName")) +
              '<input name="displayName" required maxlength="200" value="') +
            esc(x.display_name) +
            '" autofocus></label>' +
            roleField +
            '<div class="wide notice warning" data-icon="warning" data-role-warning hidden></div>',
          submitLabel: adminMessage("saveChanges"),
          successMessage: adminMessage("userUpdated"),
          onSubmit: (f) => {
            const body: {
              email: string | null;
              displayName: string;
              role?: string;
            } = {
              email: formText(f, "email", "").trim() || null,
              displayName: formText(f, "displayName"),
            };
            if (me.role === "owner") body.role = formText(f, "role");
            return request("/users/" + x.id, {
              method: "PATCH",
              ...jsonBody(body),
            });
          },
        }),
        role = dialog.querySelector<HTMLSelectElement>('[name="role"]'),
        warning = requireElement<HTMLElement>(dialog, "[data-role-warning]");
      if (role) {
        const syncRole = () => {
          const changed = role.value !== x.role;
          warning.hidden = !changed;
          warning.textContent = changed
            ? adminMessage("confirmRoleChange", {
                oldRole: displayLabel(x.role),
                newRole: displayLabel(role.value),
              }) +
              (x.role === "owner" ? " " + adminMessage("dailyLastOwner") : "")
            : "";
        };
        role.onchange = syncRole;
        syncRole();
      } else warning.remove();
    });
    bindAction("[data-u-status]", (b) => {
      const x = required(
          d.items.find((v) => v.id === b.dataset.uStatus),
          "user row",
        ),
        action = b.dataset.active === "true" ? "disable" : "enable",
        self = x.id === me.userId && action === "disable",
        verb =
          action === "disable"
            ? adminMessage("disable")
            : adminMessage("enable");
      confirmDialog({
        title:
          action === "disable"
            ? adminMessage("disableUserQuestion")
            : adminMessage("userAccountAction", { action: verb }),
        description: userLabel(x),
        summary:
          action === "disable"
            ? `<div class="notice warning" data-icon="warning"><div>${
                self
                  ? "<strong>" +
                    esc(adminMessage("youAreDisablingYourOwnAccount")) +
                    "</strong> "
                  : ""
              }${
                x.role === "owner"
                  ? esc(adminMessage("dailyLastOwner")) + " "
                  : ""
              }${
                self ? esc(adminMessage("youWillLoseAccessToThis")) : ""
              }<p>${esc(adminMessage("dailyDisable"))}</p></div></div>`
            : "<p>" +
              esc(adminMessage("confirmUserAction", { action: verb })) +
              "</p>",
        submitLabel: verb,
        danger: action === "disable",
        successMessage: adminMessage("userStatusChanged"),
        onSubmit: () =>
          request("/users/" + x.id + "/" + action, {
            method: "POST",
            ...jsonBody({}),
          }),
      });
    });
    bindAction("[data-u-unlink]", (b) => {
      const x = required(
          d.items.find((v) => v.id === b.dataset.uUnlink),
          "user row",
        ),
        identities = x.identities ?? [],
        single = identities.length === 1,
        identityLabel = (identity: LinkedIdentity) =>
          displayLabel(identity.provider) +
          " (" +
          identity.issuer +
          ", " +
          identity.subject +
          ")",
        dialog = formDialog({
          title: adminMessage("unlinkExternalSignIn"),
          description: userLabel(x),
          fields:
            '<label class="wide">' +
            esc(adminMessage("externalIdentityToUnlink")) +
            '<select name="identityId" required>' +
            (single
              ? ""
              : '<option value="">' +
                esc(adminMessage("selectAnOption")) +
                "</option>") +
            identities
              .map(
                (identity) =>
                  '<option value="' +
                  esc(identity.id) +
                  '">' +
                  esc(identityLabel(identity)) +
                  "</option>",
              )
              .join("") +
            ('</select></label><dl class="wide details" data-unlink-identity></dl><div class="wide notice warning" data-icon="warning"><div><strong>' +
              esc(adminMessage("thisExternalIdentityWillNoLonger")) +
              "</strong> " +
              esc(adminMessage("accountsWillNotBeRelinkedAutomatically")) +
              '</div></div><label class="wide">' +
              esc(adminMessage("reasonForUnlinking")) +
              '<textarea name="reason" required minlength="1" maxlength="500" autofocus></textarea><small>' +
              esc(adminMessage("doNotEnterSecretsSuchAs")) +
              '</small></label><label class="wide check"><input type="checkbox" name="confirm" required> ' +
              esc(adminMessage("iUnderstandTheImpact")) +
              "</label>"),
          submitLabel: adminMessage("unlinkExternalSignIn"),
          danger: true,
          successMessage: adminMessage("externalSignInUnlinked"),
          onSubmit: (f) => {
            const linked = identities.find(
              (identity) => identity.id === formText(f, "identityId", ""),
            );
            if (!linked)
              throw new Error(
                adminMessage("selectTheExternalIdentityToUnlink"),
              );
            return request(
              "/users/" +
                x.id +
                "/identities/" +
                encodeURIComponent(linked.id) +
                "/unlink",
              {
                method: "POST",
                ...jsonBody({ reason: formText(f, "reason").trim() }),
              },
            );
          },
        }),
        select = requireElement<HTMLSelectElement>(
          dialog,
          '[name="identityId"]',
        ),
        summary = requireElement<HTMLElement>(dialog, "[data-unlink-identity]");
      const syncIdentity = () => {
        const linked = identities.find(
          (identity) => identity.id === select.value,
        );
        summary.hidden = !linked;
        summary.innerHTML = linked
          ? "<dt>" +
            esc(adminMessage("identityProvider")) +
            "</dt><dd>" +
            esc(displayLabel(linked.provider)) +
            "</dd><dt>" +
            esc(adminMessage("identityIssuer")) +
            "</dt><dd>" +
            esc(linked.issuer) +
            "</dd><dt>" +
            esc(adminMessage("identitySubject")) +
            "</dt><dd>" +
            esc(linked.subject) +
            "</dd>"
          : "";
      };
      select.onchange = syncIdentity;
      syncIdentity();
    });
    bindAction("[data-u-password]", (b) => {
      const x = required(
        d.items.find((v) => v.id === b.dataset.uPassword),
        "user row",
      );
      const dialog = formDialog({
        title: adminMessage("changePassword"),
        onError: handlePasswordError,
        description: userLabel(x),
        fields:
          "<label>" +
          esc(adminMessage("loginName")) +
          '<input name="loginName" required pattern="[a-z0-9][a-z0-9._\\-]{2,63}" value="' +
          esc(x.credential?.login_name ?? "") +
          ('"></label>' +
            passwordField(adminMessage("newPassword"), adminMessage) +
            '<label class="wide">' +
            esc(adminMessage("reasonForThisActionSavedIn")) +
            '<input name="reason" required maxlength="500"><small>' +
            esc(adminMessage("doNotEnterSecretsOrApi")) +
            "</small></label><p>" +
            esc(adminMessage("dailySignOut")) +
            "</p>"),
        submitLabel: adminMessage("change"),
        danger: true,
        successMessage: adminMessage("passwordAndSessionsUpdated"),
        onSubmit: (f) =>
          request("/users/" + x.id + "/password", {
            method: "POST",
            ...jsonBody({
              loginName: formText(f, "loginName"),
              password: formText(f, "password"),
              reason: formText(f, "reason"),
            }),
          }),
      });
      bindPassword(dialog, adminMessage);
    });
  }

  // Reads every key of one service account, so counts and details do not depend on a global list page.
  async function accountKeys(serviceAccountId: string) {
    const keys: ApiKeyRow[] = [],
      seen = new Set<string>();
    let cursor: string | null | undefined = null;
    do {
      const query = new URLSearchParams({ serviceAccountId, pageSize: "100" });
      if (cursor) query.set("cursor", cursor);
      const page = readPage(
        await request("/api-keys?" + query.toString()),
        isApiKeyRow,
        adminMessage("theServerReturnedAnInvalidResponse"),
      );
      if (page.items.some((key) => key.service_account_id !== serviceAccountId))
        throw new Error(adminMessage("theServerReturnedAnInvalidResponse"));
      keys.push(...page.items);
      cursor = page.nextCursor;
      if (cursor) {
        if (seen.has(cursor))
          throw new Error(adminMessage("theServerReturnedAnInvalidResponse"));
        seen.add(cursor);
      }
    } while (cursor);
    return keys;
  }

  async function accounts() {
    const params = new URLSearchParams(location.search),
      accountApi = new URLSearchParams();
    const cursor = params.get("cursor");
    if (cursor) accountApi.set("cursor", cursor);
    const filter = params.get("query");
    if (filter) accountApi.set("query", filter);
    const [accountPage, userPage] = await Promise.all([
      request(
        "/service-accounts" +
          (accountApi.size ? "?" + accountApi.toString() : ""),
      ),
      request("/users"),
    ]);
    const a = readPage(
        accountPage,
        isServiceAccountRow,
        adminMessage("theServerReturnedAnInvalidResponse"),
      ),
      u = readPage(
        userPage,
        isUserRow,
        adminMessage("theServerReturnedAnInvalidResponse"),
      );
    const owners = new Map<string, Pick<UserRow, "id" | "display_name">>(
      u.items.map((x) => [x.id, x]),
    );
    // Owners outside the first user page are read individually; a missing owner keeps the details fallback.
    const missingOwners = [
      ...new Set(a.items.map((x) => x.owner_user_id)),
    ].filter((id) => !owners.has(id));
    // Look owners up a few at a time so one page cannot start dozens of requests at once.
    for (let start = 0; start < missingOwners.length; start += 6)
      for (const owner of await Promise.all(
        missingOwners.slice(start, start + 6).map(async (id) => {
          const owner = await request("/users/" + encodeURIComponent(id)).catch(
            () => undefined,
          );
          if (owner === undefined) return undefined;
          if (!hasText(owner, "id", "display_name") || owner.id !== id)
            throw new Error(adminMessage("theServerReturnedAnInvalidResponse"));
          return owner;
        }),
      ))
        if (owner) owners.set(owner.id, owner);
    const accountLabel = (account: (typeof a.items)[number]) => {
      const owner = owners.get(account.owner_user_id)?.display_name;
      return owner ? account.name + " (" + owner + ")" : account.name;
    };
    const ownerOptions = u.items
        .filter((x) => x.status === "active")
        .map(
          (x) =>
            '<option value="' +
            esc(x.id) +
            '">' +
            esc(userLabel(x)) +
            "</option>",
        )
        .join(""),
      typeOptions = (selected = "") =>
        (
          [
            ["codex", "Codex"],
            ["claude-code", "Claude Code"],
            ["mcp", "MCP"],
            ["ci", "CI"],
            ["generic", adminMessage("generalPurposeCli")],
          ] as const
        )
          .map(
            ([value, label]) =>
              '<option value="' +
              value +
              '"' +
              (selected === value ? " selected" : "") +
              ">" +
              label +
              "</option>",
          )
          .join("");
    dailyHeader(
      out,
      `<button class="primary" data-primary id="account-create">${esc(adminMessage("createServiceAccount"))}</button>`,
    );
    const list = dailyList(
      adminMessage,
      a.items,
      [
        [adminMessage("name"), "main", (x) => esc(x.name)],
        [
          adminMessage("status"),
          "",
          (x) => statusBadge(x.status, displayLabel(x.status)),
        ],
        [
          adminMessage("type"),
          "sub r1",
          (x) => esc(displayLabel(x.client_type)),
        ],
        [
          adminMessage("owner"),
          "sub named",
          (x) =>
            esc(
              owners.get(x.owner_user_id)?.display_name ||
                adminMessage("unknown"),
            ),
        ],
        [
          adminMessage("actions"),
          "act",
          (x) => {
            const active = x.status === "active";
            return rowMenu(
              adminMessage,
              x.name,
              menuButton("a-detail", x.id, adminMessage("details")) +
                menuButton("a-edit", x.id, adminMessage("edit")) +
                (active
                  ? `<a class="item" href="/admin/api-keys/?account=${encodeURIComponent(x.id)}">${esc(adminMessage("addApiKey"))}</a>`
                  : "") +
                "<hr>" +
                menuButton(
                  "a-status",
                  x.id,
                  adminMessage(active ? "disable" : "enable"),
                  active,
                  `data-active="${active}"`,
                ) +
                (active
                  ? menuButton(
                      "a-delete",
                      x.id,
                      adminMessage("disableAccountAndRevokeAllKeys"),
                      true,
                    )
                  : ""),
            );
          },
        ],
      ],
      { dates: false, empty: adminMessage("dailyNoAccounts") },
    );
    out.innerHTML = list.html + nextPage(a.nextCursor);
    watchDaily(out, adminMessage, {
      mode: "return",
      sources: [
        identityCheck(me),
        {
          url:
            "/admin/api/v1/service-accounts" +
            (accountApi.size ? "?" + accountApi.toString() : ""),
          change(value) {
            const page = readPage(
              value,
              isServiceAccountRow,
              adminMessage("theServerReturnedAnInvalidResponse"),
            );
            return list.update(
              page.items,
              !cursor && !page.nextCursor && !a.nextCursor,
            );
          },
        },
      ],
    });
    requireElement<HTMLButtonElement>(document, "#account-create").onclick =
      () => {
        const dialog = formDialog({
          title: adminMessage("createServiceAccount"),
          fields:
            userSearch("owner", adminMessage("searchOwners")) +
            "<label>" +
            esc(adminMessage("owner")) +
            '<select name="ownerUserId" required autofocus><option value="">' +
            esc(adminMessage("selectAnOption")) +
            "</option>" +
            ownerOptions +
            ("</select></label><label>" +
              esc(adminMessage("name")) +
              '<input name="name" required maxlength="100"></label><label>' +
              esc(adminMessage("type")) +
              '<select name="clientType">') +
            typeOptions() +
            "</select></label>",
          submitLabel: adminMessage("create"),
          successMessage: adminMessage("serviceAccountCreated"),
          onSubmit: async (f) => {
            if (isLoading())
              throw new Error(adminMessage("checkingTheListOfOwners"));
            const id = formText(f, "ownerUserId");
            const owner = await request("/users/" + encodeURIComponent(id));
            if (!hasText(owner, "id", "status") || owner.id !== id)
              throw new Error(
                adminMessage("theServerReturnedAnInvalidResponse"),
              );
            if (owner.status !== "active")
              throw new Error(adminMessage("selectAnActiveOwner"));
            return request("/service-accounts", {
              method: "POST",
              ...jsonBody({
                ownerUserId: owner.id,
                name: formText(f, "name"),
                clientType: formText(f, "clientType"),
              }),
            });
          },
        });
        const isLoading = bindPagedChoices(dialog, {
          endpoint: "/users",
          isItem: isUserRow,
          initialCursor: u.nextCursor,
          prefix: "owner",
          select: requireElement<HTMLSelectElement>(
            dialog,
            '[name="ownerUserId"]',
          ),
          label: userLabel,
          emptyLabel: adminMessage("noActiveUsersOnThisPage"),
        });
      };
    bindAction("[data-a-detail]", async (b) => {
      const { id, name, ...account } = required(
        a.items.find((v) => v.id === b.dataset.aDetail),
        "service account row",
      );
      details(
        {
          name,
          ...account,
          owner:
            owners.get(account.owner_user_id)?.display_name ||
            adminMessage("unknown"),
          apiKeys: await accountKeys(id),
          id,
        },
        adminMessage("serviceAccountDetails"),
      );
    });
    bindAction("[data-a-edit]", (b) => {
      const x = required(
        a.items.find((v) => v.id === b.dataset.aEdit),
        "service account row",
      );
      formDialog({
        title: adminMessage("editServiceAccount"),
        description: accountLabel(x),
        fields:
          "<label>" +
          esc(adminMessage("name")) +
          '<input name="name" required maxlength="100" value="' +
          esc(x.name) +
          ('" autofocus></label><label>' +
            esc(adminMessage("type")) +
            '<select name="clientType">') +
          typeOptions(x.client_type) +
          "</select></label>",
        submitLabel: adminMessage("saveChanges"),
        successMessage: adminMessage("serviceAccountUpdated"),
        onSubmit: (f) =>
          request("/service-accounts/" + x.id, {
            method: "PATCH",
            ...jsonBody({
              name: f.get("name"),
              clientType: f.get("clientType"),
            }),
          }),
      });
    });
    bindAction("[data-a-status]", (b) => {
      const x = required(
          a.items.find((v) => v.id === b.dataset.aStatus),
          "service account row",
        ),
        action = b.dataset.active === "true" ? "disable" : "enable",
        verb =
          action === "disable"
            ? adminMessage("disable")
            : adminMessage("enable");
      confirmDialog({
        title:
          action === "disable"
            ? adminMessage("disableServiceAccountQuestion")
            : adminMessage("serviceAccountAction", { action: verb }),
        description: accountLabel(x),
        summary:
          (action === "disable"
            ? '<p class="notice warning" data-icon="warning">'
            : "<p>") +
          esc(adminMessage("associatedApiKeysWillNotBe")) +
          "</p>",
        submitLabel: verb,
        danger: action === "disable",
        successMessage: adminMessage("serviceAccountStatusChanged"),
        onSubmit: () =>
          request("/service-accounts/" + x.id + "/" + action, {
            method: "POST",
            ...jsonBody({}),
          }),
      });
    });
    bindAction("[data-a-delete]", async (b) => {
      const x = required(
          a.items.find((v) => v.id === b.dataset.aDelete),
          "service account row",
        ),
        activeKeys = (await accountKeys(x.id)).filter(
          (v) => v.revoked_at === null,
        ),
        count = activeKeys.length,
        last = activeKeys
          .map((key) => key.last_used_at ?? "")
          .filter((date) => Number.isFinite(Date.parse(date)))
          .sort()
          .at(-1);
      confirmDialog({
        title: adminMessage("disableAndRevokeQuestion"),
        description: accountLabel(x),
        summary:
          '<div class="notice warning" data-icon="warning"><strong>' +
          esc(adminMessage("revokeAllServiceAccountKeys", { count })) +
          `</strong></div><dl class="kv"><dt>${esc(adminMessage("lastUsed"))}</dt><dd>${dateHtml(fmt(last))}</dd></dl>`,
        submitLabel: adminMessage("disableAccountAndRevokeAllKeys"),
        danger: true,
        successMessage: adminMessage("accountDisabledAndKeysRevoked"),
        onSubmit: async () => {
          const current = (await accountKeys(x.id)).filter(
            (key) => key.revoked_at === null,
          );
          if (
            JSON.stringify(current.map((key) => key.id)) !==
            JSON.stringify(activeKeys.map((key) => key.id))
          )
            throw new Error(adminMessage("dailyChanged"));
          return request("/service-accounts/" + x.id, { method: "DELETE" });
        },
      });
    });
  }

  return { users, accounts };
}
