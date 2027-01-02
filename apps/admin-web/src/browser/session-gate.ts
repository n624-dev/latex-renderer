import { loginLink } from "./login-link.js";
import type { SessionRecovery } from "./session-recovery.js";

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
    // Protected views must verify the original principal even when the
    // local logout marker has not changed. Only a public guide can skip it.
    if (restore) {
      restore();
      return;
    }
    if (
      version === undefined ||
      version !== window.rendererSessionHistory?.logoutVersion
    ) {
      location.reload();
      return;
    }
    document.body.hidden = false;
  });
}

// A pending subresource can hold the rendering clock even after parsing.
// The first available bundle keeps the existing CSS timeline moving until
// window load. With no scripts the stylesheet still works on its own.
export function watchPendingScripts(pending: HTMLElement) {
  const advance = (elapsed: number) => {
    if (pending.hidden || pending.dataset.sessionState === "failed") return;
    for (const animation of pending.getAnimations({ subtree: true })) {
      if (
        !(animation instanceof CSSAnimation) ||
        !animation.animationName.startsWith("session-")
      )
        continue;
      if (Number(animation.currentTime) < elapsed)
        animation.currentTime = elapsed;
    }
  };
  const loading = window.setTimeout(() => advance(500), 500);
  const reload = window.setTimeout(() => {
    if (pending.hidden || pending.dataset.sessionState === "failed") return;
    // A stalled async script can keep WebKit from delivering animation
    // frames even when computed visibility already says "visible". End
    // the incomplete document load at the retry deadline. Once both
    // bundles have started, leave session checks and page data alone.
    if (
      !pending.dataset.sessionState ||
      document.querySelector("script[data-session-site]")
    ) {
      pending.dataset.sessionState = "failed";
      window.stop();
      return;
    }
    advance(10000);
  }, 10000);
  window.addEventListener(
    "load",
    () => {
      clearTimeout(loading);
      clearTimeout(reload);
    },
    { once: true },
  );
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
  // Neither script holds DOMContentLoaded. If the controller arrived first,
  // wait only for the site bundle. Window load covers an earlier script error.
  const site = document.querySelector("script[data-session-site]");
  if (site) watchPendingScripts(pending);
  pending.dataset.sessionState = "checking";
  const ready = site
    ? new Promise<boolean>((resolve) => {
        const finish = () => {
          window.removeEventListener("load", finish);
          const failed = site.hasAttribute("data-session-site");
          if (failed) pending.dataset.sessionState = "failed";
          resolve(!failed);
        };
        site.addEventListener("load", finish, { once: true });
        site.addEventListener("error", finish, { once: true });
        window.addEventListener("load", finish, { once: true });
      })
    : undefined;
  const status = pending.querySelector<HTMLElement>('[role="status"]');
  const error = content.querySelector(errorSelector);
  const position = document.createComment(errorSelector);
  const resetError = () => {
    if (error && status && position.parentNode) {
      position.replaceWith(error);
      status.hidden = false;
      pending.dataset.sessionState = "checking";
    }
  };
  let opened = false;
  let restoring = false;
  let suspended = false;
  let recover: SessionRecovery | undefined;
  let check: ReturnType<SessionRecovery> | undefined;
  function reveal() {
    if (suspended || !content || !pending) return;
    resetError();
    pending.hidden = true;
    if (restoring) content.before(pending);
    content.hidden = content.inert = false;
    document.body.hidden = false;
    opened = true;
    if (restoring) {
      restoring = false;
      window.dispatchEvent(new Event("renderer:session-restored"));
    }
  }
  function denied(error?: unknown) {
    if (!redirectSessionError(error)) location.replace(loginLink());
  }
  protectCachedPage(() => {
    if (!opened) {
      // There was no verified owner when the original load was interrupted.
      location.reload();
      return;
    }
    suspended = false;
    restoring = true;
    // Keep the cached body (including open dialogs) hidden. Only the
    // original status and reload link can be read during verification.
    document.body.after(pending);
    pending.hidden = false;
    if (restore) return restore();
    if (!recover) return denied();
    check = recover(reveal, denied, "history");
    check.refresh();
  });
  window.addEventListener("pagehide", () => {
    suspended = true;
    check?.stop();
    resetError();
    content.hidden = content.inert = true;
    pending.hidden = true;
  });
  return {
    ready,
    get restoring() {
      return restoring;
    },
    open(recovery?: SessionRecovery) {
      recover = recovery;
      reveal();
    },
    resetError,
    fail() {
      // Only the admin reload owns its history check. Late page data or
      // editor imports must never redirect a second time during recovery.
      if (suspended) return;
      if (restoring && restore) return denied();
      if (opened) return;
      pending.dataset.sessionState = "failed";
      if (!error || !status) return;
      // Keep the page's own localized error, details and retry controls.
      if (content.contains(error)) {
        error.replaceWith(position);
        status.hidden = true;
        status.after(error);
      }
    },
  };
}
