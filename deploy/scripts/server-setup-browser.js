"use strict";
(() => {
  const el = (id) => document.getElementById(id);
  const messages = JSON.parse(el("setup-messages").textContent);
  const t = (key, values = {}) =>
    (messages[key] ?? key).replace(
      /\{(\w+)\}/g,
      (match, name) => values[name] ?? match,
    );
  const bootstrap = location.hash.slice(1);
  history.replaceState(null, "", "/");
  let token,
    csrf,
    confirmation,
    reviewed,
    state,
    initial,
    ingress,
    invitationAuthority,
    initialProvider,
    requirements,
    optionalPreparation;
  let inventory = { interfaces: [], common: {} };
  let fields = new Map(),
    baseline = {},
    draft = {},
    controls = new Map();
  const serialized = (value) => JSON.stringify(value);
  const changed = (name) =>
    serialized(draft[name]) !== serialized(baseline[name]);
  const applicable = (item) =>
    item.when.every(([name, value]) => draft[name] === value);
  const initialValue = (item) =>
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
  const ids = {
    [scope]: "network-scope",
    [provider]: "lan-provider",
    [lanPrefix + "provider.serverOrigin"]: "lan-server",
    [lanPrefix + "provider.lanDomain"]: "lan-domain",
    [lanPrefix + "issuerId"]: "lan-issuer",
    [lanPrefix + "provider.port"]: "lan-port",
    [lanPrefix + "provider.keylessFallback"]: "lan-fallback",
    [lanPrefix + "termsAccepted"]: "lan-terms",
  };
  function add(parent, tag, text) {
    const child = document.createElement(tag);
    if (text !== undefined) child.textContent = text;
    parent.append(child);
    return child;
  }
  function option(select, value, name = value) {
    const entry = add(select, "option", name);
    entry.value = value;
  }
  const status = (message) => {
    el("status").textContent = message;
  };
  const invalidate = () => {
    confirmation = null;
    el("confirmation").hidden = true;
  };
  const post = async (path, body) => {
    const response = await fetch(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token
          ? { Authorization: "Bearer " + token, "X-CSRF-Token": csrf }
          : {}),
      },
      body: JSON.stringify(body),
    });
    const value = await response.json();
    if (!response.ok) throw new Error(value.code || "REQUEST_FAILED");
    return value;
  };
  function format(item, value) {
    if (value == null) return t("notSet");
    if (item?.name === "backupSchedule") return t(value);
    if (typeof value === "boolean") return t(value ? "enabled" : "disabled");
    if (Array.isArray(value)) return value.join(", ");
    if (typeof value === "number")
      return (
        String(value / (item?.scale ?? 1)) + (item?.unit ? " " + item.unit : "")
      );
    return value;
  }
  function metadata(parent, item) {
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
  function overrideWarning(item) {
    return t("overrideWarning", {
      command: `n624-latex admin system config reset ${item.overrideKey} --reason "Use host value" --yes`,
    });
  }
  const choices = {
    local: "thisComputerOnly",
    lan: "localNetwork",
    internet: "internet",
    custom: "supplyYourOwnCertificate",
    automatic: "automaticLanHttps",
    "akebi-keyless": "akebiKeylessSigning",
    "akebi-local-acme": "akebiObtainALocalCertificateAutomatically",
  };
  function setting(parent, item) {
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
    if (item.values && item.type === "string") {
      if (name !== "backupSchedule") option(input, "", t("selectAnOption"));
      for (const value of item.values.filter(
        (value) => value !== "cloudflare" || name !== tls,
      ))
        option(input, value, t(choices[value] ?? value));
    } else {
      input.type =
        { integer: "number", boolean: "checkbox" }[item.type] ?? "text";
      if (item.type === "integer") {
        input.min = String(item.minimum / item.scale);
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
    controls.set(name, { row, input });
    write(name);
    metadata(row, item);
    const update = () => {
      const value = input.value.trim();
      if (name === "publicOrigin" || name === terms)
        input.dataset.edited = "true";
      draft[name] =
        item.type === "boolean"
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
  function write(name) {
    const input = controls.get(name)?.input;
    if (!input) return;
    const item = fields.get(name),
      value = draft[name];
    if (item.type === "boolean") input.checked = value === true;
    else if (item.type === "integer")
      input.value = value == null ? "" : String(value / item.scale);
    else input.value = Array.isArray(value) ? value.join(", ") : (value ?? "");
  }
  function set(name, value) {
    draft[name] = value;
    write(name);
  }
  function lanShortcuts(parent, authority = false) {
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
      select.value = inventory.interfaces.some(
        (entry) => entry.address === draft[address],
      )
        ? draft[address]
        : "";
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
  function showLabel(id, show) {
    el(id).closest("label").hidden = !show;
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
  function authChoice(values) {
    return values[backend] === "cloudflare-access"
      ? values[backend]
      : values[oidc]
        ? values[password]
          ? "both"
          : "oidc"
        : "password";
  }
  function clearInitialProviderCredentials() {
    for (const id of ["owner-subject", "oidc-secret"]) el(id).value = "";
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
    for (const [name, { row, input }] of controls) {
      const item = fields.get(name);
      row.hidden = !applicable(item) || (name === "publicOrigin" && automatic);
      input.disabled = row.hidden || !item.editable;
      if (name === tls)
        input.querySelector('option[value="automatic"]').disabled =
          draft[scope] !== "lan";
    }
    if (initial || ingress) {
      const lan = standalone && draft[scope] === "lan";
      showLabel("lan-interface", lan);
      showLabel("lan-authority", lan && automatic);
    }
    el("setup-auth").querySelector(
      'option[value="cloudflare-access"]',
    ).disabled = standalone;
    el("setup-auth").value = authChoice(draft);
    for (const id of ["owner-name", "owner-email", "deployment-user"])
      showLabel(id, initial);
    const auth = state.review.deployment.authentication.authentication;
    const ownsPassword = fields.size
      ? draft[backend] === "native" && draft[password]
      : auth.passwordEnabled;
    const ownsOidc = fields.size
      ? draft[backend] === "native" && draft[oidc]
      : auth.oidcEnabled;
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
  function openPreparation(options, optional = false) {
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
    ])
      el(id).value = "";
    el("prepare-secret-only").checked = false;
  }
  function render(value) {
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
    if (fields.size && !ingress)
      metadata(el("authentication-metadata"), {
        ...fields.get(backend),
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
    const values = {};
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
      if (
        (changed(name) ||
          (initial &&
            name === "publicOrigin" &&
            controls.get(name)?.input.dataset.edited) ||
          (name === terms && controls.get(name)?.input.dataset.edited)) &&
        value !== null
      )
        values[name] = value;
      if (item.host !== null && value === null && controls.has(name))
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
      for (const name of [scope, tls, address])
        if (draft[name] != null) values[name] = draft[name];
    }
    return values;
  }
  function preparation() {
    const method = el("prepare-method").value;
    const result = { method, ownerId: el("prepare-id").value.trim() };
    if (method === "password") {
      if (el("prepare-password").value !== el("prepare-confirm").value)
        throw new Error(t("passwordMismatch"));
      result.loginName = el("prepare-login").value.trim();
      result.password = el("prepare-password").value;
    } else {
      if (
        method === "oidc" &&
        requirements.canStageSecretOnly &&
        el("prepare-secret-only").checked
      )
        result.secretOnly = true;
      else result.subject = el("prepare-subject").value;
      if (method === "oidc" && el("prepare-secret").value)
        result.oidcClientSecret = el("prepare-secret").value;
    }
    return result;
  }
  function showReview(value) {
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
        if (item.shadowed) {
          add(
            row,
            "p",
            `${t("effectiveValue")} · ${format(field, item.effective)}`,
          );
          add(row, "p", overrideWarning(field));
        }
      }
    } else if (value.unchanged) add(summary, "p", t("noChanges"));
    for (const [heading, changes] of [
      ["credentialChanges", value.credentialChanges],
      ["generatedConfigChanges", value.generatedConfigChanges],
    ]) {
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
  el("settings").addEventListener("submit", async (event) => {
    event.preventDefault();
    invalidate();
    el("fields").disabled = true;
    try {
      const body = { patch: patch() };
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
      status(
        t(
          error.message === "INVALID_REVIEW"
            ? "invalidSettings"
            : error.message,
        ),
      );
      if (error.message === "RECOVERY_REQUIRED") el("recover").hidden = false;
    } finally {
      el("fields").disabled = false;
    }
  });
  el("optional-prepare").addEventListener("click", () => {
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
  function credentials() {
    if (!(initial || ingress)) return undefined;
    const result = {};
    if (initial) {
      const auth = reviewed.deployment.authentication.authentication;
      const owner = { displayName: el("owner-name").value };
      if (el("owner-email").value) owner.email = el("owner-email").value;
      if (auth.passwordEnabled) {
        if (el("owner-password").value !== el("owner-confirm").value)
          throw new Error(t("passwordMismatch"));
        owner.loginName = el("owner-login").value;
        owner.password = el("owner-password").value;
      } else owner.subject = el("owner-subject").value;
      result.owner = owner;
      result.deploymentUser = el("deployment-user").value;
      if (auth.oidcEnabled) result.oidcClientSecret = el("oidc-secret").value;
      if (
        (!auth.passwordEnabled && !owner.subject) ||
        (auth.oidcEnabled && !result.oidcClientSecret)
      )
        throw new Error(t("INVALID_INITIAL_CREDENTIALS"));
    }
    return {
      ...result,
      ...ingressCredentials(
        reviewed.deployment.ingress?.mode === "standalone",
        reviewed.deployment.ingress?.tlsProvider,
      ),
    };
  }
  function ingressCredentials(standalone, tlsProvider) {
    const result = {};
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
  el("apply").addEventListener("click", async () => {
    if (!confirmation) return;
    const body = { confirmation };
    try {
      if (initial) body.credentials = credentials();
    } catch (error) {
      status(error.message);
      return;
    }
    confirmation = null;
    el("fields").disabled = el("apply").disabled = el("close").disabled = true;
    status(t("applying"));
    try {
      await post("/api/apply", body);
      status(t("applied"));
      if (initial) el("chatgpt-setup").hidden = false;
    } catch (error) {
      const needsReview = [
        "SETTINGS_CHANGED",
        "OIDC_SECRET_REQUIRED",
        "OIDC_SECRET_PATH_MIGRATION_REQUIRED",
        "ACTIVE_OIDC_PROVIDER",
      ].includes(error.message);
      status(
        t(
          needsReview ||
            [
              "OWNER_PREPARATION_COMMITTED",
              "OWNER_PREPARATION_INDETERMINATE",
            ].includes(error.message)
            ? error.message
            : "applyUnconfirmed",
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
      for (const id of [
        "owner-password",
        "owner-confirm",
        "oidc-secret",
        "tls-key",
        "lan-invitation",
      ])
        el(id).value = "";
    }
  });
  el("recover").addEventListener("click", async () => {
    clearInvitation();
    clearInitialProviderCredentials();
    clearPreparation();
    el("recover").disabled = true;
    status(t("recovering"));
    try {
      const result = await post("/api/recover", { confirmation: "RECOVER" });
      if (result.phase === "complete") {
        status(t("recovered"));
        if (initial) el("chatgpt-setup").hidden = false;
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
    } catch {
      status(t("recoveryFailed"));
    } finally {
      el("recover").disabled = false;
    }
  });
  el("close").addEventListener("click", async () => {
    try {
      await post("/api/close", {});
      el("fields").disabled =
        el("close").disabled =
        el("apply").disabled =
          true;
      status(t("closed"));
    } catch (error) {
      status(error.message);
    }
  });
  el("skip-chatgpt").addEventListener("click", () => {
    el("chatgpt-setup").hidden = true;
    status(t("skippedChatGptConnection"));
  });
  (async () => {
    try {
      const session = await post("/api/session", { bootstrap });
      token = session.token;
      csrf = session.csrf;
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
})();
