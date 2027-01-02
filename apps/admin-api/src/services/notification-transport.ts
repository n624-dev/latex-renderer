import {
  isolatedName,
  standardName,
  validServerName,
} from "@latex-renderer/shared";
import { createHmac } from "node:crypto";
import { z } from "zod";
import {
  matchesPinnedHttpsPeer,
  pinConfiguredHttps,
} from "@latex-renderer/shared/public-https";
import { resolveDisplayLocale } from "@latex-renderer/shared/locale";
import { setupTexts } from "../../../../deploy/scripts/setup-messages.mjs";
import { request } from "node:https";
import { connect, isIP, type Socket } from "node:net";
import { connect as secureConnect } from "node:tls";
import type {
  Webhook,
  Smtp,
  Kind,
} from "../../../../deploy/scripts/notification-settings.mjs";

// A bad optional field must not discard the incident or its queue.
const detailSchema = z.object({
  backupFailure: z
    .enum([
      "insufficient_space",
      "data_growth",
      "timeout",
      "mismatch",
      "key",
      "conflict",
      "other",
    ])
    .optional()
    .catch(undefined),
  nextBackupAt: z.iso.datetime({ precision: 3 }).optional().catch(undefined),
});
export type BackupDetails = z.infer<typeof detailSchema>;

// Omit rejected fields even on the in-memory object, before serialization.
export function backupDetails(value: unknown): BackupDetails {
  const { backupFailure, nextBackupAt } = detailSchema.parse(value);
  return {
    ...(backupFailure && { backupFailure }),
    ...(nextBackupAt && { nextBackupAt }),
  };
}

export const backupFields = detailSchema.shape;

export interface DeliveryEvent extends BackupDetails {
  id: string;
  kind: Kind | "test";
  verification?: true | undefined;
  state: "opened" | "resolved" | "test";
  severity: "critical" | "warning" | "info";
  time: string;
}

export function isBackupOpening(event: DeliveryEvent) {
  return (
    event.kind === "backup_failed" &&
    !event.verification &&
    event.state === "opened"
  );
}

type Message = DeliveryEvent & { text: string; link: string };

function messageFields(
  event: DeliveryEvent,
  text: string,
  link: string,
): Message {
  const { id, kind, state, severity, time } = event;
  return {
    id,
    kind,
    state,
    severity,
    time,
    text,
    link,
    ...(kind === "backup_failed" &&
      event.verification && { verification: true as const }),
    ...(isBackupOpening(event) && backupDetails(event)),
  };
}

export function deliveryMessage(
  event: DeliveryEvent,
  origin: string,
  locale = "en",
  name = standardName,
) {
  const { kind, state } = event;
  const labels = setupTexts(resolveDisplayLocale({ selected: locale }));
  const text =
    kind === "test"
      ? (labels.deliverySample ?? "Test")
      : [
          labels[state === "opened" ? "deliveryOpen" : "deliveryResolved"],
          labels[
            kind === "backup_failed" && event.verification
              ? "backup_verification_failed"
              : kind
          ],
        ].join(": ");
  return messageFields(
    event,
    validServerName(name) && name !== standardName
      ? isolatedName(name) + " — " + text
      : text,
    new URL("/admin/notifications/", origin).href,
  );
}

function failed() {
  return new Error("Notification delivery failed");
}

export function signedHeaders(
  body: string,
  key: string,
  timestamp = Math.floor(Date.now() / 1000),
) {
  const mac = createHmac("sha256", key)
    .update(String(timestamp) + "." + body)
    .digest("hex");
  return {
    "X-Notification-Timestamp": String(timestamp),
    "X-Notification-Signature": "sha256=" + mac,
  };
}

