import { statusBadge } from "../status.js";
import {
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
  isApiKeyRow,
  isServiceAccountRow,
  isUserRow,
  readPage,
} from "./list-responses.js";
import type { AdminView } from "./view.js";
import { formText, requireElement, required } from "./view.js";

export function createUsers({
  adminMessage,
  bindAction,
  bindPagedChoices,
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

  userDetails,
}: AdminView) {
  async function users() {
    out.replaceChildren();
    dailyHeader(out);
    const response = await fetch("/auth/config", {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!response.ok)
      throw new Error(adminMessage("couldNotRetrieveSignInSettings"));
    const configInput: unknown = await response.json();
    const config = normalizeBrowserLoginConfiguration(configInput),
      passwordEnabled = config.methods.some(
        (method) => method.id === "password",
      ),
      oidc = config.methods.find((method) => method.id === "oidc"),
      authenticationOptions = [
        ...(passwordEnabled
          ? [{ type: "password", label: adminMessage("password") }]
          : []),
        ...(config.backend === "cloudflare-access" || oidc
          ? [
              {
                type: "external",
                label: oidc?.displayName || "Cloudflare Access",
              },
            ]
          : []),
      ];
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
    dailyHeader(
      out,
      `<button class="primary" data-primary id="user-create">${esc(adminMessage("createUser"))}</button>`,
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
        [
          adminMessage("authentication"),
          "sub hide",
          (x) => esc(linkageLabel(x)),
        ],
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
                (x.role === "owner" && me.role !== "owner"
                  ? ""
                  : menuButton("u-edit", x.id, adminMessage("edit") + "…") +
                    (me.role === "owner" && passwordEnabled
                      ? menuButton(
                          "u-password",
                          x.id,
                          adminMessage("changePassword") + "…",
                        )
                      : "") +
                    (me.role === "owner" && x.identities?.length
                      ? menuButton(
                          "u-unlink",
                          x.id,
                          adminMessage("unlinkExternalSignIn") + "…",
                          true,
                        )
                      : "") +
                    "<hr>" +
                    menuButton(
                      "u-status",
                      x.id,
                      adminMessage(active ? "disable" : "enable") + "…",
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
      searchForm(
        adminMessage,
        "users",
        query,
        adminMessage("displayName") + " / " + adminMessage("email"),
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
            if (
              JSON.stringify(normalizeBrowserLoginConfiguration(value)) ===
              JSON.stringify(config)
            )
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
    requireElement<HTMLButtonElement>(document, "#user-create").onclick =
      () => {
        const authFields = (type: string) =>
          type === "password"
            ? "<label>" +
              esc(adminMessage("loginName")) +
              '<input name="loginName" required pattern="[a-z0-9][a-z0-9._-]{2,63}" autocomplete="off"></label><label>' +
              esc(adminMessage("initialPassword")) +
              '<input name="password" type="password" required minlength="12" maxlength="1024" autocomplete="new-password"></label>'
            : '<label class="wide">' +
              esc(adminMessage("externalUserIdentifierSubject")) +
              '<input name="subject" required maxlength="500" autocomplete="off"></label><label>' +
              esc(adminMessage("usernameAtTheIdentityProviderOptional")) +
              '<input name="preferredUsername" maxlength="500"></label>';
        const choice =
          authenticationOptions.length > 1
            ? "<label>" +
              esc(adminMessage("signInMethod")) +
              '<select name="authenticationType">' +
              authenticationOptions
                .map(
                  (option) =>
                    '<option value="' +
                    option.type +
                    '">' +
                    esc(option.label) +
                    "</option>",
                )
                .join("") +
              "</select></label>"
            : "";
        const defaultType = required(
          authenticationOptions[0],
          "sign-in method",
        ).type;
        const dialog = formDialog({
            title: adminMessage("createUser"),
            description: adminMessage("registerSignInCredentialsAnEmail"),
            fields:
              "<label>" +
              esc(adminMessage("emailOptional")) +
              '<input name="email" type="email" maxlength="320" autofocus></label><label>' +
              esc(adminMessage("displayName")) +
              '<input name="displayName" required maxlength="200"></label><label>' +
              esc(adminMessage("role")) +
              '<select name="role"><option value="user">' +
              esc(adminMessage("user")) +
              '</option><option value="admin">' +
              esc(adminMessage("administrator")) +
              "</option>" +
              (me.role === "owner"
                ? '<option value="owner">' +
                  esc(adminMessage("owner")) +
                  "</option>"
                : "") +
              "</select></label>" +
              choice +
              '<div class="wide form-grid" data-auth-fields>' +
              authFields(defaultType) +
              ('</div><div class="wide notice warning" data-owner-warning hidden>' +
                esc(adminMessage("ownersCanPerformAllAdministrativeActions")) +
                "</div>"),
            submitLabel: adminMessage("create"),
            successMessage: adminMessage("userCreated"),
            onSubmit: (f) => {
              const type = formText(f, "authenticationType", defaultType);
              if (!authenticationOptions.some((option) => option.type === type))
                throw new Error(adminMessage("selectAValidSignInMethod"));
              const email = formText(f, "email", "").trim() || null,
                authentication =
                  type === "password"
                    ? {
                        type: "password",
                        loginName: formText(f, "loginName"),
                        password: formText(f, "password"),
                      }
                    : {
                        type: "external",
                        subject: formText(f, "subject"),
                        preferredUsername:
                          formText(f, "preferredUsername", "") || undefined,
                      };
              return request("/users", {
                method: "POST",
                ...jsonBody({
                  email,
                  displayName: formText(f, "displayName"),
                  role: formText(f, "role"),
                  authentication,
                }),
              });
            },
          }),
          role = requireElement<HTMLSelectElement>(dialog, '[name="role"]'),
          warning = requireElement<HTMLElement>(dialog, "[data-owner-warning]"),
          selector = dialog.querySelector<HTMLSelectElement>(
            '[name="authenticationType"]',
          );
        if (selector)
          selector.onchange = () => {
            requireElement<HTMLElement>(
              dialog,
              "[data-auth-fields]",
            ).innerHTML = authFields(selector.value);
          };
        const syncRole = () => {
          warning.hidden = role.value !== "owner";
        };
        role.onchange = syncRole;
        syncRole();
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
          description: (x.email ?? adminMessage("emailNotSet")) + " / " + x.id,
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
            '<div class="wide notice warning" data-role-warning hidden></div>',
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
        title: adminMessage("userAccountAction", { action: verb }),
        description: x.display_name + " / " + (x.email ?? x.id),
        summary:
          (self
            ? '<div class="notice warning"><strong>' +
              esc(adminMessage("youAreDisablingYourOwnAccount")) +
              "</strong> " +
              (x.role === "owner" ? esc(adminMessage("dailyLastOwner")) : "") +
              " " +
              esc(adminMessage("youWillLoseAccessToThis")) +
              "</div>"
            : action === "disable" && x.role === "owner"
              ? `<div class="notice warning">${esc(adminMessage("dailyLastOwner"))}</div>`
              : "") +
          "<p>" +
          esc(
            action === "disable"
              ? adminMessage("dailyDisable")
              : adminMessage("confirmUserAction", { action: verb }),
          ) +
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
          " · " +
          identity.issuer +
          " · " +
          identity.subject,
        dialog = formDialog({
          title: adminMessage("unlinkExternalSignIn"),
          description: x.display_name + " / " + (x.email ?? x.id),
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
            ('</select></label><dl class="wide details" data-unlink-identity></dl><div class="wide notice warning"><strong>' +
              esc(adminMessage("thisExternalIdentityWillNoLonger")) +
              "</strong> " +
              esc(adminMessage("accountsWillNotBeRelinkedAutomatically")) +
              '</div><label class="wide">' +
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
      formDialog({
        title: adminMessage("changePassword"),
        description: x.display_name + " / " + x.id,
        fields:
          "<label>" +
          esc(adminMessage("loginName")) +
          '<input name="loginName" required pattern="[a-z0-9][a-z0-9._-]{2,63}" value="' +
          esc(x.credential?.login_name ?? "") +
          ('"></label><label>' +
            esc(adminMessage("newPassword")) +
            '<input name="password" type="password" required minlength="12" maxlength="1024" autocomplete="new-password"></label><label class="wide">' +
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
    const owners = new Map(u.items.map((x) => [x.id, x]));
    // Owners outside the first user page are read individually; a missing owner keeps the details fallback.
    const missingOwners = [
      ...new Set(a.items.map((x) => x.owner_user_id)),
    ].filter((id) => !owners.has(id));
    // Look owners up a few at a time so one page cannot start dozens of requests at once.
    for (let start = 0; start < missingOwners.length; start += 6)
      for (const owner of await Promise.all(
        missingOwners
          .slice(start, start + 6)
          .map((id) =>
            (
              request("/users/" + encodeURIComponent(id)) as Promise<UserRow>
            ).catch(() => null),
          ),
      ))
        if (owner) owners.set(owner.id, owner);
    const ownerOptions = u.items
        .filter((x) => x.status === "active")
        .map(
          (x) =>
            '<option value="' +
            esc(x.id) +
            '">' +
            esc(x.display_name + (x.email ? " (" + x.email + ")" : "")) +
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
          "sub",
          (x) =>
            esc(owners.get(x.owner_user_id)?.display_name || x.owner_user_id),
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
                menuButton("a-edit", x.id, adminMessage("edit") + "…") +
                (active
                  ? `<a class="item" href="/admin/api-keys/?account=${encodeURIComponent(x.id)}">${esc(adminMessage("addApiKey"))}</a>`
                  : "") +
                "<hr>" +
                menuButton(
                  "a-status",
                  x.id,
                  adminMessage(active ? "disable" : "enable") + "…",
                  active,
                  `data-active="${active}"`,
                ) +
                (active
                  ? menuButton(
                      "a-delete",
                      x.id,
                      adminMessage("disableAccountAndRevokeAllKeys") + "…",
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
            '<div class="wide"><label>' +
            esc(adminMessage("searchOwners")) +
            '<input data-owner-query maxlength="200" autocomplete="off"></label><div class="actions"><button type="button" class="secondary" data-owner-search>' +
            esc(adminMessage("search")) +
            '</button><button type="button" class="secondary" data-owner-next>' +
            esc(adminMessage("nextUsers")) +
            '</button></div><p data-owner-error role="status"></p></div><label>' +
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
            const owner = (await request(
              "/users/" + encodeURIComponent(formText(f, "ownerUserId")),
            )) as Pick<UserRow, "id" | "status">;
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
          label: (owner) =>
            owner.display_name + (owner.email ? " (" + owner.email + ")" : ""),
          emptyLabel: adminMessage("noActiveUsersOnThisPage"),
        });
      };
    bindAction("[data-a-detail]", async (b) => {
      const x = required(
        a.items.find((v) => v.id === b.dataset.aDetail),
        "service account row",
      );
      details(
        {
          ...x,
          owner: owners.get(x.owner_user_id)?.display_name,
          apiKeys: await accountKeys(x.id),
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
        description: x.id,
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
        title: adminMessage("serviceAccountAction", { action: verb }),
        description: x.name + " / " + x.id,
        summary:
          "<p>" + esc(adminMessage("associatedApiKeysWillNotBe")) + "</p>",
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
          .sort()
          .at(-1);
      confirmDialog({
        title: adminMessage("disableAccountAndRevokeAllKeys"),
        description: x.name + " / " + x.id,
        summary:
          '<div class="notice warning"><strong>' +
          esc(adminMessage("revokeAllServiceAccountKeys", { count })) +
          "</strong></div><p>" +
          esc(adminMessage("lastUsed")) +
          " · " +
          esc(fmt(last)) +
          "</p>",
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
