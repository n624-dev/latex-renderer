import { describe, expect, it } from "vitest";
import {
  classifyOidcCallback,
  createOidcRecoveryInteraction,
  OidcClient,
  OIDC_STATE_COOKIE,
  type OidcRecoveryBrowser,
} from "@latex-renderer/auth";

const value = (n: number) => Buffer.alloc(32, n).toString("base64url");
const state = "recovery." + value(1);
const other = "recovery." + value(2);
const issuer = "https://issuer.example.test";
const authorization = issuer + "/authorize?state=" + state;
const failure = "OIDC recovery handoff failed";
const query = "?state=" + state + "&code=one%2Btwo";

function fixture(expectedIssuer = issuer) {
  const controller = new AbortController();
  let left = 42_900;
  let draws = 0;
  let browser!: OidcRecoveryBrowser;
  let cancel!: () => void;
  let form = "";
  const interact = createOidcRecoveryInteraction(
    (pairing, methods, stop) => {
      browser = methods;
      cancel = stop;
      form = "pairing=" + pairing;
    },
    (size) => Buffer.alloc(size, ++draws + 2),
  );
  const start = () =>
    interact(authorization, controller.signal, {
      state,
      issuer: expectedIssuer,
      remainingMs: () => left,
    });
  // Keep callback contents out of assertion diagnostics, even on failure.
  const result = start().then(
    (reply) =>
      reply.code === "one+two" &&
      reply.state === state &&
      reply.stateCookie === state &&
      Object.keys(reply).length === 3
        ? "accepted"
        : "unexpected",
    (error: unknown) => (error instanceof Error ? error.message : "unexpected"),
  );
  function pair() {
    const start = browser.pair(form);
    if (!start) throw new Error("Expected a paired browser");
    const cookie = start.setCookie.split(";")[0];
    if (!cookie) throw new Error("Expected a cookie");
    return { ...start, cookie };
  }
  return {
    form,
    browser,
    controller,
    cancel,
    pair,
    result,
    start,
    draws: () => draws,
    expire: () => {
      left = 0;
    },
  };
}

describe("OIDC recovery state", () => {
  it("adds a disjoint prefix only on opt-in and preserves all 32 random bytes", async () => {
    const options = {
      issuer,
      clientId: "fixture",
      clientSecret: value(5),
      publicOrigin: "https://renderer.example.test",
      fetchImpl: () =>
        Promise.resolve(
          Response.json({
            issuer,
            authorization_endpoint: issuer + "/authorize",
            token_endpoint: issuer + "/token",
            jwks_uri: issuer + "/keys",
            response_types_supported: ["code"],
            code_challenge_methods_supported: ["S256"],
          }),
        ),
    };
    const login = await new OidcClient(options).begin();
    const recovery = await new OidcClient({
      ...options,
      stateNamespace: "recovery",
    }).begin();
    expect(/^[\w-]{43}$/u.test(login.state)).toBe(true);
    expect(/^recovery\.[\w-]{43}$/u.test(recovery.state)).toBe(true);
    expect(
      Buffer.from(recovery.state.slice("recovery.".length), "base64url").length,
    ).toBe(32);
    expect(
      new URL(recovery.authorizationUrl).searchParams.get("state") ===
        recovery.state,
    ).toBe(true);
    expect(classifyOidcCallback("?state=" + login.state)).toBe("login");
    expect(classifyOidcCallback("?state=" + recovery.state)).toBe("recovery");
  });

  it("reserves even malformed and mixed recovery states without any live operation", () => {
    for (const search of [
      query,
      "state=recovery.",
      "state=recovery.bad&error=",
      "state=" + value(1) + "&%73tate=recovery%2E" + value(2),
      query + "&state=" + value(1),
    ])
      expect(classifyOidcCallback(search)).toBe("recovery");
    for (const search of [
      null,
      "state=%",
      "state=" + value(1) + "&state=" + value(2),
      "x=" + "a".repeat(16_384) + "&state=" + state,
    ])
      expect(classifyOidcCallback(search)).toBe("reject");
  });
});

