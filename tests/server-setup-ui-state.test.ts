import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { importServerSetupReview } from "../packages/server-setup-core/src/index.mjs";
import {
  setupHtml,
  setupScript,
} from "../deploy/scripts/server-setup-assets.mjs";
import { setupTexts } from "../deploy/scripts/setup-messages.mjs";

const setupMessages =
  /id="setup-messages">(.*?)<\/script>/.exec(setupHtml)?.[1] ?? "";

// Small startup-state fixture, not a substitute for real browser CSS tests.
function element() {
  const label = { hidden: false, addEventListener: () => {} };
  const events = new Map<
    string,
    (event: { preventDefault(): void }) => unknown
  >();
  return {
    checkValidity: () => true,
    events,
    classList: { toggle: () => {} },
    children: [],
    dataset: {},
    content: { querySelector: () => null },
    focus: () => {},
    after: () => {},
    remove: () => {},
    removeAttribute: () => {},
    value: "",
    textContent: "",
    hidden: false,
    disabled: false,
    closest: () => label,
    append: () => {},
    replaceChildren: () => {},
    addEventListener: (
      name: string,
      handler: (event: { preventDefault(): void }) => unknown,
    ) => {
      events.set(name, handler);
    },
    setAttribute: () => {},
    querySelector: () => ({ disabled: false }),
  };
}

