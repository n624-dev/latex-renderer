import { menuBack } from "../../packages/server-setup-core/src/terminal-picker.mjs";
import {
  deliveryFeedback,
  deliveryConfirmation,
} from "../../packages/server-setup-core/src/delivery-review.mjs";
import {
  retentionCode,
  retentionOptions,
} from "../../packages/server-setup-core/src/retention-options.mjs";
import {
  choose,
  passwordInput,
  hostChoices,
  runHostChoice,
} from "./server-host-cui.mjs";
import {
  inventoryLine,
  setupEnvironmentInventory,
} from "./server-settings-inventory.mjs";
import { networkInterfaces } from "node:os";
import { formatBytes } from "../../packages/shared/src/locale.ts";
import {
  outputStatusRows,
  outputWarning,
} from "../../packages/server-setup-core/src/output-status-view.mjs";
import { resourceFindingText } from "../../packages/server-setup-core/src/resource-finding-view.mjs";
import {
  settingOptionLabel,
  settingValue,
  showProxyContext,
} from "../../packages/server-setup-core/src/setting-display.mjs";
import {
  fontStatusCommand,
  terminalSetupLocale,
  terminalSetupText as t,
} from "./setup-messages.mjs";
import {
  createServerSetupSession,
  lanHttpsInterfaceChoices,
  serverSetupInitialOwnerPlan,
} from "../../packages/server-setup-core/src/index.mjs";
import {
  canReuseWizardTls,
  wizardIngressPolicy,
  wizardConfirmation,
  wizardSettings,
  wizardSource,
  wizardValue,
} from "./server-setup-wizard.mjs";

const categoryNames = ["network", "authentication", "runtime", "idle"];
const backend = "authentication.backend";
const password = "authentication.passwordEnabled";
const oidc = "authentication.oidcEnabled";
const networkScope = "ingress.accessScope";
const tls = "ingress.tlsProvider";
const address = "ingress.listenAddress";
const networks = "ingress.allowedNetworks";

function warnOverride(io, item) {
  io.print(
    t("overrideWarning", {
      command: `n624-latex admin system config reset ${item.overrideKey} --reason "Use host value" --yes`,
    }),
  );
}

