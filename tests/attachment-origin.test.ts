import { EventEmitter } from "node:events";
import type { RequestOptions } from "node:https";
import { PassThrough } from "node:stream";
import { text } from "node:stream/consumers";
import { openAttachment } from "@latex-renderer/shared/attachment-download";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attachmentOrigins,
  downloadAttachment,
} from "../packages/remote-mcp-core/src/attachment-download.js";

const destination = "unused";
const lookup = vi.hoisted(() => vi.fn());
const get = vi.hoisted(() => vi.fn());
vi.mock("node:dns/promises", () => ({ lookup }));
vi.mock("node:https", () => ({ get }));

afterEach(() => {
  vi.unstubAllEnvs();
  lookup.mockReset();
  get.mockReset();
});

describe("host-provided source attachments", () => {
  const origin = "https://attachments.example.test";
  const origins = attachmentOrigins(origin);

  it("accepts exact HTTPS DNS origins and rejects URL configuration with a path", () => {
    expect(attachmentOrigins(` ${origin}/ , ${origin}`)).toEqual(origins);
    expect(() => attachmentOrigins(`${origin}/download`)).toThrow();
    expect(() => attachmentOrigins("https://127.0.0.1")).toThrow();
  });

  it.each([
    "http://attachments.example.test/document.zip",
    "https://attachments.example.test.invalid/document.zip",
    "https://unrelated.example.test/document.zip",
    "https://user@attachments.example.test/document.zip",
    "https://attachments.example.test/document.zip#fragment",
  ])(
    "rejects a URL outside the authorized origin before resolving it",
    async (url) => {
      await expect(
        downloadAttachment(url, origins, destination, 128),
      ).rejects.toMatchObject({
        code: "ATTACHMENT_ORIGIN_INVALID",
      });
      expect(lookup).not.toHaveBeenCalled();
      expect(get).not.toHaveBeenCalled();
    },
  );

  it("rejects non-public resolved destinations without opening a connection", async () => {
    lookup.mockResolvedValue([
      { address: "127.0.0.1", family: 4 },
      { address: "192.168.20.10", family: 4 },
      { address: "::ffff:169.254.10.12", family: 6 },
      { address: "fc01::1", family: 6 },
      { address: "2001:0:1234::1", family: 6 },
      { address: "3fff::1", family: 6 },
    ]);
    await expect(
      downloadAttachment(`${origin}/document.zip`, origins, destination, 128),
    ).rejects.toMatchObject({ code: "ATTACHMENT_ORIGIN_INVALID" });
    expect(get).not.toHaveBeenCalled();
  });

  it("connects to the checked address and retains the trusted hostname for TLS", async () => {
    lookup.mockResolvedValue([
      { address: "192.168.20.10", family: 4 },
      { address: "93.184.216.34", family: 4 },
    ]);
    const stopped = new Error("fixture: no network request");
    get.mockImplementation(() => {
      throw stopped;
    });

    await expect(
      downloadAttachment(`${origin}/document.zip`, origins, destination, 128),
    ).rejects.toBe(stopped);
    expect(lookup).toHaveBeenCalledExactlyOnceWith("attachments.example.test", {
      all: true,
    });
    expect(get).toHaveBeenCalledWith(
      expect.objectContaining({
        hostname: "93.184.216.34",
        servername: "attachments.example.test",
        rejectUnauthorized: true,
        agent: false,
        path: "/document.zip",
      }),
      expect.any(Function),
    );
  });
});

it("reports a host lookup that outlasts the download", async () => {
  const controller = new AbortController();
  const lookedUp = new Promise<never>(() => undefined);
  lookup.mockReturnValue(lookedUp);
  const onPendingLookup = vi.fn();
  const origin = "https://attachments.example.test";
  const download = downloadAttachment(
    origin,
    new Set([origin]),
    destination,
    128,
    "ZIP",
    controller.signal,
    onPendingLookup,
  );
  controller.abort();
  await expect(download).rejects.toMatchObject({
    code: "ATTACHMENT_UNAVAILABLE",
  });
  expect(onPendingLookup).toHaveBeenCalledExactlyOnceWith(lookedUp);
  expect(get).not.toHaveBeenCalled();
});

it.each(["close", "abort"])(
  "settles a pending HTTPS request on %s without a response",
  async (event) => {
    const controller = new AbortController();
    const request = new EventEmitter();
    lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    get.mockImplementation(() => {
      queueMicrotask(() => {
        if (event === "close") request.emit("close");
        else controller.abort();
      });
      return request;
    });
    const origin = "https://attachments.example.test";
    const pending = downloadAttachment(
      origin,
      new Set([origin]),
      destination,
      128,
      "ZIP",
      controller.signal,
    );
    await expect(
      Promise.race([pending, delay(250, "pending")]),
    ).rejects.toThrow();
  },
);

