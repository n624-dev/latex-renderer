import { createControls } from "../../apps/admin-web/src/browser/admin/controls.js";
import type { AdminView } from "../../apps/admin-web/src/browser/admin/view.js";
import { japaneseAdminMessage } from "./admin-message.js";

/** The view an admin page module receives, without a DOM behind it. */
export function adminView(
  request: AdminView["request"],
  overrides: Partial<AdminView> = {},
): AdminView {
  const element = () => ({ innerHTML: "", textContent: "" }) as HTMLElement;
  const input = {
    adminMessage: japaneseAdminMessage,
    me: { role: "owner" as const },
    out: element(),
    err: element(),
    ok: element(),
    request,
  };
  return {
    ...input,
    ...createControls({ ...input, refreshPage: () => Promise.resolve() }),
    bindAction: () => {},
    ...overrides,
  };
}

/** The part of `document` which page modules use while they render. */
export function documentWith(find: (selector: string) => unknown) {
  return {
    documentElement: { lang: "ja" },
    querySelector: find,
    querySelectorAll: () => [],
  };
}