async function editSetting(io, item, draft, edited) {
  const { name } = item;
  const current = draft[name];
  if (item.description)
    io.print(
      t(item.description) +
        (item.description === "managerBuilderHelp"
          ? ` ${t("activeRuntime")}  ${item.activeBuilder ?? "unknown"}`
          : ""),
    );
  for (const [label, value] of [
    ["currentValue", item.host],
    ["defaultValue", item.default],
    ["effectiveValue", item.effective],
  ])
    io.print(`${t(label)}  ${wizardValue(item, value, t)}`);
  io.print(`${t("settingSource")}  ${t(wizardSource(item))}`);
  if (item.minimum !== undefined && item.maximum < Number.MAX_SAFE_INTEGER)
    io.print(
      `${t("allowedValues")}  ${wizardValue(item, item.minimum, t)} – ${wizardValue(item, item.maximum, t)}`,
    );
  if (
    name === "backupSchedule" ||
    name === "runtime.outputMode" ||
    retentionOptions(name)
  ) {
    const selected = await choose(
      io,
      item.values.map((value) => wizardValue(item, value, t)),
      `${t(item.label)} [${wizardValue(item, current, t)}; ${t("keepValue")}]`,
      retentionOptions(name),
    );
    if (selected >= 0) {
      draft[name] =
        retentionCode(name, item.values[selected]) ?? item.values[selected];
      edited.add(name);
    }
    return;
  }
  if (name === backend) {
    const methods = [
      "password",
      "oidc",
      "both",
      ...(draft.deploymentMode === "cloudflare" ? ["cloudflare-access"] : []),
    ];
    const currentMethod =
      current === "cloudflare-access"
        ? current
        : draft[oidc]
          ? draft[password]
            ? "both"
            : "oidc"
          : "password";
    const selected =
      methods[await choose(io, methods, `${t(item.label)} [${currentMethod}]`)];
    if (selected) {
      draft[backend] = selected === "cloudflare-access" ? selected : "native";
      draft[password] = ["password", "both"].includes(selected);
      draft[oidc] = ["oidc", "both"].includes(selected);
    }
    return;
  }
  if (name === address && draft[networkScope] === "lan") {
    const interfaces = lanHttpsInterfaceChoices(
      io.interfaces ?? networkInterfaces(),
    );
    const selected = await choose(
      io,
      [
        ...interfaces.map(
          (entry) =>
            `${entry.interfaceName} / ${entry.address} / ${entry.network}`,
        ),
        t("enterListenAddress"),
      ],
      `${t("lanInterface")} [${wizardValue(item, current, t)}]`,
    );
    if (selected === -1) return;
    if (interfaces[selected]) {
      draft[address] = interfaces[selected].address;
      draft[networks] = [interfaces[selected].network];
      return;
    }
  }
  const choices =
    item.type === "boolean"
      ? ["true", "false"]
      : name === tls
        ? draft[networkScope] === "lan"
          ? ["custom", "automatic"]
          : ["custom"]
        : item.values;
  const canReset = item.default === null || item.allowUnset;
  const entry = (
    await io.ask(
      `${t(item.label)} [${wizardValue(item, current, t)}${choices ? " / " + choices.join(", ") : ""}${canReset ? " / default" : ""}; ${t("keepValue")}] `,
    )
  ).trim();
  if (!entry) return;
  if (canReset && entry === "default") {
    draft[name] = null;
    return;
  }
  const parts =
    item.type === "string[]"
      ? entry.split(",").map((value) => value.trim())
      : [entry];
  if (choices && parts.some((value) => !choices.includes(value))) {
    io.print(t("invalidChoice"));
    return;
  }
  const value =
    item.type === "integer"
      ? Number(entry) * item.scale
      : item.type === "boolean"
        ? entry === "true"
        : item.type === "string[]"
          ? parts
          : entry;
  draft[name] = value;
  edited.add(name);
  if (name === networkScope && current !== value) {
    draft[address] =
      value === "lan" ? null : value === "local" ? "127.0.0.1" : "0.0.0.0";
    draft[tls] = "custom";
  }
  if (
    name === "deploymentMode" &&
    current !== value &&
    value === "standalone"
  ) {
    draft[networkScope] = "local";
    draft[address] = "127.0.0.1";
    draft[tls] = "custom";
    if (draft[backend] === "cloudflare-access") {
      draft[backend] = "native";
      draft[password] = true;
      draft[oidc] = false;
    }
  }
  if (
    [
      "ingress.lanHttps.provider.serverOrigin",
      "ingress.lanHttps.issuerId",
    ].includes(name) &&
    current !== value
  )
    draft["ingress.lanHttps.termsAccepted"] = false;
}

async function ownerPreparation(io, requirements) {
  const methods = requirements.methods;
  const method =
    methods.length === 1
      ? methods[0]
      : methods[await choose(io, methods, t("prepareMethod"))];
  if (!method) return;
  const ownerId = (await io.ask(t("prepareOwnerId") + " ")).trim();
  if (!ownerId) return;
  const result = { method, ownerId };
  if (method === "password") {
    result.loginName = (await io.ask(t("ownerLoginName") + " ")).trim();
    result.password = await passwordInput(io);
  } else {
    result.secretOnly = false;
    if (method === "oidc" && requirements.canStageSecretOnly) {
      const choice = io.picker
        ? await choose(
            io,
            [t("exactProviderSubjectNotEmail"), t("secretOnly")],
            t("prepareMethod"),
          )
        : await choose(io, [t("secretOnly")], t("chooseSecretOnly"));
      if (io.picker && choice < 0) return;
      result.secretOnly = choice === (io.picker ? 1 : 0);
    }
    if (!result.secretOnly)
      result.subject = await io.askSecret(
        t("exactProviderSubjectNotEmail") + " ",
      );
    if (method === "oidc") {
      const secret = await io.askSecret(t("oidcClientSecretHidden") + " ");
      if (secret) result.oidcClientSecret = secret;
    }
  }
  return result;
}

