import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import {
  createSecureContext,
  getCACertificates,
  setDefaultCACertificates,
  TLSSocket,
} from "node:tls";
import { expect, it, onTestFinished } from "vitest";
import {
  deliveryMessage,
  sendMail,
} from "../apps/admin-api/src/services/notification-transport.js";
import { validateDestination } from "../deploy/scripts/notification-settings.mjs";
import { ingressTlsFixture } from "./fixtures/server-ingress.js";

const message = deliveryMessage(
  {
    kind: "test",
    state: "test",
    severity: "info",
    id: randomUUID(),
    time: new Date().toISOString(),
  },
  "https://renderer.example.test",
);

async function submission(
  mode:
    | "tls"
    | "starttls"
    | "login"
    | "missing"
    | "inject"
    | "wrong certificate"
    | "no auth",
) {
  const fixture = ingressTlsFixture(
    mode === "wrong certificate"
      ? { subjectAltName: "DNS:wrong.example.test" }
      : {},
  );
  onTestFinished(fixture.cleanup);
  const trust = getCACertificates("default");
  setDefaultCACertificates([...trust, fixture.certificate.toString()]);
  onTestFinished(() => setDefaultCACertificates(trust));
  const secureContext = createSecureContext({
    key: fixture.key,
    cert: fixture.certificate,
  });
  const clear: string[] = [],
    secure: string[] = [];
  const greeting = "220 mail.example.test\r\n";
  function listen(socket: Socket, encrypted: boolean) {
    let buffer = "";
    let data = false;
    function receive(chunk: Buffer) {
      buffer += chunk.toString("ascii");
      for (;;) {
        const end = buffer.indexOf("\r\n");
        if (end < 0) return;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data && line !== ".") continue;
        if (line === "QUIT") {
          socket.end("221 bye\r\n");
          return;
        }
        (encrypted ? secure : clear).push(line);
        if (line.startsWith("EHLO ")) {
          const auth =
            mode === "login"
              ? "AUTH LOGIN"
              : mode === "no auth"
                ? "SIZE 100000"
                : "AUTH LOGIN PLAIN";
          socket.write(
            "250-mail.example.test\r\n" +
              (encrypted
                ? "250 " + auth + "\r\n"
                : "250-AUTH PLAIN\r\n250 " +
                  (mode === "missing" ? "XSTARTTLS" : "STARTTLS") +
                  "\r\n"),
          );
        } else if (line === "STARTTLS" && !encrypted) {
          socket.off("data", receive);
          socket.write(
            "220 Ready\r\n" + (mode === "inject" ? "250 injected\r\n" : ""),
          );
          upgrade(socket);
          return;
        } else if (line === "AUTH LOGIN" || line === "dXNlcg==")
          socket.write("334 challenge\r\n");
        else if (line.startsWith("AUTH PLAIN ") || line === "cGFzcw==")
          socket.write("235 ok\r\n");
        else if (line === "DATA") {
          data = true;
          socket.write("354 input\r\n");
        } else if (
          line === "." ||
          line.startsWith("MAIL ") ||
          line.startsWith("RCPT ")
        )
          socket.write("250 ok\r\n");
        else socket.end("500 unexpected\r\n");
      }
    }
    socket.on("data", receive);
  }
  function upgrade(socket: Socket) {
    const tls = new TLSSocket(socket, { isServer: true, secureContext });
    tls.on("error", () => tls.destroy());
    tls.once("secure", () => {
      listen(tls, true);
      if (mode === "tls") tls.write(greeting);
    });
  }
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    if (mode === "tls") return upgrade(socket);
    listen(socket, false);
    socket.write(greeting);
  });
  onTestFinished(() => {
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No listener");
  const target = validateDestination("smtp", {
    host: "127.0.0.1",
    port: address.port,
    from: "alerts@example.test",
    to: "owner@example.test",
    login: "user",
    password: "pass",
    connection: mode === "tls" ? "tls" : "starttls",
  });
  return { send: () => sendMail(target, message), clear, secure };
}

const ehlo = "EHLO [127.0.0.1]";
it.each(["tls", "starttls", "login"] as const)(
  "submits over %s using only the encrypted EHLO capabilities",
  async (mode) => {
    const { send, clear, secure } = await submission(mode);
    await send();
    expect(clear).toEqual(mode === "tls" ? [] : [ehlo, "STARTTLS"]);
    expect(secure).toEqual([
      ehlo,
      ...(mode === "login"
        ? ["AUTH LOGIN", "dXNlcg==", "cGFzcw=="]
        : ["AUTH PLAIN AHVzZXIAcGFzcw=="]),
      "MAIL FROM:<alerts@example.test>",
      "RCPT TO:<owner@example.test>",
      "DATA",
      ".",
    ]);
  },
);

it.each(["missing", "inject", "wrong certificate", "no auth"] as const)(
  "fails closed on %s without exposing credentials or the envelope",
  async (mode) => {
    const { send, clear, secure } = await submission(mode);
    await expect(send()).rejects.toThrow("Notification delivery failed");
    expect(clear).toEqual(mode === "missing" ? [ehlo] : [ehlo, "STARTTLS"]);
    expect(secure).toEqual(mode === "no auth" ? [ehlo] : []);
  },
);
