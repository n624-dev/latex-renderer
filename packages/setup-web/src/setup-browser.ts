import { installPreferences } from "./preferences.js";
import {
  requestError,
  installSecretField,
  openDialog,
  installDialogTriggers,
  statusIcon,
} from "./ui.mjs";
import { decorate } from "./icons.js";
import type { SkillTarget } from "@latex-renderer/setup-core";
import type { SetupMessage } from "./messages.js";

type SetupCopy = {
  messages: Readonly<Record<SetupMessage, string>>;
  diagnostics: Readonly<Record<string, string>>;
};

const integrationTargets: ReadonlySet<string> = new Set<SkillTarget>([
  "both",
  "codex",
  "claude",
  "none",
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function installSetup(): void {
  const data = document.querySelector<HTMLMetaElement>(
    'meta[name="latex-renderer-setup-copy"]',
  )?.content;
  if (!data) return;
  // The setup page serializes this catalog into the meta element.
  const { messages, diagnostics } = JSON.parse(data) as SetupCopy;
  const setupMessage = (key: SetupMessage) => messages[key];
  const setupDiagnostic = (value: string) =>
    Object.hasOwn(diagnostics, value) ? (diagnostics[value] ?? value) : value;
  const byId = (id: string) => document.getElementById(id);
  const required = (id: string) => {
    const item = byId(id);
    if (!item) throw new Error("Missing setup element " + id);
    return item;
  };
  const onClick = (id: string, action: () => Promise<void>) => {
    byId(id)?.addEventListener("click", () => {
      void action();
    });
  };
  const connection = byId("connection");
  const status = byId("status");
  const result = byId("result");
  const statusSummary = byId("status-summary");
  const resultSummary = byId("result-summary");
  const apiKey = document.querySelector<HTMLInputElement>("#api-key");
  const skillTarget =
    document.querySelector<HTMLSelectElement>("#skill-target");
  const mcpTarget = document.querySelector<HTMLSelectElement>("#mcp-target");
  if (
    !connection ||
    !status ||
    !result ||
    !statusSummary ||
    !resultSummary ||
    !apiKey
  )
    return;

  installDialogTriggers();
  let sessionToken = "";
  let csrfToken = "";
  let busy = false;
  let connectionMessage: SetupMessage = "startingASecureLocalSession";
  const showConnection = (key: SetupMessage) => {
    connectionMessage = key;
    connection.textContent = setupMessage(key);
  };

  const show = (target: HTMLElement, value: unknown) => {
    target.textContent = JSON.stringify(value, null, 2);
    const summary = target === status ? statusSummary : resultSummary;
    summary.replaceChildren();
    const labels: Readonly<Record<string, string>> = {
      healthy: setupMessage("healthy"),
      degraded: setupMessage("needsAttention"),
      not_installed: setupMessage("notInstalled"),
      pass: setupMessage("healthy"),
      warn: setupMessage("warning"),
      fail: setupMessage("failed"),
      succeeded: setupMessage("succeeded"),
      failed: setupMessage("failed"),
      timeout: setupMessage("timedOut"),
      canceled: setupMessage("canceled"),
      rejected: setupMessage("rejected"),
      queued: setupMessage("queued"),
      running: setupMessage("processing"),
    };
    if (target === result) required("result-details").hidden = false;
    const message = document.createElement("p");
    const details = asRecord(value);
    const job = asRecord(details?.job);
    const report = asRecord(details?.doctor || details?.setup || value);
    const state = job?.status || report?.status;
    const failure = details?.message;
    message.textContent =
      details?.success === false
        ? typeof failure === "string" && failure
          ? failure
          : setupMessage("operationFailed")
        : (typeof state === "string" && labels[state]) ||
          setupMessage("operationCompleted");
    if (state === "healthy") message.textContent = setupMessage("ready");
    message.className = "lead";
    message.dataset.icon =
      details?.success === false
        ? "failure"
        : state === "healthy"
          ? "success"
          : state === "degraded"
            ? "warning"
            : statusIcon(String(state));
    decorate(message, message.dataset.icon);
    summary.append(message);
    if (typeof details?.legacyFilePath === "string") {
      required("legacy").hidden = false;
      const notice = document.createElement("p");
      notice.textContent =
        setupMessage("legacyRemains") + " (" + details.legacyFilePath + ")";
      summary.append(notice);
    }
    if (typeof job?.errorMessage === "string" && job.errorMessage) {
      const error = document.createElement("p");
      error.textContent = job.errorMessage;
      summary.append(error);
    }
    const checks: unknown[] = Array.isArray(report?.checks)
      ? report.checks
      : [];
    if (checks.length) {
      const list = document.createElement("table");
      const head = list.createTHead().insertRow();
      for (const key of ["diagnosticCheck", "statusAndDiagnostics"] as const) {
        const th = document.createElement("th");
        th.scope = "col";
        th.textContent = setupMessage(key);
        head.append(th);
      }
      const body = list.createTBody();
      const names: Readonly<Record<string, string>> = {
        installation: setupMessage("installation"),
        client: setupMessage("client"),
        credential: setupMessage("credentials"),
        skill: setupMessage("skillIntegration"),
        mcp: setupMessage("mcpIntegration"),
        launcher: setupMessage("launcher"),
      };
      for (const rawCheck of checks) {
        const check = asRecord(rawCheck);
        if (!check) continue;
        const row = body.insertRow();
        const item = document.createElement("span");
        const name =
          names[String(check.id).split(".")[0] ?? ""] ||
          setupMessage("diagnosticCheck");
        row.insertCell().textContent = name;
        row.insertCell().append(item);
        item.dataset.icon =
          check.status === "pass"
            ? "success"
            : check.status === "fail"
              ? "failure"
              : "warning";
        item.textContent =
          (typeof check.status === "string" && labels[check.status]) ||
          setupMessage("unverified");
        const detail = setupDiagnostic(String(check.message));
        // Older reports carry both fields in the terminal diagnostic.
        const profile =
          check.id === "credential" && check.status === "pass"
            ? (/^Renderer connection: (.+) · (https?:\/\/\S+)$/.exec(detail) ??
              /^Renderer connection: (.+) (https?:\/\/\S+)$/.exec(detail))
            : null;
        const cell = row.cells[1];
        if (cell && profile) {
          const list = document.createElement("dl");
          for (const [label, value] of [
            ["Renderer", profile[1]],
            ["URL", profile[2]],
          ] as const) {
            const term = document.createElement("dt"),
              description = document.createElement("dd");
            term.textContent = label;
            description.textContent = value ?? "";
            list.append(term, description);
          }
          cell.append(list);
        } else if (
          cell &&
          (check.status !== "pass" || check.id === "credential")
        ) {
          const note = document.createElement("p");
          note.textContent = detail;
          cell.append(note);
        }
        decorate(item, item.dataset.icon);
      }
      summary.append(list);
    }
  };
  const setBusy = (value: boolean) => {
    busy = value;
    for (const button of document.querySelectorAll("button"))
      button.disabled = value;
  };
  const post = (
    path: string,
    body: Readonly<Record<string, string>>,
    headers: Readonly<Record<string, string>> = {},
  ) =>
    fetch(path, {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    }).catch(requestError);
  const readResult = async (
    response: Response,
    errorMessage: (message: string | undefined) => string,
  ): Promise<unknown> => {
    const payload: unknown = await response.json().catch(requestError);
    const value = asRecord(payload);
    if (!response.ok || value?.success !== true) {
      const message = asRecord(value?.error)?.message;
      throw new Error(
        errorMessage(typeof message === "string" ? message : undefined),
      );
    }
    return value.result;
  };
  const api = async (
    path: string,
    body: Readonly<Record<string, string>> = {},
  ) => {
    const response = await post(path, body, {
      Authorization: "Bearer " + sessionToken,
      "X-CSRF-Token": csrfToken,
    });
    return readResult(response, (message) =>
      setupDiagnostic(message || setupMessage("operationFailed")),
    );
  };
  let initialized = false;
  const refresh = async () => {
    const [setup, doctor] = await Promise.all([
      api("/api/status"),
      api("/api/doctor"),
    ]);
    const state = asRecord(asRecord(setup)?.state);
    if (
      !initialized &&
      skillTarget &&
      typeof state?.skillTarget === "string" &&
      integrationTargets.has(state.skillTarget)
    )
      skillTarget.value = state.skillTarget;
    if (
      !initialized &&
      mcpTarget &&
      typeof state?.mcpTarget === "string" &&
      integrationTargets.has(state.mcpTarget)
    )
      mcpTarget.value = state.mcpTarget;
    initialized = true;
    show(status, { setup, doctor });
  };
  const run = async (operation: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    let errorTarget = result;
    try {
      show(result, await operation());
      errorTarget = status;
      await refresh();
    } catch (error) {
      show(errorTarget, {
        success: false,
        message:
          error instanceof Error
            ? error.message
            : setupMessage("operationFailed"),
      });
    } finally {
      setBusy(false);
    }
  };

  const bootstrap = async () => {
    const bootstrapToken = location.hash.slice(1);
    history.replaceState(null, "", location.pathname);
    if (!bootstrapToken) throw new Error(setupMessage("tokenMissing"));
    const response = await post("/api/session", { bootstrapToken });
    const session = asRecord(
      await readResult(
        response,
        (message) => message || setupMessage("tokenMissing"),
      ),
    );
    if (
      typeof session?.sessionToken !== "string" ||
      typeof session.csrfToken !== "string"
    )
      throw new Error(setupMessage("tokenMissing"));
    sessionToken = session.sessionToken;
    csrfToken = session.csrfToken;
    connection.hidden = true;
    required("controls").hidden = false;
    await checkStatus();
  };

  const checkStatus = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await refresh();
    } catch (error) {
      show(status, {
        success: false,
        message:
          error instanceof Error
            ? error.message
            : setupMessage("operationFailed"),
      });
    } finally {
      setBusy(false);
    }
  };
  const keyField = installSecretField(
    apiKey,
    () => [setupMessage("showKey"), setupMessage("hideKey")],
    decorate,
  );
  onClick("refresh", checkStatus);
  onClick("save-key", () =>
    run(async () => {
      keyField.hide();
      const value = await api("/api/auth", { apiKey: apiKey.value });
      apiKey.value = "";
      return value;
    }),
  );
  const dialog = byId("remove") as HTMLDialogElement;
  for (const legacy of [false, true]) {
    const trigger = required(legacy ? "remove-legacy" : "remove-key");
    trigger.addEventListener("click", () => {
      const label = setupMessage(legacy ? "deleteLegacy" : "delete");
      required("remove-title").textContent = setupMessage(
        legacy ? "deleteLegacyQuestion" : "deleteProfileQuestion",
      );
      required("impact").textContent = setupMessage(
        legacy ? "legacyRemains" : "removeImpact",
      );
      required("confirm").textContent = label;
      dialog.returnValue = "";
      dialog.addEventListener(
        "close",
        () => {
          if (dialog.returnValue === "confirm")
            void run(async () => {
              const response = await api(
                "/api/auth/logout",
                legacy ? { target: "legacy" } : {},
              );
              if (legacy) required("legacy").hidden = true;
              return response;
            });
        },
        { once: true },
      );
      openDialog(dialog, { trigger });
    });
  }
  if (skillTarget && mcpTarget) {
    const targets = () => ({
      skillTarget: skillTarget.value,
      mcpTarget: mcpTarget.value,
    });
    onClick("repair", () => run(() => api("/api/repair", targets())));
    onClick("update", () => run(() => api("/api/update", targets())));
  }
  onClick("sample", () =>
    run(() => {
      resultSummary.textContent = setupMessage("processing");
      resultSummary.dataset.icon = "processing";
      decorate(resultSummary, "processing");
      required("result-details").hidden = true;
      return api("/api/sample-render").finally(() => {
        delete resultSummary.dataset.icon;
      });
    }),
  );
  onClick("close", async () => {
    keyField.hide();
    try {
      await api("/api/close");
    } finally {
      apiKey.value = sessionToken = csrfToken = "";
      required("controls").remove();
      required("close").remove();
      connection.hidden = false;
      showConnection("closed");
    }
  });
  installPreferences(messages, (page) => {
    const copy = JSON.parse(
      page.querySelector<HTMLMetaElement>(
        'meta[name="latex-renderer-setup-copy"]',
      )?.content ?? "{}",
    ) as SetupCopy;
    Object.assign(messages, copy.messages);
    keyField.paint();
    Object.assign(diagnostics, copy.diagnostics);
    if (!connection.hidden) showConnection(connectionMessage);
    if (initialized && sessionToken)
      for (const target of [status, result]) {
        if (target.textContent) show(target, JSON.parse(target.textContent));
      }
  });
  void bootstrap().catch(() => {
    connection.classList.add("error");
    showConnection("tokenMissing");
    setBusy(true);
    const cmd = document.createElement("code");
    cmd.textContent = "n624-latex setup --gui";
    connection.after(cmd);
    required("close").hidden = true;
  });
}

installSetup();