async function installCredentials(io, review, initial, reuseTls) {
  const credentials = {};
  if (initial) {
    const owner = {
      displayName: await io.ask(t("initialOwnerDisplayName") + " "),
    };
    credentials.owner = owner;
    const email = await io.ask(t("ownerEmailOptionalNeverUsedTo") + " ");
    if (email) owner.email = email;
    const { bootstrapMethod } = serverSetupInitialOwnerPlan(
      review.deployment.authentication,
    );
    if (bootstrapMethod === "password") {
      owner.loginName = await io.ask(t("ownerLoginName") + " ");
      owner.password = await passwordInput(io);
    } else
      owner.subject = await io.askSecret(
        t("exactProviderSubjectNotEmail") + " ",
      );
    credentials.deploymentUser = await io.ask(
      t("existingNonRootDeploymentUserFor") + " ",
    );
    if (review.deployment.authentication.authentication.oidcEnabled)
      credentials.oidcClientSecret = await io.askSecret(
        t("oidcClientSecretHidden") + " ",
      );
  }
  if (review.deployment.ingress.tlsProvider === "automatic") {
    const invitation = await io.askSecret(
      t("authorityInvitationHiddenOptionalForOpen") + " ",
    );
    if (invitation) credentials.lanInvitation = invitation;
  } else if (review.deployment.ingress.tlsProvider === "custom") {
    const certificate = (
      await io.ask(
        t(reuseTls ? "certificatePemOrReuse" : "certificatePemFile") + " ",
      )
    ).trim();
    if (certificate || !reuseTls)
      credentials.tls = {
        certificate: await io.readFile(certificate, 512 * 1024),
        privateKey: await io.readFile(
          await io.ask(t("privateKeyPemFileNeverDisplayed") + " "),
          16 * 1024,
        ),
      };
  }
  return credentials;
}

function showConfirmation(io, fields, value, initial, ingress) {
  if (value.unchanged) io.print(t("noChanges"));
  for (const change of value.diff) {
    const item = fields.get(change.name);
    const display = (value) =>
      settingValue(item, value, t, terminalSetupLocale(), formatBytes);
    const before = display(change.before);
    const after = display(change.after);
    io.print(`${t(item.label)}  ${initial ? after : `${before} → ${after}`}`);
    if (change.retentionReduced) io.print(t("retentionReduced"));
    if (change.shadowed) {
      io.print(`${t("effectiveValue")}  ${display(change.effective)}`);
      warnOverride(io, item);
    }
  }
  if (value.diff.some(({ name }) => retentionOptions(name)))
    io.print(t("projectPinningHelp"));
  if (
    value.trustLoopbackProxy !== undefined &&
    showProxyContext(value.diff, fields, initial || ingress)
  ) {
    const field = fields.get("operator.trustLoopbackProxy");
    io.print(
      `${t(field?.label ?? "trustProxy")}  ${wizardValue(field, value.trustLoopbackProxy, t)}`,
    );
  }
  for (const [heading, changes] of [
    ["credentialChanges", value.credentialChanges],
    ["generatedConfigChanges", value.generatedConfigChanges],
  ]) {
    if (!changes.length) continue;
    io.print(t(heading));
    for (const change of changes) io.print(`  ${t(change)}`);
  }
  for (const [label, content] of outputStatusRows(
    value.outputStorage,
    t,
    formatBytes,
    initial,
  ))
    io.print(`${label}  ${content}`);
  const warning = outputWarning(value.outputStorage, t);
  if (warning) io.print(warning);
  if (value.tmpfsOutputWarning) io.print(t("outputTmpfsWarning"));
  if (value.outputMemoryWarning) io.print(t("outputLowMemory"));
  for (const finding of value.resourceFindings)
    io.print(resourceFindingText(finding, t));
  if (value.services.length) {
    io.print(t(initial ? "servicesStart" : "servicesRestart"));
    for (const service of value.services) io.print(`  ${service}`);
  }
  if (value.sessions.length)
    io.print(
      `${t("sessionImpact")}  ${value.sessions.map((method) => (method === "Password" ? t("password") : method)).join(", ")}`,
    );
  if (ingress && value.diff.some((change) => change.name === "publicOrigin"))
    io.print(t("originSessionImpact"));
  if (value.ownerPreparation) {
    io.print(
      `${t("prepareOwnerImpact")}  ${settingOptionLabel(backend, value.ownerPreparation.method, t)}  ${value.ownerPreparation.ownerId ?? ""}`,
    );
    if (value.ownerPreparation.revokesOwnerSessions)
      io.print(t("ownerSessionImpact"));
    if (value.ownerPreparation.stagesOidcSecret)
      io.print(t("stageSecretImpact"));
  }
  if (initial) io.print(t("initialOwnerImpact"));

  if (value.cloudflare) io.print(t("cloudflareSetupImpact"));
}

