import { storageDiagnosticsPreference } from "@latex-renderer/contracts/storage-diagnostics";
import { readApiKeyReceipt } from "@latex-renderer/shared/api-key-receipt";
import { matchDisplayLocale } from "@latex-renderer/shared/locale";
import type { AdminMessage } from "../../admin-messages.js";
import { installDialogTriggers } from "../dialogs.js";
import { displayError } from "../errors.js";
import { showAccount } from "../account.js";
import { synchronizeDisplayLocale } from "../../browser-locale.js";
import type { AdminBrowserPage } from "../../browser-pages.js";
import { fillMessage } from "../message-template.js";
import { storageDiagnosticMessage } from "../render/responses.js";
import { createControls } from "./controls.js";
import { registerDailySession } from "./view.js";
import { createDashboard } from "./dashboard.js";
import { adminJobLabel, createJobs } from "./jobs.js";
import { createKeys } from "./keys.js";
import { createSystem } from "./system.js";
import { createTex } from "./tex.js";
import { createUpdates } from "./updates.js";
import { createUsers } from "./users.js";
import type {
  AdminIdentity,
  AdminInput,
  AdminRequestOptions,
  AdminView,
} from "./view.js";

// esbuild substitutes the requested view so it can drop the other factories.
declare const __ADMIN_BROWSER_PAGE__: AdminBrowserPage | undefined;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function messageFrom(value: unknown, fallback: string): string {
  const error = asRecord(asRecord(value)?.error);
  const code = typeof error?.code === "string" ? "[" + error.code + "] " : "";
  const message =
    typeof error?.message === "string" && error.message
      ? error.message
      : fallback;
  return code + storageDiagnosticMessage(message, error?.details);
}

