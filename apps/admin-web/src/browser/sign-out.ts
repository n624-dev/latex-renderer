import { displayError, technicalDetails } from "./errors.js";
import { finishSignOut } from "./login-link.js";
import { browserFetch } from "./request-error.js";
import { siteCopy } from "./site-copy.js";

const defaults = {
  credentials: "same-origin",
  cache: "no-store",
  redirect: "error",
} as const;

async function endSession() {
  const text = siteCopy();
  // Another tab may have replaced the session since this page was opened.
  const session = await browserFetch("/auth/session", defaults);
  if (session.status === 401) return;
  if (!session.ok)
    throw new Error(
      text(
        "sessionError",
        "ログイン状態を確認できません。もう一度ログアウトしてください。",
      ),
    );
  const value = (await session.json()) as { csrfToken?: unknown } | null;
  if (typeof value?.csrfToken !== "string" || !value.csrfToken)
    throw new Error(text("sessionReload", "ページを再読み込みしてください。"));
  const response = await browserFetch("/auth/logout", {
    ...defaults,
    method: "POST",
    headers: { "X-CSRF-Token": value.csrfToken },
  });
  if (!response.ok)
    throw new Error(
      text(
        "signOutError",
        "ログアウトできませんでした。もう一度お試しください。",
      ),
    );
}

/** Leaves the page only after the server has ended the session. */
export function installSignOut(
  button: HTMLButtonElement | null,
  output: HTMLElement | null,
  beforeLeave?: () => void,
) {
  button?.addEventListener("click", () => {
    if (button.disabled) return;
    button.disabled = true;
    void endSession().then(
      () => {
        beforeLeave?.();
        finishSignOut();
      },
      (error: unknown) => {
        button.disabled = false;
        if (output) {
          const message =
            error instanceof Error
              ? error.message
              : siteCopy()(
                  "signOutError",
                  "ログアウトできませんでした。もう一度お試しください。",
                );
          const detail =
            error instanceof TypeError && error.cause instanceof TypeError
              ? error.cause.message
              : message;
          const label = button.dataset.technicalLabel;
          if (label && detail)
            displayError(output, message, technicalDetails(label, detail));
          else displayError(output, message);
        }
        // The open menu can cover the message at the top of the page.
        const menu = button.closest<HTMLDetailsElement>("details.menu");
        if (menu?.open) {
          menu.open = false;
          menu.querySelector("summary")?.focus({ preventScroll: true });
        }
        output?.scrollIntoView({ block: "center" });
      },
    );
  });
}