export async function runServerSetupCui(host, io, operations, finish) {
  for (;;) {
    const result = await runSession(host, io, operations);
    if (result.restore) {
      const { restoreMenu } = await import("./restore-command.mjs");
      try {
        return await restoreMenu(io);
      } catch (error) {
        if (error === menuBack) continue;
        throw error;
      }
    }
    if (result.applied) await finish?.();
    return result;
  }
}

async function askOrBack(io, prompt) {
  try {
    return await io.ask(prompt);
  } catch (error) {
    if (error !== menuBack) throw error;
  }
}
async function runSession(host, io, operations) {
  const session = createServerSetupSession(host);
  function warnIfUnaudited(result) {
    if (result.audit === "failed") io.print(t("auditWriteFailed"));
  }
  const recover = async () => {
    try {
      const result = await session.recover();
      warnIfUnaudited(result);
      return result;
    } catch (error) {
      warnIfUnaudited(error);
      if (error.detail) io.print(error.detail);
      throw error;
    }
  };
  try {
    let state;
    try {
      state = await session.status();
    } catch (error) {
      // A broken configuration must not hide the local recovery commands.
      if (!operations) throw error;
      io.print(t("HOST_REVIEW_FAILED"));
      const choices = hostChoices();
      for (;;) {
        const selected = await choose(
          io,
          [...choices, t("restoreMenu")],
          t("selectSetting"),
        );
        if (selected < 0) return { applied: false };
        if (selected === choices.length) return { restore: true };
        await runHostChoice(io, operations, selected);
      }
    }
    for (;;) {
      const initial = state.scope === "initial-prepared-host";
      const ingress = state.scope === "ingress-prepared-host";
      io.print(
        t(
          initial
            ? "initialScope"
            : ingress
              ? "ingressScope"
              : "serverSettings",
        ),
      );
      const fields = new Map(
        wizardSettings(state).map((item) => [item.name, item]),
      );
      const draft = Object.fromEntries(
        [...fields].map(([name, item]) => [
          name,
          item.draft ?? item.host ?? item.default ?? null,
        ]),
      );
      const baseline = { ...draft };
      const edited = new Set();
      if ((initial || ingress) && !state.review.deployment.ingress) {
        draft[networkScope] = "local";
        draft[tls] = "custom";
      }
      const categories = categoryNames.filter((category) =>
        [...fields.values()].some(
          (item) => item.category === category && item.editable,
        ),
      );
      for (const item of fields.values())
        if (
          item.overrideKey &&
          item.override !== null &&
          item.host !== item.override
        )
          warnOverride(io, item);
      const applicable = (item) =>
        item.editable &&
        item.when.every(([key, value]) => draft[key] === value);
      const existing = !initial && !ingress;
      const choices = existing && operations ? hostChoices() : [];
      const policy =
        existing &&
        state.review.deployment.authentication.deployment.mode === "standalone"
          ? operations?.ingressPolicy
          : undefined;
      const hostStart = categories.length + 4;
      const policyIndex =
        hostStart +
        choices.length +
        1 +
        Number(Boolean(operations?.notifications));
      const fontIndex = policyIndex + Number(Boolean(policy));
      for (;;) {
        const selected = await choose(
          io,
          [
            ...categories.map((name) => t(name)),
            t("reviewMenu"),
            t("recoverInterruptedSetup"),
            t("quitMenu"),
            t("environmentInventory"),
            ...choices,
            ...(existing ? [t("restoreMenu")] : []),
            ...(existing && operations?.notifications ? [t("delivery")] : []),
            ...(policy ? [t("httpsUpdates")] : []),
            ...(existing ? [t("fontStatus")] : []),
          ],
          t("selectCategory"),
        );
        if (selected === -1 || selected === categories.length + 2)
          return { applied: false };
        if (existing && selected === hostStart + choices.length)
          return { restore: true };
        if (existing && selected === fontIndex) {
          io.print(t("fontPolicy"));
          io.print(t("fontAdmin"));
          io.print(t("fontAuthorization"));
          io.print(t("fontSafety"));
          io.print(t("fontRetirementCheck"));
          io.print(t("fontArchiveCheck"));
          io.print(t("fontDelivery"));
          io.print(t("fontAccount"));
          io.print(t("fontCli"));
          io.print(fontStatusCommand);
          continue;
        }
        if (policy && selected === policyIndex) {
          await runIngressPolicyCui(policy, io);
          continue;
        }
        if (
          existing &&
          operations?.notifications &&
          selected === hostStart + choices.length + 1
        ) {
          await runDeliveryCui(operations.notifications, io);
          continue;
        }
        if (selected >= hostStart) {
          await runHostChoice(io, operations, selected - hostStart);
          continue;
        }
        if (selected === categories.length + 3) {
          const inventory = setupEnvironmentInventory(
            state.review,
            state.settings,
            { initial },
          );
          for (const row of inventory) io.print(inventoryLine(row, t));
          continue;
        }
        if (selected === categories.length + 1) {
          if (
            (await askOrBack(io, t("confirmRecovery") + " "))?.trim() !==
            "RECOVER"
          )
            continue;
          const result = await recover();
          if (result.phase === "complete") {
            io.print(t("recoveredAndVerified"));
            return { applied: true };
          }
          state = await session.status();
          io.print(t("reviewRecovery"));
          break;
        }
        if (selected < categories.length) {
          for (;;) {
            const items = [...fields.values()].filter(
              (item) =>
                item.category === categories[selected] &&
                applicable(item) &&
                ![password, oidc].includes(item.name) &&
                !(
                  item.name === "publicOrigin" &&
                  draft.deploymentMode === "standalone" &&
                  draft[networkScope] === "lan" &&
                  draft[tls] === "automatic"
                ),
            );
            const item =
              items[
                await choose(
                  io,
                  items.map(
                    (item) =>
                      `${t(item.label)} [${wizardValue(item, draft[item.name], t)}]`,
                  ),
                  t("selectSetting"),
                )
              ];
            if (!item) break;
            try {
              await editSetting(io, item, draft, edited);
            } catch (error) {
              if (error !== menuBack) throw error;
            }
          }
          continue;
        }
        const patch = Object.fromEntries(
          [...fields.values()]
            .filter(
              (item) =>
                applicable(item) &&
                (draft[item.name] !== null ||
                  item.default === null ||
                  item.allowUnset) &&
                (JSON.stringify(draft[item.name]) !==
                  JSON.stringify(baseline[item.name]) ||
                  (initial &&
                    item.name === "publicOrigin" &&
                    edited.has(item.name)) ||
                  (item.name === "ingress.lanHttps.termsAccepted" &&
                    edited.has(item.name))) &&
                !(
                  [password, oidc].includes(item.name) &&
                  draft[backend] !== "native"
                ) &&
                !(
                  item.name === "publicOrigin" &&
                  draft.deploymentMode === "standalone" &&
                  draft[networkScope] === "lan" &&
                  draft[tls] === "automatic"
                ),
            )
            .map(({ name }) => [name, draft[name]]),
        );
        // A newly selected LAN scope requires an explicit interface.
        if (
          draft.deploymentMode === "standalone" &&
          draft[networkScope] === "lan" &&
          !draft[address]
        ) {
          io.print(t("requireInterface"));
          continue;
        }
        let checked;
        // Session validation masks credential errors. Keep terminal cancellation
        // local so a cancelled read never becomes a validation retry.
        let interruptedRead;
        try {
          checked = await session.preview(patch, {
            patch: true,
            ...(ingress
              ? {
                  collectIngressCredentials: (review) =>
                    installCredentials(
                      io,
                      review,
                      false,
                      canReuseWizardTls(state),
                    ).catch((error) => {
                      if (error === menuBack || error.name === "AbortError")
                        interruptedRead = error;
                      throw error;
                    }),
                }
              : {}),
          });
          if (!checked.confirmation && checked.wizard?.requirements) {
            io.print(t("ownerRequired"));
            const preparation = await ownerPreparation(
              io,
              checked.wizard.requirements,
            );
            if (!preparation) continue;
            checked = await session.preview(patch, {
              patch: true,
              preparation,
            });
          } else if (
            checked.wizard?.optionalPreparation &&
            (await io.ask(t("offerOwnerPreparation") + " ")).trim() ===
              "PREPARE"
          ) {
            const preparation = await ownerPreparation(
              io,
              checked.wizard.optionalPreparation,
            );
            if (!preparation) continue;
            checked = await session.preview(patch, {
              patch: true,
              preparation,
            });
          }
        } catch (error) {
          if (interruptedRead === menuBack || error === menuBack) continue;
          if (interruptedRead) throw interruptedRead;
          if (error.name === "AbortError") throw error;
          io.print(t(error.code ?? "retrySettings"));
          continue;
        }
        const value = wizardConfirmation(state, checked);
        if (!value.confirmation) continue;
        showConfirmation(io, fields, value, initial, ingress);
        let credentials;
        try {
          credentials = initial
            ? await installCredentials(io, value.review, true, false)
            : undefined;
          if (
            (await io.ask(t("typeApplyToApplyAnythingElse") + " ")) !== "APPLY"
          ) {
            io.print(t("cancelledNoSettingsApplied"));
            return { applied: false };
          }
        } catch (error) {
          if (error === menuBack) continue;
          throw error;
        }
        try {
          warnIfUnaudited(await session.apply(value.confirmation, credentials));
        } catch (error) {
          warnIfUnaudited(error);
          if (
            [
              "SETTINGS_CHANGED",
              "OIDC_SECRET_REQUIRED",
              "OIDC_SECRET_PATH_MIGRATION_REQUIRED",
              "ACTIVE_OIDC_PROVIDER",
            ].includes(error.code)
          ) {
            io.print(t(error.code));
            return { applied: false };
          }
          if (
            [
              "OWNER_PREPARATION_COMMITTED",
              "OWNER_PREPARATION_INDETERMINATE",
            ].includes(error.code)
          )
            io.print(t(error.code));
          if (error.detail) io.print(error.detail);
          if (
            !host.recover ||
            (await io.ask(t("setupFailedTypeRecoverToReconcile") + " ")) !==
              "RECOVER"
          )
            throw new Error("Recovery required", { cause: error });
          const recovered = await recover();
          if (recovered.phase !== "complete")
            throw new Error("Review host state before retrying setup", {
              cause: error,
            });
        }
        io.print(t("appliedVerifyOwnerLoginAndA"));
        return { applied: true };
      }
    }
  } finally {
    session.close();
  }
}

