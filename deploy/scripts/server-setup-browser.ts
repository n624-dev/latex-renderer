import {
  deliveryFeedback,
  deliveryConfirmation,
  type DeliveryRequest,
} from "../../packages/server-setup-core/src/delivery-review.mjs";
import {
  retentionCode,
  retentionWord,
  retentionOptions,
} from "../../packages/server-setup-core/src/retention-options.mjs";
import { requestError } from "../../apps/admin-web/src/browser/request-error.js";
import { installSecretField } from "../../apps/admin-web/src/browser/secret-field.js";
import { installPreferences } from "../../packages/setup-web/src/preferences.js";
import {
  startRefresh,
  setupActivity,
  setupDeadlines,
  patchReadout,
  setReadoutText,
} from "../../packages/client-core/src/browser-refresh.js";
import {
  openDialog,
  installDialogTriggers,
} from "../../apps/admin-web/src/browser/dialogs.js";
import {
  dateZone,
  archiveTime,
  formatBytes,
  formatDate,
} from "../../apps/admin-web/src/browser/format.js";
import { decorate } from "../../packages/setup-web/src/icons.js";
import type {
  LAN_HTTPS_COMMON,
  ServerIngressCredentials,
  ServerInitialCredentials,
  ServerSetupReview,
  ServerSetupSession,
  ServerSetupSettingValue,
  SetupHostSettings,
  SetupOwnerRequest,
  lanHttpsInterfaceChoices,
  setupSettingsDiff,
  setupSettingsView,
} from "../../packages/server-setup-core/src/index.mjs";
import type { setupTexts } from "./setup-messages.mjs";
import type {
  IngressPolicyAction,
  IngressPolicyView,
} from "./server-setup-web.mjs";
import type { RendererOutputStatus } from "./renderer-output-settings.mjs";
import {
  outputStatusFields,
  outputWarning,
} from "../../packages/server-setup-core/src/output-status-view.mjs";
import {
  settingOptionLabel,
  settingValue,
  showProxyContext,
} from "../../packages/server-setup-core/src/setting-display.mjs";
import { resourceFindingText } from "../../packages/server-setup-core/src/resource-finding-view.mjs";
import type { ResourceFinding } from "./host-resources.mjs";
import type {
  SetupBackupRequest,
  SetupBackupResult,
  SetupBackupReview,
} from "./server-setup-backup.mjs";

type Settings = Record<string, ServerSetupSettingValue | undefined>;
type Field = ReturnType<typeof setupSettingsView>[number] & {
  label: string;
  description: string;
  category: "network" | "authentication" | "runtime" | "idle";
  when: readonly (readonly [string, string | boolean])[];
  advanced: boolean;
  editable: boolean;
  scale: number;
  minimumEnabled?: number;
  draft?: ServerSetupSettingValue | undefined;
  unit?: string | undefined;
  overrideKey?: string | undefined;
};
type Control = {
  row: HTMLDivElement;
  input: HTMLInputElement | HTMLSelectElement;
  item: Field;
};
type Preparation = {
  methods: readonly SetupOwnerRequest["method"][];
  canStageSecretOnly: boolean;
};
type PreparationRequest = Omit<SetupOwnerRequest, "method" | "secretOnly"> & {
  method: string;
  secretOnly?: true;
};
type Status = Pick<
  Awaited<ReturnType<ServerSetupSession["status"]>>,
  "scope" | "review"
> & {
  prerequisites?: Record<string, number | string | boolean>;
  dashboard?: boolean;
  canInspectIngressPolicy?: boolean;
  fields?: Field[];
  inventory?: SetupHostSettings["inventory"];
  reuseTls?: boolean;
  backupRetention?: boolean;
};
type Overview = {
  hostname?: import("./server-setup-hostname.mjs").HostnameStatus;
  review: ServerSetupReview;
  expiresAt?: string | null;
  proxy?: string | null;
  managed?: boolean;
  pending?: boolean | null;
  recovery?: string | false | null;
  backup?: {
    latest: { archive: string; modifiedAt: string } | null;
    verified: boolean;
    automaticVerification?:
      "after_backup" | "waiting" | "no_key" | "disabled" | "unknown";
    verificationOutcome?: "failed" | "succeeded";
  } | null;
  agent?: {
    origin: string | null;
    active: boolean;
    enabled: boolean;
    failed: boolean;
    installed: boolean;
  } | null;
  diagnostics?: {
    services: { service: string; state: string }[] | null;
    credentials: { id: string; ready: boolean | null }[] | null;
    ownerReady: boolean | null;
    warnings: { code: string; setting?: string }[] | null;
    cloudflareExternalSteps?: string[];
  } | null;
};
type Preview = Pick<
  Awaited<ReturnType<ServerSetupSession["preview"]>>,
  "review" | "confirmation"
> & {
  diff: ReturnType<typeof setupSettingsDiff>;
  unchanged: boolean;
  services: string[];
  sessions: string[];
  credentialChanges?: string[];
  generatedConfigChanges?: string[];
  outputStorage?: RendererOutputStatus;
  tmpfsOutputWarning?: string;
  outputMemoryWarning?: string;
  resourceFindings?: ResourceFinding[];
  trustLoopbackProxy?: boolean;
  ownerPreparation:
    | (Pick<SetupOwnerRequest, "method"> & {
        ownerId?: string;
        revokesOwnerSessions: boolean;
        stagesOidcSecret: boolean;
      })
    | null;
  requirements: Preparation | null;
  optionalPreparation: Preparation | null;
  tls: boolean;
  cloudflare: boolean;
};
type Network = {
  interfaces: ReturnType<typeof lanHttpsInterfaceChoices>;
  common: typeof LAN_HTTPS_COMMON;
};
type PreviewRequest = {
  patch: Record<string, ServerSetupSettingValue>;
  credentials?: ServerIngressCredentials;
  preparation?: PreparationRequest;
};
type ApplyRequest = {
  confirmation: string;
  credentials?: ServerInitialCredentials;
};
type DeliveryChannel = import("./notification-settings.mjs").Channel;
// Older responses can omit versions. The web endpoint maps invalid versions to null.
type DeliveryReview = Omit<
  import("./setup-notifications.mjs").DeliveryReview,
  "versions"
> & {
  versions?: Record<DeliveryChannel, string | null>;
};
type SetupApi = {
  "/api/ingress-policy": [
    (
      | { operation: "status" | "cancel" }
      | { operation: "preview"; action: IngressPolicyAction }
      | {
          operation: "apply";
          action: IngressPolicyAction;
          confirmation: string;
        }
    ),
    (
      | (IngressPolicyView & { confirmation?: string })
      | { audit?: "recorded" | "failed" }
    ),
  ];
  "/api/notifications": [
    { action: "status" } | DeliveryRequest,
    DeliveryReview,
  ];
  "/api/session": [{ bootstrap: string }, { token: string; csrf: string }];
  "/api/status": [Record<string, never>, Status];
  "/api/section": [{ section: string }, Status];
  "/api/overview": [Record<string, never>, Overview];
  "/api/owners": [
    Record<string, never>,
    { id: string; name: string; login: string | null }[],
  ];
  "/api/points": [
    Record<string, never>,
    {
      pending: { id: string | null } | null;
      points: { id: string; createdAt: number; bytes: number }[];
      bytes: number;
    },
  ];
  "/api/relay-https": [
    { action: string; approval: string },
    {
      enabled: boolean;
      reachable: boolean;
      origin: string | null;
      issue?: string | null;
      error?: string;
      approval?: string;
      createIdentity?: boolean;
      offline?: boolean;
      units?: string[];
    },
  ];
  "/api/ticket-keys": [
    { action: string; kid: string; reason: string; approval: string },
    {
      error?: string;
      activeKid: string;
      kid?: string;
      approval?: string;
      units?: string[];
      verification: {
        kid: string;
        removable: boolean;
        removeAfter: string | null;
        revokedUntil: string | null;
      }[];
    },
  ];
  "/api/action": [{ action: string; value: string }, { ok: true }];
  "/api/terms": [
    { issuerId: string; provider: Record<string, unknown> },
    { href: string },
  ];
  "/api/continue": [Record<string, never>, { ok: true }];
  "/api/network": [Record<string, never>, Network];
  "/api/preview": [PreviewRequest, Preview];
  "/api/apply": [
    ApplyRequest,
    Awaited<ReturnType<ServerSetupSession["apply"]>>,
  ];
  "/api/recover": [
    { confirmation: "RECOVER" },
    Awaited<ReturnType<ServerSetupSession["recover"]>>,
  ];
  "/api/close": [Record<string, never>, { closed: boolean }];
  "/api/backup-retention": [SetupBackupRequest, SetupBackupResult];
};
type InputId =
  | "lan-invitation"
  | "deployment-user"
  | "oidc-secret"
  | "owner-name"
  | "owner-email"
  | "owner-login"
  | "owner-password"
  | "owner-confirm"
  | "owner-subject"
  | "prepare-id"
  | "prepare-login"
  | "prepare-password"
  | "prepare-confirm"
  | "prepare-subject"
  | "prepare-secret"
  | "prepare-secret-only"
  | "maxAgeDays"
  | "maxGenerations"
  | "maxTotalBytes";
type SetupElements = Record<InputId, HTMLInputElement> &
  Record<"setup-auth" | "prepare-method", HTMLSelectElement> &
  Record<"tls-certificate" | "tls-key", HTMLTextAreaElement> &
  Record<
    "apply" | "close" | "recover" | "backup-create" | "backup-confirm",
    HTMLButtonElement
  > & {
    fields: HTMLFieldSetElement;
    "backup-limits": HTMLFieldSetElement;
  };