describe.each(["direct", "relay"] as const)(
  "%s attachment downloads",
  (delivery) => {
    const host = "rotating.example.test";
    const origin = `https://${host}`;
    const source = `${origin}/doc?sig=private`;
    const wildcard = attachmentOrigins(" * ");
    function open(
      url = source,
      origins = wildcard,
      signal = new AbortController().signal,
    ) {
      return openAttachment(url, origins, 8, "PDF", signal, delivery);
    }

    it.each([
      "http://cdn.example.test/doc",
      "https://cdn.example.test:8443/doc",
      "https://a:b@cdn.example.test/doc",
      "https://@cdn.example.test/doc",
      "https://cdn.example.test/doc#part",
      "https://cdn.example.test/doc#",
      "https://127.1/",
      "https://0x08080808/",
      "https://8.8.8.8/",
      "https://[2606:4700::1]/",
      "https://[::ffff:8.8.8.8]/",
      "https://localhost/",
      "https://host.local/",
      "https://foo..example.test/",
      "https://*.example.test/",
      "https://-bad.example.test/",
      "https://bad_name.example.test/",
      "https://cdn.example.test\\\\@other.test/",
      "https:///cdn.example.test/",
    ])("refuses %s before lookup even with *", async (url) => {
      await expect(open(url)).rejects.toMatchObject({
        code: "ATTACHMENT_ORIGIN_INVALID",
      });
      expect(lookup).not.toHaveBeenCalled();
      expect(get).not.toHaveBeenCalled();
    });

    it.each([
      "GATEWAY_PUBLIC_ORIGIN",
      "RENDERER_RELAY_GATEWAY_ORIGIN",
      "PUBLIC_ORIGIN",
      "RENDERER_PUBLIC_URL",
    ])("excludes normalized %s in either mode", async (setting) => {
      vi.stubEnv(setting, "https://BÜCHER.Example.test:8443/");
      const own = "https://xn--bcher-kva.example.test.";
      for (const origins of [wildcard, attachmentOrigins(own)]) {
        await expect(
          open(own + ":443/doc?sig=private", origins),
        ).rejects.toMatchObject({ code: "ATTACHMENT_ORIGIN_INVALID" });
      }
      expect(lookup).not.toHaveBeenCalled();
    });

    it("never dials a non-public address", async () => {
      for (const address of [
        "0.0.0.0",
        "10.1.1.1",
        "100.100.100.200",
        "127.0.0.2",
        "169.254.169.254",
        "168.63.129.16",
        "172.31.255.255",
        "192.168.0.1",
        "192.0.2.1",
        "198.18.0.1",
        "198.51.100.7",
        "203.0.113.7",
        "224.0.0.1",
        "240.0.0.1",
        "::",
        "::1",
        "::ffff:8.8.8.8",
        "64:ff9b::808:808",
        "2001::1",
        "2001:db8::1",
        "2002::1",
        "3fff::1",
        "fd00:ec2::254",
        "fe80::1",
        "ff02::1",
        "2606:4700::1%2",
      ]) {
        lookup.mockResolvedValueOnce([
          { address, family: address.includes(":") ? 6 : 4 },
        ]);
        await expect(open(), address).rejects.toMatchObject({
          code: "ATTACHMENT_ORIGIN_INVALID",
        });
      }
      expect(get).not.toHaveBeenCalled();
    });

    function reply(
      headers: Record<string, string>,
      statusCode = 200,
      body?: string,
    ) {
      const response = Object.assign(new PassThrough(), {
        headers,
        statusCode,
        complete: true,
      });
      lookup.mockResolvedValueOnce([
        { address: "93.184.216.34", family: 4 },
        { address: "fd00::1", family: 6 },
      ]);
      get.mockImplementationOnce(
        (
          _options: RequestOptions,
          receive: (value: typeof response) => void,
        ) => {
          const request = new EventEmitter();
          queueMicrotask(() => {
            receive(response);
            if (body !== undefined) {
              response.end(body);
              request.emit("close");
            }
          });
          return request;
        },
      );
      return response;
    }

    it.each([
      "*",
      "https://other.example.test, HTTPS://ROTATING.example.test:443/",
    ])(
      "pins the GET without credentials or another lookup for %s",
      async (setting) => {
        reply({ "content-length": "5" }, 200, "%PDF-");
        expect(await text(await open(source, attachmentOrigins(setting)))).toBe(
          "%PDF-",
        );
        expect(lookup).toHaveBeenCalledExactlyOnceWith(host, { all: true });
        expect(get).toHaveBeenCalledTimes(1);
        const options = get.mock.calls[0]?.[0] as RequestOptions;
        expect(options).toMatchObject({
          hostname: "93.184.216.34",
          family: 4,
          port: 443,
          agent: false,
          servername: host,
          rejectUnauthorized: true,
          path: "/doc?sig=private",
        });
        expect(options.headers).toEqual({
          Host: host,
          "Accept-Encoding": "identity",
        });
        expect(options.auth).toBeUndefined();
        expect(options.createConnection).toBeUndefined();
        expect(options.checkServerIdentity).toBeTypeOf("function");
      },
    );

    it("rejects redirects, encoded bodies and declared and streamed excess", async () => {
      for (const [status, headers, code] of [
        [302, { location: source }, "ATTACHMENT_UNAVAILABLE"],
        [200, { "content-encoding": "gzip" }, "ATTACHMENT_UNAVAILABLE"],
        [
          200,
          { "transfer-encoding": "gzip, chunked" },
          "ATTACHMENT_UNAVAILABLE",
        ],
        [200, { "content-length": "9" }, "PDF_UPLOAD_SIZE"],
      ] as const) {
        const response = reply(headers, status);
        await expect(open()).rejects.toMatchObject({ code });
        expect(response.destroyed).toBe(true);
      }
      reply({ "transfer-encoding": "chunked" }, 200, "123456789");
      await expect(text(await open())).rejects.toMatchObject({
        code: "PDF_UPLOAD_SIZE",
      });
      expect(get).toHaveBeenCalledTimes(5);
    });

    it("stops a stalled body after the first chunk", async () => {
      const controller = new AbortController();
      const response = reply({ "transfer-encoding": "chunked" });
      const stream = await open(source, wildcard, controller.signal);
      response.write("x");
      await expect(stream.next()).resolves.toMatchObject({ done: false });
      const pending = stream.next();
      controller.abort();
      await expect(pending).rejects.toThrow();
      expect(response.destroyed).toBe(true);
    });
  },
);
