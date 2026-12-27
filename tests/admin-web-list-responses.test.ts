import { describe, expect, it } from "vitest";
import {
  isApiKeyRow,
  isServiceAccountRow,
  isUserRow,
  readPage,
} from "../apps/admin-web/src/browser/admin/list-responses.js";
import { fillMessage } from "../apps/admin-web/src/browser/message-template.js";

const user = {
  id: "user_1",
  email: null,
  display_name: "Owner",
  role: "owner",
  status: "active",
  last_login_at: null,
  credential: null,
};

const identity = {
  id: "identity_1",
  provider: "oidc",
  issuer: "https://idp.example.test",
  subject: "subject",
};

describe("Admin list responses", () => {
  it("accepts complete pages with and without a cursor", () => {
    expect(readPage({ items: [user] }, isUserRow, "invalid")).toEqual({
      items: [user],
      nextCursor: null,
    });
    expect(
      readPage({ items: [], nextCursor: "next" }, isUserRow, "invalid"),
    ).toEqual({ items: [], nextCursor: "next" });
    for (const identities of [null, [], [identity]])
      expect(isUserRow({ ...user, identities })).toBe(true);
  });

  it.each([
    null,
    "text",
    [],
    {},
    { items: {} },
    { items: [null] },
    { items: [{ ...user, id: 1 }] },
    { items: [{ id: "user_1" }] },
    { items: [user], nextCursor: 2 },
    { items: [{ ...user, identities: {} }] },
    { items: [{ ...user, identities: [null] }] },
    { items: [{ ...user, identities: [{ ...identity, issuer: undefined }] }] },
  ])("rejects a malformed page: %j", (value) => {
    expect(() => readPage(value, isUserRow, "invalid")).toThrow("invalid");
  });

  it("checks the fields used by account and key lists", () => {
    const account = {
      id: "account_1",
      name: "CI",
      status: "active",
      client_type: "ci",
      owner_user_id: "user_1",
    };
    const key = {
      id: "key_1",
      name: "Build",
      prefix: "ltx",
      service_account_id: "account_1",
      last_used_at: null,
      revoked_at: null,
    };
    expect(isServiceAccountRow(account)).toBe(true);
    expect(isServiceAccountRow({ ...account, owner_user_id: null })).toBe(
      false,
    );
    expect(isApiKeyRow(key)).toBe(true);
    for (const canReviewContentAccess of [true, false])
      expect(isApiKeyRow({ ...key, canReviewContentAccess })).toBe(true);
    expect(isApiKeyRow({ ...key, canReviewContentAccess: "false" })).toBe(
      false,
    );
    expect(isApiKeyRow({ ...key, service_account_id: undefined })).toBe(false);
    for (const field of ["last_used_at", "revoked_at"]) {
      expect(isApiKeyRow({ ...key, [field]: undefined })).toBe(false);
      expect(isApiKeyRow({ ...key, [field]: 0 })).toBe(false);
      expect(isApiKeyRow({ ...key, [field]: "2026-12-25T00:00:00Z" })).toBe(
        true,
      );
    }
  });
});

describe("Browser message slots", () => {
  it("fills only own values and does not expand a filled value again", () => {
    expect(
      fillMessage("{first} {second} {toString}", {
        first: "{second}",
        second: 2,
      }),
    ).toBe("{second} 2 {toString}");
  });
});
