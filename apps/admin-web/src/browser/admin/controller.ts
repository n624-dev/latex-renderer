import { dateHtml, formatDate } from "../format.js";
import { browserFetch, requestError } from "../request-error.js";
import type { AuditLabels } from "@latex-renderer/shared/audit";
import { sameIdentity, sessionMatches } from "../session-recovery.js";
import { installSessionGate, redirectSessionError } from "../session-gate.js";
import { loginLink, recordSignIn } from "../login-link.js";
import { installSignOut } from "../sign-out.js";
import { storageDiagnosticsPreference } from "@latex-renderer/contracts/storage-diagnostics";
import { startRefresh } from "@latex-renderer/client-core/browser-refresh";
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
import { registerAdminSession, showRequestCount } from "./view.js";
import { createDashboard } from "./dashboard.js";
import { adminJobLabel, createJobs } from "./jobs.js";
import { reviewedBufferLimit } from "./reviewed-download.js";
import { createNotifications } from "./notifications.js";
import { watchNotificationCount } from "./notification-count.js";
import { createKeys } from "./keys.js";
import { createFonts } from "./fonts.js";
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
  catalog: Readonly<Partial<Record<AdminMessage, string>>> & {
    audit?: AuditLabels;
    fontLabels?: import("../app/messages.js").AppBrowserConfig["messages"];
  },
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

  if (document.body.dataset.page === "system") {
    const followFontLink = () => {
      if (
        !/^#(?:font-updates|font-(?:target|history)-\d+|fontsource-(?:review|preview))$/.test(
          location.hash,
        )
      )
        return false;
      location.replace("/admin/fonts/" + location.search + location.hash);
      return true;
    };
    if (followFontLink()) return;
    addEventListener("hashchange", followFontLink);
  }
  installDialogTriggers();
  const me: AdminIdentity = { role: "admin" };
  let csrfToken = "";
  let loadGeneration = 0;
  let stopCount: (() => void) | undefined;

  const showError = (error: unknown) => {
    displayError(err, error instanceof Error ? error.message : String(error));
  };

  async function request(
    path: string,
    {
      expectedStatus,
      allowUnconfirmedOperationReceipt,
      retryInitialRead,
      download,
      ...options
    }: AdminRequestOptions = {},
    receiptGuidance?: string,
  ): Promise<unknown> {
    const method = options.method ?? "GET";
    const headers = new Headers(options.headers);
    headers.set("Accept", download ? "*/*" : "application/json");
    headers.set("Accept-Language", document.documentElement.lang || "en");
    headers.set("Prefer", storageDiagnosticsPreference);
    if (method !== "GET" && method !== "HEAD") {
      if (!csrfToken)
        throw new Error(adminMessage("reloadThePageToRefreshYour"));
      headers.set("X-CSRF-Token", csrfToken);
    }
    const url = "/admin/api/v1" + path;
    const pending = browserFetch(url, {
      credentials: "same-origin",
      cache: "no-store",
      ...options,
      method,
      headers,
    });
    if (receiptGuidance !== undefined)
      return readApiKeyReceipt(pending, readResponse, receiptGuidance);
    if (retryInitialRead && method === "GET" && options.signal) {
      const signal = options.signal;
      const response = await pending.catch(() => null);
      signal.throwIfAborted();
      if (response && response.status < 500) {
        try {
          return await readResponse(response);
        } catch (error) {
          // The connection can also close while reading the body.
          if (!(error instanceof TypeError) || !response.ok) throw error;
          signal.throwIfAborted();
        }
      }
      // Retry only the failed GET. The page starts its normal watcher once
      // all the initial reads have completed.
      return new Promise<unknown>((resolve, reject) => {
        const reader = startRefresh({
          mode: "return",
          headers,
          initialFailure: response?.ok ? null : response,
          sources: [
            {
              url,
              async read(path, init) {
                const result = await browserFetch(path, init);
                // Offline notifications are coalesced, so check every reply.
                if (
                  !init.signal?.aborted &&
                  result.status >= 400 &&
                  result.status < 500
                ) {
                  stopRetry();
                  reject(
                    new Error(
                      adminMessage("theServerReturnedHttpStatus", {
                        status: result.status,
                      }),
                    ),
                  );
                }
                return result;
              },
              change(value) {
                stopRetry();
                resolve(value);
              },
            },
          ],
          event: () => showError(adminMessage("reconnectingToAdminApi")),
        });
        function stopRetry() {
          reader.stop();
          signal.removeEventListener("abort", abort);
        }
        function abort() {
          reader.stop();
          reject(new DOMException("Aborted", "AbortError"));
        }
        signal.addEventListener("abort", abort, { once: true });
      });
    }
    // The server may have accepted the operation before the connection failed.
    const response = await (allowUnconfirmedOperationReceipt
      ? pending.catch(() => null)
      : pending);
    if (response === null) return null;
    if (
      expectedStatus !== undefined &&
      response.ok &&
      response.status !== expectedStatus
    ) {
      void response.body?.cancel().catch(() => undefined);
      throw new Error(adminMessage("theServerReturnedAnInvalidResponse"));
    }
    if (download && response.ok) {
      if (
        response.status === 200 &&
        response.headers.has("Content-Disposition")
      )
        return response;
      // Never parse a malformed or partial attachment as an unbounded JSON body.
      void response.body?.cancel().catch(() => undefined);
      throw new Error(adminMessage("theServerReturnedAnInvalidResponse"));
    }
    if (allowUnconfirmedOperationReceipt && response.ok)
      return readResponse(response).catch(() => null);
    try {
      return await readResponse(response, download);
    } catch (error) {
      if (expectedStatus !== undefined && error instanceof Error)
        Object.assign(error, { status: response.status });
      throw error;
    }
  }

  async function readResponse(
    response: Response,
    download = false,
  ): Promise<unknown> {
    // An error status on a download must not send an attachment through an
    // unbounded JSON reader. Preserve the usual messages for API errors.
    let body = response;
    if (download && response.body) {
      const invalid = new Error(
        adminMessage("theServerReturnedAnInvalidResponse"),
      );
      if (
        Number(response.headers.get("Content-Length")) > reviewedBufferLimit
      ) {
        void response.body.cancel().catch(() => undefined);
        throw invalid;
      }
      let remaining = reviewedBufferLimit;
      body = new Response(
        response.body.pipeThrough(
          new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>(
            {
              transform(chunk, controller) {
                remaining -= chunk.byteLength;
                if (remaining < 0) throw invalid;
                controller.enqueue(chunk);
              },
            },
          ),
        ),
      );
    }
    const text = await body.text().catch(requestError);
    let value: unknown = null;
    if (text) {
      try {
        value = JSON.parse(text);
      } catch {
        throw new Error(adminMessage("theServerReturnedAnInvalidResponse"));
      }
    }
    if (!response.ok)
      throw Object.assign(
        new Error(messageFrom(value, `HTTP ${response.status}`)),
        {
          code: asRecord(asRecord(value)?.error)?.code,
        },
      );
    return value;
  }

  const input: AdminInput = {
    adminMessage,
    out,
    err,
    ok,
    me,
    request,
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
    __ADMIN_BROWSER_PAGE__ === "notifications"
  )
    pages.notifications = createNotifications(context);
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
    __ADMIN_BROWSER_PAGE__ === "fonts"
  )
    pages.fonts = createFonts(context, () => csrfToken, catalog.fontLabels);
  if (
    typeof __ADMIN_BROWSER_PAGE__ === "undefined" ||
    __ADMIN_BROWSER_PAGE__ === "settings" ||
    __ADMIN_BROWSER_PAGE__ === "backups" ||
    __ADMIN_BROWSER_PAGE__ === "system" ||
    __ADMIN_BROWSER_PAGE__ === "audit"
  )
    Object.assign(pages, createSystem(context, catalog.audit));

  const gate = installSessionGate("#error", () => void load());
  const load = async () => {
    const generation = ++loadGeneration;
    stopCount?.();
    updates?.suspendUpdateActions();
    controls.stopManagerWatch();
    keys?.invalidateKeys();
    err.textContent = "";
    try {
      const timeout = gate?.restoring
        ? { signal: AbortSignal.timeout(30_000) }
        : {};
      const response = await browserFetch("/auth/session", {
        credentials: "same-origin",
        cache: "no-store",
        ...timeout,
      });
      if (generation !== loadGeneration) return;
      if (response.status === 401) {
        location.replace(loginLink());
        return;
      }
      const session: unknown = await response.json();
      if (generation !== loadGeneration) return;
      if (
        asRecord(asRecord(session)?.error)?.code === "IDENTITY_NOT_PROVISIONED"
      ) {
        location.replace(loginLink(403) + "&request=1");
        return;
      }
      const token = asRecord(session)?.csrfToken;
      if (!response.ok || typeof token !== "string" || !token)
        throw new Error(messageFrom(session, adminMessage("couldNotSignIn")));

      let profile: unknown;
      try {
        profile = await request("/me", { expectedStatus: 200, ...timeout });
      } catch (error) {
        if (generation !== loadGeneration || redirectSessionError(error))
          return;
        throw error;
      }
      const person = asRecord(profile);
      if (generation !== loadGeneration) return;
      if (
        (person?.role !== "admin" && person?.role !== "owner") ||
        typeof person.userId !== "string" ||
        !person.userId
      )
        throw new Error(adminMessage("theServerReturnedAnInvalidResponse"));
      if (
        !sessionMatches(
          { role: person.role, userId: person.userId },
          session,
        ) ||
        (gate?.restoring && !sameIdentity(me, person))
      )
        throw new Error(adminMessage("couldNotSignIn"));
      if (
        (me.userId && me.userId !== person.userId) ||
        (me.role === "owner" && person.role !== "owner")
      ) {
        controls.closeAdminDialog();
        out.textContent = "";
        ok.textContent = "";
      }
      me.requestCount =
        typeof person.requestCount === "number" ? person.requestCount : 0;
      showRequestCount(me.requestCount);
      me.role = person.role;
      me.userId = person.userId;
      csrfToken = token;
      recordSignIn();
      registerAdminSession(me, (next) => {
        csrfToken = next;
      });
      me.displayName =
        typeof person.displayName === "string" ? person.displayName : "";
      me.displayLocale =
        typeof person.displayLocale === "string"
          ? (matchDisplayLocale(person.displayLocale) ?? null)
          : null;
      const locale = synchronizeDisplayLocale(
        me.displayLocale,
        (language) =>
          browserFetch("/app/api/v1/me/locale", {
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
      gate?.open();
      stopCount = watchNotificationCount();
      const page =
        typeof __ADMIN_BROWSER_PAGE__ === "undefined"
          ? (document.body.dataset.page ?? "dashboard")
          : __ADMIN_BROWSER_PAGE__;
      const render = Object.hasOwn(pages, page)
        ? pages[page as AdminBrowserPage]
        : pages.dashboard;
      await render?.();
      if (generation !== loadGeneration) return;
      if (err.textContent === adminMessage("reconnectingToAdminApi"))
        err.textContent = "";
      updated.innerHTML = dateHtml(
        formatDate(Date.now(), document.documentElement.lang || "en"),
        (date) => adminMessage("refresh") + " " + date,
      );
    } catch (error) {
      if (generation === loadGeneration) {
        out.querySelector("[data-admin-loading]")?.remove();
        controls.stopManagerWatch();
        showError(error);
        gate?.fail();
      }
    }
  };

  const stop = () => {
    loadGeneration++;
    stopCount?.();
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
  installSignOut(
    document.querySelector<HTMLButtonElement>("#logout"),
    err,
    showError,
    stop,
  );
  document.querySelector("#refresh")?.addEventListener("click", () => {
    ok.textContent = "";
    controls.closeAdminDialog();
    void load();
  });
  if (gate?.ready)
    void gate.ready.then((ok) => {
      if (ok) return load();
    });
  else void load();
}
