import { watchNotificationCount } from "./admin/notification-count.js";
import { recordSignIn } from "./login-link.js";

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
  account.hidden = false;
  for (const link of document.querySelectorAll<HTMLElement>(
    "[data-owner-only]",
  ))
    link.hidden = key !== "owner";
}

export function loadAdminAccount() {
  return fetch("/admin/api/v1/me", {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
  })
    .then(async (response) => {
      if (!response.ok) return;
      const person = (await response.json()) as {
        role?: string;
        displayName?: string;
        userId?: string;
      };
      if (
        (person.role === "owner" || person.role === "admin") &&
        person.userId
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
