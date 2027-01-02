import { watchNotificationCount } from "./admin/notification-count.js";
import { recordSignIn } from "./login-link.js";

// Only the service handling connection codes knows whether it is configured.
// Returns false when nothing answered, so that the next opening asks again.
async function checkConnection(link: HTMLAnchorElement) {
  const path = "/oauth/relay";
  try {
    const response = await fetch(path, {
      method: "HEAD",
      credentials: "same-origin",
      redirect: "error",
      mode: "same-origin",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (
      response.status === 204 &&
      response.headers.get("X-Renderer-Connection-Codes") === "available"
    ) {
      link.href = path;
      link.hidden = false;
    }
    // A proxy answers with a server error while the service is unavailable.
    return response.status < 500;
  } catch {
    // No route, offline, or an external sign-in challenge.
    return false;
  }
}

export function showAccount(person: {
  role?: string;
  displayName?: string;
  userId?: string;
}) {
  const account = document.querySelector<HTMLElement>("[data-account]");
  if (!account) return;
  const identity = account.querySelector("strong"),
    role = account.querySelector<HTMLElement>("[data-role]");
  const name = document.querySelector("[data-name]");
  if (!identity || !role || !name) return;
  const key =
    person.role === "owner" || person.role === "admin" ? person.role : "user";
  role.textContent = role.dataset[key] ?? "";
  identity.textContent = person.displayName || person.userId || "";
  name.textContent = identity.textContent || role.textContent;
  if (account.hidden) {
    const link = document.querySelector<HTMLAnchorElement>(
      "[data-ai-connection]",
    );
    const menu = link?.closest("details");
    if (link && menu) {
      const check = () => {
        if (!menu.open) return;
        menu.removeEventListener("toggle", check);
        void checkConnection(link).then((answered) => {
          if (!answered) menu.addEventListener("toggle", check);
        });
      };
      menu.addEventListener("toggle", check);
      check();
    }
  }
  account.hidden = false;
  for (const link of document.querySelectorAll<HTMLElement>(
    "[data-owner-only]",
  ))
    link.hidden = key !== "owner";
}

export function loadAdminAccount(check?: {
  matches: (person: { userId: string; role: string }) => boolean;
  redirect: (error: unknown) => boolean;
}) {
  return fetch("/admin/api/v1/me", {
    signal: AbortSignal.timeout(30_000),
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
  })
    .then(async (response) => {
      if (!response.ok) {
        if (check) {
          const body =
            response.status === 403
              ? ((await response.json().catch(() => null)) as {
                  error?: { code?: string };
                } | null)
              : null;
          if (
            check.redirect({ status: response.status, code: body?.error?.code })
          )
            return false as const;
        }
        return;
      }
      const person = (await response.json()) as {
        role?: string;
        displayName?: string;
        userId?: string;
      };
      if (
        (person.role === "owner" || person.role === "admin") &&
        typeof person.userId === "string" &&
        person.userId &&
        (!check || check.matches({ userId: person.userId, role: person.role }))
      ) {
        recordSignIn();
        showAccount(person);
        watchNotificationCount();
        return person;
      }
    })
    .catch(() => {
      /* Owner links stay hidden without a verified identity. */
      return undefined;
    });
}
