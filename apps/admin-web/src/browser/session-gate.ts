import { loginLink } from "./login-link.js";

export function redirectSessionError(error: unknown) {
  const failure = error as { status?: number; code?: string } | null;
  if (failure?.status === 401) location.replace(loginLink());
  else if (
    failure?.status === 403 &&
    failure.code === "IDENTITY_NOT_PROVISIONED"
  )
    location.replace(loginLink(403) + "&request=1");
  else return false;
  return true;
}

export function protectCachedPage(restore?: () => void) {
  // A later login can update the tab's signed-in marker while this document
  // is cached. Compare with the logout generation from this page's startup.
  const version = window.rendererSessionHistory?.logoutVersion;
  window.addEventListener("pagehide", () => {
    // Include dialogs and other nodes mounted directly under body.
    document.body.hidden = true;
  });
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    if (
      version === undefined ||
      version !== window.rendererSessionHistory?.logoutVersion
    ) {
      location.reload();
      return;
    }
    document.body.hidden = false;
    restore?.();
  });
}

export function installSessionGate(
  errorSelector: string,
  restore?: () => void,
) {
  const content = document.querySelector<HTMLElement>("#session-content");
  const pending = document.querySelector<HTMLElement>("#session-pending");
  if (!content || !pending) {
    // A rolling update can serve this controller to earlier HTML.
    if (restore)
      window.addEventListener("pageshow", (event) => {
        if (event.persisted) restore();
      });
    return;
  }
  const status = pending.querySelector<HTMLElement>('[role="status"]');
  const error = content.querySelector(errorSelector);
  const position = document.createComment(errorSelector);
  function resetError() {
    if (error && status && position.parentNode) {
      position.replaceWith(error);
      status.hidden = false;
    }
  }
  protectCachedPage(restore);
  if (restore)
    window.addEventListener("pagehide", () => {
      resetError();
      content.hidden = content.inert = true;
      pending.hidden = false;
    });
  return {
    open() {
      resetError();
      pending.hidden = true;
      content.hidden = content.inert = false;
    },
    resetError,
    fail() {
      if (!content.hidden || !error || !status) return;
      // Keep the page's own localized error, details and retry controls.
      if (content.contains(error)) {
        error.replaceWith(position);
        status.hidden = true;
        status.after(error);
      }
    },
  };
}
