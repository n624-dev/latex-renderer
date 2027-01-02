import { dateHtml } from "./format.js";
import { browserFetch, requestError } from "./request-error.js";
import { formatStatusTime } from "../status-time.js";
import { installPasswordField } from "./secret-field.js";
import { recordSignIn } from "./login-link.js";
import { displayError, displayNotice } from "./errors.js";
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
  const requestIntro = text(
    "requestIntro",
    "ログインはできましたが、利用登録がまだありません。申請すると、管理者の承認後に使えるようになります。",
  );
  const get = { credentials: "same-origin", cache: "no-store" } as const;
  const showError = (error: unknown) => {
    delete message.dataset.requestState;
    delete message.dataset.dated;
    message.setAttribute("role", "alert");
    displayError(
      message,
      error instanceof Error
        ? error.message
        : text("signInError", "ログインできませんでした。"),
    );
  };

  const request = async (
    url: string,
    init: RequestInit = get,
  ): Promise<unknown> => {
    const response = await browserFetch(url, init);
    const data = await response.text().catch(requestError);
    let body: { error?: { message?: unknown; code?: string } } | null;
    try {
      body = data ? (JSON.parse(data) as typeof body) : {};
    } catch {
      throw new Error(
        text("invalidResponse", "サーバーから不正な応答が返されました。"),
      );
    }
    if (!response.ok) {
      if (body?.error?.code === "IDENTITY_NOT_PROVISIONED") {
        query.set("request", "1");
        location.replace("/login/?" + query.toString());
        throw new Error(requestIntro);
      }
      const description = body?.error?.message;
      throw new Error(
        typeof description === "string" && description
          ? description
          : text("signInError", "ログインできませんでした。"),
      );
    }
    return body;
  };

  // The address only selects one of these messages.
  function externalFailure(reason: string | null) {
    switch (reason) {
      case "incomplete":
        return text(
          "signInIncomplete",
          "ログインは完了していません。もう一度お試しください。",
        );
      case "timeout":
        return text(
          "signInTimeout",
          "ログインの有効時間が過ぎました。もう一度お試しください。",
        );
      case "unavailable":
        return text(
          "signInUnavailable",
          "いまはログインできません。しばらくしてからもう一度お試しください。",
        );
      case "contact":
        return text(
          "signInContact",
          "ログインできませんでした。管理者に連絡してください。",
        );
      default:
        return undefined;
    }
  }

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
    const failure = externalFailure(query.get("reason"));
    if (failure) showError(new Error(failure));
    const oidc = config.methods.find((method) => method.id === "oidc");
    const oidcStart =
      "/auth/oidc/start?return_to=" + encodeURIComponent(target);
    if (query.get("request") === "1") {
      const present = (value: unknown) => {
        const { state, retryAt } = value as { state: string; retryAt?: string };
        const retry =
          typeof retryAt === "string" &&
          formatStatusTime(
            retryAt,
            document.documentElement.lang,
            undefined,
            "minute",
          );
        if (state === "linked") {
          location.replace("/login/?return_to=" + encodeURIComponent(target));
          return;
        }
        const heading = document.querySelector(".login-panel h1");
        const title = text("requestTitle", "利用申請");
        if (heading && heading.textContent !== title) {
          document.title = document.title.replace(
            text("signIn", "ログイン"),
            () => title,
          );
          heading.textContent = title;
        }
        message.setAttribute("role", "status");
        message.dataset.requestState = state;
        message.toggleAttribute("data-dated", state === "cooldown" && !!retry);
        methods.replaceChildren();
        if (state === "available") {
          displayNotice(message, "info", requestIntro);
          const button = externalButton(text("requestAccess", "利用を申請"));
          button.onclick = () => {
            button.disabled = true;
            void request("/auth/request", {
              ...get,
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
            })
              .then(present)
              .catch((error: unknown) => {
                button.disabled = false;
                showError(error);
              });
          };
          methods.append(button);
        } else if (state === "cooldown" && retry) {
          const description = document.createElement("span");
          description.innerHTML = dateHtml(retry, (date) =>
            text(
              "requestRetryAt",
              "申請は承認されませんでした。{date}から再申請できます。",
            ).replace("{date}", date),
          );
          displayError(message, description);
        } else {
          displayNotice(
            message,
            state === "waiting" ? "waiting" : "failure",
            state === "waiting"
              ? text(
                  "requestWaiting",
                  "申請を受け付けました。管理者の承認をお待ちください。承認されたら、もう一度ログインすると使えます。",
                )
              : state === "cooldown"
                ? text(
                    "requestDeclined",
                    "申請は承認されませんでした。必要な場合は管理者に連絡してください。",
                  )
                : text(
                    "requestFull",
                    "いまは申請を受け付けられません。しばらくしてからもう一度お試しください。",
                  ),
          );
        }
        if (oidc) {
          const other = document.createElement("button");
          other.type = "button";
          other.textContent = text(
            "requestOtherAccount",
            "別のアカウントでログイン",
          );
          other.onclick = () =>
            location.assign(oidcStart + "&prompt=select_account");
          methods.append(other);
        }
      };
      try {
        present(await request("/auth/request"));
        return;
      } catch (error) {
        showError(error);
        query.delete("request");
        history.replaceState(null, "", "/login/?" + query.toString());
      }
    }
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
        const wrapper = document.createElement("div");
        const caption = document.createElement("label");
        caption.textContent = label;
        const input = document.createElement("input");
        Object.assign(input, settings);
        input.id = caption.htmlFor = "login-" + input.name;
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
      password.setAttribute("autocapitalize", "none");
      password.setAttribute("autocorrect", "off");
      password.spellcheck = false;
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
      installPasswordField(password);
      if (document.activeElement === document.body) loginName.focus();
    }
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
      button.onclick = () => location.assign(oidcStart);
      methods.append(button);
    }
  } catch (error) {
    methods.replaceChildren();
    showError(error);
  }
}

void installLogin();