async function runIngressPolicyCui(run, io) {
  try {
    const { view, preview } = await wizardIngressPolicy(run);
    const { status, templateVersion, actions } = view;
    io.print(t("httpsPolicy-" + status));
    if (!actions.length) return;
    io.print("/etc/latex-renderer/ingress-nginx.conf");
    io.print(t("httpsTemplate") + " " + templateVersion);
    const action =
      actions[
        await choose(
          io,
          actions.map((item) => t("httpsPolicy-" + item)),
          t("selectSetting"),
        )
      ];
    if (!action) return;
    const apply = await preview(action);
    io.print(t("httpsPolicy-" + action));
    io.print(t("httpsPolicyEffect"));
    if ((await io.ask(t("typeApplyToApplyAnythingElse") + " ")) !== "APPLY") {
      io.print(t("cancelledNoSettingsApplied"));
      return;
    }
    const result = await apply();
    io.print(t("hostDone"));
    if (result.audit === "failed") io.print(t("auditWriteFailed"));
  } catch (error) {
    if (error === menuBack) return;
    if (error.name === "AbortError") throw error;
    io.print(
      t(error.code === "SETTINGS_CHANGED" ? error.code : "couldNotVerify"),
    );
    if (error.audit === "failed") io.print(t("auditWriteFailed"));
  }
}

