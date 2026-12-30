import {
  constants,
  openSync,
  fstatSync,
  readFileSync,
  closeSync,
} from "node:fs";
import { isIP } from "node:net";
import { URL } from "node:url";

export const deliveryFile = "/etc/latex-renderer/secrets/notifications.json";
export const channels = ["webhook", "smtp"];
export const kinds = [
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
export const deliveryFields = {
  webhook: ["url", "key", "privateHost"],
  smtp: ["host", "connection", "port", "from", "to", "login", "password"],
};

function requireValid(ok) {
  if (!ok) throw new Error("Invalid notification settings");
}
function shape(value, keys) {
  requireValid(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).every((k) => keys.includes(k)),
  );
}
function hostname(name) {
  return (
    name.length <= 253 &&
    !isIP(name) &&
    !/^[\d.]+$/.test(name) &&
    name
      .split(".")
      .every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))
  );
}
function mailbox(address) {
  const [local, domain, ...extra] = address.split("@");
  return (
    !extra.length &&
    local.length <= 64 &&
    /^[a-z0-9_+%-]+(?:\.[a-z0-9_+%-]+)*$/i.test(local) &&
    domain &&
    hostname(domain) &&
    address.length <= 254
  );
}

export function validateDestination(channel, value) {
  requireValid(channels.includes(channel));
  shape(
    value,
    channel === "smtp"
      ? [...deliveryFields.smtp, "plainLoopback"]
      : deliveryFields.webhook,
  );
  const {
    url,
    key,
    privateHost = "",
    host,
    port,
    from,
    to,
    login = "",
    password = "",
    // Existing destinations predate the connection selector.
    connection = value.plainLoopback ? "plainLoopback" : "tls",
    plainLoopback = connection === "plainLoopback",
  } = value;
  for (const [name, field] of Object.entries(value)) {
    if (name !== "plainLoopback" && name !== "port")
      requireValid(
        typeof field === "string" &&
          field.length <= 2048 &&
          !/[\p{Cc}]/u.test(field),
      );
  }
  if (channel === "webhook") {
    requireValid(
      typeof url === "string" &&
        /^https:\/\/[^\s\\#]+$/i.test(url) &&
        typeof key === "string" &&
        key.length >= 32 &&
        key.trim() === key,
    );
    const endpoint = URL.parse(url);
    requireValid(
      endpoint &&
        hostname(endpoint.hostname) &&
        !endpoint.username &&
        !endpoint.password &&
        (!privateHost ||
          (hostname(privateHost) &&
            privateHost.toLowerCase() === endpoint.hostname)),
    );
    return { url, key, privateHost: privateHost.toLowerCase() };
  }
  requireValid(
    typeof host === "string" &&
      !host.includes("%") &&
      (isIP(host) || hostname(host)) &&
      Number.isInteger(port) &&
      port > 0 &&
      port <= 65535 &&
      typeof from === "string" &&
      mailbox(from) &&
      typeof to === "string" &&
      mailbox(to) &&
      Boolean(login) === Boolean(password) &&
      ["tls", "starttls", "plainLoopback"].includes(connection) &&
      plainLoopback === (connection === "plainLoopback") &&
      (!plainLoopback || (!login && ["127.0.0.1", "::1"].includes(host))),
  );
  return { host, port, from, to, login, password, connection, plainLoopback };
}
export function validateKinds(selected) {
  requireValid(
    Array.isArray(selected) &&
      selected.length &&
      selected.length <= kinds.length &&
      selected.every((k) => kinds.includes(k)) &&
      new Set(selected).size === selected.length,
  );
  return selected;
}
export function readDeliverySettings(gid = process.getgid?.()) {
  let fd;
  try {
    fd = openSync(
      deliveryFile,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw new Error("Cannot read notification settings", { cause: error });
  }
  try {
    const stat = fstatSync(fd);
    requireValid(
      stat.isFile() &&
        stat.uid === 0 &&
        stat.gid === gid &&
        stat.nlink === 1 &&
        (stat.mode & 0o7777) === 0o440 &&
        stat.size <= 65536,
    );
    const settings = JSON.parse(readFileSync(fd, "utf8"));
    shape(settings, channels);
    for (const channel of Object.keys(settings)) {
      const item = settings[channel];
      shape(item, ["id", "kinds", "destination", "test", "locale"]);
      requireValid(
        item.locale === undefined || typeof item.locale === "string",
      );
      for (const id of [item.id, item.test ?? item.id])
        requireValid(
          typeof id === "string" &&
            /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
              id,
            ),
        );
      validateKinds(item.kinds);
      item.destination = validateDestination(channel, item.destination);
    }
    return settings;
  } catch {
    throw new Error("Cannot read notification settings");
  } finally {
    closeSync(fd);
  }
}
