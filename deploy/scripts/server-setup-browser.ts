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
import type { RendererOutputStatus } from "./renderer-output-settings.mjs";
import {
  outputModeLabel,
  outputStatusRows,
} from "../../packages/server-setup-core/src/output-status-view.mjs";
import { resourceFindingText } from "../../packages/server-setup-core/src/resource-finding-view.mjs";
import type { ResourceFinding } from "./host-resources.mjs";
import type {
  SetupBackupRequest,
  SetupBackupResult,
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
  fields?: Field[];
  inventory?: SetupHostSettings["inventory"];
  reuseTls?: boolean;
  backupRetention?: boolean;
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
type SetupApi = {
  "/api/session": [{ bootstrap: string }, { token: string; csrf: string }];
  "/api/status": [Record<string, never>, Status];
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
    | "apply"
    | "close"
    | "recover"
    | "backup-create"
    | "backup-refresh"
    | "backup-confirm",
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
  const onClick = (id: string, action: () => Promise<void>) => {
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
  const bootstrap = location.hash.slice(1);
  history.replaceState(null, "", "/");
  let session: SetupApi["/api/session"][1] | undefined;
  let confirmation: string | null = null;
  let reviewed: ServerSetupReview;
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
  function add<K extends keyof HTMLElementTagNameMap>(
    parent: HTMLElement,
    tag: K,
    text?: string,
  ) {
    const child = document.createElement(tag);
    if (text !== undefined) child.textContent = text;
    parent.append(child);
    return child;
  }
  function option(select: HTMLSelectElement, value: string, name = value) {
    const entry = add(select, "option", name);
    entry.value = value;
  }
  const status = (message: string) => {
    el("status").textContent = message;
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
    const response = await fetch(path, {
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
    });
    const value: unknown = await response.json();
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
  function format(
    item: Field | undefined,
    value: ServerSetupSettingValue | undefined,
  ) {
    if (value == null) return t("notSet");
    if (typeof value === "string")
      return item?.name === "backupSchedule"
        ? t(value)
        : item?.name === "runtime.outputMode"
          ? t(outputModeLabel(value))
          : value;
    if (typeof value === "boolean") return t(value ? "enabled" : "disabled");
    if (typeof value === "number")
      return (
        String(value / (item?.scale ?? 1)) + (item?.unit ? " " + item.unit : "")
      );
    return value.join(", ");
  }
  function metadata(parent: HTMLElement, item: Field) {
    const source =
      item.override !== null
        ? "databaseSource"
        : item.hostConfigured === false || item.host === null
          ? "defaultValue"
          : "hostSource";
    const range =
      item.values?.map((value) => format(item, value)).join(", ") ??
      (item.minimum !== undefined
        ? `${format(item, item.minimum)} – ${format(item, item.maximum)}`
        : "");
    const description = add(parent, "small", t(item.description));
    description.id = `description-${item.name}`;
    add(
      parent,
      "small",
      [
        [t("currentValue"), format(item, item.host)],
        [t("defaultValue"), format(item, item.default)],
        [t("effectiveValue"), format(item, item.effective)],
        [t("settingSource"), t(source)],
        ...(range ? [[t("allowedValues"), range]] : []),
      ]
        .map(([key, value]) => `${key} · ${value}`)
        .join(" | "),
    );
    if (
      item.overrideKey &&
      item.override !== null &&
      item.override !== item.host
    ) {
      const warning = add(parent, "p", overrideWarning(item));
      warning.className = "setting-warning";
    }
  }
  function overrideWarning(item: Field) {
    return t("overrideWarning", {
      command: `n624-latex admin system config reset ${item.overrideKey} --reason "Use host value" --yes`,
    });
  }
  const choices: Readonly<Record<string, string>> = {
    local: "thisComputerOnly",
    lan: "localNetwork",
    internet: "internet",
    custom: "supplyYourOwnCertificate",
    automatic: "automaticLanHttps",
    "akebi-keyless": "akebiKeylessSigning",
    "akebi-local-acme": "akebiObtainALocalCertificateAutomatically",
  };
  function setting(parent: HTMLElement, item: Field) {
    const { name } = item;
    const row = add(parent, "div");
    row.className = "setting";
    const label = add(row, "label", t(item.label));
    const input = add(
      label,
      item.values && item.type === "string" ? "select" : "input",
    );
    input.id = ids[name] ?? `setting-${name}`;
    input.setAttribute("aria-describedby", `description-${name}`);
    if (!("checked" in input)) {
      if (name !== "backupSchedule") option(input, "", t("selectAnOption"));
      for (const value of (item.values ?? []).filter(
        (value) => value !== "cloudflare" || name !== tls,
      ))
        option(
          input,
          value,
          name === "runtime.outputMode"
            ? t(outputModeLabel(value))
            : t(choices[value] ?? value),
        );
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
          ? input.checked
          : value === ""
            ? null
            : item.type === "integer"
              ? Number(value) * item.scale
              : item.type === "string[]"
                ? value.split(",").map((entry) => entry.trim())
                : value;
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
      input.checked = value === true;
    else if (item.type === "integer")
      input.value = typeof value === "number" ? String(value / item.scale) : "";
    else
      input.value =
        typeof value === "object" && value !== null
          ? value.join(", ")
          : String(value ?? "");
  }
  function set(name: string, value: Settings[string]) {
    draft[name] = value;
    write(name);
  }
  function lanShortcuts(parent: HTMLElement, authority = false) {
    const label = add(
      parent,
      "label",
      t(authority ? "certificateServer" : "lanInterface"),
    );
    const select = add(label, "select");
    select.id = authority ? "lan-authority" : "lan-interface";
    if (authority) {
      option(select, "common", t("sharedServer"));
      option(select, "custom", t("selfHostedOrCustomServer"));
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
      option(select, "", t("selectAnOption"));
      for (const entry of inventory.interfaces)
        option(
          select,
          entry.address,
          `${entry.interfaceName} / ${entry.address} / ${entry.network}`,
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
    const label = el(id).closest("label");
    if (label) label.hidden = !show;
  }
  const authority = () =>
    serialized([
      draft[lanPrefix + "provider.serverOrigin"],
      draft[lanPrefix + "issuerId"],
    ]);
  function clearInvitation() {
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
    const standalone = draft.deploymentMode === "standalone";
    const automatic = draft[scope] === "lan" && draft[tls] === "automatic";
    for (const [name, { row, input, item }] of controls) {
      row.hidden = !applicable(item) || (name === "publicOrigin" && automatic);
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
    syncPreparation();
  }
  function openPreparation(options: Preparation, optional = false) {
    requirements = options;
    const select = el("prepare-method");
    select.replaceChildren();
    for (const method of options.methods) option(select, method);
    el("prepare-prompt").textContent = t(
      optional ? "optionalOwnerPreparation" : "ownerRequired",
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
    ] as const)
      el(id).value = "";
    el("prepare-secret-only").checked = false;
  }
  function render(value: Status) {
    state = value;
    initial = state.scope === "initial-prepared-host";
    ingress = state.scope === "ingress-prepared-host";
    fields = new Map((state.fields ?? []).map((item) => [item.name, item]));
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
    el("recover").hidden = !(initial || ingress);
    el("scope").textContent = t(
      initial ? "initialScope" : ingress ? "ingressScope" : "reviewChanges",
    );
    el("credentials-heading").textContent = t(
      ingress ? "httpsCertificate" : "administratorAndCredentials",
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
      for (const item of items.filter(({ advanced }) => !advanced))
        setting(parent, item);
      const advanced = items.filter((item) => item.advanced);
      if (advanced.length) {
        const details = add(parent, "details");
        add(details, "summary", t("advancedSettings"));
        for (const item of advanced) setting(details, item);
      }
    }
    if (state.inventory?.length) {
      const details = add(containers.runtime, "details");
      add(details, "summary", t("environmentInventory"));
      const list = add(details, "ul");
      for (const row of state.inventory) {
        const scopes = Object.entries(row.changes)
          .map(
            ([channel, values]) =>
              `${channel.toUpperCase()} ${values.join(", ") || "—"}`,
          )
          .join(" / ");
        add(
          list,
          "li",
          [
            `${row.environment} (${row.file})`,
            row.secret ? t("redacted") : format(undefined, row.effective),
            row.source,
            `${t("defaultValue")} ${format(undefined, row.default)}`,
            scopes,
            t(row.reason),
          ].join(" · "),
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
        throw new Error(t("invalidSettings"));
    }
    if (
      (initial || ingress) &&
      draft.deploymentMode === "standalone" &&
      draft[scope] === "lan" &&
      !draft[address]
    )
      throw new Error(t("requireInterface"));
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
        throw new Error(t("passwordMismatch"));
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
  function showReview(value: Preview) {
    const summary = el("summary");
    summary.replaceChildren();
    if (value.diff.length) {
      const list = add(summary, "dl");
      for (const item of value.diff) {
        const field = fields.get(item.name);
        add(list, "dt", t(field?.label ?? item.name));
        const row = add(
          list,
          "dd",
          initial
            ? format(field, item.after)
            : `${format(field, item.before)} → ${format(field, item.after)}`,
        );
        if (item.retentionReduced) add(row, "p", t("retentionReduced"));
        if (item.shadowed && field) {
          add(
            row,
            "p",
            `${t("effectiveValue")} · ${format(field, item.effective)}`,
          );
          add(row, "p", overrideWarning(field));
        }
      }
    } else if (value.unchanged) add(summary, "p", t("noChanges"));
    if (value.outputStorage) {
      const details = add(summary, "dl");
      for (const [label, content] of outputStatusRows(value.outputStorage, t)) {
        add(details, "dt", label);
        add(details, "dd", content);
      }
      if (value.outputStorage.effectiveMode === "monitoring")
        add(summary, "p", t("outputMonitoringWarning"));
      else if (
        value.outputStorage.configuredMode !== "tmpfs" &&
        value.outputStorage.warning
      )
        add(summary, "p", value.outputStorage.warning);
    }
    if (value.tmpfsOutputWarning) add(summary, "p", t("outputTmpfsWarning"));
    if (value.outputMemoryWarning) add(summary, "p", value.outputMemoryWarning);
    for (const finding of value.resourceFindings ?? [])
      add(summary, "p", resourceFindingText(finding, t));
    if (
      value.trustLoopbackProxy !== undefined &&
      !value.diff.some(({ name }) => name === "operator.trustLoopbackProxy")
    ) {
      const field = fields.get("operator.trustLoopbackProxy");
      add(
        summary,
        "p",
        `${t(field?.label ?? "STANDALONE_TRUST_LOOPBACK_PROXY")} · ${format(field, value.trustLoopbackProxy)}`,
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
      add(summary, "p", `${t("sessionImpact")} · ${value.sessions.join(", ")}`);
    if (ingress && value.diff.some((item) => item.name === "publicOrigin"))
      add(summary, "p", t("originSessionImpact"));
    if (value.ownerPreparation) {
      add(
        summary,
        "p",
        `${t("prepareOwnerImpact")} · ${value.ownerPreparation.method} · ${value.ownerPreparation.ownerId ?? ""}`,
      );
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
      const value = await post("/api/preview", body);
      reviewed = value.review;
      if (value.requirements && !value.confirmation) {
        openPreparation(value.requirements);
        status(t("ownerRequired"));
        return;
      }
      requirements = null;
      clearPreparation();
      syncPreparation();
      confirmation = value.confirmation;
      optionalPreparation = value.optionalPreparation;
      el("optional-prepare").hidden = !optionalPreparation;
      showReview(value);
      el("confirmation").hidden = false;
      status(t("reviewed"));
    } catch (error) {
      const message = errorMessage(error);
      status(t(message === "INVALID_REVIEW" ? "invalidSettings" : message));
      if (message === "RECOVERY_REQUIRED") el("recover").hidden = false;
    } finally {
      el("fields").disabled = false;
    }
  }
  el("optional-prepare").addEventListener("click", () => {
    if (!optionalPreparation) return;
    invalidate();
    openPreparation(optionalPreparation, true);
    status(t("optionalOwnerPreparation"));
  });
  el("cancel-prepare").addEventListener("click", () => {
    requirements = null;
    clearPreparation();
    syncPreparation();
    status(t("reviewChanges"));
  });
  function credentials(): ServerInitialCredentials {
    const auth = reviewed.deployment.authentication.authentication;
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
        throw new Error(t("passwordMismatch"));
      owner.loginName = el("owner-login").value;
      owner.password = el("owner-password").value;
    } else owner.subject = el("owner-subject").value;
    if (oidcEnabled) result.oidcClientSecret = el("oidc-secret").value;
    if (
      (!passwordEnabled && !owner.subject) ||
      (oidcEnabled && !result.oidcClientSecret)
    )
      throw new Error(t("INVALID_INITIAL_CREDENTIALS"));
    return {
      ...result,
      ...ingressCredentials(
        reviewed.deployment.ingress?.mode === "standalone",
        reviewed.deployment.ingress?.tlsProvider,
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
          if (!certificate || !privateKey)
            throw new Error(t("tlsPairRequired"));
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
    const controls = [
      "backup-limits",
      "backup-create",
      "backup-refresh",
      "close",
    ] as const;
    for (const id of controls) el(id).disabled = true;
    try {
      const review = await post("/api/backup-retention", request);
      if (review.status === "confirmed" || review.status === "configured") {
        el("backup-retention").hidden = true;
        status(
          t(
            review.status === "configured"
              ? "RETENTION_ALREADY_CONFIGURED"
              : review.prune.status === "succeeded"
                ? "backupConfirmed"
                : "backupPrunePending",
          ),
        );
        return;
      }
      el("backup-information").textContent = t("backupCapacity", {
        schedule: t(review.schedule),
        free: String(review.freeBytes),
        size: String(review.firstBackup?.bytes ?? "—"),
      });
      el("backup-create").hidden =
        review.status !== "awaiting-backup" ||
        review.backup?.active === "activating" ||
        review.backup?.active === "active";
      el("backup-limits").hidden = !review.candidates;
      if (review.backup)
        el("backup-plan").textContent =
          t("backupWaiting") +
          ` (${review.backup.active} / ${review.backup.result})`;
      if (review.candidates) {
        for (const key of backupKeys)
          if (el(key).value === "")
            el(key).value = String(review.candidates[key]);
      }
      if ("policy" in request && review.previewToken && review.proposedPlan) {
        const plan = review.proposedPlan;
        el("backup-plan").textContent = [
          t("backupDeleteCount", { count: String(plan.delete.length) }),
          ...plan.warnings.map((warning) => t(warning)),
        ].join(" ");
        el("backup-deletions").textContent = plan.delete.join("\n");
        el("backup-deletions").hidden = plan.delete.length === 0;
        backupApproval = {
          policy: request.policy,
          confirmation: review.previewToken,
        };
        el("backup-confirm").hidden = false;
      }
    } catch (error) {
      el("backup-plan").textContent = t(
        errorMessage(error) === "REQUEST_FAILED"
          ? "backupSetupFailed"
          : errorMessage(error),
      );
    } finally {
      for (const id of controls) el(id).disabled = false;
    }
  }
  for (const key of backupKeys)
    el(key).addEventListener("input", clearBackupReview);
  onClick("backup-create", () => backupReview({ create: true }));
  onClick("backup-refresh", () => backupReview({}));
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
  onClick("backup-confirm", async () => {
    if (backupApproval) await backupReview(backupApproval);
  });
  async function showInitialCompletion() {
    if (!initial) return;
    el("chatgpt-setup").hidden = false;
    if (state.backupRetention) {
      el("settings").hidden =
        el("confirmation").hidden =
        el("recover").hidden =
          true;
      el("close").textContent = t("finishSetup");
      el("backup-retention").hidden = false;
      await backupReview({});
    }
  }
  onClick("apply", async () => {
    if (!confirmation) return;
    const body: ApplyRequest = { confirmation };
    try {
      if (initial) body.credentials = credentials();
    } catch (error) {
      status(errorMessage(error));
      return;
    }
    const reviewedConfirmation = confirmation;
    confirmation = null;
    el("fields").disabled = el("apply").disabled = el("close").disabled = true;
    status(t("applying"));
    let keepInputs = false;
    try {
      await post("/api/apply", body);
      status(t("applied"));
      await showInitialCompletion();
    } catch (error) {
      if (inputRejectedBeforeApply(error)) {
        // Nothing was applied and the review is still valid: leave the
        // entered values in place so they can be corrected. Editing an input
        // asks for a new review as usual.
        keepInputs = true;
        confirmation = reviewedConfirmation;
        status(t("applyInputRejected"));
        el("fields").disabled =
          el("apply").disabled =
          el("close").disabled =
            false;
        return;
      }
      const message = errorMessage(error);
      const needsReview = [
        "SETTINGS_CHANGED",
        "OIDC_SECRET_REQUIRED",
        "OIDC_SECRET_PATH_MIGRATION_REQUIRED",
        "ACTIVE_OIDC_PROVIDER",
      ].includes(message);
      status(
        withDetail(
          t(
            needsReview ||
              [
                "OWNER_PREPARATION_COMMITTED",
                "OWNER_PREPARATION_INDETERMINATE",
              ].includes(message)
              ? message
              : "applyUnconfirmed",
          ),
          error,
        ),
      );
      if (needsReview) {
        invalidate();
        el("fields").disabled =
          el("apply").disabled =
          el("close").disabled =
            false;
      } else el("recover").hidden = false;
    } finally {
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
  onClick("recover", async () => {
    clearInvitation();
    clearInitialProviderCredentials();
    clearPreparation();
    el("recover").disabled = true;
    status(t("recovering"));
    try {
      const result = await post("/api/recover", { confirmation: "RECOVER" });
      if (result.phase === "complete") {
        status(t("recovered"));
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
      status(t("reviewRecovery"));
    } catch (error) {
      status(withDetail(t("recoveryFailed"), error));
    } finally {
      el("recover").disabled = false;
    }
  });
  onClick("close", async () => {
    try {
      await post("/api/close", {});
      el("backup-retention").hidden = el("chatgpt-setup").hidden = true;
      el("fields").disabled =
        el("close").disabled =
        el("apply").disabled =
          true;
      status(t("closed"));
    } catch (error) {
      status(errorMessage(error));
    }
  });
  el("skip-chatgpt").addEventListener("click", () => {
    el("chatgpt-setup").hidden = true;
    status(t("skippedChatGptConnection"));
  });
  void (async () => {
    try {
      session = await post("/api/session", { bootstrap });
      const value = await post("/api/status", {});
      if (value.scope !== "existing-prepared-host")
        inventory = await post("/api/network", {});
      render(value);
      el("fields").disabled = false;
      status(t("reviewChanges"));
    } catch {
      status(t("invalidStart"));
    }
  })();
}

installSetup();