export async function postWebhook(target: Webhook, message: Message) {
  const url = new URL(target.url);
  const signal = AbortSignal.timeout(15000);
  const endpoint = await pinConfiguredHttps(url, target.privateHost, signal);
  if (!endpoint?.hostname) throw failed();
  const body = JSON.stringify(
    messageFields(message, message.text, message.link),
  );
  await new Promise<void>((resolve, reject) => {
    let submitted = false;
    const req = request(
      {
        ...endpoint,
        method: "POST",
        signal,
        headers: {
          Host: url.host,
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          ...signedHeaders(body, target.key),
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        res.destroy();
        if (submitted && status >= 200 && status < 300) resolve();
        else reject(failed());
      },
    );
    req.on("error", () => reject(failed()));
    req.once("upgrade", (_, socket) => {
      socket.destroy();
      reject(failed());
    });
    req.once("socket", (socket) => {
      const authorized = () =>
        "authorized" in socket && socket.authorized === true;
      const submit = () => {
        if (
          signal.aborted ||
          req.destroyed ||
          socket.destroyed ||
          !authorized() ||
          !matchesPinnedHttpsPeer(endpoint, socket)
        ) {
          req.destroy(failed());
          return;
        }
        submitted = true;
        req.end(body);
      };
      // The first dual-stack socket has already emitted secureConnect.
      if (authorized()) submit();
      else socket.once("secureConnect", submit);
    });
  });
}

export function mailBody(message: Message, locale = "en") {
  const lines = [message.text];
  if (isBackupOpening(message)) {
    const { backupFailure, nextBackupAt } = backupDetails(message);
    const labels = setupTexts(resolveDisplayLocale({ selected: locale }));
    if (backupFailure) {
      const reason = labels[`deliveryBackup_${backupFailure}`];
      if (reason) lines.push(reason);
    }
    if (nextBackupAt && labels.deliveryNextBackup)
      lines.push(labels.deliveryNextBackup.replace("{time}", nextBackupAt));
  }
  lines.push(
    message.kind + " / " + message.severity + " / " + message.time,
    message.link,
  );
  return lines.join("\r\n");
}

// Keep every encoded word under RFC 2047's 75-character limit and never split a code point.
export function mailPrefix(name: string) {
  if (!validServerName(name) || name === standardName) return "[Renderer]";
  const words: string[] = [];
  let part = "";
  for (const char of "[" + isolatedName(name) + "]") {
    if (Buffer.byteLength(part + char) > 39) {
      words.push(part);
      part = "";
    }
    part += char;
  }
  words.push(part);
  return words
    .map((word) => "=?UTF-8?B?" + Buffer.from(word).toString("base64") + "?=")
    .join("\r\n ");
}
export function sendMail(
  target: Smtp,
  message: Message,
  locale = "en",
  name = standardName,
) {
  const { host, port, from, to, login, password, plainLoopback } = target;
  if (
    plainLoopback &&
    ((target.connection && target.connection !== "plainLoopback") ||
      login ||
      !["127.0.0.1", "::1"].includes(host))
  )
    throw failed();
  const content = Buffer.from(mailBody(message, locale)).toString("base64");
  const mail = [
    "From: <" + from + ">",
    "To: <" + to + ">",
    "Date: " + new Date(message.time).toUTCString(),
    "Message-ID: <" +
      message.id +
      "." +
      message.state +
      "@" +
      from.slice(from.indexOf("@") + 1) +
      ">",
    "Subject: " + mailPrefix(name) + " " + message.state + " " + message.kind,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    content.match(/.{1,76}/g)?.join("\r\n"),
    ".",
  ].join("\r\n");
  const ehlo = "EHLO [127.0.0.1]";
  return new Promise<void>((resolve, reject) => {
    let socket: Socket;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    function fail() {
      clearTimeout(deadline);
      reject(failed());
      socket.destroy();
    }
    function watch(stream: Socket) {
      deadline ??= setTimeout(fail, 15000);
      stream.on("error", fail);
      stream.once("close", () => {
        clearTimeout(deadline);
        reject(failed());
      });
      socket = stream;
    }

    // Only one command may be outstanding. Never carry extra reply bytes
    // across a command boundary, particularly the switch to TLS.
    let size = 0;
    function expectReply(code: number, next: (lines: string[]) => void) {
      const lines: string[] = [];
      let buffer = "";
      function receive(chunk: Buffer) {
        size += chunk.length;
        if (size > 65536) return fail();
        buffer += chunk.toString("latin1");
        for (;;) {
          const end = buffer.indexOf("\r\n");
          if (end < 0) return;
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (
            !/^\d{3}(?:[ -].*)?$/.test(line) ||
            Number(line.slice(0, 3)) !== code
          )
            return fail();
          lines.push(line.slice(4));
          if (line[3] === "-") continue;
          socket.off("data", receive);
          if (buffer || socket.readableLength) return fail();
          next(lines);
          return;
        }
      }
      socket.on("data", receive);
    }
    function command(
      text: string,
      code: number,
      next: (lines: string[]) => void,
    ) {
      expectReply(code, next);
      socket.write(text + "\r\n");
    }

    function submit(capabilities: string[]) {
      const steps: [string, number][] = [];
      if (login) {
        const mechanisms = capabilities.flatMap((line) =>
          /^AUTH[ =]/i.test(line)
            ? line.toUpperCase().slice(5).split(/\s+/)
            : [],
        );
        if (mechanisms.includes("PLAIN"))
          steps.push([
            "AUTH PLAIN " +
              Buffer.from("\0" + login + "\0" + password).toString("base64"),
            235,
          ]);
        else if (mechanisms.includes("LOGIN"))
          steps.push(
            ["AUTH LOGIN", 334],
            [Buffer.from(login).toString("base64"), 334],
            [Buffer.from(password).toString("base64"), 235],
          );
        else return fail();
      }
      steps.push(
        ["MAIL FROM:<" + from + ">", 250],
        ["RCPT TO:<" + to + ">", 250],
        ["DATA", 354],
        [mail, 250],
      );
      function advance() {
        const step = steps.shift();
        if (step) return command(step[0], step[1], advance);
        // DATA acceptance is final even if the peer drops the QUIT reply.
        resolve();
        socket.end("QUIT\r\n");
      }
      advance();
    }

    function encrypt(raw?: Socket) {
      const tls = secureConnect({
        host,
        ...(raw ? { socket: raw } : { port }),
        ...(isIP(host) ? {} : { servername: host }),
        rejectUnauthorized: true,
        minVersion: "TLSv1.2",
      });
      watch(tls);
      tls.once("secureConnect", () => {
        if (!tls.authorized) return fail();
        // All capabilities, including AUTH, must be learned over TLS.
        if (raw) command(ehlo, 250, submit);
        else expectReply(220, () => command(ehlo, 250, submit));
      });
    }
    if (!plainLoopback && target.connection !== "starttls") {
      encrypt();
      return;
    }
    const raw = connect({ host, port });
    watch(raw);
    expectReply(220, () =>
      command(ehlo, 250, (capabilities) => {
        if (plainLoopback) return submit(capabilities);
        if (!capabilities.some((line) => /^STARTTLS$/i.test(line.trim())))
          return fail();
        command("STARTTLS", 220, () => {
          raw.pause();
          if (raw.readableLength) return fail();
          try {
            encrypt(raw);
          } catch {
            fail();
          }
        });
      }),
    );
  });
}
