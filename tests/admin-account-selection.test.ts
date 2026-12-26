import { afterEach, expect, it, vi } from "vitest";
import { createKeys } from "../apps/admin-web/src/browser/admin/keys.js";
import { adminView, documentWith } from "./helpers/admin-view.js";

afterEach(() => vi.unstubAllGlobals());

it.each(["active", "disabled"])(
  "does not silently replace an explicitly requested %s account",
  async (status) => {
    const requested = "sa_second_page",
      calls: string[] = [];
    const account = (id: string, name: string, state: string) => ({
      id,
      name,
      status: state,
      client_type: "ci",
      owner_user_id: "user_owner",
    });
    vi.stubGlobal("location", { search: `?account=${requested}` });
    vi.stubGlobal(
      "document",
      documentWith(() => ({ onclick: null })),
    );
    const { keys } = createKeys(
      adminView((path) => {
        calls.push(path);
        return Promise.resolve(
          path === "/api-keys"
            ? { items: [] }
            : path === "/service-accounts"
              ? { items: [account("sa_first_page", "Other", "active")] }
              : account(requested, "Requested", status),
        );
      }),
    );
    const result = keys();
    if (status === "disabled")
      await expect(result).rejects.toThrow("別の対象へは切り替えません");
    else await expect(result).resolves.toBeUndefined();
    expect(calls).toEqual([
      "/api-keys",
      "/service-accounts",
      `/service-accounts/${requested}`,
    ]);
  },
);
