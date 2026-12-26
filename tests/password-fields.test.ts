import { expect, it, vi } from "vitest";
import { generatePassword } from "../apps/admin-web/src/browser/admin/password.js";
import { adminCatalog } from "../apps/admin-web/src/admin-messages.js";
import { siteCatalog } from "../apps/admin-web/src/site-messages.js";
import { passwordMeetsPolicy } from "../packages/auth/src/password-kdf.mjs";
import { displayLocales } from "../packages/shared/src/locale.js";
import { clientSetupMessages } from "../packages/setup-web/src/messages.js";
import { setupTexts } from "../deploy/scripts/setup-messages.mjs";

it("generates distinct passwords from an unambiguous alphabet accepted by the server", () => {
  const passwords = new Set<string>();
  for (let i = 0; i < 256; i++) {
    const value = generatePassword("acd");
    expect(value).toMatch(/^[ACDEFHJKMNPQRTacdefhjkmnpqrt3479]{24}$/);
    expect(passwordMeetsPolicy(value, "acd")).toBe(true);
    passwords.add(value);
  }
  expect(passwords.size).toBe(256);
});

it("draws fresh random bytes if the login name occurs in the password", () => {
  const random = vi
    .spyOn(crypto, "getRandomValues")
    .mockReturnValueOnce(new Uint8Array(24))
    .mockReturnValueOnce(new Uint8Array(24).fill(1));
  try {
    expect(generatePassword("aaa")).toBe("C".repeat(24));
    expect(random).toHaveBeenCalledTimes(2);
  } finally {
    random.mockRestore();
  }
});

it.each(displayLocales)("names both secret field actions in %s", (locale) => {
  const site = siteCatalog(locale);
  const admin = adminCatalog(locale);
  const server = setupTexts(locale);
  const client = clientSetupMessages(locale);
  expect([site.showPassword, site.hidePassword]).toEqual([
    server.showPassword,
    server.hidePassword,
  ]);
  expect([client.showKey, client.hideKey]).toEqual([
    server.showKey,
    server.hideKey,
  ]);
  if (locale === "en")
    expect([site.showPassword, site.hidePassword]).toEqual([
      "Show password",
      "Hide password",
    ]);
  for (const kind of ["Password", "Key", "Secret", "Code"]) {
    const show = server["show" + kind],
      hide = server["hide" + kind];
    expect(show).toBeTruthy();
    expect(hide).toBeTruthy();
    expect(show).not.toBe(hide);
    if (locale !== "en") {
      expect(show).not.toBe(setupTexts("en")["show" + kind]);
      expect(hide).not.toBe(setupTexts("en")["hide" + kind]);
    }
  }
  expect(admin.passwordPolicy).toContain("12");
  for (const text of [
    admin.generatePassword,
    admin.passwordRefused,
    admin.savePasswordNow,
    site.showPassword,
    site.hidePassword,
    client.showKey,
    client.hideKey,
  ]) {
    expect(text).toBeTruthy();
    expect(text).not.toMatch(/…$/);
  }
});
