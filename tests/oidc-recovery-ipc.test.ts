import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createConnection, createServer, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readRecoveryFrame,
  recoveryConnectionLimit,
  recoveryCookieName,
  recoveryEndpoint,
} from "@latex-renderer/auth";
import { createOidcRecoveryClient } from "../apps/admin-api/src/services/oidc-recovery.js";
import { createOidcRecoveryServer } from "../deploy/scripts/oidc-recovery-server.mjs";

const token = (value: number) => Buffer.alloc(32, value).toString("base64url");
const state = "recovery." + token(1);
const issuer = "https://ID.example.test:443/a%2Fb+tenant/";
const authorization = "https://issuer.example.test/authorize?state=" + state;
const search = "?state=" + state + "&code=one%2Btwo";
const failure = "OIDC recovery unavailable";
const cleanup: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const action of cleanup.splice(0).reverse()) await action();
});

function fixture() {
  const run = realpathSync(mkdtempSync(join(tmpdir(), "or-")));
  cleanup.push(() => rmSync(run, { recursive: true, force: true }));
  const { uid, gid } = lstatSync(run);
  const endpoint = recoveryEndpoint(gid, { uid, run });
  const client = createOidcRecoveryClient(endpoint);
  return { run, endpoint, client };
}

function start({ endpoint, client }: ReturnType<typeof fixture>) {
  const controller = new AbortController();
  let announce!: (pairing: string) => void;
  const ready = new Promise<string>((resolve) => {
    announce = resolve;
  });
  const interact = createOidcRecoveryServer(announce, endpoint);
  // Keep private replies and all fixtures out of test output.
  const done = interact(authorization, controller.signal, {
    state,
    issuer,
    remainingMs: () => 30_000,
  }).then(
    (reply) =>
      reply.state === state &&
      reply.stateCookie === state &&
      reply.code === "one+two"
        ? "accepted"
        : "invalid",
    (error: unknown) => (error instanceof Error ? error.message : "unexpected"),
  );
  cleanup.push(async () => {
    controller.abort();
    await done;
  });
  async function pairing() {
    const value = await Promise.race([ready, done.then(() => "")]);
    if (!value) throw new Error("Fixture did not start");
    return "pairing=" + value;
  }
  async function pair() {
    const result = await client.pair(await pairing());
    if (!result || result.authorizationUrl !== authorization)
      throw new Error("Fixture did not pair");
    const cookie = result.setCookie.split(";")[0];
    if (!cookie) throw new Error("Missing fixture cookie");
    return cookie;
  }
  return { done, controller, pairing, pair };
}

function raw(path: string, frame: string) {
  return new Promise<boolean>((resolve) => {
    const peer = createConnection(path, () => peer.end(frame));
    let reply = "";
    peer.on("data", (data: Buffer) => {
      reply += data.toString();
    });
    peer.on("error", () => peer.destroy());
    peer.once("close", () => resolve(!reply || reply === "rejected\n"));
  });
}

it("enforces an absolute deadline even when the peer keeps writing", () => {
  vi.useFakeTimers();
  const socket = new Socket();
  let called = false;
  readRecoveryFrame(socket, "request", () => {
    called = true;
  });
  vi.advanceTimersByTime(1999);
  socket.emit("data", Buffer.from("pair\n"));
  vi.advanceTimersByTime(1);
  expect(socket.destroyed).toBe(true);
  expect(called).toBe(false);
});