export function installAdmin(
  catalog: Readonly<Partial<Record<AdminMessage, string>>>,
): void {
  const adminMessage = (
    key: AdminMessage,
    values: Readonly<Record<string, string | number>> = {},
  ) => {
    const template = catalog[key];
    if (template === undefined) throw new Error(`Missing Admin message ${key}`);
    return fillMessage(template, values);
  };
  const out = document.querySelector<HTMLElement>("#content");
  const err = document.querySelector<HTMLElement>("#error");
  const ok = document.querySelector<HTMLElement>("#success");
  const identity = document.querySelector<HTMLElement>("#identity");
  const updated = document.querySelector<HTMLElement>("#updated");
  if (!out || !err || !ok || !identity || !updated) return;

  installDialogTriggers();
  const me: AdminIdentity = { role: "admin" };
  let csrfToken = "";
  let loadGeneration = 0;

  const showError = (error: unknown) => {
    displayError(err, error instanceof Error ? error.message : String(error));
  };

  async function request(
    path: string,
    { allowUnconfirmedOperationReceipt, ...options }: AdminRequestOptions = {},
    receiptGuidance?: string,
  ): Promise<unknown> {
    const method = options.method ?? "GET";
    const headers = new Headers(options.headers);
    headers.set("Accept", "application/json");
    headers.set("Accept-Language", document.documentElement.lang || "en");
    headers.set("Prefer", storageDiagnosticsPreference);
    if (method !== "GET" && method !== "HEAD") {
      if (!csrfToken)
        throw new Error(adminMessage("reloadThePageToRefreshYour"));
      headers.set("X-CSRF-Token", csrfToken);
    }
    const pending = fetch("/admin/api/v1" + path, {
      credentials: "same-origin",
      cache: "no-store",
      ...options,
      method,
      headers,
    });
    if (receiptGuidance !== undefined)
      return readApiKeyReceipt(pending, readResponse, receiptGuidance);
    // The server may have accepted the operation before the connection failed.
    const response = await (allowUnconfirmedOperationReceipt
      ? pending.catch(() => null)
      : pending);
    if (response === null) return null;
    if (allowUnconfirmedOperationReceipt && response.ok)
      return readResponse(response).catch(() => null);
    return readResponse(response);
  }

  async function readResponse(response: Response): Promise<unknown> {
    const text = await response.text();
    let value: unknown = null;
    if (text) {
      try {
        value = JSON.parse(text);
      } catch {
        throw new Error(adminMessage("theServerReturnedAnInvalidResponse"));
      }
    }
    if (!response.ok)
      throw new Error(messageFrom(value, `HTTP ${response.status}`));
    return value;
  }

  registerDailySession(me, (token) => {
    csrfToken = token;
  });
  const input: AdminInput = {
    adminMessage,
    out,
    err,
    ok,
    me,
    request,
    async renewSession() {
      const response = await fetch("/auth/session", {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!response.ok) return false;
      const token = asRecord(await response.json())?.csrfToken;
      const person = asRecord(await request("/me"));
      if (
        !token ||
        typeof token !== "string" ||
        person?.userId !== me.userId ||
        person?.role !== me.role
      )
        return false;
      csrfToken = token;
      return true;
    },
  };
  const controls = createControls({ ...input, refreshPage: () => load() });
  const context: AdminView = { ...input, ...controls };
  const keys =
    typeof __ADMIN_BROWSER_PAGE__ === "undefined" ||
    __ADMIN_BROWSER_PAGE__ === "keys"
      ? createKeys(context)
      : undefined;
  const pages: Partial<Record<AdminBrowserPage, () => Promise<void>>> = {};
  if (
    typeof __ADMIN_BROWSER_PAGE__ === "undefined" ||
    __ADMIN_BROWSER_PAGE__ === "dashboard"
  ) {
    pages.dashboard = createDashboard({
      ...context,
      locale: document.documentElement.lang || "en",
      jobLabel: (status) => adminJobLabel(adminMessage, status),
    }).dashboard;
  }
  if (
    typeof __ADMIN_BROWSER_PAGE__ === "undefined" ||
    __ADMIN_BROWSER_PAGE__ === "users" ||
    __ADMIN_BROWSER_PAGE__ === "accounts"
  )
    Object.assign(pages, createUsers(context));
  if (keys) pages.keys = keys.keys;
  if (
    typeof __ADMIN_BROWSER_PAGE__ === "undefined" ||
    __ADMIN_BROWSER_PAGE__ === "jobs" ||
    __ADMIN_BROWSER_PAGE__ === "sources"
  )
    Object.assign(pages, createJobs(context));
  if (
    typeof __ADMIN_BROWSER_PAGE__ === "undefined" ||
    __ADMIN_BROWSER_PAGE__ === "tex"
  )
    pages.tex = createTex(context).texEnvironment;
  const updates =
    typeof __ADMIN_BROWSER_PAGE__ === "undefined" ||
    __ADMIN_BROWSER_PAGE__ === "updates"
      ? createUpdates(context)
      : undefined;
  if (updates) pages.updates = updates.updates;
  if (
    typeof __ADMIN_BROWSER_PAGE__ === "undefined" ||
    __ADMIN_BROWSER_PAGE__ === "settings" ||
    __ADMIN_BROWSER_PAGE__ === "backups" ||
    __ADMIN_BROWSER_PAGE__ === "system" ||
    __ADMIN_BROWSER_PAGE__ === "audit"
  )
    Object.assign(pages, createSystem(context));

  const load = async () => {
    const generation = ++loadGeneration;
    updates?.suspendUpdateActions();
    controls.stopManagerWatch();
    keys?.invalidateKeys();
    err.textContent = "";
    try {
      const response = await fetch("/auth/session", {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (generation !== loadGeneration) return;
      if (response.status === 401) {
        location.replace(
          "/login/?return_to=" +
            encodeURIComponent(location.pathname + location.search),
        );
        return;
      }
      const session: unknown = await response.json();
      if (generation !== loadGeneration) return;
      const token = asRecord(session)?.csrfToken;
      if (!response.ok || typeof token !== "string" || !token)
        throw new Error(messageFrom(session, adminMessage("couldNotSignIn")));
      csrfToken = token;
      const person = asRecord(await request("/me"));
      if (generation !== loadGeneration) return;
      if (
        (person?.role !== "admin" && person?.role !== "owner") ||
        typeof person.userId !== "string" ||
        !person.userId
      )
        throw new Error(adminMessage("theServerReturnedAnInvalidResponse"));
      if (me.role === "owner" && person.role !== "owner") {
        controls.closeAdminDialog();
        out.textContent = "";
      }
      me.role = person.role;
      me.userId = person.userId;
      me.displayName =
        typeof person.displayName === "string" ? person.displayName : "";
      me.displayLocale =
        typeof person.displayLocale === "string"
          ? (matchDisplayLocale(person.displayLocale) ?? null)
          : null;
      const locale = synchronizeDisplayLocale(
        me.displayLocale,
        (language) =>
          fetch("/app/api/v1/me/locale", {
            method: "PATCH",
            credentials: "same-origin",
            headers: {
              "X-CSRF-Token": csrfToken,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ locale: language }),
          }).then((response) => {
            if (!response.ok)
              throw new Error(adminMessage("reloadThePageToRefreshYour"));
          }),
        showError,
      );
      if (locale === false) return;
      showAccount(me);
      const page =
        typeof __ADMIN_BROWSER_PAGE__ === "undefined"
          ? (document.body.dataset.page ?? "dashboard")
          : __ADMIN_BROWSER_PAGE__;
      const render = Object.hasOwn(pages, page)
        ? pages[page as AdminBrowserPage]
        : pages.dashboard;
      await render?.();
      if (generation !== loadGeneration) return;
      updated.textContent =
        adminMessage("refresh") +
        " " +
        new Date().toLocaleTimeString(document.documentElement.lang || "en");
    } catch (error) {
      if (generation === loadGeneration) showError(error);
    }
  };

  const stop = () => {
    loadGeneration++;
    keys?.invalidateKeys();
    controls.stopManagerWatch();
    controls.closeAdminDialog();
  };
  addEventListener("pagehide", stop);
  try {
    sessionStorage.removeItem("issued-key");
  } catch {
    // Storage may be unavailable in embedded web views.
  }
  document.querySelector("#logout")?.addEventListener("click", () => {
    stop();
    void fetch("/auth/logout", {
      method: "POST",
      credentials: "same-origin",
      headers: { "X-CSRF-Token": csrfToken },
    })
      .then(() => location.replace("/login/"))
      .catch(showError);
  });
  document.querySelector("#refresh")?.addEventListener("click", () => {
    ok.textContent = "";
    controls.closeAdminDialog();
    void load();
  });
  void load();
}
