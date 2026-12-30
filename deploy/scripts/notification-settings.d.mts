export const channels: readonly ["webhook", "smtp"];
export type Channel = (typeof channels)[number];
export const kinds: readonly [
  "update_failed",
  "update_withheld",
  "image_failed",
  "image_withheld",
  "security_fix_missing",
  "security_check_failed",
  "backup_failed",
  "backup_stale",
  "storage_low",
  "worker_unavailable",
  "updater_unavailable",
  "font_unavailable",
  "font_update_available",
  "font_pack_update_available",
  "font_license_changed",
  "font_security_issue",
  "font_original_damaged",
  "font_compatibility_changed",
  "font_auto_update_failed",
  "font_auto_repair_failed",
];
export type Kind = (typeof kinds)[number];
export type Webhook = { url: string; key: string; privateHost: string };
export type Smtp = {
  host: string;
  port: number;
  from: string;
  to: string;
  login: string;
  password: string;
  connection?: "tls" | "starttls" | "plainLoopback";
  plainLoopback: boolean;
};
type Target<T> = {
  id: string;
  kinds: Kind[];
  destination: T;
  locale?: string;
  test?: string;
};
export type DeliverySettings = {
  webhook?: Target<Webhook>;
  smtp?: Target<Smtp>;
};
export function readDeliverySettings(gid?: number): DeliverySettings;
export function validateDestination(
  channel: "webhook",
  value: unknown,
): Webhook;
export function validateDestination(channel: "smtp", value: unknown): Smtp;
export function validateKinds(selected: unknown): Kind[];
export const deliveryFields: Record<Channel, string[]>;
export const deliveryFile: string;
