import { expect, it, vi } from "vitest";
import { createWebApp } from "../apps/admin-web/src/app.js";
import type { ClientDistribution } from "../apps/admin-web/src/client-distribution.js";
import { siteCatalog } from "../apps/admin-web/src/site-messages.js";
import { escapeHtml } from "../apps/admin-web/src/templates-shared.js";
import { displayLocales } from "../packages/shared/src/locale.js";
import { defined } from "./helpers/assert-defined.js";

const origin = "https://renderer.example.test";
const path = "/login/recovery/";
const available = vi.fn<() => Promise<boolean>>().mockResolvedValue(false);
const web = createWebApp(
  { archive: new Uint8Array() } as ClientDistribution,
  undefined,
  undefined,
  origin,
  available,
);

it("serves the pairing form independently of sign-in and application availability", async () => {
  const query = "?pairing=private-input&return_to=/admin/&request=1";
  const redirect = await web.request(origin + "/login/recovery" + query);
  expect(redirect.status).toBe(308);
  expect(redirect.headers.get("Location")).toBe(path);
  expect(redirect.headers.get("X-Robots-Tag")).toBe("noindex");
  expect(redirect.headers.get("Cache-Control")).toContain("no-store");

  const response = await web.request(origin + path + query, {
    headers: { "Accept-Language": "ja", Cookie: "session=private-session" },
  });
  expect(response.status).toBe(200);
  expect(available).not.toHaveBeenCalled();
  expect(response.headers.has("Set-Cookie")).toBe(false);
  const html = await response.text();
  expect(html).toContain('<html lang="ja">');
  expect(html).toContain('class="auth"');
  expect(html).toMatch(/href="\/assets\/[a-f0-9]{24}\/styles\.css"/);
  expect(html).not.toMatch(/private-input|private-session|return_to|request=1/);
  expect(html).not.toMatch(
    /<script|<base|login-methods|\/auth\/(?:config|session)|\bon\w+=|formaction|formmethod/i,
  );
  expect(html.match(/<form\b/g)).toHaveLength(1);
  const form = defined(html.match(/<form\b[^>]*>[\s\S]*?<\/form>/)?.[0]);
  expect(form).toContain('method="post"');
  expect(form).toContain('action="/auth/oidc/start"');
  expect(form).toContain('enctype="application/x-www-form-urlencoded"');
  expect(form.match(/ name=/g)).toHaveLength(1);
  expect(form.match(/<input\b/g)).toHaveLength(1);
  const input = defined(form.match(/<input\b[^>]*>/)?.[0]);
  for (const attribute of [
    'type="password"',
    'name="pairing"',
    'id="pairing"',
    "required",
    'minlength="43"',
    'maxlength="43"',
    'pattern="[A-Za-z0-9_\\-]{43}"',
    'autocomplete="off"',
    'autocapitalize="none"',
    'autocorrect="off"',
    'spellcheck="false"',
    'aria-describedby="pairing-help"',
  ])
    expect(input).toContain(attribute);
  expect(input).not.toContain("value=");
  expect(form).not.toMatch(/<details|disabled|hidden/);
  expect((await web.request(path, { method: "POST" })).status).toBe(404);
});

it("keeps the native POST same-origin and scopes the referrer policy to recovery", async () => {
  for (const method of ["GET", "HEAD"]) {
    const response = await web.request(origin + path, { method });
    expect(response.status).toBe(200);
    const headers = response.headers;
    expect(headers.get("Cache-Control")).toContain("no-store");
    expect(headers.get("CDN-Cache-Control")).toBe("no-store");
    expect(headers.get("Cloudflare-CDN-Cache-Control")).toBe("no-store");
    expect(headers.get("X-Robots-Tag")).toBe("noindex");
    expect(headers.get("Referrer-Policy")).toBe("strict-origin");
    const policy = defined(headers.get("Content-Security-Policy")).split(
      /;\s*/,
    );
    expect(policy).toEqual(
      expect.arrayContaining([
        "form-action 'self'",
        "frame-ancestors 'none'",
        "base-uri 'none'",
        "script-src 'none'",
        "connect-src 'none'",
        "object-src 'none'",
      ]),
    );
  }
  const login = await web.request("/login/");
  expect(login.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(login.headers.get("Content-Security-Policy")).toContain(
    "script-src 'self'",
  );
  const html = await login.text();
  expect(html).toMatch(/src="\/assets\/[a-f0-9]{24}\/login\.js"/);
  expect(html).not.toContain('name="pairing"');
});

it.each(displayLocales)(
  "renders the recovery controls and clean language links in %s",
  async (locale) => {
    const response = await web.request(
      path + "?locale=" + locale + "&code=ignored",
      {
        headers: { Cookie: "latex_renderer_locale=de" },
      },
    );
    const html = await response.text();
    const text = siteCatalog(locale);
    expect(html).toContain('<html lang="' + locale + '">');
    expect(html).toContain("<h1>" + escapeHtml(text.recoveryTitle) + "</h1>");
    expect(html).toContain(
      '<label for="pairing">' + escapeHtml(text.pairingCode) + "</label>",
    );
    expect(html).toContain(
      '<small id="pairing-help">' + escapeHtml(text.pairingHelp) + "</small>",
    );
    expect(html).toContain(
      '<button class="primary" type="submit">' +
        escapeHtml(text.pairingSubmit) +
        "</button>",
    );
    expect(html).not.toContain("ignored");
    expect(html).toContain(
      '<details class="menu language-picker"><summary class="btn quiet">',
    );
    expect(html).not.toMatch(/data-theme-set|<script/);
    expect(
      [...html.matchAll(/href="\?locale=([^"]+)"/g)].map((match) => match[1]),
    ).toEqual(displayLocales);
    for (const key of [
      "recoveryTitle",
      "pairingCode",
      "pairingHelp",
      "pairingSubmit",
    ] as const) {
      expect(text[key]).not.toMatch(/[·・]/);
      if (locale !== "en") expect(text[key]).not.toBe(siteCatalog("en")[key]);
    }
  },
);
