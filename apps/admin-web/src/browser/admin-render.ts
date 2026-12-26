import {
  installRenderWorkflow,
  responseError,
} from "../assets/render-script.js";
import type { AdminRenderMessage } from "../assets/admin-render-messages.js";
import {
  uploadMessages,
  type UploadCatalog,
} from "../assets/upload-messages.js";

interface RenderConfig {
  messages: Readonly<Record<AdminRenderMessage, string>>;
  upload: UploadCatalog;
}

async function startRenderPage(config: RenderConfig): Promise<void> {
  const response = await fetch("/auth/session", {
    credentials: "same-origin",
    cache: "no-store",
  });
  if (response.status === 401) {
    location.replace(
      `/login/?return_to=${encodeURIComponent(location.pathname + location.search)}`,
    );
    return;
  }
  if (!response.ok) throw await responseError(response);
  const session: unknown = await response.json();
  if (
    typeof session !== "object" ||
    session === null ||
    !("csrfToken" in session) ||
    typeof session.csrfToken !== "string"
  )
    throw new Error(config.messages.couldNotSignIn);
  installRenderWorkflow(
    session.csrfToken,
    (key, values = {}) =>
      config.messages[key].replaceAll(
        /\{([a-zA-Z][a-zA-Z0-9]*)\}/g,
        (match, name: string) =>
          Object.hasOwn(values, name) ? String(values[name]) : match,
      ),
    uploadMessages(config.upload, document.documentElement.lang || "en"),
  );
}

export function installAdminRender(config: RenderConfig): void {
  void startRenderPage(config).catch((error: unknown) => {
    const output = document.querySelector("#render-error");
    if (output)
      output.textContent =
        error instanceof Error ? error.message : String(error);
  });
}