function installSetup() {
  function el<Id extends string>(
    id: Id,
  ): Id extends keyof SetupElements ? SetupElements[Id] : HTMLElement;
  function el(id: string) {
    const element = document.getElementById(id);
    if (!element) throw new Error(`Missing setup element ${id}`);
    return element;
  }
  const onClick = (id: string, action: () => Promise<void> | void) => {
    el(id).addEventListener("click", () => {
      void action();
    });
  };
  const messages = JSON.parse(el("setup-messages").textContent) as ReturnType<
    typeof setupTexts
  >;
  const t = (key: string, values: Readonly<Record<string, string>> = {}) =>
    (messages[key] ?? key).replace(
      /\{(\w+)\}/g,
      (match, name: string) => values[name] ?? match,
    );
  const secrets = new Map<string, ReturnType<typeof installSecretField>>();
  for (const input of document.querySelectorAll<
    HTMLInputElement | HTMLTextAreaElement
  >("[data-secret]")) {
    const kind = input.dataset.secret ?? "Password";
    secrets.set(
      input.id,
      installSecretField(
        input,
        () => [t("show" + kind), t("hide" + kind)],
        decorate,
      ),
    );
  }
  function hideSecrets() {
    for (const field of secrets.values()) field.hide();
  }
  const bootstrap = location.hash.slice(1);
  history.replaceState(null, "", "/");
  let session: SetupApi["/api/session"][1] | undefined;
  let confirmation: string | null = null;
  let preview: Omit<Preview, "confirmation">;
  let state: Status;
  let initial: boolean, ingress: boolean;
  let invitationAuthority: string | undefined,
    initialProvider: string | undefined;
  let requirements: Preparation | null = null;
  let optionalPreparation: Preparation | null = null;
  let inventory: Network;
  let fields = new Map<string, Field>(),
    baseline: Settings = {},
    draft: Settings = {},
    controls = new Map<string, Control>();
  const serialized = (value: unknown) => JSON.stringify(value);
  const changed = (name: string) =>
    serialized(draft[name]) !== serialized(baseline[name]);
  const applicable = (item: Field) =>
    item.when.every(([name, value]) => draft[name] === value);
  const initialValue = (item: Field) =>
    item.draft ?? item.host ?? item.default ?? null;
  const lanPrefix = "ingress.lanHttps.";
  const provider = lanPrefix + "provider.provider";
  const address = "ingress.listenAddress";
  const networks = "ingress.allowedNetworks";
  const scope = "ingress.accessScope";
  const tls = "ingress.tlsProvider";
  const backend = "authentication.backend";
  const password = "authentication.passwordEnabled";
  const oidc = "authentication.oidcEnabled";
  const terms = lanPrefix + "termsAccepted";
  const ids: Readonly<Record<string, string>> = {
    [scope]: "network-scope",
    [provider]: "lan-provider",
    [lanPrefix + "provider.serverOrigin"]: "lan-server",
    [lanPrefix + "provider.lanDomain"]: "lan-domain",
    [lanPrefix + "issuerId"]: "lan-issuer",
    [lanPrefix + "provider.port"]: "lan-port",
    [lanPrefix + "provider.keylessFallback"]: "lan-fallback",
    [lanPrefix + "termsAccepted"]: "lan-terms",
  };
  // Keep the formatter on the text node. Replacing a message drops its old
  // formatter, and changing languages leaves inputs, icons and handlers intact.
  type Label = string | (() => string);
  const labels = new WeakMap<Node, () => string>();
  const datedLabels = new WeakMap<HTMLElement, () => void>();
  function datedLabel(
    element: HTMLElement,
    stamp: () => string,
    render: (date: string) => string,
  ) {
    const paint = () => {
      const date = stamp();
      setReadoutText(element, render(date), date);
    };
    paint();
    datedLabels.set(element, paint);
    element.dataset.dated = "";
  }
  const msg = (key: string) => () => t(key);
  function setText(element: HTMLElement, label: Label, background = false) {
    const value = typeof label === "string" ? label : label();
    if (background) {
      if (!patchReadout(element, value)) return false;
    } else element.textContent = value;
    if (element.firstChild && typeof label === "function")
      labels.set(element.firstChild, label);
    return true;
  }
  function add<K extends keyof HTMLElementTagNameMap>(
    parent: HTMLElement,
    tag: K,
    text?: Label,
  ) {
    const child = document.createElement(tag);
    if (text !== undefined) setText(child, text);
    parent.append(child);
    return child;
  }
  function option(
    select: HTMLSelectElement,
    value: string,
    name: Label = value,
  ) {
    const entry = add(select, "option", name);
    entry.value = value;
  }
  const status = (key: string, error?: unknown) => {
    if (!expired) setText(el("status"), () => withDetail(t(key), error));
  };
  const invalidate = () => {
    confirmation = null;
    el("confirmation").hidden = true;
  };
  const errorMessage = (error: unknown) =>
    error instanceof Error ? error.message : String(error);
  const withDetail = (message: string, error: unknown) =>
    error instanceof Error &&
    "detail" in error &&
    typeof error.detail === "string" &&
    error.detail
      ? `${message} ${error.detail}`
      : message;
  // The setup server answers 400 with this code when it checks the submitted
  // inputs before it starts to apply. It changes nothing and keeps the review.
  const inputRejectedBeforeApply = (error: unknown) =>
    error instanceof Error &&
    "status" in error &&
    error.status === 400 &&
    error.message === "INVALID_INITIAL_CREDENTIALS";
  const post = async <Path extends keyof SetupApi>(
    path: Path,
    body: SetupApi[Path][0],
  ): Promise<SetupApi[Path][1]> => {
    const sent = Date.now();
    const response = await fetch(path, {
      mode: "same-origin",
      // Inheriting no-referrer can send Origin: null on these POSTs.
      // Keep the server's exact Origin check and never follow redirects.
      referrerPolicy: "same-origin",
      redirect: "error",
      cache: "no-store",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(session
          ? {
              Authorization: "Bearer " + session.token,
              "X-CSRF-Token": session.csrf,
            }
          : {}),
      },
      body: JSON.stringify(body),
    }).catch(requestError);
    const received = Date.now();
    deadlines.observe(response.headers, working ? received : sent);
    const lifetime = response.headers.get("X-Setup-Lifetime-Ms");
    if (lifetime !== null)
      end = Math.min(end, (working ? received : sent) + Number(lifetime));
    const value: unknown = await response.json().catch(requestError);
    if (
      (path === "/api/apply" ||
        path === "/api/recover" ||
        path === "/api/ingress-policy") &&
      value &&
      typeof value === "object" &&
      "audit" in value &&
      value.audit === "failed"
    )
      setText(el("audit-warning"), msg("auditWriteFailed"));
    if (response.status === 403 && session) expire("SESSION_CLOSED");
    if (!response.ok)
      throw Object.assign(
        new Error(
          value &&
            typeof value === "object" &&
            "code" in value &&
            typeof value.code === "string" &&
            value.code
            ? value.code
            : "REQUEST_FAILED",
        ),
        {
          status: response.status,
          detail:
            value &&
            typeof value === "object" &&
            "detail" in value &&
            typeof value.detail === "string"
              ? value.detail
              : "",
        },
      );
    // Successful JSON comes from the same-origin setup server.
    return value as SetupApi[Path][1];
  };
  let language = document.documentElement.lang;
  const legend = document.createElement("p");
  legend.className = "tz help";
  el("title").after(legend);
  const deadlines = setupDeadlines();
  let end = Infinity,
    working = false,
    expired = false,
    started = 0;
  let refresh: ReturnType<typeof startRefresh> | undefined;
  let page = "start",
    step = 1,
    latest: Overview | undefined;
  let disconnected = false;
  let toolState: string | undefined;
  let lastCheck: number | undefined;
  function showDeadline() {
    const time = formatDate(end, language);
    setReadoutText(el("deadline"), t("webDeadline", { time }), time);
  }
  const lastRead = () => (lastCheck ? formatDate(lastCheck, language) : "—");
  let returnToBackup = false;
  let backupVisible = false;
  const open = (id: string, show = true) => {
    if (!expired || !show || ["title", "status", "outcome"].includes(id))
      el(id).hidden = !show;
  };
  const dialog = el("decision") as HTMLDialogElement;
  const activity = setupActivity(() => {
    if (session && !expired && !working)
      void post("/api/continue", {}).catch(() => {});
  });
  function expire(message: string) {
    if (expired) return;
    expired = true;
    latest = undefined;
    showHostname();
    hideSecrets();
    refresh?.stop();
    activity.cancel();
    session = undefined;
    confirmation = null;
    el("owners").replaceChildren();
    if (dialog.open) dialog.close();
    document
      .querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        "input,textarea",
      )
      .forEach((input) => {
        input.value = "";
      });
    for (const child of document.querySelectorAll<HTMLElement>("main > *"))
      child.hidden = true;
    open("title");
    open("status");
    open("close", false);
    setText(el("title"), msg("serverSettings"));
    setText(el("status"), msg(message));
    if (message !== "closed") {
      open("outcome");
      el("outcome").replaceChildren();
      command(el("outcome"), launch);
    }
  }
  const launch = "sudo n624-latex server setup --web";
  function tick() {
    if (!session || expired) return;
    const now = Date.now(),
      remaining = deadlines.remaining(now);
    if (now >= end || (!working && !remaining.ms)) {
      expire("SESSION_CLOSED");
      return;
    }
    if (working)
      el("elapsed").textContent = t("elapsedTime", {
        seconds: String(Math.floor((now - started) / 1000)),
      });
    open("expiry", !working && remaining.warning);
    open("continue", remaining.canContinue);
    if (remaining.warning) {
      const time = remaining.canContinue ? "" : formatDate(end, language);
      const warning = remaining.canContinue
        ? t("idleWarning")
        : t("finalWarning", { time });
      if (el("remaining").textContent !== warning)
        setReadoutText(el("remaining"), warning, time);
    }
  }
  function command(parent: HTMLElement, value: string) {
    const line = add(parent, "div");
    line.className = "cmd";
    const code = add(line, "code", value);
    code.tabIndex = 0;
    const copy = button(line, msg("copyCredential"), async () => {
      try {
        await navigator.clipboard.writeText(value);
        setText(note, msg("outputCheck-verified"));
      } catch {
        getSelection()?.selectAllChildren(code);
        setText(note, msg("operationFailed"));
      }
    });
    decorate(copy, "copy");
    const note = add(line, "small");
    note.setAttribute("role", "status");
  }
  function button(parent: HTMLElement, text: Label, run: () => unknown) {
    const button = add(parent, "button", text);
    button.type = "button";
    button.addEventListener("click", () => {
      void run();
    });
    return button;
  }
  type Decision = {
    rows: [Label, Label | { timestamp: number }][];
    help?: Label;
    question?: Label;
  };
  function ask(
    title: string,
    detail: Label | Decision,
    run?: () => unknown,
    cancel?: () => unknown,
  ) {
    if (dialog.open || expired) return;
    setText(
      el("question"),
      typeof detail === "object" && detail.question
        ? detail.question
        : msg(title),
    );
    const impact = el("impact");
    impact.replaceChildren();
    if (typeof detail === "object") {
      const list = add(impact, "dl");
      for (const [name, value] of detail.rows) {
        if (typeof value === "object") {
          add(list, "dt", name);
          add(add(list, "dd"), "time", () =>
            formatDate(value.timestamp, language),
          );
        } else labelRow(list, name, value);
      }
      if (detail.help) add(impact, "p", detail.help);
    } else add(impact, "p", detail);
    setText(el("confirm"), msg(title));
    el("confirm").className =
      title === "retire" || title === "ticketRemove"
        ? "danger solid"
        : "primary";
    open("confirm", Boolean(run));
    dialog.returnValue = "";
    dialog.addEventListener(
      "close",
      () => {
        if (
          dialog.returnValue === "confirm" &&
          !expired &&
          !el("confirm").hasAttribute("disabled")
        )
          void run?.();
        else if (!expired) void cancel?.();
      },
      { once: true },
    );
    el("confirm").removeAttribute("disabled");
    openDialog(dialog);
  }
  function screen(name: string, title: string) {
    hideSecrets();
    if (expired) return;
    if (page !== "progress") setText(el("audit-warning"), "");
    refresh?.stop();
    open("connection", false);
    if (page === "delivery") clearDelivery();
    if (name === "overview") latest = undefined;
    showHostname();
    page = name;
    for (const id of [
      "overview",
      "delivery",
      "tools",
      "environment",
      "settings",
      "scope",
      "confirmation",
      "recover",
      "backup-retention",
      "chatgpt-setup",
      "elapsed",
      "prerequisites",
    ])
      open(id, false);
    open(
      "home",
      (!initial && name !== "overview" && name !== "progress") ||
        (initial && (name === "agent" || name === "relayHttps")),
    );
    open("steps", initial);
    setText(el("title"), msg(title));
    el("problem").replaceChildren();
    el("recovery-log").replaceChildren();
    el("outcome").replaceChildren();
    status("");
    el("title").focus();
    window.scrollTo(0, 0);
  }
  function markStep(number: number) {
    step = number;
    Array.from(el("steps").children).forEach((item, i) => {
      if (i + 1 === number) item.setAttribute("aria-current", "step");
      else item.removeAttribute("aria-current");
    });
  }
  function edit(group: string, number = 1) {
    screen(
      group,
      initial ? "install" : group === "authentication" ? "signInMethod" : group,
    );
    markStep(number);
    open("settings");
    el("fields").disabled = false;
    const network = initial ? step === 1 : group === "network";
    const login = initial ? step === 2 : group === "authentication";
    const limits = initial ? step === 3 : group === "runtime";
    open("network-settings", network);
    open("certificates", network);
    open("authentication-settings", login);
    open("initial", initial && login);
    open("runtime-settings", limits);
    open("idle-settings", initial ? limits : group === "idle");
    open("environment", limits);
    open("prerequisites", initial && network && Boolean(state.prerequisites));
    open("scope", network);
    open("origin", network && !initial);
    open("back", !initial || step > 1);
    el("review").textContent = t(
      initial && step < 3 ? "next" : "reviewSettings",
    );
    if (login && !initial) void loadOwners();
    watch("return");
    if (network) loadTerms();
  }
  async function loadOwners() {
    if (!state.dashboard) return;
    const list = el("owners") as HTMLSelectElement;
    list.replaceChildren();
    open("owner-choice", false);
    showLabel("prepare-id", true);
    open("owner-command");
    try {
      const users = await post("/api/owners", {});
      if (page !== "authentication") return;
      option(list, "", msg("selectAnActiveOwner"));
      const names = users.map((user) =>
        [...new Set([user.name, user.login].filter(Boolean))].join(", "),
      );
      const counts = new Map<string, number>();
      for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
      users.forEach((user, index) => {
        const name = names[index];
        option(
          list,
          user.id,
          !name
            ? user.id
            : counts.get(name) === 1
              ? name
              : name + ", " + user.id,
        );
      });
      if (users.length) {
        list.value = el("prepare-id").value;
        if (list.selectedIndex < 0) return;
        open("owner-choice");
        showLabel("prepare-id", false);
        open("owner-command", false);
      }
    } catch {
      status("couldNotVerify");
    }
  }
  el("owners").addEventListener("change", () => {
    el("prepare-id").value = (el("owners") as HTMLSelectElement).value;
    invalidate();
  });
  let termsId = "",
    termsTimer: ReturnType<typeof setTimeout> | undefined;
  function loadTerms(retry = false) {
    const entry = controls.get(terms);
    if (!entry || !("checked" in entry.input)) return;
    const input = entry.input;
    const domain = draft[lanPrefix + "provider.lanDomain"];
    const id = entry.row.hidden
      ? ""
      : serialized([authority(), domain, draft[address]]);
    if (id === termsId && !retry) return;
    termsId = id;
    clearTimeout(termsTimer);
    entry.row.querySelector(".terms")?.remove();
    if (!id) return;
    input.disabled = true;
    const note = add(entry.row, "div", msg("connecting"));
    note.className = "terms";
    note.setAttribute("role", "status");
    if (retry) {
      note.tabIndex = -1;
      note.focus();
    }
    const issuerId = String(draft[lanPrefix + "issuerId"] ?? "");
    const serverOrigin = draft[lanPrefix + "provider.serverOrigin"];
    termsTimer = setTimeout(() => {
      void post("/api/terms", {
        issuerId,
        provider: {
          format: 1,
          provider: "akebi-local-acme",
          serverOrigin,
          lanDomain: domain,
          address: draft[address],
          port: draft[lanPrefix + "provider.port"] ?? 443,
          keylessFallback: false,
        },
      })
        .then(({ href }) => {
          if (id !== termsId || !note.isConnected) return;
          const url = new URL(href);
          if (url.protocol !== "https:" || url.username || url.password)
            throw new Error();
          note.replaceChildren();
          const link = add(
            note,
            "a",
            () =>
              t("terms") +
              " (" +
              (issuerId === "zerossl" ? "ZeroSSL" : issuerId) +
              ")",
          );
          link.href = url.href;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          input.disabled = !entry.item.editable;
          if (document.activeElement === note) link.focus();
        })
        .catch(() => {
          if (id !== termsId || !note.isConnected) return;
          setText(note, () => t("terms") + ": " + t("couldNotVerify"));
          note.className = "terms bad";
          note.append(" ");
          const again = button(note, msg("retry"), () => loadTerms(true));
          if (document.activeElement === note) again.focus();
        });
    }, 350);
  }
  function problem(key: string, field?: string) {
    const target = el("problem");
    target.replaceChildren();
    const message = msg(key);
    const input = field
      ? (controls.get(field)?.input ?? document.getElementById(field))
      : null;
    if (input) {
      if (input.nextElementSibling?.classList.contains("bad"))
        input.nextElementSibling.remove();
      const details = input.closest("details");
      if (details) details.open = true;
      input.setAttribute("aria-invalid", "true");
      const note = document.createElement("small");
      note.className = "bad";
      setText(note, message);
      input.after(note);
      input.addEventListener(
        "input",
        () => {
          note.remove();
          input.removeAttribute("aria-invalid");
        },
        { once: true },
      );
      const link = add(target, "a", message);
      link.href = "#" + input.id;
      input.focus();
    } else status(key);
    if (key === "PORT_BUSY") {
      const port =
        draft[tls] === "automatic"
          ? Number(draft[lanPrefix + "provider.port"])
          : Number(URL.parse(String(draft.publicOrigin))?.port || 443);
      if (Number.isSafeInteger(port))
        command(target, "sudo ss -ltnp 'sport = :" + String(port) + "'");
    }
  }
  function checkTerms() {
    const entry = controls.get(terms);
    // Already accepted terms remain valid for an unchanged issuer. A new
    // agreement always needs the actual terms link.
    if (
      entry &&
      !initial &&
      baseline[terms] &&
      draft[terms] &&
      !entry.input.dataset.edited &&
      !changed(lanPrefix + "issuerId") &&
      !changed(lanPrefix + "provider.serverOrigin")
    )
      return true;
    if (entry && !entry.row.hidden && (!draft[terms] || entry.input.disabled)) {
      problem("authorityTermsHelp", terms);
      return false;
    }
    return true;
  }
  function foreground(running: boolean) {
    working = running;
    el("close").disabled = running;
    if (running) {
      activity.cancel();
      refresh?.stop();
      started = Date.now();
      open("elapsed");
      tick();
    } else {
      open("elapsed", false);
      tick();
    }
  }
  function setOverviewAccess(data?: Overview) {
    // A setting without a summary still needs a current overview before it can open.
    const blocked = disconnected || !data || Boolean(data.recovery);
    for (const control of document.querySelectorAll<HTMLButtonElement>(
      '#overview button[id^="open-"]',
    ))
      control.disabled = blocked;
    el("recover").disabled = disconnected || !data;
    // A focused issue or selected command can defer rebuilding this section.
    const fix = el("issues").querySelector<HTMLButtonElement>("#proxy-fix");
    if (fix)
      fix.disabled =
        !data?.managed || data.proxy !== "REVERSE_PROXY_OUTDATED" || blocked;
  }
  function watch(mode: "overview" | "return" | "progress", backup = false) {
    refresh?.stop();
    if (!session || expired) return;
    disconnected = false;
    el("overview").classList.toggle("stale", false);
    if (page === "overview") setOverviewAccess();
    refresh = startRefresh({
      mode,
      headers: {
        Authorization: "Bearer " + session.token,
        "X-CSRF-Token": session.csrf,
      },
      sources: [
        {
          url: backup
            ? "/api/backup-status"
            : initial && page !== "agent" && page !== "relayHttps"
              ? "/api/status"
              : "/api/overview",
          change(value) {
            if (!value || typeof value !== "object") throw new Error();
            if (backup) {
              if (!("status" in value)) throw new Error();
              const result = value as SetupBackupResult;
              if (result.status === "awaiting-backup") {
                open(
                  "backup-create",
                  !["active", "activating"].includes(
                    result.backup?.active ?? "",
                  ),
                );
                if (result.backup) return backupWaiting(result.backup, true);
                return;
              }
              refresh?.stop();
              showBackup(result, {});
              return;
            }
            if (!("review" in value)) throw new Error();
            const incoming = value as Overview;
            if (page !== "overview") {
              if (
                (page === "agent" || page === "points") &&
                toolState !== undefined
              ) {
                if (
                  toolState !==
                  serialized(
                    page === "agent" ? incoming.agent : incoming.pending,
                  )
                ) {
                  status("SETTINGS_CHANGED");
                  for (const control of el("tools").querySelectorAll("button"))
                    control.disabled = true;
                  if (dialog.open) {
                    el("confirm").setAttribute("disabled", "");
                    add(el("impact"), "p", msg("SETTINGS_CHANGED"));
                  }
                }
                return;
              }
              if (serialized(incoming.review) !== serialized(state.review)) {
                status("SETTINGS_CHANGED");
                if (page === "review") {
                  confirmation = null;
                  el("apply").disabled = true;
                }
              }
              return;
            }
            return overview(incoming);
          },
        },
      ],
      event(event) {
        const { state: result, lastSuccess } = event;
        if (result === "forbidden" || result === "signed-out") {
          expire("SESSION_CLOSED");
          return;
        }
        disconnected =
          result === "offline" || result === "stale" || result === "conflict";
        el("overview").classList.toggle("stale", disconnected);
        el("connection").dataset.connection = result;
        open("connection", disconnected || result === "recovered");
        open("reconnect", disconnected);
        lastCheck = lastSuccess;
        datedLabel(el("last-read"), lastRead, (time) =>
          disconnected ? t("lost", { time }) : t("connectedAgain"),
        );
        if (
          page === "agent" ||
          page === "points" ||
          page === "ticketKeys" ||
          page === "httpsUpdates" ||
          page === "relayHttps"
        )
          el("tools").inert = disconnected;
        if (dialog.open && disconnected)
          el("confirm").setAttribute("disabled", "");
        if (result === "recovered")
          setTimeout(() => {
            if (!disconnected) open("connection", false);
          }, 4000);
        if (latest && page === "overview") overview(latest);
      },
    });
  }
  function labelRow(list: HTMLElement, name: Label, value: Label) {
    add(list, "dt", name);
    return add(list, "dd", value);
  }
  function update(
    parent: HTMLElement,
    key: string,
    value: string,
    icon?: string,
  ) {
    let row = document.getElementById("read-" + key);
    if (!row) {
      row = add(parent, "div");
      row.id = "read-" + key;
      if (parent.id === "checks") add(row, "strong", key);
      add(row, "span", value);
    }
    if (row.closest("details:not([open])")) return true;
    if (!patchReadout(row.querySelector("span") ?? row, value)) return false;
    if (icon && row.dataset.icon !== icon) {
      row.querySelector("svg")?.remove();
      row.dataset.icon = icon;
      decorate(row, icon);
    }
    return true;
  }
  el("checks")
    .closest("details")
    ?.addEventListener("toggle", () => {
      if (latest && page === "overview") overview(latest);
    });
  function showHostname(data?: Overview) {
    const box = el("hostname-return");
    const info = data?.hostname;
    const key = serialized([info, data?.recovery, disconnected, language]);
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    box.replaceChildren();
    box.hidden = !info;
    if (!data || !info) return;
    add(box, "h2", t("hostnameReturn"));
    if (disconnected) {
      add(box, "p", t("couldNotVerify"));
      return;
    }
    if (info.status === "unsupported") {
      add(box, "p", t("hostnameScope"));
      return;
    }
    if (info.status === "other") {
      add(box, "p", t("RECOVERY_REQUIRED"));
      return;
    }
    if (info.status === "recover" && data.recovery === "ingress") {
      add(box, "p", t("hostnameInterrupted"));
      command(box, "sudo n624-latex server config hostname recover");
      return;
    }
    if (
      (info.status === "review" || info.status === "unproven") &&
      typeof info.record === "boolean" &&
      data.recovery === false
    ) {
      add(box, "p", t(info.record ? "hostnameSaved" : "hostnameEmpty"));
      if (info.status === "review") {
        add(box, "p", t("hostnameTerminal"));
        command(box, "sudo n624-latex server config hostname change");
        if (info.record)
          command(box, "sudo n624-latex server config hostname return");
        return;
      }
    } else if (info.status === "unavailable")
      labelRow(add(box, "dl"), t(info.evidence), t("couldNotVerify"));
    else add(box, "p", t("couldNotVerify"));
    if (
      info.status === "unproven" ||
      (info.status === "unavailable" && info.unproven)
    )
      add(box, "p", t("hostnameUnproven"));
  }
  const credentialLabels = new Map([
    ["password-pepper", "passwordAuthentication"],
    ["oidc-client-secret", "oidcClientSecret"],
    ["https-certificate", "httpsCertificate"],
    ["https-private-key", "privateKey"],
  ]);
  function overview(data: Overview) {
    const previous = latest;
    latest = data;
    showHostname(data);
    const {
      diagnostics: diag,
      backup,
      agent,
      expiresAt,
      proxy,
      recovery,
    } = data;
    const { authentication, ingress: gateway } = data.review.deployment;
    const origin = authentication.deployment.publicOrigin,
      auth = authentication.authentication;
    const login =
      auth.backend === "native"
        ? auth.oidcEnabled
          ? auth.passwordEnabled
            ? t("passwordAndOidc")
            : "OIDC"
          : t("password")
        : "Cloudflare Access";
    const network = gateway
      ? optionLabel(scope, gateway.accessScope)
      : authentication.deployment.mode === "cloudflare"
        ? "Cloudflare"
        : t("couldNotVerify");
    const cert = gateway ? optionLabel(tls, gateway.tlsProvider) : "—";
    const checks = el("checks"),
      issues = el("issues"),
      readings = el("readings");
    let ok = true;
    const pending = Boolean(recovery);
    const attention: (string | [string, string, string?])[] = [];
    const unknown = t("couldNotVerify");
    const services = new Map<string, string>();
    for (const { service, state } of diag?.services ?? []) {
      const label =
        state === "running"
          ? t("running")
          : state === "idle"
            ? t("standbyStartsOnRequest")
            : state === "unavailable"
              ? t("healthStopped")
              : state === "starting"
                ? t("connecting")
                : unknown;
      services.set(service, label);
      if (state === "unavailable") attention.push([service, label]);
    }
    for (const { id, ready } of diag?.credentials ?? []) {
      const key = credentialLabels.get(id);
      const name = key ? t(key) : id;
      services.set(
        name,
        ready === null
          ? unknown
          : t(ready ? "outputCheck-verified" : "needsAttention"),
      );
      if (ready === false) attention.push([name, t("needsAttention")]);
    }
    services.set(
      t("owner"),
      diag?.ownerReady == null
        ? unknown
        : t(diag.ownerReady ? "outputCheck-verified" : "needsAttention"),
    );
    if (diag?.ownerReady === false)
      attention.push([t("owner"), t("needsAttention")]);
    if (pending) attention.unshift(t("RECOVERY_REQUIRED"));
    if (data.pending) attention.push([t("points"), t("outputCheck-pending")]);
    if (agent?.failed)
      attention.push([t("optionalChatGptConnection"), t("operationFailed")]);
    if (proxy === "REVERSE_PROXY_OUTDATED") attention.push(t("proxyOld"));
    const expiry = expiresAt ? Date.parse(expiresAt) : NaN;
    if (expiry < Date.now() + 7 * 86400000) {
      const stamp = formatDate(expiresAt, language);
      attention.push([
        t("httpsCertificate"),
        t(expiry <= Date.now() ? "expired" : "expires") + " " + stamp,
        stamp,
      ]);
    }
    const verification =
      backup?.automaticVerification === "unknown"
        ? unknown
        : backup?.automaticVerification === "no_key"
          ? t("backupNoKey")
          : backup?.verificationOutcome === "failed"
            ? t("backup_verification_failed")
            : backup?.verified
              ? t("backupKeepVerified")
              : backup?.automaticVerification === "waiting"
                ? t("backupVerificationWaiting")
                : backup?.automaticVerification === "after_backup"
                  ? t("outputCheck-pending")
                  : t("healthUnverified");
    if (backup?.latest && backup.verificationOutcome === "failed")
      attention.push([t("retentionLatestLocalBackup"), verification]);
    for (const warning of diag?.warnings ?? []) {
      if (warning.setting)
        attention.push([
          t(fields.get(warning.setting)?.label ?? warning.setting),
          t("databaseSource"),
        ]);
      else
        attention.push(
          resourceFindingText(
            { ...warning, code: warning.code.toLowerCase() },
            t,
          ),
        );
    }
    if (diag?.cloudflareExternalSteps?.length)
      attention.push(t("cloudflareSetupImpact"));
    if (proxy === "REVERSE_PROXY_UNKNOWN" || proxy === null)
      attention.push([t("proxyStatus"), unknown]);
    const partial =
      !diag?.services ||
      !diag.credentials ||
      !diag.warnings ||
      !backup ||
      backup.automaticVerification === "unknown" ||
      !agent ||
      data.pending == null ||
      !expiresAt ||
      !proxy ||
      proxy === "REVERSE_PROXY_UNKNOWN" ||
      [...services.values()].includes(unknown) ||
      recovery === null;
    const health = attention.length
      ? t("needsAttention") + " (" + String(attention.length) + ")"
      : partial
        ? unknown
        : t("healthy");
    if (
      !update(
        el("health"),
        "summary",
        health,
        disconnected
          ? "info"
          : attention.length || partial
            ? "warning"
            : "success",
      )
    )
      ok = false;
    el("health").className = "lead";
    const summary: Record<string, string> = {
      publicUrl: origin,
      networkExposure: network,
      ...(gateway?.mode === "standalone"
        ? { listenAddress: gateway.listenAddress || "—" }
        : {}),
      signInMethod: login,
      httpsCertificate: cert,
      expires: expiresAt ? formatDate(expiresAt, language) : unknown,
      retentionLatestLocalBackup: backup?.latest
        ? formatDate(
            archiveTime(backup.latest.archive) ?? backup.latest.modifiedAt,
            language,
          )
        : backup
          ? t("notSet")
          : unknown,
    };
    for (const [key, value] of Object.entries(summary)) {
      if (!document.getElementById("read-" + key)) {
        add(readings, "dt", t(key));
        const dd = add(readings, "dd");
        dd.id = "read-" + key;
      }
      const field = el("read-" + key);
      if (key === "retentionLatestLocalBackup") {
        if (!field.childElementCount) {
          add(field, "span");
          add(field, "p");
        }
        const values = [value, backup?.latest ? verification : ""];
        for (const [index, child] of Array.from(field.children).entries()) {
          if (
            child instanceof HTMLElement &&
            !patchReadout(child, values[index] ?? "")
          )
            ok = false;
        }
      } else if (!patchReadout(field, value)) ok = false;
    }
    open(
      "https-policy",
      Boolean(state.canInspectIngressPolicy) &&
        authentication.deployment.mode === "standalone",
    );
    setOverviewAccess(data);
    const hints = {
      relayHttps: origin,
      delivery: new Intl.ListFormat(language).format(["Webhook", "SMTP"]),
      ticketKeys: t("ticketHelp"),
      network: network + "\n" + cert,
      authentication: login,
      agent: agent
        ? agent.origin
          ? agent.origin + "\n" + t(agent.active ? "running" : "healthStopped")
          : t("notSet")
        : unknown,
      points:
        data.pending == null
          ? unknown
          : t(data.pending ? "outputCheck-pending" : "outputCheck-verified"),
    };
    for (const [key, value] of Object.entries(hints))
      if (!patchReadout(el("hint-" + key), value)) ok = false;
    for (const [key, label] of services) {
      if (
        !update(
          checks,
          key,
          label,
          label === unknown
            ? "info"
            : label === t("healthStopped") || label === t("needsAttention")
              ? "warning"
              : "success",
        )
      )
        ok = false;
    }
    for (const row of checks.querySelectorAll<HTMLElement>("[id]"))
      if (!services.has(row.id.slice(5)))
        ok = update(checks, row.id.slice(5), unknown, "info") && ok;
    open(
      "recover",
      pending &&
        (recovery !== "ingress" ||
          !data.hostname ||
          data.hostname.status === "other"),
    );
    const issueKey = serialized([
      attention,
      origin,
      data.managed,
      disconnected,
      pending,
    ]);
    if (issues.dataset.key !== issueKey) {
      if (
        issues.dataset.key &&
        window.scrollY > 0 &&
        !disconnected &&
        !dialog.open
      )
        return false;
      if (
        dialog.open ||
        issues.contains(document.activeElement) ||
        getSelection()?.containsNode(issues, true)
      ) {
        if (
          dialog.open &&
          previous &&
          serialized(previous) !== serialized(data)
        ) {
          el("confirm").setAttribute("disabled", "");
          add(el("impact"), "p", msg("SETTINGS_CHANGED"));
        }
        return false;
      }
      issues.dataset.key = issueKey;
      issues.replaceChildren();
      let warnings: HTMLElement | undefined;
      for (const message of attention) {
        if (typeof message === "string") {
          add(issues, "p", message);
          warnings = undefined;
        } else {
          const row = labelRow(
            (warnings ??= add(issues, "dl")),
            message[0],
            message[1],
          );
          if (message[2]) setReadoutText(row, message[1], message[2]);
        }
      }
      for (const item of diag?.services ?? [])
        if (item.state === "unavailable")
          command(issues, "sudo systemctl status " + item.service);
      if (expiresAt && expiry < Date.now() + 7 * 86400000)
        command(issues, "sudo systemctl status latex-renderer-ingress");
      if (
        diag?.ownerReady === false ||
        proxy === "REVERSE_PROXY_UNKNOWN" ||
        proxy === null
      )
        command(issues, "sudo n624-latex server config status");
      if (proxy === "REVERSE_PROXY_OUTDATED") {
        if (data.managed && !pending) {
          const fix = button(issues, t("proxyFix"), () =>
            ask("proxyFix", msg("servicesStopBrieflyToApplyThe"), rebuild),
          );
          fix.id = "proxy-fix";
          fix.disabled = disconnected;
        } else if (!data.managed) {
          add(issues, "p", "DEPLOYMENT.md");
          add(issues, "p", "deploy/reverse-proxy/");
        }
      }
      if (URL.parse(origin)?.protocol === "https:") {
        const link = add(issues, "a", t("openAdmin"));
        link.href = origin + "/admin/";
        link.target = "_blank";
        link.rel = "noreferrer";
      }
    }
    return ok;
  }
  async function rebuild() {
    try {
      refresh?.stop();
      const info = await post("/api/section", { section: "network" });
      render(info);
      const value = await post("/api/preview", { patch: {}, credentials: {} });
      if (
        !value.confirmation ||
        value.unchanged ||
        value.diff.length ||
        value.credentialChanges?.length ||
        value.generatedConfigChanges?.join() !== "nginx"
      )
        throw new Error();
      screen("progress", "proxyFix");
      foreground(true);
      await post("/api/apply", { confirmation: value.confirmation });
      const after = await post("/api/overview", {});
      if (after.proxy !== "ok") throw new Error();
      screen("done", "proxyFix");
      status("outputCheck-verified");
    } catch (error) {
      screen("done", "proxyFix");
      status(
        errorMessage(error) === "RESTORED" ? "restored" : "operationFailed",
      );
      showLog(el("outcome"));
    } finally {
      foreground(false);
    }
  }
  const journal = "sudo journalctl -u 'latex-renderer-*' -n 50";
  function showLog(parent: HTMLElement) {
    add(parent, "p", msg("recoveryLog"));
    command(parent, journal);
  }
  async function home() {
    if (returnToBackup) {
      returnToBackup = false;
      screen("done", "install");
      markStep(5);
      open("chatgpt-setup");
      open("backup-retention", backupVisible);
      if (backupVisible && el("backup-limits").hidden) await backupReview({});
      return;
    }
    refresh?.stop();
    el("owners").replaceChildren();
    clearPreparation();
    clearInvitation();
    clearInitialProviderCredentials();
    for (const id of [
      "tls-key",
      "tls-certificate",
      "owner-password",
      "owner-confirm",
    ] as const)
      el(id).value = "";
    invalidate();
    try {
      render(await post("/api/section", { section: "home" }));
      screen("overview", "serverSettings");
      open("overview");
      open("environment");
      watch("overview");
    } catch {
      status("couldNotVerify");
    }
  }
  el("home").addEventListener("click", () => void home());
  for (const group of ["network", "authentication", "runtime", "idle"]) {
    onClick("open-" + group, async () => {
      refresh?.stop();
      try {
        if (
          group === "network" &&
          latest?.review.deployment.authentication.deployment.mode ===
            "cloudflare"
        ) {
          screen("network", "network");
          setText(
            el("status"),
            () => t("modeFixed") + " " + t("cloudflareSetupImpact"),
          );
          open("tools");
          el("tools").textContent =
            latest.review.deployment.authentication.deployment.publicOrigin;
          watch("return");
          return;
        }
        render(await post("/api/section", { section: group }));
        edit(group);
      } catch {
        status("couldNotVerify");
        watch("overview");
      }
    });
  }
  function actions(parent: HTMLElement) {
    const group = add(parent, "div");
    group.className = "actions";
    return group;
  }
  function action(
    parent: HTMLElement,
    key: string,
    value: () => string,
    detail: Label | Decision,
  ) {
    const title = key === "stop" ? "pause" : key;
    const trigger = button(parent, msg(title), () => {
      const target = value();
      if (key === "register") {
        const url = URL.parse(target);
        if (url?.protocol !== "https:" || url.origin !== target) {
          status("invalidSettings");
          parent.querySelector("input")?.focus();
          return;
        }
      }
      ask(
        title,
        typeof detail === "string" ? () => target + " " + t(detail) : detail,
        async () => {
          foreground(true);
          parent.inert = true;
          open("home", false);
          try {
            await post("/api/action", { action: key, value: target });
            await tools(key === "acknowledge" ? "points" : "agent");
            status("outputCheck-verified");
          } catch {
            status("operationFailed");
            command(
              el("problem"),
              key === "acknowledge"
                ? "sudo n624-latex server recovery status"
                : "sudo systemctl status latex-renderer-public-mcp-agent",
            );
            watch("return");
          } finally {
            foreground(false);
            parent.inert = false;
            open("home");
          }
        },
      );
    });
    if (key === "retire") trigger.className = "danger";
  }

  let deliveryStatus: DeliveryChannel | undefined;
  function clearDeliveryFeedback(channel: DeliveryChannel) {
    const feedback = el("feedback-" + channel);
    feedback.hidden = true;
    setText(feedback, "");
    if (deliveryStatus === channel) {
      deliveryStatus = undefined;
      status("");
    }
  }
  function reportDelivery(channel: DeliveryChannel, label: Label) {
    if (expired || page !== "delivery") return;
    deliveryStatus = channel;
    const feedback = el("feedback-" + channel);
    setText(feedback, label);
    feedback.hidden = false;
    setText(el("status"), label);
  }
  function clearDelivery() {
    clearDeliveryFeedback("webhook");
    clearDeliveryFeedback("smtp");
    (el("notify-connection") as HTMLSelectElement).selectedIndex = 0;
    for (const field of el("delivery").querySelectorAll("input")) {
      if (field.type === "checkbox") field.checked = false;
      else field.value = "";
    }
    hideSecrets();
  }
  function showDelivery(review: DeliveryReview, updated?: DeliveryChannel) {
    if (!updated) clearDelivery();
    for (const channel of ["webhook", "smtp"] as const) {
      // Saving or testing one channel must not discard the other draft.
      if (updated && channel !== updated) continue;
      const enabled = review[channel].length > 0;
      const expectedId = review.saved[channel];
      setText(
        el("state-" + channel),
        () =>
          t(enabled ? "enabled" : "disabled") +
          (expectedId ? " (ID " + expectedId + ")" : ""),
      );
      const fields = review.fields[channel].map((key) => ({
        key,
        input: el("notify-" + key) as HTMLInputElement | HTMLSelectElement,
      }));
      for (const { input } of fields) {
        input.value = "";
        input.oninput = input.onchange = null;
      }
      const choices = el("kinds-" + channel);
      choices.replaceChildren();
      const checkboxes = review.kinds.map((kind) => {
        const label = add(choices, "label");
        const checkbox = add(label, "input");
        add(label, "span", msg(kind));
        checkbox.type = "checkbox";
        checkbox.value = kind;
        checkbox.checked = review[channel].includes(kind);
        return checkbox;
      });
      const hasDestination = () =>
        fields.some(
          ({ input }) => input.value !== "" || input.validity.badInput,
        );
      const actions = el("actions-" + channel);
      actions.replaceChildren();
      const hint = el("save-first-" + channel);
      hint.hidden = true;
      setText(hint, () =>
        t("deliverySaveFirst", { apply: t("applyTheseSettings") }),
      );

      const section = el("delivery-" + channel);
      section.oninput = section.onchange = () => clearDeliveryFeedback(channel);

      function updateTest(trigger: HTMLButtonElement) {
        const dirty =
          hasDestination() ||
          checkboxes.some(
            (box) => box.checked !== review[channel].includes(box.value),
          );
        trigger.disabled = dirty;
        hint.hidden = !dirty;
        if (dirty) trigger.setAttribute("aria-describedby", hint.id);
        else trigger.removeAttribute("aria-describedby");
        return !dirty;
      }

      for (const action of ["set", "test", "disable"] as const) {
        if (!enabled && action !== "set") continue;
        const title =
          action === "set"
            ? "applyTheseSettings"
            : action === "test"
              ? "deliveryTest"
              : "deliveryDisable";
        const trigger = button(actions, msg(title), () => {
          if (action === "test" && !updateTest(trigger)) return;
          const expectedVersion = review.versions?.[channel];
          if (!expectedVersion)
            return reportDelivery(channel, msg("SETTINGS_CHANGED"));
          const request: DeliveryRequest = {
            action,
            channel,
            expectedId,
            expectedVersion,
            locale: language,
          };
          if (action === "set") {
            request.kinds = review.kinds.filter(
              (_, index) => checkboxes[index]?.checked,
            );
            if (!request.kinds.length) {
              reportDelivery(channel, msg("invalidSettings"));
              return;
            }
            if (hasDestination()) {
              const destination: Record<string, unknown> = {};
              for (const { key, input } of fields) {
                destination[key] =
                  key === "port" ? Number(input.value) : input.value;
              }
              request.destination = destination;
            } else if (!enabled) {
              reportDelivery(channel, msg("invalidSettings"));
              return;
            }
          }
          const confirmation = deliveryConfirmation(review, request, t);
          if (!confirmation)
            return reportDelivery(channel, msg("invalidSettings"));
          hideSecrets();
          ask(title, confirmation, async () => {
            if (action === "test" && !updateTest(trigger)) return;
            clearDeliveryFeedback(channel);
            foreground(true);
            el("delivery").inert = true;
            open("home", false);
            try {
              const result = await post("/api/notifications", request);
              if (expired || page !== "delivery") return;
              // A test changes only the queue marker. Keep the reviewed controls
              // intact and require a matching acknowledgement before reporting it.
              if (action === "test") {
                if (
                  !expectedId ||
                  result.saved[channel] !== expectedId ||
                  result.versions?.[channel] !== expectedVersion ||
                  !Array.isArray(result[channel]) ||
                  !result[channel].length
                )
                  return reportDelivery(channel, () =>
                    deliveryFeedback(channel, action, "unknown", t),
                  );
              } else showDelivery(result, channel);
              reportDelivery(channel, () =>
                deliveryFeedback(channel, action, "accepted", t),
              );
            } catch (error) {
              if (errorMessage(error) === "SETTINGS_CHANGED")
                return reportDelivery(channel, msg("SETTINGS_CHANGED"));
              // A lost reply or REQUEST_FAILED can follow a successful write.
              const rejected =
                error instanceof Error &&
                "status" in error &&
                ((error.status === 400 &&
                  error.message === "INVALID_REQUEST") ||
                  (error.status === 409 && error.message === "SESSION_BUSY") ||
                  (error.status === 413 &&
                    error.message === "REQUEST_TOO_LARGE"));
              reportDelivery(channel, () =>
                deliveryFeedback(
                  channel,
                  action,
                  rejected ? "rejected" : "unknown",
                  t,
                ),
              );
            } finally {
              foreground(false);
              el("delivery").inert = false;
              open("home");
            }
          });
        });
        if (action === "test") {
          const update = () => {
            updateTest(trigger);
          };
          for (const input of [
            ...checkboxes,
            ...fields.map(({ input }) => input),
          ]) {
            input.oninput = input.onchange = update;
          }
          update();
        }
      }
    }
  }
  onClick("open-delivery", async () => {
    screen("delivery", "delivery");
    try {
      const review = await post("/api/notifications", { action: "status" });
      if (page !== "delivery" || expired) return;
      showDelivery(review);
      open("delivery");
    } catch {
      status("couldNotVerify");
    }
  });
  async function httpsUpdates(target: HTMLElement) {
    const path = "/api/ingress-policy";
    const retry = () => tools("httpsUpdates");
    function failed(error: unknown) {
      if (page !== "httpsUpdates" || expired) return;
      target.replaceChildren();
      status(
        errorMessage(error) === "SETTINGS_CHANGED"
          ? "SETTINGS_CHANGED"
          : "couldNotVerify",
      );
      button(actions(target), msg("retry"), retry);
    }
    const view = await post(path, { operation: "status" }).catch(failed);
    if (page !== "httpsUpdates" || expired || !view || !("status" in view))
      return;
    const rows: [Label, Label][] = [
      [msg("currentStatus"), msg("httpsPolicy-" + view.status)],
    ];
    if (view.templateVersion)
      rows.push(
        [msg("httpsTemplate"), view.templateVersion],
        ["Nginx", "/etc/latex-renderer/ingress-nginx.conf"],
      );
    const list = add(target, "dl");
    for (const [label, value] of rows) labelRow(list, label, value);
    if (view.actions.length) add(target, "p", msg("httpsPolicyEffect"));
    const group = actions(target);
    async function apply(action: IngressPolicyAction, confirmation: string) {
      foreground(true);
      open("home", false);
      target.inert = true;
      try {
        const result = await post(path, {
          operation: "apply",
          action,
          confirmation,
        });
        await tools("httpsUpdates", "hostDone");
        if ("audit" in result && result.audit === "failed")
          setText(el("audit-warning"), msg("auditWriteFailed"));
      } catch (error) {
        failed(error);
      } finally {
        target.inert = false;
        open("home");
        foreground(false);
      }
    }
    async function cancel() {
      group.inert = true;
      try {
        await post(path, { operation: "cancel" });
      } catch (error) {
        failed(error);
      } finally {
        group.inert = false;
      }
    }
    for (const action of view.actions) {
      const title = "httpsPolicy-" + action;
      const trigger = button(group, msg(title), async () => {
        group.inert = true;
        try {
          const plan = await post(path, { operation: "preview", action });
          if (page !== "httpsUpdates" || expired || !trigger.isConnected)
            return;
          if (
            !("status" in plan) ||
            !plan.confirmation ||
            plan.status !== view.status ||
            plan.templateVersion !== view.templateVersion
          )
            return status("SETTINGS_CHANGED");
          const confirmation = plan.confirmation;
          ask(
            title,
            { rows, help: msg("httpsPolicyEffect") },
            () => apply(action, confirmation),
            cancel,
          );
        } catch (error) {
          if (trigger.isConnected) failed(error);
        } finally {
          group.inert = false;
        }
      });
    }
    button(group, msg("retry"), retry);
    watch("return");
  }
  async function tools(name: string, notice?: string) {
    screen(name, name === "agent" ? "optionalChatGptConnection" : name);
    if (notice) status(notice);
    const target = el("tools");
    target.replaceChildren();
    target.inert = false;
    open("tools");
    toolState = undefined;
    try {
      if (name === "httpsUpdates") {
        await httpsUpdates(target);
        return;
      }
      if (name === "relayHttps") {
        const path = "/api/relay-https";
        const state = await post(path, { action: "status", approval: "" });
        if (page !== name) return;
        if (state.error) return status(state.error);
        const details = add(target, "dl");
        labelRow(
          details,
          msg("relayHttps"),
          msg(state.enabled ? "enabled" : "disabled"),
        );
        labelRow(details, msg("publicUrl"), state.origin ?? msg("notSet"));
        add(target, "p", msg(state.issue ?? "relayReady"));
        const action = state.enabled ? "disable" : "enable";
        const title = state.enabled ? "relayDisable" : "relayEnable";
        const group = actions(target);
        if (state.enabled || state.reachable)
          button(group, msg(title), async () => {
            try {
              const plan = await post(path, { action, approval: "" });
              if (page !== name) return;
              const approval = plan.approval;
              if (!approval) return status(plan.error ?? "SETTINGS_CHANGED");
              const rows: [Label, Label][] = [
                [msg("publicUrl"), plan.origin ?? msg("notSet")],
                [
                  msg("details"),
                  msg(
                    plan.offline
                      ? "relayOffline"
                      : plan.createIdentity
                        ? "relayCreate"
                        : "relayKeep",
                  ),
                ],
              ];
              if (!plan.offline)
                rows.push([
                  msg("ticketServices"),
                  (plan.units ?? []).join(", ") || msg("notSet"),
                ]);
              ask(title, { rows }, async () => {
                target.inert = true;
                foreground(true);
                open("home", false);
                try {
                  const result = await post(path, { action, approval });
                  if (result.error) return status(result.error);
                  await tools(
                    name,
                    result.offline ? "relayOffline" : undefined,
                  );
                } catch {
                  status("ticketRecover");
                } finally {
                  foreground(false);
                  target.inert = false;
                  open("home");
                }
              });
            } catch {
              status("operationFailed");
            }
          });
        button(group, msg("retry"), () => tools(name));
        watch("return");
        return;
      }
      if (name === "ticketKeys") {
        const state = await post("/api/ticket-keys", {
          action: "status",
          kid: "",
          reason: "",
          approval: "",
        });
        if (page !== name) return;
        if (state.error) {
          status(state.error);
          return;
        }
        labelRow(add(target, "dl"), msg("currentSigningKey"), state.activeKid);
        for (const key of ["ticketHelp", "ticketWait", "ticketLeak"])
          add(target, "p", msg(key));
        const reason = add(add(target, "label", msg("ticketReason")), "input");
        reason.required = true;
        reason.maxLength = 500;
        function control(parent: HTMLElement, action: string, kid: string) {
          const title = kid ? "ticketRemove" : "rotate";
          return button(parent, msg(kid ? "ticketDelete" : title), async () => {
            if (!reason.reportValidity()) return;
            const request = {
              action,
              kid,
              reason: reason.value.trim(),
              approval: "",
            };
            try {
              const plan = await post("/api/ticket-keys", request);
              if (page !== name) return;
              const approval = plan.approval;
              if (!approval) {
                status(plan.error ?? "operationFailed");
                return;
              }
              ask(
                title,
                {
                  rows: [
                    [msg("currentSigningKey"), plan.activeKid],
                    [msg("affectedKey"), plan.kid || kid || msg("notSet")],
                    [msg("ticketReason"), request.reason],
                    [
                      msg("ticketServices"),
                      (plan.units ?? []).join(", ") || msg("notSet"),
                    ],
                  ],
                  help: msg("ticketHelp"),
                },
                async () => {
                  target.inert = true;
                  foreground(true);
                  open("home", false);
                  try {
                    const result = await post("/api/ticket-keys", {
                      ...request,
                      approval,
                    });
                    if (result.error) {
                      status(result.error);
                      return;
                    }
                    await tools(name);
                    status(
                      action === "rotate" ? "ticketRotated" : "ticketRemoved",
                    );
                  } catch {
                    status("ticketRecover");
                  } finally {
                    foreground(false);
                    target.inert = false;
                    open("home");
                  }
                },
              );
            } catch {
              status("operationFailed");
            }
          });
        }
        control(target, "rotate", "");
        for (const key of state.verification) {
          const row = add(target, "div");
          row.className = "ticket-key";
          const nameLabel = add(row, "span");
          const stamp = key.revokedUntil || key.removeAfter;
          if (stamp)
            datedLabel(
              nameLabel,
              () => formatDate(stamp, language),
              (time) =>
                key.kid +
                " " +
                t(key.revokedUntil ? "revokeTicket" : "ticketRemove") +
                " " +
                time,
            );
          else nameLabel.textContent = key.kid + " ";
          if (key.removable) {
            nameLabel.id = "verification-key-" + key.kid;
            control(row, "remove", key.kid).setAttribute(
              "aria-describedby",
              nameLabel.id,
            );
          }
        }
        watch("return");
        return;
      }
      if (name === "points") {
        const { pending, points, bytes } = await post("/api/points", {});
        if (page !== name) return;
        toolState = serialized(Boolean(pending));
        watch("return");
        for (const point of points) {
          const row = add(target, "dl");
          labelRow(row, msg("pointCreated"), () =>
            formatDate(point.createdAt, language),
          ).className = "nowrap";
          labelRow(
            row,
            msg("status"),
            msg(
              pending?.id === point.id
                ? "outputCheck-pending"
                : "recoveryClear",
            ),
          );
          labelRow(row, msg("pointSize"), formatBytes(point.bytes));
        }
        labelRow(add(target, "dl"), msg("pointTotal"), formatBytes(bytes));
        if (!pending && !points.length)
          add(target, "p", msg("outputCheck-verified"));
        if (pending) {
          add(target, "p", msg("pointWarning"));
          const selected = points.find((point) => point.id === pending.id);
          if (pending.id)
            action(
              target,
              "acknowledge",
              () => String(pending.id),
              selected
                ? {
                    rows: [
                      [msg("pointCreated"), { timestamp: selected.createdAt }],
                    ],
                    help: msg("pointWarning"),
                  }
                : () => t("points") + "\n" + t("pointWarning"),
            );
        }
        return;
      }
      const { agent } = await post("/api/overview", {});
      if (page !== name) return;
      if (!agent || !agent.installed) throw new Error();
      toolState = serialized(agent);
      watch("return");
      if (agent.origin) {
        const value = () => agent.origin ?? "";
        const details = add(target, "dl");
        labelRow(details, msg("relay"), value);
        labelRow(
          details,
          msg("service"),
          msg(
            agent.failed
              ? "operationFailed"
              : agent.active
                ? "running"
                : "healthStopped",
          ),
        );
        labelRow(
          details,
          msg("start"),
          msg(agent.enabled ? "enabled" : "disabled"),
        );
        if (agent.failed)
          command(
            target,
            "sudo systemctl status latex-renderer-public-mcp-agent",
          );
        const group = actions(target);
        if (!agent.active) action(group, "start", value, "start");
        action(group, "rotate", value, "rotateHelp");
        if (agent.active || agent.enabled)
          action(group, "stop", value, "stopHelp");
        action(group, "retire", value, "retireHelp");
      } else {
        const label = add(target, "label", msg("relay"));
        const input = add(label, "input");
        input.type = "url";
        input.required = true;
        action(target, "register", () => input.value, "register");
      }
    } catch {
      status("couldNotVerify");
    }
  }
  for (const name of [
    "agent",
    "points",
    "ticketKeys",
    "relayHttps",
    "httpsUpdates",
  ])
    onClick("open-" + name, () => tools(name));
  onClick("setup-relay", () => {
    returnToBackup = initial;
    backupVisible = !el("backup-retention").hidden;
    return tools("relayHttps");
  });
  onClick("register-agent", () => {
    returnToBackup = initial;
    backupVisible = !el("backup-retention").hidden;
    return tools("agent");
  });

  function format(
    item: Field | undefined,
    value: ServerSetupSettingValue | undefined,
  ) {
    return settingValue(item, value, t, language, formatBytes);
  }
  const currentValues = new Map<
    string,
    { element: HTMLElement; value: ServerSetupSettingValue }
  >();
  function metadata(parent: HTMLElement, item: Field) {
    const ids: string[] = [];
    const input = controls.get(item.name)?.input;
    if (
      input instanceof HTMLInputElement &&
      item.unit === "bytes" &&
      item.scale === 1
    ) {
      const hint = add(parent, "small");
      hint.id = `bytes-${item.name}`;
      ids.push(hint.id);
      const updateHint = () => {
        const bytes = input.valueAsNumber;
        hint.textContent =
          input.validity.valid && Number.isSafeInteger(bytes) && bytes >= 1024
            ? formatBytes(bytes)
            : "";
        hint.hidden = !hint.textContent;
      };
      updateHint();
      input.addEventListener("input", updateHint);
      input.addEventListener("change", updateHint);
    }
    if (item.description) {
      // Both project controls share one note in the retention group.
      const shared = item.description === "projectPinningHelp";
      const id = shared ? "project-pinning-help" : `description-${item.name}`;
      if (
        !shared ||
        !parent.parentElement?.querySelector("#project-pinning-help")
      )
        add(parent, "small", msg(item.description)).id = id;
      ids.push(id);
    }
    const { minimum, maximum } = item;
    if (
      minimum !== undefined &&
      maximum !== undefined &&
      maximum < Number.MAX_SAFE_INTEGER
    ) {
      const range = add(parent, "small", () => {
        const start =
          item.minimumEnabled === undefined
            ? item.unit === "bytes"
              ? formatBytes(minimum)
              : String(minimum / item.scale)
            : `${minimum}, ${item.minimumEnabled}`;
        return t("allowedValues") + " " + start + "–" + format(item, maximum);
      });
      range.id = `range-${item.name}`;
      ids.push(range.id);
    }
    if (ids.length) input?.setAttribute("aria-describedby", ids.join(" "));
    if (!initial && item.effective != null && item.effective !== "") {
      const element = add(
        parent,
        "small",
        () => t("currentValue") + " " + format(item, item.effective),
      );
      element.className = "current-value";
      currentValues.set(item.name, { element, value: item.effective });
    }
  }
  function overrideWarning(item: Field) {
    return t("overrideWarning", {
      command: `n624-latex admin system config reset ${item.overrideKey} --reason "Use host value" --yes`,
    });
  }
  function optionLabel(name: string, value: string) {
    return settingOptionLabel(name, value, t);
  }
  function setting(parent: HTMLElement, item: Field) {
    const { name } = item;
    const row = add(parent, "div");
    row.className = "setting";
    const label = add(row, "label", () => {
      const unit = item.unit;
      if (
        !name.startsWith("operator.") ||
        item.label === "shortageLimit" ||
        !unit ||
        unit === "count" ||
        unit === "%"
      )
        return t(item.label);
      const suffix =
        unit === "bytes"
          ? "B"
          : new Intl.NumberFormat(language, {
              style: "unit",
              unit: unit.slice(0, -1),
              unitDisplay: "short",
            })
              .formatToParts(1)
              .find((part) => part.type === "unit")?.value;
      return suffix ? `${t(item.label)} (${suffix})` : t(item.label);
    });
    const input = add(
      label,
      item.values && item.type === "string" ? "select" : "input",
    );
    input.id = ids[name] ?? `setting-${name}`;
    if (!("checked" in input)) {
      if (name !== "backupSchedule" && !retentionOptions(name))
        option(input, "", msg("selectAnOption"));
      for (const value of (item.values ?? []).filter(
        (value) => value !== "cloudflare" || name !== tls,
      ))
        option(input, value, () => optionLabel(name, value));
    } else {
      input.type =
        item.type === "integer"
          ? "number"
          : item.type === "boolean"
            ? "checkbox"
            : "text";
      if (item.type === "integer") {
        if (item.minimum !== undefined)
          input.min = String(item.minimum / item.scale);
        if (item.maximum !== undefined)
          input.max = String(item.maximum / item.scale);
        input.step = item.multipleOf
          ? String(item.multipleOf / item.scale)
          : item.scale === 1
            ? "1"
            : "any";
      }
      if (item.type === "string[]") {
        input.placeholder = item.values?.join(", ") ?? "";
      }
    }
    controls.set(name, { row, input, item });
    write(name);
    metadata(row, item);
    const update = () => {
      const value = input.value.trim();
      if (name === "publicOrigin" || name === terms)
        input.dataset.edited = "true";
      draft[name] =
        item.type === "boolean" && "checked" in input
          ? retentionOptions(name)
            ? Number(input.checked)
            : input.checked
          : value === ""
            ? null
            : item.type === "integer"
              ? Number(value) * item.scale
              : item.type === "string[]"
                ? value.split(",").map((entry) => entry.trim())
                : (retentionCode(name, value) ?? value);
      if (
        name === "deploymentMode" &&
        value === "standalone" &&
        draft[tls] === "cloudflare"
      ) {
        set(scope, "local");
        set(address, "127.0.0.1");
        set(tls, "custom");
      }
      if (
        name === "deploymentMode" &&
        value === "standalone" &&
        draft[backend] === "cloudflare-access"
      ) {
        draft[backend] = "native";
        draft[password] = true;
        draft[oidc] = false;
      }
      if (name === scope) {
        if (value !== "lan") {
          set(address, value === "local" ? "127.0.0.1" : "0.0.0.0");
          set(tls, "custom");
        } else if (baseline[scope] === "lan") {
          set(address, baseline[address]);
          set(tls, baseline[tls]);
        } else {
          set(address, null);
          set(tls, "custom");
        }
      }
      if (
        name === lanPrefix + "provider.serverOrigin" ||
        name === lanPrefix + "issuerId"
      ) {
        set(terms, false);
      }
      settingsChanged();
    };
    input.addEventListener("input", update);
    input.addEventListener("change", update);
  }
  function write(name: string) {
    const control = controls.get(name);
    if (!control) return;
    const { item, input } = control;
    const value = draft[name];
    if (item.type === "boolean" && "checked" in input)
      input.checked = value === true || value === 1;
    else if (item.type === "integer")
      input.value = typeof value === "number" ? String(value / item.scale) : "";
    else
      input.value =
        typeof value === "object" && value !== null
          ? value.join(", ")
          : (retentionWord(name, value) ?? String(value ?? ""));
  }
  function set(name: string, value: Settings[string]) {
    draft[name] = value;
    write(name);
  }
  function lanShortcuts(parent: HTMLElement, authority = false) {
    const label = add(
      parent,
      "label",
      msg(authority ? "certificateServer" : "lanInterface"),
    );
    const select = add(label, "select");
    select.id = authority ? "lan-authority" : "lan-interface";
    if (authority) {
      option(select, "common", msg("sharedServer"));
      option(select, "custom", msg("selfHostedOrCustomServer"));
      select.value =
        draft[lanPrefix + "provider.serverOrigin"] ===
        inventory.common.serverOrigin
          ? "common"
          : "custom";
      select.addEventListener("change", () => {
        if (select.value === "common") {
          set(
            lanPrefix + "provider.serverOrigin",
            inventory.common.serverOrigin,
          );
          set(lanPrefix + "provider.lanDomain", inventory.common.lanDomain);
          set(lanPrefix + "issuerId", inventory.common.issuerId);
        }
        set(terms, false);
        settingsChanged();
      });
    } else {
      option(select, "", msg("selectAnOption"));
      for (const entry of inventory.interfaces)
        option(select, entry.address, () =>
          new Intl.ListFormat(language, { type: "unit" }).format([
            entry.interfaceName,
            entry.address,
            entry.network,
          ]),
        );
      select.value =
        inventory.interfaces.find((entry) => entry.address === draft[address])
          ?.address ?? "";
      select.addEventListener("change", () => {
        const entry = inventory.interfaces.find(
          ({ address: ip }) => ip === select.value,
        );
        if (entry) {
          set(address, entry.address);
          set(networks, [entry.network]);
          settingsChanged();
        }
      });
    }
  }
  function showLabel(id: string, show: boolean) {
    if (!show) secrets.get(id)?.hide();
    const label = el(id).closest<HTMLElement>("label, [data-secret-row]");
    if (label) label.hidden = !show;
  }
  const authority = () =>
    serialized([
      draft[lanPrefix + "provider.serverOrigin"],
      draft[lanPrefix + "issuerId"],
    ]);
  function clearInvitation() {
    secrets.get("lan-invitation")?.hide();
    el("lan-invitation").value = "";
    invitationAuthority = undefined;
  }
  function authChoice(values: Settings) {
    return values[backend] === "cloudflare-access"
      ? values[backend]
      : values[oidc]
        ? values[password]
          ? "both"
          : "oidc"
        : "password";
  }
  function clearInitialProviderCredentials() {
    secrets.get("oidc-secret")?.hide();
    for (const id of ["owner-subject", "oidc-secret"] as const)
      el(id).value = "";
  }
  function sync() {
    if (invitationAuthority !== authority()) clearInvitation();
    if (initial) {
      const selected = serialized([
        authChoice(draft),
        draft["authentication.oidc.issuer"],
        draft["authentication.oidc.clientId"],
        draft["authentication.issuer"],
      ]);
      if (initialProvider !== selected) clearInitialProviderCredentials();
      initialProvider = selected;
    }
    for (const [name, { element, value }] of currentValues) {
      const entered = name === backend ? authChoice(draft) : draft[name];
      element.hidden =
        fields.get(name)?.type === "percent" && typeof value === "number"
          ? Number(entered) === value
          : serialized(entered) === serialized(value);
    }
    const standalone = draft.deploymentMode === "standalone";
    const automatic = draft[scope] === "lan" && draft[tls] === "automatic";
    for (const [name, { row, input, item }] of controls) {
      row.hidden = !applicable(item) || (name === "publicOrigin" && automatic);
      if (name !== terms || row.hidden || !termsId)
        input.disabled = row.hidden || !item.editable;
      if (name === tls) {
        const automaticOption = input.querySelector<HTMLOptionElement>(
          'option[value="automatic"]',
        );
        if (automaticOption) automaticOption.disabled = draft[scope] !== "lan";
      }
    }
    if (initial || ingress) {
      const lan = standalone && draft[scope] === "lan";
      showLabel("lan-interface", lan);
      showLabel("lan-authority", lan && automatic);
    }
    const accessOption = el("setup-auth").querySelector<HTMLOptionElement>(
      'option[value="cloudflare-access"]',
    );
    if (accessOption) accessOption.disabled = standalone;
    el("setup-auth").value = authChoice(draft);
    for (const id of ["owner-name", "owner-email", "deployment-user"])
      showLabel(id, initial);
    const auth = state.review.deployment.authentication.authentication;
    const ownsPassword = fields.size
      ? draft[backend] === "native" && Boolean(draft[password])
      : auth.backend === "native" && auth.passwordEnabled;
    const ownsOidc = fields.size
      ? draft[backend] === "native" && Boolean(draft[oidc])
      : auth.backend === "native" && auth.oidcEnabled;
    for (const id of ["owner-login", "owner-password", "owner-confirm"])
      showLabel(id, initial && ownsPassword);
    showLabel("owner-subject", initial && !ownsPassword);
    showLabel("oidc-secret", initial && ownsOidc);
    const localTls = fields.size
      ? standalone && !automatic
      : state.review.deployment.authentication.deployment.mode === "standalone";
    for (const id of ["tls-certificate", "tls-key"])
      showLabel(id, (initial || ingress) && localTls);
    el("reuse-tls").hidden = !(state.reuseTls && localTls);
    showLabel(
      "lan-invitation",
      (initial || ingress) && standalone && automatic,
    );
    if (page === "network" || (page === "install" && step === 1)) loadTerms();
    syncPreparation();
  }
  function openPreparation(options: Preparation, optional = false) {
    requirements = options;
    const select = el("prepare-method");
    select.replaceChildren();
    for (const method of options.methods)
      option(select, method, () => optionLabel(backend, method));
    setText(
      el("prepare-prompt"),
      msg(optional ? "optionalOwnerPreparation" : "ownerRequired"),
    );
    el("cancel-prepare").hidden = !optional;
    syncPreparation();
  }
  function syncPreparation() {
    el("prepare-owner").hidden = !requirements;
    if (!requirements) return;
    const method = el("prepare-method").value;
    const secretOnly =
      method === "oidc" &&
      requirements.canStageSecretOnly &&
      el("prepare-secret-only").checked;
    showLabel(
      "prepare-secret-only",
      method === "oidc" && requirements.canStageSecretOnly,
    );
    for (const id of ["prepare-login", "prepare-password", "prepare-confirm"])
      showLabel(id, method === "password");
    showLabel("prepare-subject", method !== "password" && !secretOnly);
    showLabel("prepare-secret", method === "oidc");
  }
  function settingsChanged() {
    invalidate();
    requirements = null;
    clearPreparation();
    sync();
  }
  function clearPreparation() {
    for (const id of [
      "prepare-id",
      "prepare-login",
      "prepare-password",
      "prepare-confirm",
      "prepare-subject",
      "prepare-secret",
    ] as const) {
      secrets.get(id)?.hide();
      el(id).value = "";
    }
    el("prepare-secret-only").checked = false;
    (el("owners") as HTMLSelectElement).value = "";
  }
  function runtimeGroup(name: string) {
    if (name.startsWith("backup")) return "backups";
    if (/draft/i.test(name)) return "web_DRAFT_PREVIEW_RETENTION_HOURS";
    if (
      name === "operator.keepPreviewRuntimes" ||
      /Retention/.test(name) ||
      retentionOptions(name)
    )
      return "retentionGroup";
    if (/Svg|svg/.test(name)) return "SVG";
    if (
      /Upload|Extracted|Zip|FileCount$|sourceTree/.test(name) &&
      !name.includes("Output")
    )
      return "uploadGroup";
    if (/Memory|Swap|Psi|jobTimeout|rendererImage/.test(name))
      return "memoryGroup";
    if (/Output|output|Log/.test(name)) return "outputGroup";
    if (/Queue|Storage|admission|resourceShortage/.test(name))
      return "queueGroup";
    return "serviceGroup";
  }
  function render(value: Status) {
    termsId = "";
    state = value;
    initial = state.scope === "initial-prepared-host";
    ingress = state.scope === "ingress-prepared-host";
    currentValues.clear();
    fields = new Map(
      (state.fields ?? []).map((item) => [
        item.name,
        {
          ...item,
          category:
            initial && item.name === "rendererImage"
              ? "runtime"
              : item.category,
        },
      ]),
    );
    draft = Object.fromEntries(
      [...fields].map(([name, item]) => [name, initialValue(item)]),
    );
    baseline = { ...draft };
    if ((initial || ingress) && !state.review.deployment.ingress) {
      draft[scope] = "local";
      draft[tls] = "custom";
    }
    controls = new Map();
    el("network-settings").hidden = !(initial || ingress);
    el("authentication-settings").hidden = ingress;
    el("initial").hidden = !(initial || ingress);
    el("recover").hidden = true;
    el("scope").textContent = initial
      ? t("initialScope")
      : t("modeFixed") + " " + t("ingressScope");
    setText(
      el("credentials-heading"),
      msg(ingress ? "httpsCertificate" : "administratorAndCredentials"),
    );
    el("origin").textContent =
      state.review.deployment.authentication.deployment.publicOrigin;
    const containers = {
      network: el("network-fields"),
      authentication: el("authentication-fields"),
      runtime: el("limits"),
      idle: el("idle-fields"),
    };
    for (const parent of Object.values(containers)) parent.replaceChildren();
    el("authentication-metadata").replaceChildren();
    const authField = fields.get(backend);
    if (authField && !ingress)
      metadata(el("authentication-metadata"), {
        ...authField,
        host: authChoice(baseline),
        effective: authChoice(baseline),
        default: "password",
        values: [
          "password",
          "oidc",
          "both",
          ...(draft.deploymentMode === "cloudflare"
            ? ["cloudflare-access"]
            : []),
        ],
      });
    if (initial || ingress) {
      lanShortcuts(containers.network);
      lanShortcuts(containers.network, true);
    }
    for (const [category, parent] of Object.entries(containers)) {
      const items = [...fields.values()].filter(
        (item) =>
          item.category === category &&
          (item.editable ||
            (category === "network" &&
              (initial || ingress) &&
              item.name === "publishAdminApiUrl")) &&
          ![backend, password, oidc].includes(item.name),
      );
      if (category === "runtime") {
        for (const key of [
          "queueGroup",
          "uploadGroup",
          "memoryGroup",
          "outputGroup",
          "SVG",
          "backups",
          "retentionGroup",
          "web_DRAFT_PREVIEW_RETENTION_HOURS",
          "serviceGroup",
        ]) {
          const group = items.filter((item) => runtimeGroup(item.name) === key);
          if (!group.length) continue;
          const details = add(parent, "details");
          details.dataset.group = key;
          const summary = add(details, "summary");
          add(summary, "span", msg(key));
          decorate(summary, "disclose");
          const overridden = group.some((item) => item.override !== null);
          const changed = group.some(
            (item) =>
              item.host !== null &&
              serialized(item.host) !== serialized(item.default),
          );
          details.open =
            overridden || changed || (!initial && key === "queueGroup");
          add(
            summary,
            "small",
            msg(
              overridden
                ? "databaseSource"
                : changed
                  ? "hostSource"
                  : "defaultValue",
            ),
          );
          for (const item of group) setting(details, item);
        }
        continue;
      }
      for (const item of items.filter(({ advanced }) => !advanced))
        setting(parent, item);
      const advanced = items.filter((item) => item.advanced);
      if (advanced.length) {
        const details = add(parent, "details");
        decorate(add(details, "summary", msg("advancedSettings")), "disclose");
        details.open = advanced.some(
          (item) =>
            item.host !== null &&
            serialized(item.host) !== serialized(item.default),
        );
        for (const item of advanced) setting(details, item);
      }
    }
    el("inventory").replaceChildren();
    if (state.inventory?.length) {
      const list = add(el("inventory"), "ul");
      list.className = "attributes";
      const byEnvironment = new Map(
        [...fields.values()].map((item) => [
          item.environment ?? item.name,
          item,
        ]),
      );
      for (const [key, name] of Object.entries({
        DEPLOYMENT_MODE: "deploymentMode",
        AUTH_BACKEND: backend,
        INGRESS_ACCESS_SCOPE: scope,
        INGRESS_TLS_PROVIDER: tls,
        INGRESS_LAN_PROVIDER: provider,
      })) {
        const field = fields.get(name);
        if (field) byEnvironment.set(key, field);
      }
      for (const row of state.inventory) {
        const field = byEnvironment.get(row.environment);
        const li = add(list, "li");
        add(li, "span", `${row.environment} (${row.file})`);
        const effective = add(li, "span");
        add(effective, "small", () => t("effectiveValue") + " ");
        add(effective, "span", () =>
          row.secret ? t("redacted") : format(field, row.effective),
        );
        const source = add(li, "span");
        add(source, "small", () => t("settingSource") + " ");
        add(
          source,
          "span",
          row.source === "default" ? msg("defaultValue") : row.source,
        );
        const info = add(li, "div");
        const values = add(info, "dl");
        labelRow(values, msg("defaultValue"), () => format(field, row.default));
        for (const [channel, items] of Object.entries(row.changes))
          labelRow(values, channel.toUpperCase(), items.join(", ") || "—");
        if (
          field?.overrideKey &&
          field.override !== null &&
          field.override !== field.host
        )
          add(info, "p", () => overrideWarning(field)).className =
            "setting-warning";
        add(
          info,
          "small",
          msg(
            field?.name === "operator.keepPreviewRuntimes"
              ? field.description
              : field && retentionOptions(field.name)
                ? field.label
                : row.reason,
          ),
        );
      }
    }
    sync();
  }
  el("setup-auth").addEventListener("change", () => {
    const mode = el("setup-auth").value;
    draft[backend] = mode === "cloudflare-access" ? mode : "native";
    draft[password] = mode === "password" || mode === "both";
    draft[oidc] = mode === "oidc" || mode === "both";
    settingsChanged();
  });
  el("prepare-method").addEventListener("change", () => {
    invalidate();
    syncPreparation();
  });
  el("prepare-secret-only").addEventListener("change", syncPreparation);
  el("settings").addEventListener("input", invalidate);
  el("lan-invitation").addEventListener("input", () => {
    invitationAuthority = authority();
    invalidate();
  });
  function patch() {
    const values: PreviewRequest["patch"] = {};
    for (const item of fields.values()) {
      const { name } = item;
      if (!item.editable || !applicable(item)) continue;
      if ([password, oidc].includes(name) && draft[backend] !== "native")
        continue;
      if (
        name === "publicOrigin" &&
        draft.deploymentMode === "standalone" &&
        draft[scope] === "lan" &&
        draft[tls] === "automatic"
      )
        continue;
      const value = draft[name];
      const canReset = item.default === null || item.allowUnset;
      if (
        (changed(name) ||
          (initial &&
            name === "publicOrigin" &&
            controls.get(name)?.input.dataset.edited) ||
          (name === terms && controls.get(name)?.input.dataset.edited)) &&
        (value != null || canReset)
      )
        values[name] = value ?? null;
      if (
        item.host !== null &&
        value === null &&
        !canReset &&
        controls.has(name)
      )
        throw new Error("invalidSettings");
    }
    if (
      (initial || ingress) &&
      draft.deploymentMode === "standalone" &&
      draft[scope] === "lan" &&
      !draft[address]
    )
      throw new Error("requireInterface");
    if (
      initial &&
      !state.review.deployment.ingress &&
      draft.deploymentMode === "standalone"
    ) {
      for (const name of [scope, tls, address]) {
        const value = draft[name];
        if (value != null) values[name] = value;
      }
    }
    return values;
  }
  function preparation() {
    const method = el("prepare-method").value;
    const result: PreparationRequest = {
      method,
      ownerId: el("prepare-id").value.trim(),
    };
    if (method === "password") {
      if (el("prepare-password").value !== el("prepare-confirm").value)
        throw new Error("passwordMismatch");
      result.loginName = el("prepare-login").value.trim();
      result.password = el("prepare-password").value;
    } else {
      if (
        method === "oidc" &&
        requirements?.canStageSecretOnly &&
        el("prepare-secret-only").checked
      )
        result.secretOnly = true;
      else result.subject = el("prepare-subject").value;
      if (method === "oidc" && el("prepare-secret").value)
        result.oidcClientSecret = el("prepare-secret").value;
    }
    return result;
  }
  let lastGroup = "runtime";
  el("back").addEventListener("click", () => {
    if (initial) edit("install", step - 1);
    else void home();
  });
  el("edit").addEventListener("click", () => {
    invalidate();
    edit(lastGroup, initial ? 3 : 1);
  });
  function showReview(value: Omit<Preview, "confirmation">) {
    const summary = el("summary");
    summary.replaceChildren();
    if (initial) {
      const owner = add(summary, "dl");
      labelRow(
        owner,
        t("owner"),
        el("owner-name").value + " " + el("owner-login").value,
      );
      labelRow(
        owner,
        t("existingNonRootUserForUpdater"),
        el("deployment-user").value,
      );
      const group = actions(summary);
      for (const [index, key] of [
        "network",
        "administratorAndCredentials",
        "advancedSettings",
      ].entries())
        button(group, t("change") + " (" + t(key) + ")", () => {
          invalidate();
          edit("install", index + 1);
        });
    }
    if (value.diff.length) {
      const list = add(summary, "dl");
      let defaults: HTMLElement | undefined;
      for (const item of value.diff) {
        const field = fields.get(item.name);
        if (!field) continue;
        if (initial && [password, oidc].includes(item.name)) continue;
        const chosen =
          !initial ||
          item.shadowed ||
          item.retentionReduced ||
          [
            backend,
            scope,
            tls,
            provider,
            "publicOrigin",
            "deploymentMode",
            "runtime.outputMode",
          ].includes(item.name) ||
          changed(item.name) ||
          serialized(item.after) !== serialized(field.default);
        if (!chosen && !defaults) {
          const disclosure = add(summary, "details");
          decorate(
            add(disclosure, "summary", t("unchangedDefaults")),
            "disclose",
          );
          defaults = add(disclosure, "dl");
        }
        const group = chosen ? list : (defaults ?? list);
        add(group, "dt", t(field.label));
        const row = add(
          group,
          "dd",
          initial
            ? item.name === backend
              ? optionLabel(backend, authChoice(draft))
              : format(field, item.after)
            : `${format(field, item.before)} → ${format(field, item.after)}`,
        );
        if (item.retentionReduced) add(row, "p", t("retentionReduced"));
        if (item.shadowed) {
          labelRow(
            add(row, "dl"),
            t("effectiveValue"),
            format(field, item.effective),
          );
          add(row, "p", overrideWarning(field));
        }
      }
      if (value.diff.some(({ name }) => retentionOptions(name)))
        add(summary, "p", t("projectPinningHelp"));
    } else if (value.unchanged) add(summary, "p", t("noChanges"));
    const outputChanged = value.diff.some(
      ({ name }) =>
        name.startsWith("runtime.") && runtimeGroup(name) === "outputGroup",
    );
    if (value.outputStorage) {
      let details: HTMLElement | undefined;
      for (const [label, content, detail, shared] of outputStatusFields(
        value.outputStorage,
        t,
        formatBytes,
        initial || !outputChanged,
      )) {
        details ??= add(summary, "dl");
        const row = labelRow(details, label, content);
        if (detail && shared) labelRow(details, shared, detail);
        else if (detail) {
          add(row, "br");
          add(row, "small", () => formatDate(detail, language)).className =
            "nowrap";
        }
      }
      const warning = outputChanged && outputWarning(value.outputStorage, t);
      if (warning) add(summary, "p", warning);
    }
    if (outputChanged && value.tmpfsOutputWarning)
      add(summary, "p", t("outputTmpfsWarning"));
    // These memory limits decide this as much as the output settings.
    if (
      value.outputMemoryWarning &&
      (outputChanged ||
        value.diff.some(
          ({ name }) =>
            name === "runtime.maximumMemoryBytes" ||
            name === "runtime.minimumAvailableMemoryBytes",
        ))
    )
      add(summary, "p", t("outputLowMemory"));
    for (const finding of value.resourceFindings ?? [])
      add(summary, "p", resourceFindingText(finding, t));
    if (
      value.trustLoopbackProxy !== undefined &&
      showProxyContext(value.diff, fields, initial || ingress)
    ) {
      const field = fields.get("operator.trustLoopbackProxy");
      labelRow(
        add(summary, "dl"),
        t(field?.label ?? "trustProxy"),
        format(field, value.trustLoopbackProxy),
      );
    }
    for (const [heading, changes] of [
      ["credentialChanges", value.credentialChanges],
      ["generatedConfigChanges", value.generatedConfigChanges],
    ] as const) {
      if (!changes?.length) continue;
      add(summary, "p", t(heading));
      const list = add(summary, "ul");
      for (const change of changes) add(list, "li", t(change));
    }
    if (value.services.length) {
      add(summary, "p", t(initial ? "servicesStart" : "servicesRestart"));
      const list = add(summary, "ul");
      for (const service of value.services) add(list, "li", service);
    }
    if (value.sessions.length)
      labelRow(
        add(summary, "dl"),
        t("sessionImpact"),
        value.sessions
          .map((method) =>
            method === "Password"
              ? t("password")
              : method === "Access"
                ? "Cloudflare Access"
                : method,
          )
          .join(", "),
      );
    if (ingress && value.diff.some((item) => item.name === "publicOrigin"))
      add(summary, "p", t("originSessionImpact"));
    if (value.ownerPreparation) {
      const owner = add(summary, "dl");
      labelRow(
        owner,
        t("prepareOwnerImpact"),
        optionLabel(backend, value.ownerPreparation.method),
      );
      const ownerId = value.ownerPreparation.ownerId;
      if (ownerId) {
        const choice = Array.from(
          (el("owners") as HTMLSelectElement).options,
        ).find((option) => option.value === ownerId);
        labelRow(owner, t("owner"), choice?.text || ownerId);
      }
      if (value.ownerPreparation.revokesOwnerSessions)
        add(summary, "p", t("ownerSessionImpact"));
      if (value.ownerPreparation.stagesOidcSecret)
        add(summary, "p", t("stageSecretImpact"));
    }
    if (initial) add(summary, "p", t("initialOwnerImpact"));
    if (value.tls && !value.unchanged) {
      const reuse =
        !el("reuse-tls").hidden &&
        !el("tls-certificate").value &&
        !el("tls-key").value;
      if (reuse || initial)
        add(summary, "p", t(reuse ? "reuseTlsImpact" : "tlsImpact"));
    }
    if (value.cloudflare) add(summary, "p", t("cloudflareSetupImpact"));
  }
  el("settings").addEventListener("submit", (event) => {
    void previewSettings(event);
  });
  async function previewSettings(event: Event) {
    event.preventDefault();
    if (el("fields").disabled) return;
    const group = page;
    if (((initial && step === 1) || page === "network") && !checkTerms())
      return;
    for (const [name, { input, row }] of controls) {
      if (row.hidden || input.closest("section")?.hidden) continue;
      if (!input.checkValidity()) {
        problem("invalidSettings", name);
        return;
      }
    }
    if (initial && step < 3) {
      if (
        step === 2 &&
        el("owner-password").value !== el("owner-confirm").value
      ) {
        problem("passwordMismatch", "owner-confirm");
        return;
      }
      edit("install", step + 1);
      return;
    }
    invalidate();
    el("fields").disabled = true;
    try {
      const body: PreviewRequest = { patch: patch() };
      if (ingress)
        body.credentials = ingressCredentials(
          draft.deploymentMode === "standalone",
          draft[tls],
        );
      if (requirements) body.preparation = preparation();
      const { confirmation: token, ...value } = await post(
        "/api/preview",
        body,
      );
      if (value.requirements && !token) {
        openPreparation(value.requirements);
        status("");
        el("fields").disabled = false;
        el("prepare-method").focus();
        return;
      }
      requirements = null;
      clearPreparation();
      syncPreparation();
      screen("review", "reviewBeforeApplying");
      markStep(4);
      lastGroup = group;
      confirmation = token;
      preview = value;
      optionalPreparation = value.optionalPreparation;
      el("optional-prepare").hidden = !optionalPreparation;
      showReview(value);
      el("confirmation").hidden = false;
      open("apply", !value.unchanged || initial);
      el("apply").disabled = false;
      el("apply").textContent = t(
        initial ? "installNow" : "applyTheseSettings",
      );
      status(value.unchanged && !initial ? "noChanges" : "reviewed");
      watch("return");
    } catch (error) {
      const message = errorMessage(error);
      if (
        ["PORT_BUSY", "ADDRESS_UNAVAILABLE", "CERTIFICATE_MISMATCH"].includes(
          message,
        )
      ) {
        if (initial) edit("install", 1);
        problem(
          message,
          message === "PORT_BUSY"
            ? draft[tls] === "automatic"
              ? lanPrefix + "provider.port"
              : "publicOrigin"
            : message === "ADDRESS_UNAVAILABLE"
              ? address
              : "tls-certificate",
        );
      } else status(message === "INVALID_REVIEW" ? "invalidSettings" : message);
      if (message === "RECOVERY_REQUIRED") el("recover").hidden = false;
    } finally {
      el("fields").disabled = false;
    }
  }
  el("optional-prepare").addEventListener("click", () => {
    if (!optionalPreparation) return;
    invalidate();
    edit("authentication");
    openPreparation(optionalPreparation, true);
    el("prepare-method").focus();
  });
  el("cancel-prepare").addEventListener("click", () => {
    requirements = null;
    clearPreparation();
    syncPreparation();
    status("reviewChanges");
  });
  function credentials(): ServerInitialCredentials {
    const auth = preview.review.deployment.authentication.authentication;
    const passwordEnabled = auth.backend === "native" && auth.passwordEnabled;
    const oidcEnabled = auth.backend === "native" && auth.oidcEnabled;
    const owner: ServerInitialCredentials["owner"] = {
      displayName: el("owner-name").value,
    };
    const result: ServerInitialCredentials = {
      owner,
      deploymentUser: el("deployment-user").value,
    };
    if (el("owner-email").value) owner.email = el("owner-email").value;
    if (passwordEnabled) {
      if (el("owner-password").value !== el("owner-confirm").value)
        throw new Error("passwordMismatch");
      owner.loginName = el("owner-login").value;
      owner.password = el("owner-password").value;
    } else owner.subject = el("owner-subject").value;
    if (oidcEnabled) result.oidcClientSecret = el("oidc-secret").value;
    if (
      (!passwordEnabled && !owner.subject) ||
      (oidcEnabled && !result.oidcClientSecret)
    )
      throw new Error("INVALID_INITIAL_CREDENTIALS");
    return {
      ...result,
      ...ingressCredentials(
        preview.review.deployment.ingress?.mode === "standalone",
        preview.review.deployment.ingress?.tlsProvider,
      ),
    };
  }
  function ingressCredentials(
    standalone: boolean,
    tlsProvider: Settings[string],
  ) {
    const result: ServerIngressCredentials = {};
    if (standalone) {
      if (tlsProvider === "custom") {
        const certificate = el("tls-certificate").value;
        const privateKey = el("tls-key").value;
        if (certificate || privateKey || el("reuse-tls").hidden) {
          if (!certificate || !privateKey) throw new Error("tlsPairRequired");
          result.tls = { certificate, privateKey };
        }
      } else if (
        tlsProvider === "automatic" &&
        invitationAuthority === authority() &&
        el("lan-invitation").value
      )
        result.lanInvitation = el("lan-invitation").value;
    }
    return result;
  }
  const backupKeys = ["maxAgeDays", "maxGenerations", "maxTotalBytes"] as const;
  let backupApproval: SetupBackupRequest | undefined;
  function clearBackupReview() {
    backupApproval = undefined;
    el("backup-confirm").hidden = true;
    el("backup-plan").textContent = "";
    el("backup-deletions").hidden = true;
  }
  async function backupReview(request: SetupBackupRequest) {
    clearBackupReview();
    const controls = ["backup-limits", "backup-create", "close"] as const;
    for (const id of controls) el(id).disabled = true;
    try {
      refresh?.stop();
      const review = await post("/api/backup-retention", request);
      showBackup(review, request);
    } catch (error) {
      setText(
        el("backup-plan"),
        msg(
          errorMessage(error) === "REQUEST_FAILED"
            ? "backupSetupFailed"
            : errorMessage(error),
        ),
      );
    } finally {
      for (const id of controls) el(id).disabled = false;
    }
  }
  function backupWaiting(
    backup: NonNullable<SetupBackupReview["backup"]>,
    background = false,
  ) {
    const running = ["active", "activating", "deactivating"].includes(
      backup.active,
    );
    const failed =
      backup.active === "failed" ||
      (backup.active === "inactive" &&
        !["success", "unknown"].includes(backup.result));
    const message = running
      ? "backupWaiting"
      : failed
        ? "backup_failed"
        : backup.active === "unknown" || backup.result === "unknown"
          ? "couldNotVerify"
          : "notSet";
    return setText(el("backup-plan"), msg(message), background);
  }
  function showBackup(review: SetupBackupResult, request: SetupBackupRequest) {
    if (review.status === "awaiting-backup") watch("progress", true);
    if (review.status === "confirmed" || review.status === "configured") {
      el("backup-retention").hidden = true;
      status(
        review.status === "configured"
          ? "RETENTION_ALREADY_CONFIGURED"
          : review.prune.status === "succeeded"
            ? "backupConfirmed"
            : "backupPrunePending",
      );
      return;
    }
    const information = el("backup-information");
    information.replaceChildren();
    const info = add(information, "dl");
    labelRow(info, msg("backupSchedule"), msg(review.schedule));
    labelRow(info, msg("backupFreeSpace"), formatBytes(review.freeBytes));
    labelRow(
      info,
      msg("backupSize"),
      review.firstBackup ? formatBytes(review.firstBackup.bytes) : "—",
    );
    el("backup-create").hidden =
      review.status !== "awaiting-backup" ||
      review.backup?.active === "activating" ||
      review.backup?.active === "active";
    el("backup-limits").hidden = !review.candidates;
    if (review.backup) backupWaiting(review.backup);
    if (review.candidates) {
      if (!("policy" in request)) el("backup-plan").textContent = "";
      for (const key of backupKeys)
        if (el(key).value === "")
          el(key).value = String(review.candidates[key]);
    }
    if ("policy" in request && review.previewToken && review.proposedPlan) {
      const plan = review.proposedPlan;
      setText(el("backup-plan"), () =>
        [
          t("backupDeleteCount", { count: String(plan.delete.length) }),
          ...plan.warnings.map((warning) => t(warning)),
        ].join("\n"),
      );
      setText(el("backup-deletions"), () =>
        plan.delete
          .map((name) => formatDate(archiveTime(name), language))
          .join("\n"),
      );
      el("backup-deletions").hidden = plan.delete.length === 0;
      backupApproval = {
        policy: request.policy,
        confirmation: review.previewToken,
      };
      el("backup-confirm").hidden = false;
    }
  }
  for (const key of backupKeys)
    el(key).addEventListener("input", clearBackupReview);
  onClick("backup-create", () => backupReview({ create: true }));

  onClick("backup-preview", async () => {
    if (backupKeys.every((key) => el(key).reportValidity()))
      await backupReview({
        policy: {
          maxAgeDays: el("maxAgeDays").valueAsNumber,
          maxGenerations: el("maxGenerations").valueAsNumber,
          maxTotalBytes: el("maxTotalBytes").valueAsNumber,
        },
      });
  });
  onClick("backup-confirm", () => {
    const approval = backupApproval;
    if (approval)
      ask(
        "backupConfirm",
        () => el("backup-plan").textContent,
        () => backupReview(approval),
      );
  });
  async function showInitialCompletion() {
    if (!initial) return;
    markStep(5);
    open("home", false);
    el("chatgpt-setup").hidden = !state.dashboard;
    if (state.backupRetention) {
      el("settings").hidden =
        el("confirmation").hidden =
        el("recover").hidden =
          true;
      setText(el("close"), msg("finishSetup"));
      el("backup-retention").hidden = false;
      await backupReview({});
    }
  }
  onClick("apply", async () => {
    if (!confirmation || working) return;
    const body: ApplyRequest = { confirmation };
    try {
      if (initial) body.credentials = credentials();
    } catch (error) {
      edit("install", 2);
      status(errorMessage(error));
      return;
    }
    const reviewedConfirmation = confirmation;
    confirmation = null;
    el("fields").disabled = el("apply").disabled = el("close").disabled = true;
    screen("progress", initial ? "install" : "serverSettings");
    foreground(true);
    status("applying");
    let keepInputs = false;
    try {
      await post("/api/apply", body);
      screen("done", initial ? "install" : "serverSettings");
      status("applied");
      const origin =
        preview.review.deployment.authentication.deployment.publicOrigin;
      if (URL.parse(origin)?.protocol === "https:") {
        const link = add(el("outcome"), "a", origin);
        link.href = origin;
        link.target = "_blank";
        link.rel = "noreferrer";
      }
      await showInitialCompletion();
    } catch (error) {
      if (inputRejectedBeforeApply(error)) {
        // Nothing was applied and the review is still valid: leave the
        // entered values in place so they can be corrected. Editing an input
        // asks for a new review as usual.
        keepInputs = true;
        confirmation = reviewedConfirmation;
        edit("install", 2);
        status("applyInputRejected");
        el("fields").disabled =
          el("apply").disabled =
          el("close").disabled =
            false;
        return;
      }
      const message = errorMessage(error);
      if (
        [
          "CERTIFICATE_MISMATCH",
          "ADDRESS_UNAVAILABLE",
          "PORT_BUSY",
          "RESTORED",
        ].includes(message)
      ) {
        invalidate();
        edit(lastGroup, 1);
        if (message === "RESTORED") {
          status("restored");
          showLog(el("problem"));
        } else
          problem(
            message,
            message === "CERTIFICATE_MISMATCH"
              ? "tls-certificate"
              : message === "PORT_BUSY"
                ? draft[tls] === "automatic"
                  ? lanPrefix + "provider.port"
                  : "publicOrigin"
                : address,
          );
        return;
      }
      const needsReview = [
        "SETTINGS_CHANGED",
        "OIDC_SECRET_REQUIRED",
        "OIDC_SECRET_PATH_MIGRATION_REQUIRED",
        "ACTIVE_OIDC_PROVIDER",
      ].includes(message);
      if (needsReview) edit(lastGroup, initial ? 3 : 1);
      else {
        screen("failed", "recoverInterruptedSetup");
        showLog(el("recovery-log"));
      }
      status(
        needsReview ||
          [
            "OWNER_PREPARATION_COMMITTED",
            "OWNER_PREPARATION_INDETERMINATE",
          ].includes(message)
          ? message
          : "applyUnconfirmed",
        error,
      );
      if (needsReview) {
        invalidate();
        el("fields").disabled =
          el("apply").disabled =
          el("close").disabled =
            false;
      } else el("recover").hidden = false;
    } finally {
      foreground(false);
      if (!keepInputs)
        for (const id of [
          "owner-password",
          "owner-confirm",
          "oidc-secret",
          "tls-key",
          "lan-invitation",
        ] as const)
          el(id).value = "";
    }
  });
  onClick("recover", () =>
    ask(
      "recoverInterruptedSetup",
      msg("servicesStopBrieflyToApplyThe"),
      recover,
    ),
  );
  async function recover() {
    clearInvitation();
    clearInitialProviderCredentials();
    clearPreparation();
    el("recover").disabled = true;
    screen("progress", "recoverInterruptedSetup");
    foreground(true);
    status("recovering");
    try {
      const result = await post("/api/recover", { confirmation: "RECOVER" });
      if (result.phase === "complete") {
        screen("done", "recoverInterruptedSetup");
        status("recoveredAndVerified");
        await showInitialCompletion();
        return;
      }
      requirements = null;
      invalidate();
      render(await post("/api/status", {}));
      el("fields").disabled =
        el("apply").disabled =
        el("close").disabled =
          false;
      edit(initial ? "install" : ingress ? "network" : "runtime");
      status("reviewRecovery");
    } catch (error) {
      screen("failed", "recoverInterruptedSetup");
      open("recover");
      status("recoveryFailed", error);
      command(el("recovery-log"), "sudo n624-latex server config status");
      showLog(el("recovery-log"));
    } finally {
      foreground(false);
      el("recover").disabled = false;
    }
  }
  installPreferences(messages, (translated) => {
    language = document.documentElement.lang;
    Object.assign(
      messages,
      JSON.parse(
        translated.getElementById("setup-messages")?.textContent ?? "{}",
      ),
    );
    for (const field of secrets.values()) field.paint();
    for (const node of document.querySelectorAll<HTMLElement>("[data-dated]"))
      datedLabels.get(node)?.();
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const label = labels.get(node);
      if (label) node.textContent = label();
    }
    if (!session || expired) return;
    legend.textContent = dateZone(language);
    showDeadline();
    el("review").textContent = t(
      initial && step < 3 ? "next" : "reviewSettings",
    );
    el("apply").textContent = t(initial ? "installNow" : "applyTheseSettings");
    el("scope").textContent = initial
      ? t("initialScope")
      : t("modeFixed") + " " + t("ingressScope");
    if (page === "review") showReview(preview);
    if (page === "overview" && latest) {
      el("readings").replaceChildren();
      el("checks").replaceChildren();
      delete el("issues").dataset.key;
      overview(latest);
    }
    tick();
  });
  installDialogTriggers();
  command(el("owner-command"), "n624-latex admin users list");
  document.addEventListener("visibilitychange", tick);
  for (const event of ["input", "click"])
    document.addEventListener(
      event,
      (e) => {
        if (e.isTrusted && session && !working && e.target !== el("continue"))
          activity.interact();
      },
      true,
    );
  el("continue").addEventListener("click", () => activity.keepAlive());
  el("reconnect").addEventListener("click", () => {
    ask("reconnect", msg("invalidStart"));
    command(
      el("impact"),
      "ssh -N -L 127.0.0.1:" +
        location.port +
        ":127.0.0.1:" +
        location.port +
        " admin@server",
    );
    command(el("impact"), launch);
  });
  async function closeSetup() {
    try {
      await post("/api/close", {});
    } finally {
      expire("closed");
    }
  }
  onClick("close", () => {
    if (page === "done") return void closeSetup();
    ask("webExit", msg("exitAndDiscardUnappliedChanges"), closeSetup);
  });
  setInterval(tick, 1000);
  void (async () => {
    try {
      session = await post("/api/session", { bootstrap });
      const value = await post("/api/status", {});
      inventory = await post("/api/network", {});
      render(value);
      open("close");
      legend.textContent = dateZone(language);
      showDeadline();
      el("fields").disabled = false;
      if (value.scope === "initial-prepared-host") {
        const requirements = value.prerequisites ?? {};
        for (const [key, value] of Object.entries(requirements))
          labelRow(
            el("requirements"),
            key === "incomplete" ? msg("preflight") : key === "os" ? "OS" : key,
            typeof value === "number"
              ? () =>
                  t("backupFreeSpace") + " " + formatBytes(value) + " (≥ 5 GiB)"
              : typeof value === "boolean"
                ? msg(
                    value && key !== "incomplete"
                      ? "outputCheck-verified"
                      : "needsAttention",
                  )
                : value,
          );
        edit("install", 1);
        open("recover", true);
      } else if (value.scope === "ingress-prepared-host") {
        edit("network");
        open("recover", true);
      } else {
        screen("overview", "serverSettings");
        open("overview");
        open("environment");
        watch("overview");
      }
      tick();
    } catch (error) {
      const code = errorMessage(error);
      expire(
        ["URL_USED", "SESSION_CLOSED"].includes(code) ? code : "invalidStart",
      );
    }
  })();
}
installSetup();