export async function runDeliveryCui(run, io) {
  try {
    const review = await run({ action: "status" });
    const channels = ["webhook", "smtp"];
    for (;;) {
      const channel =
        channels[
          await choose(
            io,
            channels.map(
              (name) =>
                name +
                ": " +
                t(review[name].length ? "enabled" : "disabled") +
                (review.saved[name] ? " (ID " + review.saved[name] + ")" : ""),
            ),
            t("delivery"),
          )
        ];
      if (!channel) return;
      for (;;) {
        try {
          if ((await deliveryAction(run, io, review, channel)) === menuBack)
            break;
          return;
        } catch (error) {
          if (error !== menuBack) throw error;
        }
      }
    }
  } catch (error) {
    if (error.name === "AbortError") throw error;
    io.print(
      t(
        error?.code === "SETTINGS_CHANGED"
          ? "SETTINGS_CHANGED"
          : "operationFailed",
      ),
    );
  }
}
async function deliveryAction(run, io, review, channel) {
  const current = review[channel];
  const actions = current.length
    ? ["change", "deliveryKinds", "deliveryTest", "deliveryDisable"]
    : ["change"];
  const operation =
    actions[
      await choose(
        io,
        actions.map((key) => t(key)),
        t("selectAnOption"),
      )
    ];
  if (!operation) return io.picker ? menuBack : undefined;
  const action =
    operation === "deliveryTest"
      ? "test"
      : operation === "deliveryDisable"
        ? "disable"
        : "set";
  const expectedVersion = review.versions?.[channel];
  if (!expectedVersion) return io.print(t("SETTINGS_CHANGED"));
  const request = {
    action,
    channel,
    expectedId: review.saved[channel],
    expectedVersion,
  };
  if (action === "set") {
    io.print(t("deliveryHelp"));
    const selected = new Set(current);
    for (;;) {
      const index = await choose(
        io,
        [
          ...review.kinds.map(
            (kind) => (selected.has(kind) ? "[x] " : "[ ] ") + t(kind),
          ),
          t("applyTheseSettings"),
        ],
        t("deliveryKinds"),
      );
      if (index < 0 && io.picker) throw menuBack;
      if (index < 0) return;
      if (index === review.kinds.length) break;
      const kind = review.kinds[index];
      if (selected.has(kind)) selected.delete(kind);
      else selected.add(kind);
    }
    if (!selected.size) {
      io.print(t("invalidSettings"));
      return;
    }
    request.kinds = [...selected];
    if (operation === "change") {
      const destination = {};
      for (const key of review.fields[channel]) {
        const label = key === "password" ? t("password") : t("delivery_" + key);
        if (key === "connection") {
          const modes = ["tls", "starttls", "plainLoopback"];
          const mode =
            modes[
              await choose(
                io,
                modes.map((name) => t("delivery_" + name)),
                label,
              )
            ];
          if (!mode && io.picker) throw menuBack;
          if (!mode) return;
          destination[key] = mode;
        } else if (key === "login")
          destination[key] = (await io.askSecret(label + " ")).trim();
        else if (["url", "key", "password"].includes(key))
          destination[key] = await io.askSecret(label + " ");
        else {
          const value = (await io.ask(label + " ")).trim();
          destination[key] = key === "port" ? Number(value) : value;
        }
      }
      request.destination = destination;
    }
  }
  const confirmation = deliveryConfirmation(review, request, t);
  if (!confirmation) return io.print(t("invalidSettings"));
  io.print(confirmation.question);
  for (const [label, value] of confirmation.rows)
    io.print(label + ": " + value);
  if (confirmation.help) io.print(confirmation.help);
  if (
    (await io.ask(t("typeApplyToApplyAnythingElse") + " ")).trim() !== "APPLY"
  )
    return;
  try {
    await run(request);
  } catch (error) {
    if (error?.code === "SETTINGS_CHANGED") throw error;
    const rejected = [
      "INVALID_REQUEST",
      "SESSION_BUSY",
      "REQUEST_TOO_LARGE",
    ].includes(error?.code);
    return io.print(
      deliveryFeedback(channel, action, rejected ? "rejected" : "unknown", t),
    );
  }
  io.print(deliveryFeedback(channel, action, "accepted", t));
}

