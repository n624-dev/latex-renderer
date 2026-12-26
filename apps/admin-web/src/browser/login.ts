import { recordSignIn } from "./login-link.js";
import { displayError } from "./errors.js";
import { safeLoginReturnTo } from "@latex-renderer/shared/login-redirect";
import { normalizeBrowserLoginConfiguration } from "./auth-configuration.js";
import { siteCopy } from "./site-copy.js";

async function installLogin(): Promise<void> {
  const methods = document.querySelector<HTMLElement>("#login-methods");
  const message = document.querySelector<HTMLElement>("#login-message");
  if (!methods || !message) return;
  const text = siteCopy();
  const query = new URLSearchParams(location.search);
  const target = safeLoginReturnTo(query.get("return_to") ?? "/app/");
  const expired = document.querySelector<HTMLElement>("#login-expired");
  if (expired && query.get("reason") === "expired") expired.hidden = false;
  const get = { credentials: "same-origin", cache: "no-store" } as const;
  const showError = (error: unknown) => {
    message.setAttribute("role", "alert");
    displayError(
      message,
      error instanceof Error && !(error instanceof TypeError)
        ? error.message
        : text("signInError", "ログインできませんでした。"),
    );
  };

  const request = async (
    url: string,
    init: RequestInit = get,
  ): Promise<unknown> => {
    const response = await fetch(url, init);
    const data = await response.text();
    let body: { error?: { message?: unknown } } | null;
    try {
      body = data ? (JSON.parse(data) as typeof body) : {};
    } catch {
      throw new Error(
        text("invalidResponse", "サーバーから不正な応答が返されました。"),
      );
    }
    if (!response.ok) {
      const description = body?.error?.message;
      throw new Error(
        typeof description === "string" && description
          ? description
          : text("signInError", "ログインできませんでした。"),
      );
    }
    return body;
  };

  function externalButton(label: string): HTMLButtonElement {
    const button = document.createElement("button");
    button.id = "external-login";
    if (!document.querySelector("#password-login"))
      button.className = "primary";
    button.type = "button";
    button.textContent = label;
    return button;
  }

  try {
    const response = await request("/auth/config");
    let config;
    try {
      config = normalizeBrowserLoginConfiguration(response);
    } catch (error) {
      showError(
        methods.dataset.configError
          ? new Error(methods.dataset.configError)
          : error,
      );
      return;
    }
    message.textContent = "";
    if (config.backend === "cloudflare-access") {
      const button = externalButton(
        text("cloudflareLogin", "Cloudflare Accessで続行"),
      );
      button.onclick = () => {
        if (button.disabled) return;
        button.disabled = true;
        message.textContent = "";
        void request("/auth/session")
          .then(() => {
            recordSignIn();
            location.replace(target);
          })
          .catch((error: unknown) => {
            showError(error);
            button.disabled = false;
          });
      };
      methods.append(button);
      return;
    }

    if (config.methods.some((method) => method.id === "password")) {
      const form = document.createElement("form");
      form.id = "password-login";

      const field = (label: string, settings: Partial<HTMLInputElement>) => {
        const wrapper = document.createElement("label");
        const caption = document.createElement("span");
        caption.textContent = label;
        const input = document.createElement("input");
        Object.assign(input, settings);
        input.required = true;
        wrapper.className = "field";
        input.className = "input";
        wrapper.append(caption, input);
        form.append(wrapper);
        return input;
      };
      const loginName = field(text("loginName", "ログイン名"), {
        name: "loginName",
        autocomplete: "username",
        minLength: 3,
        maxLength: 64,
      });
      const password = field(text("password", "パスワード"), {
        name: "password",
        type: "password",
        autocomplete: "current-password",
        minLength: 12,
        maxLength: 1024,
      });
      const submit = document.createElement("button");
      submit.type = "submit";
      submit.className = "primary";
      submit.textContent = text("signIn", "ログイン");
      form.append(submit);
      form.onsubmit = (event) => {
        event.preventDefault();
        if (submit.disabled) return;
        message.textContent = "";
        submit.disabled = true;
        void request("/auth/password/login", {
          ...get,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            loginName: loginName.value,
            password: password.value,
          }),
        })
          .then(() => {
            password.value = "";
            recordSignIn();
            location.replace(target);
          })
          .catch((error: unknown) => {
            showError(error);
            submit.disabled = false;
          });
      };
      methods.append(form);
      if (document.activeElement === document.body) loginName.focus();
    }
    const oidc = config.methods.find((method) => method.id === "oidc");
    if (oidc) {
      if (methods.childElementCount) {
        const separator = document.createElement("p");
        separator.className = "or";
        separator.textContent = text("or", "または");
        methods.append(separator);
      }
      const label = text("providerLogin", "{provider}でログイン").replace(
        "{provider}",
        () =>
          response && typeof response === "object" && !("methods" in response)
            ? (methods.dataset.provider ?? oidc.displayName)
            : oidc.displayName,
      );
      const button = externalButton(label);
      button.onclick = () =>
        location.assign(
          "/auth/oidc/start?return_to=" + encodeURIComponent(target),
        );
      methods.append(button);
    }
  } catch (error) {
    methods.replaceChildren();
    showError(error);
  }
}

void installLogin();