describe("single-use recovery interaction", () => {
  it("compares the decoded iss once to the review issuer independently of the endpoint", async () => {
    const target = "https://ID.example.test:443/a%2Fb+tenant/";
    const f = fixture(target);
    const { cookie } = f.pair();
    const answer = query + "&%69ss=" + encodeURIComponent(target);
    expect(f.browser.callback(answer, cookie)).toBe(true);
    expect(f.browser.callback(answer, cookie)).toBe(false);
    expect(await f.result).toBe("accepted");
  });

  it("spends matching failures even for ambiguous or malformed issuer fields", async () => {
    const exact = encodeURIComponent(issuer);
    for (const suffix of [
      "iss",
      "iss=",
      "iss=%",
      "iss=%FF",
      "iss=%00",
      "iss=" + exact + "%0A",
      "iss=" + exact + "+",
      "iss=" + exact + "/",
      "iss=" + exact + ":443",
      "iss=" + exact.replace("issuer", "ISSUER"),
      "iss=" + encodeURIComponent(exact),
      "iss=" + "x".repeat(2049),
      "iss=" + exact + "&%69ss=" + exact,
      "iss=" + exact + "&error=",
      "iss=" + exact + "&session_state=extra",
    ]) {
      const f = fixture();
      const { cookie } = f.pair();
      const answer = query + "&" + suffix;
      expect(classifyOidcCallback(answer)).toBe("recovery");
      expect(f.browser.callback(answer, cookie)).toBe(false);
      expect(f.browser.callback(query, cookie)).toBe(false);
      expect(await f.result).toBe(failure);
    }
  });

  it("pairs once, uses a separate cookie and returns the code only to the operation", async () => {
    const f = fixture();
    expect(f.form === "pairing=" + value(3)).toBe(true);
    expect(f.browser.callback(query, undefined)).toBe(false);
    for (const invalid of [
      "",
      "pairing=",
      "pairing=" + value(2),
      f.form + "&" + f.form,
      f.form + "&extra=",
      f.form + "&error=",
      f.form + "a".repeat(256),
    ])
      expect(f.browser.pair(invalid) === undefined).toBe(true);
    expect(f.draws()).toBe(1);
    const { authorizationUrl, cookie, setCookie } = f.pair();
    expect(authorizationUrl === authorization).toBe(true);
    expect(
      cookie ===
        "__Host-latex_renderer_oidc_recovery_" + state + "=" + value(4),
    ).toBe(true);
    expect(
      setCookie ===
        cookie + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=42",
    ).toBe(true);
    expect(f.browser.pair(f.form) === undefined).toBe(true);
    expect(f.draws()).toBe(2);
    expect(f.browser.callback(query.replace(state, other), cookie)).toBe(false);
    expect(f.browser.callback(query, "unrelated=one; " + cookie)).toBe(true);
    expect(f.browser.callback(query, cookie)).toBe(false);
    expect(classifyOidcCallback(query)).toBe("recovery");
    expect(await f.result).toBe("accepted");
    await expect(f.start()).rejects.toThrow(failure);
  });

  it("consumes matching errors, ambiguous fields and invalid codes without a retry", async () => {
    for (const fields of [
      "",
      "&error=access_denied",
      "&code=x&error=",
      "&code=x&unknown=y",
      "&code=x&%63ode=x",
      "&code=x&state=" + state,
      "&code=x&state=" + other,
      "&code=",
      "&code=%20",
      "&code=%00",
      "&code=x%0D%0A",
      "&code=" + "a".repeat(4097),
    ]) {
      const f = fixture();
      const { cookie } = f.pair();
      expect(f.browser.callback("state=" + state + fields, cookie)).toBe(false);
      expect(f.browser.callback(query, cookie)).toBe(false);
      expect(await f.result).toBe(failure);
    }
  });

  it("requires exactly one matching per-flow cookie without any legacy fallback", async () => {
    const cookie =
      "__Host-latex_renderer_oidc_recovery_" + state + "=" + value(4);
    for (const header of [
      undefined,
      "",
      OIDC_STATE_COOKIE + "=" + state,
      cookie.replace(state, other),
      cookie.replace(value(4), state),
      cookie.replace(value(4), value(3)),
      cookie + "; " + cookie,
      cookie + "; " + cookie.replace(value(4), ""),
      cookie.replace("=", " =") + "; " + cookie,
      cookie + ", " + cookie,
      cookie + "\n",
      cookie + "; x=" + "a".repeat(8192),
    ]) {
      const f = fixture();
      f.pair();
      expect(f.browser.callback(query, header)).toBe(false);
      expect(f.browser.callback(query, cookie)).toBe(false);
      expect(await f.result).toBe(failure);
    }
  });

  it("honors cancellation, the enclosing abort and the remaining review time in both phases", async () => {
    for (const paired of [false, true]) {
      for (const action of ["cancel", "abort", "expire"]) {
        const f = fixture();
        const cookie = paired ? f.pair().cookie : undefined;
        if (action === "cancel") f.cancel();
        if (action === "abort") f.controller.abort();
        if (action === "expire") f.expire();
        expect(f.browser.pair(f.form) === undefined).toBe(true);
        expect(f.browser.callback(query, cookie)).toBe(false);
        expect(await f.result).toBe(failure);
        expect(classifyOidcCallback(query)).toBe("recovery");
      }
    }
  });

  it("rejects invalid starts and sanitizes transport and clock errors", async () => {
    for (const [url, left] of [
      [authorization.replace(state, other), 1000],
      [authorization + "&state=" + state, 1000],
      [authorization + "&x=" + "a".repeat(16_384), 1000],
      [authorization, 0],
      [authorization, 300_001],
      [authorization, NaN],
    ] as const) {
      let offered = false;
      const interact = createOidcRecoveryInteraction(() => {
        offered = true;
      });
      await expect(
        interact(url, new AbortController().signal, {
          state,
          issuer,
          remainingMs: () => left,
        }),
      ).rejects.toThrow(failure);
      expect(offered).toBe(false);
    }
    const fail = (): never => {
      throw new Error("private detail");
    };
    for (const remainingMs of [fail, () => 1000]) {
      const interact = createOidcRecoveryInteraction(fail);
      await expect(
        interact(authorization, new AbortController().signal, {
          state,
          issuer,
          remainingMs,
        }),
      ).rejects.toEqual(new Error(failure));
    }
  });
});