export async function runSetupBackupCui(retention, io) {
  io.print(t("initialBackupRetention"));
  io.print(t("initialBackupRetentionHelp"));
  try {
    let review = await retention({});
    while (review.status === "awaiting-backup" || review.status === "review") {
      io.print(
        [
          t(review.schedule),
          `${t("backupFreeSpace")}  ${formatBytes(review.freeBytes)}`,
          `${t("backupSize")}  ${formatBytes(review.firstBackup?.bytes)}`,
        ].join("\n"),
      );
      if (review.status === "review") break;
      io.print(
        t("backupWaiting") +
          ` (${review.backup.active} / ${review.backup.result})`,
      );
      const selected = await choose(
        io,
        [t("createFirstBackup"), t("refreshBackup")],
        t("backupChoose"),
      );
      if (selected === -1) {
        if (io.picker) throw menuBack;
        return;
      }
      review = await retention(selected === 0 ? { create: true } : {});
    }
    if (review.status !== "review") return;
    const policy = {};
    for (const [key, suggested] of Object.entries(review.candidates)) {
      const value = (await io.ask(`${t(key)} [${suggested}] `)).trim();
      policy[key] =
        value === "" ? suggested : /^\d+$/.test(value) ? Number(value) : NaN;
    }
    const plan = await retention({ policy });
    if (!plan.previewToken) return;
    io.print(
      t("backupDeleteCount", { count: plan.proposedPlan.delete.length }),
    );
    for (const archive of plan.proposedPlan.delete) io.print(`  ${archive}`);
    for (const warning of plan.proposedPlan.warnings) io.print(t(warning));
    if ((await io.ask(t("backupConfirmPrompt") + " ")).trim() !== "PRUNE")
      return;
    const result = await retention({ policy, confirmation: plan.previewToken });
    io.print(
      t(
        result.prune.status === "succeeded"
          ? "backupConfirmed"
          : "backupPrunePending",
      ),
    );
    for (const warning of result.prune.warnings) io.print(t(warning));
  } catch (error) {
    if (error === menuBack || error.name === "AbortError") throw error;
    io.print(
      t(
        error.code === "RETENTION_CONFIRMATION_REQUIRED"
          ? error.code
          : "backupSetupFailed",
      ),
    );
  }
}
