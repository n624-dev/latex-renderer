import { record, isString, nullable } from "./response-fields.js";
import type { AccountStatus, Role } from "@latex-renderer/contracts";

export interface Page<Item> {
  items: Item[];
  nextCursor?: string | null;
}

export interface LinkedIdentity {
  id: string;
  provider: string;
  issuer: string;
  subject: string;
}

export interface UserRow {
  id: string;
  email: string | null;
  display_name: string;
  role: Role;
  status: AccountStatus;
  last_login_at: string | null;
  identities?: LinkedIdentity[] | null;
  credential: { login_name: string } | null;
}

export interface ServiceAccountRow {
  id: string;
  name: string;
  status: AccountStatus;
  client_type: string;
  owner_user_id: string;
}

export interface ApiKeyRow {
  canReviewContentAccess?: boolean;
  kind?: "admin" | "render";
  id: string;
  name: string;
  prefix: string;
  service_account_id: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

/** Checks the text every row of a list must have before it is shown. */
export function hasText<Key extends string>(
  value: unknown,
  ...keys: Key[]
): value is Record<string, unknown> & Record<Key, string> {
  return record(value) && keys.every((key) => isString(value[key]));
}

interface PendingRequest {
  id: string;
  provider: string;
  displayName: string;
  email: string | null;
  requestedAt: string;
  emailConflict: boolean;
}
export const isPendingRequest = (v: unknown): v is PendingRequest =>
  record(v) &&
  hasText(v, "id", "provider", "displayName", "requestedAt") &&
  (v.email === null || isString(v.email)) &&
  typeof v.emailConflict === "boolean";

export const isUserRow = (value: unknown): value is UserRow => {
  if (
    !record(value) ||
    !hasText(value, "id", "display_name", "role", "status") ||
    !["user", "owner", "admin"].includes(value.role) ||
    !["active", "disabled"].includes(value.status) ||
    !nullable(value.email, isString) ||
    !nullable(value.last_login_at, isString) ||
    !nullable(value.credential, (c) => hasText(c, "login_name"))
  )
    return false;
  const { identities } = value;
  return (
    identities == null ||
    (Array.isArray(identities) &&
      identities.every((identity) =>
        hasText(identity, "id", "provider", "issuer", "subject"),
      ))
  );
};
export const isServiceAccountRow = (
  value: unknown,
): value is ServiceAccountRow =>
  hasText(value, "id", "name", "status", "client_type", "owner_user_id") &&
  ["active", "disabled"].includes(value.status);
export const isApiKeyRow = (value: unknown): value is ApiKeyRow =>
  hasText(value, "id", "name", "prefix", "service_account_id") &&
  (!("canReviewContentAccess" in value) ||
    typeof value.canReviewContentAccess === "boolean") &&
  (!("kind" in value) || value.kind === "admin" || value.kind === "render") &&
  // A missing value must not be shown as a key that is still active.
  ["last_used_at", "revoked_at"].every((key) => {
    const time = value[key];
    return time === null || typeof time === "string";
  });

export function readPage<Item>(
  value: unknown,
  isItem: (item: unknown) => item is Item,
  invalidMessage: string,
): Page<Item> {
  const { items, nextCursor } = (value ?? {}) as Record<string, unknown>;
  if (
    !Array.isArray(items) ||
    !items.every(isItem) ||
    !(nextCursor == null || typeof nextCursor === "string")
  )
    throw new Error(invalidMessage);
  return { items, nextCursor: nextCursor ?? null };
}
