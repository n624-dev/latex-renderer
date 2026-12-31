import { browserFetch } from "./request-error.js";
import { sessionMatches } from "./session-recovery.js";
import { installSessionGate, redirectSessionError } from "./session-gate.js";
import { loginLink } from "./login-link.js";
import { loadAdminAccount } from "./account.js";
import type { AdminRenderMessage } from "../assets/admin-render-messages.js";
import { installRenderWorkflow } from "./admin-render/workflow.js";
import { fillMessage } from "./message-template.js";
import { responseError } from "./render/responses.js";
import { uploadMessages, type UploadCatalog } from "./upload-messages.js";

interface RenderConfig {
  messages: Readonly<Record<AdminRenderMessage, string>>;
  upload: UploadCatalog;
}

async function startRenderPage(
  config: RenderConfig,
  open: () => void,
): Promise<void> {
  const response = await browserFetch("/auth/session", {
    credentials: "same-origin",
    cache: "no-store",
  });
  if (response.status === 401) {
    location.replace(loginLink());
    return;
  }
  if (response.status === 403) {
    const reply = (await response
      .clone()
      .json()
      .catch(() => null)) as { error?: { code?: string } } | null;
    if (reply?.error?.code === "IDENTITY_NOT_PROVISIONED") {
      location.replace(loginLink(403) + "&request=1");
      return;
    }
  }
  if (!response.ok) throw await responseError(response);
  const session: unknown = await response.json();
  if (
    typeof session !== "object" ||
    session === null ||
    !("csrfToken" in session) ||
    typeof session.csrfToken !== "string" ||
    !session.csrfToken
  )
    throw new Error(config.messages.couldNotSignIn);
  const me = await loadAdminAccount({
    matches: (person) => sessionMatches(person, session),
    redirect: redirectSessionError,
  });
  if (me === false) return;
  if (!me) throw new Error(config.messages.couldNotSignIn);
  open();
  installRenderWorkflow(
    session.csrfToken,
    me,
    (key, values = {}) => fillMessage(config.messages[key], values),
    uploadMessages(config.upload, document.documentElement.lang || "en"),
  );
}

export function installAdminRender(config: RenderConfig): void {
  const gate = installSessionGate("#render-error");
  const output = document.querySelector("#render-error");
  const retry = document.createElement("button");
  retry.type = "button";
  retry.textContent = config.messages.refresh;
  const start = () => {
    retry.remove();
    gate?.resetError();
    if (output) output.textContent = "";
    void startRenderPage(config, () => gate?.open()).catch((error: unknown) => {
      if (!output) return;
      output.textContent =
        error instanceof Error ? error.message : String(error);
      gate?.fail();
      output.after(retry);
    });
  };
  retry.onclick = start;
  start();
}