it.each([
  "mismatch",
  "server-rejected",
  "apply-failed",
  "connection-lost",
  "reply-lost",
  "success",
])(
  "distinguishes setup input failure from submitted apply uncertainty (%s)",
  async (scenario) => {
    const imported = importServerSetupReview(
      [
        "DEPLOYMENT_MODE=standalone",
        "AUTH_MODE=password",
        "PUBLIC_ORIGIN=https://renderer.example.test",
        "RENDERER_PUBLIC_URL=https://renderer.example.test",
        "DATABASE_PATH=/fixture/db",
        "STORAGE_ROOT=/fixture/storage",
        `RENDERER_IMAGE=sha256:${"a".repeat(64)}`,
      ].join("\n"),
    );
    const model = {
      ...imported,
      deployment: {
        ...imported.deployment,
        ingress: {
          format: 1,
          mode: "standalone",
          tlsProvider: "custom",
          accessScope: "local",
          listenAddress: "127.0.0.1",
          publicOrigin: "https://renderer.example.test",
        },
      },
    };
    const elements = new Map(
      [
        ...setupHtml.matchAll(/id="([^"]+)"/g),
        ["", "lan-interface"],
        ["", "lan-authority"],
      ].map((match) => [match[1] ?? "", element()]),
    );
    const get = (id: string) => {
      const found = elements.get(id);
      if (!found) throw new Error(`Missing ${id}`);
      return found;
    };
    let submitted = 0,
      applied = 0;
    const startup = vi.fn();
    get("setup-messages").textContent = setupMessages;
    runInNewContext(setupScript, {
      document: {
        querySelector: () => null,
        getElementById: get,
        createElement: element,
        documentElement: { lang: "ja" },
        addEventListener: () => {},
        removeEventListener: () => {},
        querySelectorAll: () => [],
        hidden: true,
      },
      URL,
      window: {
        scrollTo: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
      },
      setInterval: () => 0,
      clearTimeout: () => {},
      location: { hash: "#fixture" },
      history: { replaceState: () => {} },
      structuredClone,
      fetch: (
        path: string,
        { method, mode, referrerPolicy, redirect }: RequestInit,
      ) => {
        if (path === "/api/session")
          startup({ method, mode, referrerPolicy, redirect });
        if (path === "/api/apply") {
          submitted++;
          // The setup server checks the submitted inputs before it applies.
          const rejected = scenario === "server-rejected" && submitted === 1;
          if (rejected || scenario === "apply-failed")
            return Promise.resolve({
              ok: false,
              headers: new Headers(),
              status: 400,
              json: () =>
                Promise.resolve({
                  code: rejected
                    ? "INVALID_INITIAL_CREDENTIALS"
                    : "APPLY_FAILED_RECOVERY_MAY_BE_REQUIRED",
                  ...(rejected ? {} : { detail: "restoration failed" }),
                }),
            });
          if (scenario !== "connection-lost") applied++;
          if (scenario === "connection-lost" || scenario === "reply-lost")
            return Promise.reject(new Error("Fixture transport interruption"));
        }
        return Promise.resolve({
          ok: true,
          headers: new Headers({
            "X-Setup-Lifetime-Ms": "1800000",
            "X-Setup-Idle-Ms": "600000",
          }),
          json: () =>
            Promise.resolve(
              path === "/api/network"
                ? {
                    interfaces: [],
                    common: {
                      serverOrigin: "https://akebi.example.test",
                      lanDomain: "lan.example.test",
                      issuerId: "zerossl",
                    },
                  }
                : path === "/api/session"
                  ? { token: "fixture-token", csrf: "fixture-csrf" }
                  : path === "/api/preview"
                    ? {
                        review: model,
                        confirmation: "fixture-confirmation",
                        diff: [],
                        services: [],
                        sessions: [],
                      }
                    : { scope: "initial-prepared-host", review: model },
            ),
        });
      },
    });
    await vi.waitFor(() =>
      expect(get("title").textContent).toBe(setupTexts("ja").install),
    );
    expect(startup).toHaveBeenCalledExactlyOnceWith({
      method: "POST",
      mode: "same-origin",
      referrerPolicy: "same-origin",
      redirect: "error",
    });
    get("owner-password").value = "fixture-password";
    get("owner-confirm").value =
      scenario === "mismatch" ? "different" : "fixture-password";
    get("oidc-secret").value = "fixture-oidc-secret";
    get("tls-certificate").value = "fixture-certificate";
    get("tls-key").value = "fixture-private-key";
    const event = { preventDefault() {} };
    const dispatch = async (id: string, name: string) => {
      const handler = get(id).events.get(name);
      if (!handler) throw new Error(`Missing ${id} ${name}`);
      handler(event);
      await new Promise<void>((resolve) => setImmediate(resolve));
    };
    await dispatch("settings", "submit");
    await dispatch("settings", "submit");
    if (scenario !== "mismatch") await dispatch("settings", "submit");
    get("recover").hidden = true;
    await dispatch("apply", "click");
    if (scenario === "server-rejected") {
      expect(submitted).toBe(1);
      expect(applied).toBe(0);
      expect(get("status").textContent).toBe(
        setupTexts("ja").applyInputRejected,
      );
      expect(get("recover").hidden).toBe(true);
      expect(get("fields").disabled).toBe(false);
      expect(get("apply").disabled).toBe(false);
      expect(get("close").disabled).toBe(false);
      expect(get("confirmation").hidden).toBe(true);
      expect(get("owner-password").value).toBe("fixture-password");
      expect(get("oidc-secret").value).toBe("fixture-oidc-secret");
      expect(get("tls-key").value).toBe("fixture-private-key");
      // Correcting an input asks for a new review; the corrected inputs can
      // be applied once they have been reviewed again.
      get("owner-name").value = "Corrected owner";
      await dispatch("settings", "input");
      expect(get("confirmation").hidden).toBe(true);
      await dispatch("apply", "click");
      expect(submitted).toBe(1);
      await dispatch("settings", "submit");
      await dispatch("settings", "submit");
      expect(get("confirmation").hidden).toBe(false);
      expect(get("status").textContent).toBe(setupTexts("ja").reviewed);
      await dispatch("apply", "click");
      expect(submitted).toBe(2);
      expect(applied).toBe(1);
      expect(get("status").textContent).toBe(setupTexts("ja").applied);
      expect(get("owner-password").value).toBe("");
      expect(get("tls-key").value).toBe("");
    } else if (scenario === "mismatch") {
      expect(submitted).toBe(0);
      expect(get("owner-confirm")).toBeDefined();
      expect(get("confirmation").hidden).toBe(true);
      expect(get("fields").disabled).toBe(false);
      expect(get("apply").disabled).toBe(false);
      expect(get("close").disabled).toBe(false);
      expect(get("owner-password").value).toBe("fixture-password");
      expect(get("oidc-secret").value).toBe("fixture-oidc-secret");
      expect(get("tls-key").value).toBe("fixture-private-key");
      get("owner-confirm").value = "fixture-password";
      await dispatch("settings", "submit");
      await dispatch("settings", "submit");
      await dispatch("apply", "click");
      expect(submitted).toBe(1);
      expect(get("status").textContent).toBe(setupTexts("ja").applied);
    } else {
      expect(submitted).toBe(1);
      expect(applied).toBe(
        scenario === "connection-lost" || scenario === "apply-failed" ? 0 : 1,
      );
      expect(get("owner-password").value).toBe("");
      expect(get("tls-key").value).toBe("");
      if (scenario === "success")
        expect(get("status").textContent).toBe(setupTexts("ja").applied);
      else {
        expect(get("status").textContent).toContain("復旧ボタン");
        expect(get("status").textContent.includes("restoration failed")).toBe(
          scenario === "apply-failed",
        );
        expect(get("recover").hidden).toBe(false);
        expect(get("fields").disabled).toBe(true);
      }
    }
  },
);

