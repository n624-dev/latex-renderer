import {
  installRenderWorkflow,
  responseError,
} from "../assets/render-script.js";
import type { AdminRenderMessage } from "../assets/admin-render-messages.js";

type RenderCatalog = Readonly<Record<AdminRenderMessage, string>>;

async function startRenderPage(catalog: RenderCatalog): Promise<void> {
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
    throw new Error(catalog.couldNotSignIn);
  installRenderWorkflow(session.csrfToken, (key) => catalog[key]);
}

export function installAdminRender(catalog: RenderCatalog): void {
  void startRenderPage(catalog).catch((error: unknown) => {
    const output = document.querySelector("#render-error");
    if (output)
      output.textContent =
        error instanceof Error ? error.message : String(error);
  });
}
