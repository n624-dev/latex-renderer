import { afterEach, expect, it, vi } from "vitest";
import {
  OIDC_STATE_COOKIE,
  oidcStateCookieName,
  recoveryCookieName,
} from "@latex-renderer/auth";
import {
  createAdminApp,
  type AdminDependencies,
} from "../apps/admin-api/src/app.js";
import { defined } from "./helpers/assert-defined.js";

const path = "/auth/oidc/callback";
const login = "a".repeat(43);
const state = "recovery." + "b".repeat(43);
const name = defined(recoveryCookieName(state));
const proof = name + "=" + "c".repeat(43);
const other =
  defined(recoveryCookieName("recovery." + "d".repeat(43))) +
  "=" +
  "e".repeat(43);
const legacy = OIDC_STATE_COOKIE + "=" + login;
const perFlow = oidcStateCookieName(login) + "=" + login;
const cookies = ["session=private", legacy, other, proof, perFlow].join("; ");
const answer =
  "?%73tate=" +
  state.replace(".", "%2E") +
  "&code=private%2Banswer&iss=https%3A%2F%2Fid.example.test";

afterEach(() => vi.restoreAllMocks());

function fixture(
  result: "delivered" | "expired" | "unavailable" = "delivered",
) {
  const logs: string[] = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const)
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logs.push(JSON.stringify(args));
    });
  const forwarded: string[] = [];
  const effects: string[] = [];
  const oidcRecovery: NonNullable<AdminDependencies["oidcRecovery"]> = {
    pair() {
      effects.push("pair");
      return Promise.resolve(undefined);
    },
    callback(search, header, signal) {
      if (header !== proof || !signal) throw new Error("Unexpected handoff");
      forwarded.push(search);
      if (result === "unavailable")
        return Promise.reject(new Error(search + header));
      return Promise.resolve(result === "delivered");
    },
  };
  const browserAuth = {
    finishOidc(
      input: Parameters<AdminDependencies["browserAuth"]["finishOidc"]>[0],
    ) {
      effects.push(
        input.state === login && input.stateCookie === login
          ? "login"
          : "unexpected",
      );
      return Promise.resolve({
        returnTo: "/app/",
        cookies: ["session=created"],
      });
    },
    logout() {
      effects.push("logout");
      return [];
    },
    establishSession: () => effects.push("session"),
    accessRequest: () => effects.push("request"),
  };
  const app = createAdminApp({
    browserAuth,
    oidcRecovery,
    writeEnabled: true,
    deploymentMode: "standalone",
    publicOrigin: "https://renderer.example.test",
    allowedOrigins: new Set(["https://renderer.example.test"]),
  } as unknown as AdminDependencies);
  function get(search: string, cookie = cookies, method = "GET") {
    return app.request(path + search, {
      method,
      headers: {
        Cookie: cookie,
        Authorization: "Bearer private-credential",
        "If-None-Match": "*",
      },
    });
  }
  return { app, get, effects, forwarded, logs };
}

async function clean(response: Response, clear: boolean) {
  expect(response.status).toBe(303);
  expect(response.headers.get("Location") === "/").toBe(true);
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(response.headers.get("CDN-Cache-Control")).toBe("no-store");
  expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(response.headers.has("ETag")).toBe(false);
  const set = response.headers.getSetCookie();
  expect(set.length).toBe(clear ? 1 : 0);
  if (clear)
    expect(
      set[0] === name + "=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0",
    ).toBe(true);
  expect((await response.text()).length).toBe(0);
}

it.each(["delivered", "expired", "unavailable"] as const)(
  "returns the same clean response for a recovery callback (%s)",
  async (result) => {
    const { get, effects, forwarded, logs } = fixture(result);
    const error =
      "?error=access_denied&error_description=private&state=" + state;
    const duplicate = answer + "&code=second";
    for (const search of [answer, error, duplicate, answer]) {
      await clean(await get(search), true);
      expect(forwarded.at(-1) === search).toBe(true);
    }
    expect(forwarded.length).toBe(4);
    expect(effects).toEqual([]);
    expect(logs.length).toBe(0);
  },
);

it("does not dispatch ambiguous states, invalid cookies or implicit HEAD requests", async () => {
  const { get, effects, forwarded, logs } = fixture();
  for (const search of [
    "?state=" + login + "&code=private&%73tate=" + state,
    answer + "&state=" + login,
    answer + "&state=" + state,
    "?state=" + login + "&state=" + login + "&code=private",
    "?state=recovery.bad&code=private",
    "?state=" +
      login +
      "&code=private&x=" +
      "x".repeat(16384) +
      "&state=" +
      state,
  ])
    await clean(await get(search), false);
  for (const header of [legacy, other, cookies + "; " + proof, name + "=bad"])
    await clean(await get(answer, header), false);
  await clean(await get(answer, cookies, "HEAD"), false);
  expect(forwarded.length).toBe(0);
  expect(effects).toEqual([]);
  expect(logs.length).toBe(0);
});

it("keeps the app origin policy ahead of recovery dispatch", async () => {
  const { app, effects, forwarded, logs } = fixture();
  const response = await app.request(path + answer, {
    headers: { Cookie: cookies, Origin: "https://untrusted.example.test" },
  });
  expect(response.status).toBe(403);
  expect(response.headers.has("Set-Cookie")).toBe(false);
  expect(forwarded.length).toBe(0);
  expect(effects).toEqual([]);
  expect(
    logs.some((line) => line.includes("private") || line.includes(proof)),
  ).toBe(false);
});

it("keeps ordinary provider errors and both sign-in cookie paths independent of recovery", async () => {
  const { get, effects, forwarded, logs } = fixture();
  for (const suffix of ["", "&state=" + login]) {
    const response = await get(
      "?error=denied&error_description=private" + suffix,
    );
    expect(response.status).toBe(401);
    expect((await response.text()).includes("OIDC_LOGIN_REJECTED")).toBe(true);
    expect(response.headers.has("Set-Cookie")).toBe(false);
  }
  expect(effects).toEqual([]);
  for (const header of [legacy, perFlow]) {
    const response = await get(
      "?code=private&state=" + login,
      proof + "; " + header,
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("/app/");
    const set = response.headers.getSetCookie();
    expect(set.map((value) => value.split("=")[0])).toEqual([
      oidcStateCookieName(login),
      OIDC_STATE_COOKIE,
      "session",
    ]);
  }
  expect(effects).toEqual(["login", "logout", "login", "logout"]);
  expect(forwarded.length).toBe(0);
  expect(
    logs.some((line) => line.includes("private") || line.includes(proof)),
  ).toBe(false);
});
