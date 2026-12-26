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

  let sessionToken = "";
  let csrfToken = "";
  let busy = false;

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
    const message = document.createElement("p");
    const details = asRecord(value);
    const job = asRecord(details?.job);
    const report = asRecord(details?.doctor || details?.setup || value);
    const state = job?.status || report?.status;
    const failure = details?.message;
    message.textContent =
      details?.success === false
        ? setupMessage("failurePrefix") +
          (typeof failure === "string" && failure
            ? failure
            : setupMessage("operationFailed"))
        : (typeof state === "string" && labels[state]) ||
          setupMessage("operationCompleted");
    summary.append(message);
    if (typeof details?.legacyFilePath === "string") {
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
      const list = document.createElement("ul");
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
        const item = document.createElement("li");
        const name =
          names[String(check.id).split(".")[0] ?? ""] ||
          setupMessage("diagnosticCheck");
        item.textContent =
          name +
          ": " +
          ((typeof check.status === "string" && labels[check.status]) ||
            setupMessage("unverified")) +
          (check.status === "pass" && check.id !== "credential"
            ? ""
            : " — " + setupDiagnostic(String(check.message)));
        list.append(item);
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
    });
  const readResult = async (
    response: Response,
    errorMessage: (message: string | undefined) => string,
  ): Promise<unknown> => {
    const payload: unknown = await response.json();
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
      setupDiagnostic(message || "Request failed"),
    );
  };
  const refresh = async () => {
    const [setup, doctor] = await Promise.all([
      api("/api/status"),
      api("/api/doctor"),
    ]);
    const state = asRecord(asRecord(setup)?.state);
    if (
      skillTarget &&
      typeof state?.skillTarget === "string" &&
      integrationTargets.has(state.skillTarget)
    )
      skillTarget.value = state.skillTarget;
    if (
      mcpTarget &&
      typeof state?.mcpTarget === "string" &&
      integrationTargets.has(state.mcpTarget)
    )
      mcpTarget.value = state.mcpTarget;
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
        message: error instanceof Error ? error.message : "Unknown error",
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
        (message) => message || "Session bootstrap failed",
      ),
    );
    if (
      typeof session?.sessionToken !== "string" ||
      typeof session.csrfToken !== "string"
    )
      throw new Error("Session bootstrap failed");
    sessionToken = session.sessionToken;
    csrfToken = session.csrfToken;
    connection.textContent = setupMessage("browserSetup");
    await refresh();
  };

  onClick("refresh", async () => {
    if (busy) return;
    setBusy(true);
    try {
      await refresh();
    } catch (error) {
      show(status, {
        success: false,
        message: error instanceof Error ? error.message : "Unknown error",
      });
    } finally {
      setBusy(false);
    }
  });
  onClick("save-key", () =>
    run(async () => {
      const value = await api("/api/auth", { apiKey: apiKey.value });
      apiKey.value = "";
      return value;
    }),
  );
  onClick("remove-key", () => run(() => api("/api/auth/logout")));
  onClick("remove-legacy", () =>
    run(() => api("/api/auth/logout", { target: "legacy" })),
  );
  if (skillTarget && mcpTarget) {
    const targets = () => ({
      skillTarget: skillTarget.value,
      mcpTarget: mcpTarget.value,
    });
    onClick("repair", () => run(() => api("/api/repair", targets())));
    onClick("update", () => run(() => api("/api/update", targets())));
  }
  onClick("sample", () => run(() => api("/api/sample-render")));
  onClick("close", async () => {
    try {
      await api("/api/close");
    } finally {
      document.body.textContent = setupMessage("closed");
    }
  });
  void bootstrap().catch((error: unknown) => {
    connection.classList.add("error");
    connection.textContent =
      error instanceof Error ? error.message : "Session bootstrap failed";
    setBusy(true);
  });
}

installSetup();
