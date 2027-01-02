import { safeLoginReturnTo } from "@latex-renderer/shared/login-redirect";

// site.js owns storage for all page bundles. Only a logout generation is
// shared across tabs. Neither the identity nor any credential is persisted.
declare global {
  interface Window {
    rendererSessionHistory?: {
      signedIn: boolean;
      readonly logoutVersion?: string | undefined;
    };
  }
}

export function installSessionHistory() {
  const key = "latex-renderer-signed-in";
  const logout = "latex-renderer-sign-out";
  let current = false;
  window.rendererSessionHistory = {
    get logoutVersion() {
      try {
        return localStorage.getItem(logout) ?? "0";
      } catch {
        return undefined;
      }
    },
    get signedIn() {
      try {
        return (
          sessionStorage.getItem(key) === (localStorage.getItem(logout) ?? "0")
        );
      } catch {
        return current;
      }
    },
    set signedIn(value: boolean) {
      current = value;
      try {
        if (value)
          sessionStorage.setItem(key, localStorage.getItem(logout) ?? "0");
        else {
          sessionStorage.removeItem(key);
          localStorage.setItem(logout, String(Date.now()));
        }
      } catch {
        // Storage may be disabled. Remember only this page in that case.
      }
    },
  };
}

export function recordSignIn(signedIn = true) {
  if (typeof window === "undefined") return;
  (window.rendererSessionHistory ??= { signedIn: false }).signedIn = signedIn;
}

export function finishSignOut() {
  recordSignIn(false);
  location.replace("/login/");
}

export function loginLink(
  status = 401,
  target = location.pathname + location.search,
) {
  const reason =
    status === 401 && window.rendererSessionHistory?.signedIn
      ? "&reason=expired"
      : "";
  return (
    "/login/?return_to=" +
    encodeURIComponent(safeLoginReturnTo(target)) +
    reason
  );
}
