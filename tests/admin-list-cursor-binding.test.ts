import { describe, expect, it } from "vitest";
import {
  decodePageCursor,
  encodePageCursor,
} from "../packages/shared/src/pagination.js";

describe("admin list cursor binding", () => {
  const position = { createdAt: "2026-12-01T00:00:00.000Z", id: "row_1" };

  it("returns the position only to the list that issued the cursor", () => {
    const cursor = encodePageCursor(position, "admin-users");
    expect(
      decodePageCursor(cursor, ["createdAt", "id"], "admin-users"),
    ).toEqual(position);
  });

  it("rejects a cursor from another list with the same sort keys", () => {
    const users = encodePageCursor(position, "admin-users");
    expect(() =>
      decodePageCursor(users, ["createdAt", "id"], "admin-service-accounts"),
    ).toThrow(expect.objectContaining({ code: "INVALID_CURSOR", status: 400 }));
  });

  it("does not mix bound and unbound cursors", () => {
    const bound = encodePageCursor(position, "admin-api-keys"),
      unbound = encodePageCursor(position);
    expect(() => decodePageCursor(bound, ["createdAt", "id"])).toThrow(
      expect.objectContaining({ code: "INVALID_CURSOR" }),
    );
    expect(() =>
      decodePageCursor(unbound, ["createdAt", "id"], "admin-api-keys"),
    ).toThrow(expect.objectContaining({ code: "INVALID_CURSOR" }));
    expect(decodePageCursor(unbound, ["createdAt", "id"])).toEqual(position);
  });

  it("keeps the list name out of the position keys", () => {
    expect(() =>
      encodePageCursor({ list: "admin-users", id: "row_1" }, "admin-jobs"),
    ).toThrow(expect.objectContaining({ code: "INVALID_CURSOR" }));
  });
});