describe.skipIf(process.platform !== "linux")(
  "isolated recovery socket",
  () => {
    it("accepts only paired requests, once, across a real filesystem socket", async () => {
      const f = fixture();
      const {
        client,
        endpoint: { directory, path },
      } = f;
      const review = start(f);
      const form = await review.pairing();
      expect(lstatSync(directory).mode & 0o7777).toBe(0o710);
      expect(lstatSync(path).mode & 0o7777).toBe(0o660);
      expect(lstatSync(path).nlink).toBe(1);
      const request = "pair\n" + form.slice(8) + "\n";
      for (const frame of [
        "settings\n",
        "exchange\n",
        request + request,
        request.slice(0, -1),
        request + "extra\n",
        request + "\0",
        "x".repeat(4301),
        "x".repeat(6401),
      ])
        expect(await raw(path, frame)).toBe(true);
      expect((await client.pair("pairing=" + token(8))) === undefined).toBe(
        true,
      );
      const cookie = await review.pair();
      expect((await client.pair(form)) === undefined).toBe(true);
      expect(await client.callback(search, cookie + "; " + cookie)).toBe(false);
      expect(await client.callback(search, "unrelated=one")).toBe(false);
      expect(await client.callback(search, cookie)).toBe(true);
      expect(await review.done).toBe("accepted");
      expect(existsSync(path)).toBe(false);
      expect(await client.callback(search, cookie)).toBe(false);
    });

    it("preserves the exact issuer and rejects trailing frame fields", async () => {
      const f = fixture();
      const review = start(f);
      const cookie = await review.pair();
      const value = cookie.slice(cookie.indexOf("=") + 1);
      const frame = ["callback", state, value, "one+two"].join("\n");
      for (const tail of ["extra", "iss=" + issuer + "\niss=" + issuer])
        expect(await raw(f.endpoint.path, frame + "\n" + tail + "\n")).toBe(
          true,
        );
      const answer = search + "&iss=" + encodeURIComponent(issuer);
      expect(await f.client.callback(answer, cookie)).toBe(true);
      expect(await review.done).toBe("accepted");
    });

    it.each([
      "wrong",
      "empty",
      "duplicate",
      "malformed",
      "extra",
      "error",
    ] as const)(
      "refuses a matching callback once over IPC (%s)",
      async (fault) => {
        const f = fixture();
        const review = start(f);
        const cookie = await review.pair();
        const exact = encodeURIComponent(issuer);
        const invalid = {
          wrong: encodeURIComponent(new URL(issuer).href),
          empty: "",
          duplicate: exact + "&iss=" + exact,
          malformed: exact + "%zz",
          extra: exact + "&extra=1",
          error: exact + "&error=denied",
        }[fault];
        expect(
          await f.client.callback(search + "&iss=" + invalid, cookie),
        ).toBe(false);
        expect(await review.done).toBe(failure);
        expect(await f.client.callback(search, cookie)).toBe(false);
      },
    );

    it("keeps provider errors terminal without sending a usable code", async () => {
      const f = fixture();
      const review = start(f);
      const cookie = await review.pair();
      expect(await f.client.callback(search + "&error=denied", cookie)).toBe(
        false,
      );
      expect(await review.done).toBe(failure);
    });

    it("bounds stalled connections and cancels them with the review", async () => {
      const f = fixture();
      const review = start(f);
      await review.pairing();
      const peers = Array.from({ length: recoveryConnectionLimit }, () =>
        createConnection(f.endpoint.path),
      );
      const closed = peers.map((peer) => {
        peer.on("error", () => peer.destroy());
        peer.resume();
        return new Promise<void>((resolve) =>
          peer.once("close", () => resolve()),
        );
      });
      await Promise.all(peers.map((peer) => once(peer, "connect")));
      expect(
        await raw(
          f.endpoint.path,
          "pair\n" + (await review.pairing()).slice(8) + "\n",
        ),
      ).toBe(true);
      review.controller.abort();
      await Promise.all(closed);
      expect(await review.done).toBe(failure);
      expect(existsSync(f.endpoint.path)).toBe(false);
    });

    it("checks the pinned identity again after connect and before sending proofs", async () => {
      const { endpoint } = fixture();
      mkdirSync(endpoint.directory);
      chmodSync(endpoint.directory, 0o710);
      let bytes = 0;
      const listener = createServer((peer) => {
        peer.on("error", () => peer.destroy());
        peer.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
        });
      });
      listener.listen(endpoint.path);
      await once(listener, "listening");
      chmodSync(endpoint.path, 0o660);
      let rechecked = false;
      const client = createOidcRecoveryClient({
        ...endpoint,
        guard() {
          const verify = endpoint.guard();
          return () => {
            rechecked = true;
            chmodSync(endpoint.path, 0o666);
            return verify();
          };
        },
      });
      const result = await client.pair("pairing=" + token(1));
      await new Promise<void>((resolve) => listener.close(() => resolve()));
      expect(result === undefined).toBe(true);
      expect(rechecked).toBe(true);
      expect(bytes).toBe(0);
    });

    it.each(["writable", "symlink", "occupied", "owner", "parent"])(
      "refuses an unsafe or occupied endpoint (%s)",
      async (fault) => {
        const f = fixture();
        const { directory, path, gid, uid } = f.endpoint;
        if (fault === "symlink") symlinkSync(f.run, directory);
        if (fault === "parent") chmodSync(f.run, 0o777);
        if (fault === "owner")
          f.endpoint = recoveryEndpoint(gid, { run: f.run, uid: uid + 1 });
        if (fault === "writable" || fault === "occupied") {
          mkdirSync(directory);
          chmodSync(directory, fault === "writable" ? 0o770 : 0o710);
          if (fault === "occupied") writeFileSync(path, "");
        }
        expect(await start(f).done).toBe(failure);
        if (fault === "occupied") expect(lstatSync(path).isFile()).toBe(true);
      },
    );

    it.each(["replacement", "mode", "link", "directory", "symlink"])(
      "does not send proofs or unlink changed entries (%s)",
      async (fault) => {
        const f = fixture();
        const review = start(f);
        const form = await review.pairing();
        const { directory, path } = f.endpoint;
        if (fault === "replacement") {
          unlinkSync(path);
          writeFileSync(path, "");
        }
        if (fault === "mode") chmodSync(path, 0o666);
        if (fault === "link") linkSync(path, path + ".second");
        if (fault === "directory") chmodSync(directory, 0o770);
        if (fault === "symlink") {
          renameSync(path, path + ".original");
          symlinkSync(path + ".original", path);
        }
        const changed = lstatSync(path);
        expect((await f.client.pair(form)) === undefined).toBe(true);
        review.controller.abort();
        expect(await review.done).toBe(failure);
        expect(lstatSync(path).ino).toBe(changed.ino);
      },
    );

    it.each([false, true])(
      "sends only the matching cookie and rejects ambiguous replies (iss %s)",
      async (withIssuer) => {
        const { endpoint, client } = fixture();
        mkdirSync(endpoint.directory);
        chmodSync(endpoint.directory, 0o710);
        let exact = false;
        const listener = createServer({ allowHalfOpen: true }, (peer) => {
          let body = "";
          peer.on("data", (data: Buffer) => {
            body += data.toString();
          });
          peer.once("end", () => {
            exact =
              body ===
              [
                "callback",
                state,
                token(2),
                "one+two",
                ...(withIssuer ? ["iss=" + issuer] : []),
                "",
              ].join("\n");
            peer.end("received\nreceived\n");
          });
        });
        listener.listen(endpoint.path);
        await once(listener, "listening");
        cleanup.push(
          () => new Promise<void>((resolve) => listener.close(() => resolve())),
        );
        chmodSync(endpoint.path, 0o660);
        const header = [
          "session=private",
          String(recoveryCookieName(state)) + "=" + token(2),
          String(recoveryCookieName("recovery." + token(3))) + "=" + token(4),
        ].join("; ");
        expect(
          await client.callback(
            withIssuer ? search + "&iss=" + encodeURIComponent(issuer) : search,
            header,
          ),
        ).toBe(false);
        expect(exact).toBe(true);
      },
    );
  },
);
