import {
  terminalDisplayLocale,
  resolveDisplayLocale,
} from "../../packages/shared/src/locale.ts";
import { ServerSetupSessionError } from "../../packages/server-setup-core/src/index.mjs";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { realpath } from "node:fs/promises";
import { controlledServerSetupRelease } from "./server-setup-initial-host.mjs";
import { requireUpdateIdle, restorePending } from "./restore-host.mjs";
import { writeAtomic } from "./durable-storage.mjs";
import { withHostMutationLock } from "./mutation-lock.mjs";
import { ServerSetupSecrets } from "./server-setup-secrets.mjs";
import { requireSetupIdle } from "./server-setup-operations.mjs";
import { createAuthenticationChangeHost } from "./configure-authentication.mjs";
import { terminalSetupText as t } from "./setup-messages.mjs";
import {
  channels,
  deliveryFile,
  deliveryFields,
  kinds,
  readDeliverySettings,
  validateDestination,
  validateKinds,
} from "./notification-settings.mjs";

// A random settings ID changes on replacement, even if the address is reused.
function savedId(target) {
  return target ? target.id.slice(0, 13) : null;
}

// A replacement gets a fresh UUID. Event edits keep it for queued messages.
// The test marker is transient and event order has no effect on delivery.
function channelVersion(channel, target) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        channel,
        target?.id,
        target?.locale,
        target?.kinds.toSorted(),
      ]),
    )
    .digest("hex");
}

export function deliveryReview(settings) {
  return {
    kinds,
    fields: deliveryFields,
    versions: {
      webhook: channelVersion("webhook", settings.webhook),
      smtp: channelVersion("smtp", settings.smtp),
    },
    saved: { webhook: savedId(settings.webhook), smtp: savedId(settings.smtp) },
    webhook: settings.webhook?.kinds ?? [],
    smtp: settings.smtp?.kinds ?? [],
  };
}

export function changeDelivery(settings, input) {
  const { action, channel } = input;
  if (!channels.includes(channel)) throw new Error("Invalid destination");
  const next = { ...settings };
  const previous = settings[channel];
  // Interactive setup supplies both fields. Keep the original ID-only guard
  // for older callers and allow unattended commands without a review.
  if (input.expectedVersion !== undefined) {
    if (
      input.expectedVersion !== channelVersion(channel, previous) ||
      input.expectedId !== savedId(previous)
    )
      throw new ServerSetupSessionError("SETTINGS_CHANGED");
  } else if (
    input.expectedId !== undefined &&
    input.expectedId !== savedId(previous)
  )
    throw new Error("Notification settings changed");
  if (action === "set") {
    const selected = validateKinds(input.kinds);
    if (input.destination === undefined && previous) {
      next[channel] = { ...previous, kinds: selected };
    } else {
      const locale = resolveDisplayLocale({
        selected:
          typeof input.locale === "string"
            ? input.locale
            : terminalDisplayLocale({ LANG: process.env.N624_SETUP_LOCALE }),
      });
      next[channel] = {
        id: randomUUID(),
        kinds: selected,
        locale,
        destination: validateDestination(channel, input.destination),
      };
    }
  } else if (action === "disable") delete next[channel];
  else if (action === "test" && previous)
    next[channel] = { ...previous, test: randomUUID() };
  else throw new Error("Invalid notification request");
  return next;
}

export async function setupNotifications(input) {
  if (process.geteuid?.() !== 0) throw new Error("Host owner required");
  const { gid } = createAuthenticationChangeHost();
  const directory = new ServerSetupSecrets(
    dirname(deliveryFile),
    gid,
    0,
    0,
    true,
  );
  await directory.directory();
  if (input.action === "status")
    return deliveryReview(readDeliverySettings(gid));
  const result = await withHostMutationLock(async () => {
    const release = await controlledServerSetupRelease();
    if (
      (await realpath("/opt/latex-renderer/current")) !== release ||
      import.meta.filename !==
        join(release, "deploy/scripts/setup-notifications.mjs") ||
      (await restorePending())
    )
      throw new Error("Host unavailable");
    await requireSetupIdle();
    await requireUpdateIdle();
    const next = changeDelivery(readDeliverySettings(gid), input);
    const data = JSON.stringify(next);
    if (Buffer.byteLength(data) > 65536)
      throw new Error("Notification settings too large");
    await writeAtomic(deliveryFile, data, 0o440, undefined, { uid: 0, gid });
    return deliveryReview(next);
  });
  // Wake the socket-activated administrator service. Only that service
  // connects to destinations. A sleeping service picks up the file on start.
  await globalThis
    .fetch("http://127.0.0.1:3102/health", {
      redirect: "error",
      signal: globalThis.AbortSignal.timeout(2000),
    })
    .then((response) => response.body?.cancel())
    .catch(() => {});
  return result;
}

export async function notificationCommand(
  args,
  input = process.stdin,
  run = setupNotifications,
) {
  const [action, channel, flag] = args;
  try {
    let request;
    if (action === "status" && args.length === 1) request = { action };
    else if (channels.includes(channel)) {
      if (
        (action === "test" && args.length === 2) ||
        (action === "disable" && flag === "--yes" && args.length === 3)
      )
        request = { action, channel };
      else if (
        action === "set" &&
        flag === "--stdin" &&
        args.length === 3 &&
        !input.isTTY
      ) {
        const chunks = [];
        let size = 0;
        for await (const bytes of input) {
          size += bytes.length;
          if (size > 65536) throw new Error();
          chunks.push(bytes);
        }
        const { kinds, destination, locale } = JSON.parse(
          Buffer.concat(chunks).toString("utf8"),
        );
        request = { action, channel, kinds, destination, locale };
      }
    }
    if (!request) throw new Error();
    const review = await run(request);
    console.log(
      JSON.stringify({
        webhook: review.webhook,
        smtp: review.smtp,
        ...(action === "test" ? { queued: true } : {}),
      }),
    );
    return 0;
  } catch {
    console.error(t("operationFailed"));
    return 1;
  }
}
