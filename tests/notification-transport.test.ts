import { createHmac, randomUUID } from "node:crypto";
import type { LookupAddress } from "node:dns";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:net";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  deliveryMessage,
  postWebhook,
  sendMail,
  signedHeaders,
} from "../apps/admin-api/src/services/notification-transport.js";
import {
  validateDestination,
  validateKinds,
} from "../deploy/scripts/notification-settings.mjs";

const { lookup, request, tls } = vi.hoisted(() => ({
  lookup: vi.fn(),
  request: vi.fn(),
  tls: vi.fn(),
}));
vi.mock("node:dns/promises", () => ({ lookup }));
vi.mock("node:https", () => ({ request }));
vi.mock("node:tls", () => ({ connect: tls, checkServerIdentity: vi.fn() }));

const message = deliveryMessage(
  {
    kind: "test",
    severity: "info",
    id: randomUUID(),
    time: new Date().toISOString(),
    state: "test",
  },
  "https://renderer.example.test",
);
const hook = {
  url: "https://events.example.test/secret?target=hidden",
  key: "k".repeat(32),
  privateHost: "",
};
const mail = {
  host: "mail.example.test",
  port: 465,
  from: "alerts@example.test",
  to: "owner@example.test",
};

it("rejects header injection, multiple recipients, unsafe URLs and implicit private routing", () => {
  for (const to of [
    "a@test,b@test",
    "name@example.test\r\nBCC: another@example.test",
    "<a@test>",
  ])
    expect(() => validateDestination("smtp", { ...mail, to })).toThrow();
  expect(() =>
    validateDestination("smtp", { ...mail, plainLoopback: true }),
  ).toThrow();
  expect(() =>
    validateDestination("smtp", {
      ...mail,
      host: "127.0.0.1",
      plainLoopback: true,
      login: "a",
      password: "b",
    }),
  ).toThrow();
  expect(validateDestination("smtp", mail).connection).toBe("tls");
  expect(
    validateDestination("smtp", { ...mail, host: "::1", plainLoopback: true })
      .connection,
  ).toBe("plainLoopback");
  for (const connection of ["automatic", "starttls", "tls"]) {
    expect(() =>
      validateDestination("smtp", {
        ...mail,
        host: "::1",
        plainLoopback: true,
        connection,
      }),
    ).toThrow();
  }
  expect(() =>
    validateDestination("smtp", { ...mail, connection: "automatic" }),
  ).toThrow();
  for (const url of [
    "http://events.example.test",
    "https://user:pass@example.test/",
    "https://[::1]/",
    "https://127.1",
  ])
    expect(() => validateDestination("webhook", { ...hook, url })).toThrow();
  expect(() =>
    validateDestination("webhook", { ...hook, privateHost: "*.example.test" }),
  ).toThrow();
  expect(() => validateKinds(["delivery_failed"])).toThrow();
  expect(() => validateKinds(["sign_in_pending"])).toThrow();
});

it("signs the exact UTF-8 payload and seconds, without leaking key material", () => {
  const body = JSON.stringify(message);
  const headers = signedHeaders(body, hook.key, 12345);
  expect(headers).toEqual({
    "X-Notification-Timestamp": "12345",
    "X-Notification-Signature":
      "sha256=" +
      createHmac("sha256", hook.key)
        .update("12345.")
        .update(body)
        .digest("hex"),
  });
  expect(JSON.stringify(headers)).not.toContain(hook.key);
});

it.each([
  "10.0.0.7",
  "127.0.0.1",
  "169.254.169.254",
  "::1",
  "::ffff:192.168.1.1",
  "fe80::42",
  "fd00::1",
])(
  "refuses a private DNS answer %s without an exact exception",
  async (address) => {
    request.mockClear();
    lookup.mockResolvedValue([
      { address, family: address.includes(":") ? 6 : 4 },
    ]);
    await expect(postWebhook(hook, message)).rejects.toThrow();
    await expect(
      postWebhook({ ...hook, privateHost: "other.example.test" }, message),
    ).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  },
);

