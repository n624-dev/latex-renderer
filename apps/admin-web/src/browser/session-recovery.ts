import { startRefresh } from "@latex-renderer/client-core/browser-refresh";
import { recordSignIn } from "./login-link.js";

export interface Identity {
  userId?: string;
  role?: string;
  isAdmin?: boolean;
  displayName?: string;
}

export function sameIdentity(
  owner: Identity,
  value: unknown,
): value is Identity {
  if (
    !value ||
    typeof value !== "object" ||
    typeof owner.userId !== "string" ||
    !owner.userId
  )
    return false;
  const next = value as Identity;
  if (next.userId !== owner.userId || next.role !== owner.role) return false;
  // Two non-admin profiles can only be regular users. An administrator
  // flag alone cannot distinguish an owner from an admin.
  if (owner.role === undefined)
    return owner.isAdmin === false && next.isAdmin === false;
  if (owner.role !== "user" && owner.role !== "admin" && owner.role !== "owner")
    return false;
  const admin = owner.role !== "user";
  return (
    (owner.isAdmin ?? admin) === admin && (next.isAdmin ?? admin) === admin
  );
}

// Session responses may include the user. Reject inconsistent reads if
// the session changes between fetching the token and fetching the profile.
export function sessionMatches(me: Identity, session: unknown) {
  if (!session || typeof session !== "object") return false;
  if ("authenticated" in session && session.authenticated !== true)
    return false;
  if (!("user" in session)) return true;
  const user = session.user as { id?: unknown; role?: unknown } | null;
  return sameIdentity(me, { userId: user?.id, role: user?.role });
}

// Snapshot the principal that owns the page, even if its account menu changes.
export function sessionRecovery(
  me: Identity,
  path: "/admin/api/v1/me" | "/app/api/v1/me",
  renew: (token: string, profile: Identity) => void,
  read: typeof fetch = fetch,
) {
  const owner = { ...me };
  // A foreground write needs a definite answer from the first check.
  // Normal sign-in watchers can wait for another return to the tab.
  return (
    resume: () => void,
    denied?: (error?: unknown) => void,
    once: boolean | "history" = false,
  ) => {
    let repair = false;
    let failure: unknown;
    async function check(url: string, init: RequestInit) {
      const response = await read(url, init);
      if (once === "history" && response.status === 403) {
        const body = (await response.json().catch(() => null)) as {
          error?: { code?: string };
        } | null;
        failure = { status: 403, code: body?.error?.code };
      }
      return response;
    }
    function wait() {
      let token = "";
      return startRefresh({
        mode: "return",
        initialSuccess: Date.now(),
        sources: [
          {
            url: "/auth/session",
            read(url, init) {
              if (!repair) return check(url, init);
              // Only the explicit foreground check may repair cookies.
              // A later focus or visibility read stays idle.
              repair = false;
              const headers = new Headers(init.headers);
              headers.delete("X-Background-Refresh");
              return check(url, { ...init, headers });
            },
            change(value) {
              const session = value as { csrfToken?: unknown } | null;
              if (
                typeof session?.csrfToken !== "string" ||
                !session.csrfToken ||
                !sessionMatches(owner, session)
              ) {
                retryOnReturn();
                return;
              }
              token = session.csrfToken;
              // Never cache a token across a failed or interrupted identity read.
              return false;
            },
          },
          {
            url: path,
            read: check,
            change(value) {
              if (!token || !sameIdentity(owner, value)) {
                retryOnReturn();
                return;
              }
              stop();
              recordSignIn();
              renew(token, value);
              resume();
            },
          },
        ],
        event({ state }) {
          if (
            state === "signed-out" ||
            (once && state !== "fresh" && state !== "recovered")
          )
            retryOnReturn();
          else if (state === "forbidden") {
            stop();
            denied?.(failure);
          }
        },
      });
    }
    function retryOnReturn() {
      watcher.stop();
      if (once) {
        denied?.(failure);
        return;
      }
      watcher = wait();
    }
    let watcher = wait();
    // An expired tab may already be waiting for reauthentication. Its
    // original page owner is checked by the gate on a history return.
    function suspend(event: PageTransitionEvent) {
      if (!event.persisted) return;
      watcher.stop();
      window.addEventListener("renderer:session-restored", resume, {
        once: true,
      });
    }
    function stop() {
      watcher.stop();
      if (!once) {
        window.removeEventListener("pagehide", suspend);
        window.removeEventListener("renderer:session-restored", resume);
      }
    }
    if (!once) window.addEventListener("pagehide", suspend, { once: true });
    return {
      stop,
      refresh() {
        repair = !!once;
        watcher.refresh();
      },
    };
  };
}

export type SessionRecovery = ReturnType<typeof sessionRecovery>;

export function resumeControls() {
  for (const node of document.querySelectorAll<HTMLElement>(
    '[data-paused],button[data-access="blocked"]',
  )) {
    delete node.dataset.paused;
    delete node.dataset.access;
    if (
      node instanceof HTMLButtonElement &&
      !node.hasAttribute("data-invalid") &&
      !node.closest("[data-blocked],[data-changed]")
    )
      node.disabled = false;
  }
}