it.each([
  { auth: "password", ingress: false },
  { auth: "oidc", ingress: false },
  { auth: "cloudflare-access", ingress: false },
  { auth: "password", ingress: true },
])(
  "initializes legacy ingress=null settings for $auth (HTTPS change: $ingress)",
  async ({ auth, ingress }) => {
    const cloudflare = auth === "cloudflare-access";
    const model = importServerSetupReview(
      [
        `DEPLOYMENT_MODE=${cloudflare ? "cloudflare" : "standalone"}`,
        `AUTH_MODE=${auth}`,
        "PUBLIC_ORIGIN=https://renderer.example.test",
        "RENDERER_PUBLIC_URL=https://renderer.example.test",
        "OIDC_ISSUER=https://identity.example.test/tenant",
        "OIDC_CLIENT_ID=fixture-renderer",
        "CLOUDFLARE_ACCESS_ISSUER=https://fixture.cloudflareaccess.com",
        `CLOUDFLARE_ADMIN_AUDIENCE=${"a".repeat(64)}`,
        `CLOUDFLARE_REMOTE_MCP_AUDIENCE=${"b".repeat(64)}`,
        "DATABASE_PATH=/fixture/db",
        "STORAGE_ROOT=/fixture/storage",
        `RENDERER_IMAGE=sha256:${"a".repeat(64)}`,
      ].join("\n"),
    );
    expect(model.deployment.ingress).toBeNull();
    const elements = new Map(
      [
        ...setupHtml.matchAll(/id="([^"]+)"/g),
        ["", "lan-interface"],
        ["", "lan-authority"],
      ].map((match) => [match[1], element()]),
    );
    const get = (id: string) => {
      const value = elements.get(id);
      if (!value) throw new Error(`Missing setup element ${id}`);
      return value;
    };
    get("setup-messages").textContent = setupMessages;
    runInNewContext(setupScript, {
      document: {
        querySelector: () => null,
        getElementById: get,
        createElement: element,
        documentElement: { lang: "ja" },
        addEventListener: () => {},
        removeEventListener: () => {},
        querySelectorAll: () => [],
        hidden: true,
      },
      URL,
      window: {
        scrollTo: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
      },
      setInterval: () => 0,
      clearTimeout: () => {},
      location: { hash: "#fixture-bootstrap" },
      history: { replaceState: () => {} },
      structuredClone,
      fetch: (path: string) =>
        Promise.resolve({
          ok: true,
          headers: new Headers({
            "X-Setup-Lifetime-Ms": "1800000",
            "X-Setup-Idle-Ms": "600000",
          }),
          json: () =>
            Promise.resolve(
              path === "/api/network"
                ? {
                    interfaces: [],
                    common: {
                      serverOrigin: "https://akebi.example.test",
                      lanDomain: "lan.example.test",
                      issuerId: "zerossl",
                    },
                  }
                : path === "/api/session"
                  ? { token: "fixture-token", csrf: "fixture-csrf" }
                  : {
                      scope: ingress
                        ? "ingress-prepared-host"
                        : "initial-prepared-host",
                      review: model,
                    },
            ),
        }),
    });
    await vi.waitFor(() =>
      expect(get("title").textContent).toBe(
        setupTexts("ja")[ingress ? "network" : "install"],
      ),
    );
    expect(get("owner-password").closest().hidden).toBe(
      ingress || auth !== "password",
    );
    expect(get("owner-subject").closest().hidden).toBe(
      ingress || auth === "password",
    );
    expect(get("oidc-secret").closest().hidden).toBe(
      ingress || auth !== "oidc",
    );
    expect(get("tls-key").closest().hidden).toBe(cloudflare);
    expect(get("credentials-heading").textContent).toBe(
      ingress ? "HTTPS証明書" : "管理者と認証情報",
    );
  },
);