it.each([
  ["1.1.1.1", "127.0.0.1", 200, true, false],
  ["1.1.1.1", "1.1.1.1", 200, false, false],
  ["1.1.1.1", "1.1.1.1", 302, true, true],
  ["127.0.0.1", "127.0.0.1", 204, true, true],
] as const)(
  "pins %s and verifies peer %s before writing a POST (%i, authorized %s)",
  async (address, remoteAddress, statusCode, authorized, wrote) => {
    const privateHost = address === "127.0.0.1" ? "events.example.test" : "";
    const answers: LookupAddress[] = [{ address, family: 4 }];
    if (privateHost) answers.push({ address: "2606:4700::1", family: 6 });
    lookup.mockReset().mockResolvedValueOnce(answers);
    const end = vi.fn();
    let writesBeforeTls = 0;
    request
      .mockReset()
      .mockImplementation(
        (_options: unknown, respond: (response: unknown) => void) => {
          const req = Object.assign(new EventEmitter(), {
            end,
            destroy: (error: Error): boolean => req.emit("error", error),
          });
          const socket = Object.assign(new EventEmitter(), {
            remoteAddress,
            authorized: false,
          });
          queueMicrotask(() => {
            req.emit("socket", socket);
            writesBeforeTls = end.mock.calls.length;
            socket.authorized = authorized;
            socket.emit("secureConnect");
            if (end.mock.calls.length)
              respond({
                statusCode,
                destroy: vi.fn(),
                headers: { location: "https://elsewhere.example.test/" },
              });
          });
          return req;
        },
      );
    const result = postWebhook({ ...hook, privateHost }, message);
    if (statusCode === 204) await result;
    else await expect(result).rejects.toThrow();
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[0]).toMatchObject({
      method: "POST",
      hostname: address,
      servername: "events.example.test",
      rejectUnauthorized: true,
      agent: false,
    });
    expect(writesBeforeTls).toBe(0);
    expect(end).toHaveBeenCalledTimes(wrote ? 1 : 0);
  },
);

it("requires verified TLS and never falls back to plaintext after a TLS error", async () => {
  const socket = Object.assign(new EventEmitter(), { destroy: vi.fn() });
  tls.mockReturnValueOnce(socket);
  const result = sendMail(validateDestination("smtp", mail), message);
  socket.emit("error", new Error("private"));
  socket.emit("close");
  await expect(result).rejects.toThrow("Notification delivery failed");
  expect(tls).toHaveBeenCalledWith(
    expect.objectContaining({
      servername: mail.host,
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
    }),
  );
});

it("sends a single fixed message to an explicit loopback SMTP relay", async () => {
  const commands: string[] = [];
  const server = createServer((socket) => {
    socket.write("220 ready\r\n");
    let buffer = "";
    let data = false;
    socket.on("data", (bytes: Buffer) => {
      buffer += bytes.toString();
      while (buffer.includes("\r\n")) {
        const index = buffer.indexOf("\r\n");
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        commands.push(line);
        if (line === ".") data = false;
        if (data) continue;
        if (line === "QUIT") {
          socket.end("221 bye\r\n");
          return;
        }
        if (line === "DATA") data = true;
        socket.write(
          data
            ? "354 input\r\n"
            : line.startsWith("EHLO")
              ? "250-test\r\n250 OK\r\n"
              : "250 OK\r\n",
        );
      }
    });
  });
  onTestFinished(() => {
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No listener");
  await sendMail(
    validateDestination("smtp", {
      ...mail,
      host: "127.0.0.1",
      port: address.port,
      plainLoopback: true,
    }),
    message,
  );
  expect(commands.slice(1, 4)).toEqual([
    "MAIL FROM:<alerts@example.test>",
    "RCPT TO:<owner@example.test>",
    "DATA",
  ]);
  const body = Buffer.from(
    commands.slice(commands.indexOf("") + 1, commands.indexOf(".")).join(""),
    "base64",
  ).toString();
  expect(body).toContain(message.link);
  expect(body).toContain(message.text);
});
