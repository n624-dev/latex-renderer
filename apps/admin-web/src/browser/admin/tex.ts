import type { AdminView } from "./view.js";
import { formText, requireElement, required } from "./view.js";
import {
  createOperationProgress,
  type ProgressOperation,
} from "./operation-progress.js";

interface TexSelector {
  mode: string;
  value?: string | null;
}

interface TexRuntime {
  languages?: string[];
  effectiveLanguageCollections?: string[];
  snapshotDate?: string | null;
  selector?: TexSelector | null;
  periodSelector?: TexSelector | null;
  appliedAt?: string | null;
  baseDigest?: string | null;
  securityUpdate?: { advisoryIds: string[]; cves: string[] };
}

export const cadenceLabels = {
  daily: "retentionDaily",
  weekly: "retentionWeekly",
  monthly: "texUpdateMonthly",
  manual: "texUpdateManual",
} as const;

const securityStatusLabels = {
  "paused-for-downgrade": "texSecurityAwaitingEvidence",
  "awaiting-trusted-evidence": "texSecurityAwaitingEvidence",
  "no-applicable-advisory": "texSecurityNoApplicableAdvisory",
  "base-unidentified": "texSecurityBaseUnidentified",
  "security-update-applied": "texSecurityUpdateApplied",
  affected: "texRunningAffectedImage",
  "advisory-check-failed": "failed",
  "security-update-failed": "failed",
} as const;

interface TexDowngradePause {
  releaseId: string;
  pausedAt: string;
  reason: string;
}

interface TexState {
  desired?: {
    selector?: TexSelector | null;
    languages?: string[];
    autoUpdate?: boolean;
  } | null;
  updatePolicy?: {
    effectiveNormalAutoUpdateMode: keyof typeof cadenceLabels;
    securityAutoUpdateEnabled: boolean | null;
    securityAutoUpdateStatus:
      keyof typeof securityStatusLabels | "disabled" | "unconfigured";
    securityCheckedAt?: string;
    lastSecurityCheckStatus?: keyof typeof securityStatusLabels;
  };
  current?: TexRuntime | null;
  previous?: TexRuntime | null;
  securityDowngradePause?: TexDowngradePause;
  lastSecurityDowngradeCheck?: TexDowngradePause & {
    status: keyof typeof securityStatusLabels;
    checkedAt: string;
  };
  runningAffectedImage?: {
    advisoryIds: string[];
    cves: string[];
    retryAt: string | null;
  };
  unresolvedAdvisoryApplicability?: TexState["runningAffectedImage"];
  lastApplyError?: string | null;
  activeOperationId?: string | null;
  lastOperationId?: string | null;
}

interface TexImages {
  registryUnavailable?: boolean;
  repository?: string;
  daily?: string[];
  weekly?: string[];
  monthly?: string[];
}

interface TexLanguage {
  id: string;
  description?: string;
  name?: string;
  recommended?: boolean;
}

interface TexLanguages {
  items: TexLanguage[];
  countryOverride?: string | null;
  effectiveCountry?: string | null;
  detectedCountry?: string | null;
  catalogUnavailable?: boolean;
}

interface TexInventory {
  total: number;
  items: string[];
  truncated?: boolean;
}

type TexOperation = ProgressOperation;

export function createTex({
  adminMessage,
  adminAction,
  beginManagerWatch,
  bytes,
  confirmDialog,
  err,
  esc,
  fmt,
  jsonBody,
  me,
  ok,
  out,
  request,
  section,
  watchManagerOperation,
}: AdminView) {
  function texLanguageLabel(item: TexLanguage) {
    return item.description || item.name || item.id;
  }
  function texSelectorDisplay(selector: TexSelector | null | undefined) {
    if (!selector) return adminMessage("notSet");
    if (selector.mode === "latest") return adminMessage("latestVersion");
    if (selector.mode === "weekly")
      return `${adminMessage("weeklyBuild")} ${selector.value}`;
    if (selector.mode === "monthly")
      return `${adminMessage("texUpdateMonthly")} ${selector.value}`;
    return selector.value || selector.mode;
  }
  function texRuntimeCard(value: TexRuntime | null | undefined, title: string) {
    if (!value)
      return (
        '<article class="card"><h3>' +
        esc(title) +
        ('</h3><p class="muted">' +
          esc(adminMessage("none")) +
          "</p></article>")
      );
    const selected = value.languages || [],
      effective = value.effectiveLanguageCollections || selected,
      dependencies = effective.filter((x) => !selected.includes(x));
    return (
      '<article class="card"><h3>' +
      esc(title) +
      ('</h3><dl class="details"><dt>' +
        esc(adminMessage("version")) +
        "</dt><dd>") +
      esc(value.snapshotDate || texSelectorDisplay(value.selector)) +
      ("</dd><dt>" + esc(adminMessage("language")) + "</dt><dd>") +
      esc(selected.join(", ") || adminMessage("none")) +
      ("</dd><dt>" + esc(adminMessage("appliedAt")) + "</dt><dd>") +
      esc(value.appliedAt ? fmt(value.appliedAt) : "—") +
      ("</dd></dl><details><summary>" +
        esc(adminMessage("environmentDetails")) +
        '</summary><dl class="details"><dt>Base digest</dt><dd><code>') +
      esc(value.baseDigest || "—") +
      ("</code></dd><dt>Runtime</dt><dd>" +
        esc(adminMessage("builtAndVerifiedOnThisServer")) +
        "</dd><dt>" +
        esc(adminMessage("requiredLanguageCollections")) +
        "</dt><dd>") +
      esc(dependencies.join(", ") || adminMessage("none")) +
      "</dd></dl></details></article>"
    );
  }
  const operationProgress = createOperationProgress("tex", {
    adminMessage,
    bytes,
    err,
  });
  // `state` is passed only when it was read after the operation ended.
  function renderTexOperation(
    operation: TexOperation,
    reconnecting = false,
    state?: TexState,
  ) {
    const target = document.querySelector("#tex-operation");
    if (!target) return;
    const complete = operation.status === "succeeded";
    operationProgress.render(operation, {
      target,
      reconnecting,
      status: adminMessage(
        operation.status === "running"
          ? "processing"
          : complete
            ? "completedSuccessfully"
            : "failed",
      ),
      pending: texOperationPending(operation),
      complete,
      current: state?.current
        ? {
            label: adminMessage("currentEnvironment"),
            version:
              state.current.snapshotDate ??
              texSelectorDisplay(state.current.selector),
          }
        : undefined,
      rollback:
        me.role === "owner" && state?.previous
          ? adminMessage("rollBackToPrevious")
          : undefined,
    });
  }
  async function texEnvironment() {
    const signal = beginManagerWatch();
    const aborted = () => signal.aborted;
    let watchSignal = signal;
    const watchNewOperation = (operation: TexOperation | null) => {
      if (!operation?.id || watchSignal.aborted) return;
      watchSignal = beginManagerWatch();
      startTexOperation(operation, watchSignal);
    };
    const responses = await Promise.all([
      request("/tex-environment/state", { signal }) as Promise<TexState>,
      request("/tex-environment/images", { signal }) as Promise<TexImages>,
      request("/tex-environment/languages", {
        signal,
      }) as Promise<TexLanguages>,
    ]).catch((error: unknown) => {
      if (!signal.aborted) throw error;
      return undefined;
    });
    if (aborted() || responses === undefined) return;
    const [state, images, languages] = responses;
    const desired = state.desired || {};
    const activeSelector =
      state.current?.periodSelector ?? state.current?.selector;
    const selector =
      activeSelector?.mode === "monthly"
        ? activeSelector
        : (desired.selector ?? { mode: "latest", value: null });
    const selected = new Set(desired.languages || []),
      recommended = languages.items.filter((x) => x.recommended),
      others = languages.items.filter((x) => !x.recommended),
      languageRows = (items: readonly TexLanguage[]) =>
        items
          .map(
            (item) =>
              '<label class="check" data-language-row data-label="' +
              esc((texLanguageLabel(item) + " " + item.id).toLowerCase()) +
              '"><input type="checkbox" name="tex-language" value="' +
              esc(item.id) +
              '"' +
              (selected.has(item.id) ? " checked" : "") +
              "><span>" +
              esc(texLanguageLabel(item)) +
              "</span></label>",
          )
          .join("");
    const savedCountry = languages.countryOverride || "";
    const normalMode =
      state.updatePolicy?.effectiveNormalAutoUpdateMode ??
      (desired.autoUpdate && (desired.selector?.mode ?? "latest") === "latest"
        ? "daily"
        : "manual");
    const securityEnabled = state.updatePolicy?.securityAutoUpdateEnabled;
    const refreshDisabled = normalMode === "manual" && securityEnabled !== true;
    const signedCheck = adminMessage("checkForSignedTexSecurityAdvisories");
    const refreshTitle =
      normalMode === "manual" && securityEnabled === true
        ? signedCheck
        : adminMessage("checkForScheduledTexUpdates");
    const refreshDescription = [
      ...(normalMode === "manual"
        ? []
        : [
            adminMessage("checkUsingSavedTexCadence", {
              cadence: adminMessage(cadenceLabels[normalMode]),
            }),
          ]),
      ...(securityEnabled === true ? [signedCheck] : []),
    ].join(" ");
    const status = state.updatePolicy?.securityAutoUpdateStatus;
    const statusLabel =
      status && status !== "disabled" && status !== "unconfigured"
        ? securityStatusLabels[status]
        : undefined;
    const checkedAt = state.updatePolicy?.securityCheckedAt;
    const lastStatus = state.updatePolicy?.lastSecurityCheckStatus;
    const lastStatusLabel = lastStatus
      ? securityStatusLabels[lastStatus]
      : undefined;
    const checkTime = checkedAt
      ? `<time datetime="${esc(checkedAt)}">${esc(fmt(checkedAt))}</time>`
      : "";
    const securityUpdate = state.current?.securityUpdate;
    const pause =
      state.securityDowngradePause ?? state.lastSecurityDowngradeCheck;
    const downgradeCheck = state.securityDowngradePause
      ? undefined
      : state.lastSecurityDowngradeCheck;
    const downgradeNotice = pause
      ? `<div class="notice wide">
    <p>${esc(pause.reason)} <code>${esc(pause.releaseId)}</code> · ${esc(fmt(pause.pausedAt))}</p>
    ${
      downgradeCheck
        ? `<p>${esc(adminMessage("lastVerification"))} · ${esc(fmt(downgradeCheck.checkedAt))}
      · ${esc(adminMessage(securityStatusLabels[downgradeCheck.status]))}</p>`
        : ""
    }
  </div>`
      : "";
    const advisoryNotices = (
      [
        [state.runningAffectedImage, "texRunningAffectedImage"],
        [state.unresolvedAdvisoryApplicability, "texSecurityBaseUnidentified"],
      ] as const
    )
      .map(([warning, label]) =>
        warning
          ? `<div class="notice warning" role="alert"><strong>${esc(adminMessage(label))}</strong>
        <p><code>${esc([...warning.advisoryIds, ...warning.cves].join(", "))}</code></p>
        ${warning.retryAt ? `<p>${esc(adminMessage("texSecurityRetryDue", { time: fmt(warning.retryAt) }))}</p>` : ""}
      </div>`
          : "",
      )
      .join("");
    const securityValue =
      securityEnabled == null ? "" : String(securityEnabled);
    const owner = me.role === "owner";
    const policyForm = `
    <form id="tex-update-policy-form" class="form-grid">
      <label>${esc(adminMessage("normalTexUpdates"))}
        <select name="normal" ${owner ? "" : "disabled"}>
          ${Object.entries(cadenceLabels)
            .map(
              ([mode, label]) =>
                `<option value="${mode}" ${mode === normalMode ? "selected" : ""}>${esc(adminMessage(label))}</option>`,
            )
            .join("")}
        </select>
      </label>
      <label>${esc(adminMessage("securityTexUpdates"))}
        <select name="security" ${owner ? "" : "disabled"}>
          ${securityValue ? "" : `<option value="" selected disabled>${esc(adminMessage("notSet"))}</option>`}
          <option value="true" ${securityEnabled === true ? "selected" : ""}>${esc(adminMessage("enabled"))}</option>
          <option value="false" ${securityEnabled === false ? "selected" : ""}>${esc(adminMessage("disabled"))}</option>
        </select>
        ${
          statusLabel
            ? `<small>${esc(adminMessage(statusLabel))}${checkTime && (!lastStatus || status === lastStatus) ? ` · ${checkTime}` : ""}</small>`
            : ""
        }
        ${
          lastStatusLabel && lastStatus !== status && checkTime
            ? `<small>${esc(adminMessage("lastVerification"))} — ${esc(adminMessage(lastStatusLabel))} · ${checkTime}</small>`
            : ""
        }
      </label>
      ${downgradeNotice}
      ${securityUpdate ? `<p class="wide"><code>${esc([...securityUpdate.advisoryIds, ...securityUpdate.cves].join(", "))}</code></p>` : ""}
      ${
        owner
          ? `
        <label class="wide">${esc(adminMessage("reasonForTheChangeSavedIn"))}
          <textarea name="reason" required maxlength="500"></textarea>
        </label>
        <button type="submit" disabled>${esc(adminMessage("savePolicy"))}</button>
      `
          : ""
      }
    </form>`;
    operationProgress.remember();
    out.innerHTML =
      section(
        adminMessage("currentStatus"),
        advisoryNotices +
          (state.lastApplyError
            ? '<div class="notice warning"><strong>' +
              esc(adminMessage("thePreviousTexEnvironmentChangeFailed")) +
              "</strong><p>" +
              esc(state.lastApplyError) +
              "</p></div>"
            : "") +
          '<div class="grid">' +
          texRuntimeCard(state.current, adminMessage("currentEnvironment")) +
          texRuntimeCard(
            state.previous,
            adminMessage("previousWorkingEnvironment"),
          ) +
          "</div>" +
          (images.registryUnavailable
            ? '<p class="notice warning">' +
              esc(adminMessage("couldNotFetchTheListOf")) +
              "</p>"
            : "") +
          ("<details><summary>" +
            esc(adminMessage("distributionSourceDetails")) +
            "</summary><code>") +
          esc(images.repository || "—") +
          "</code></details>",
      ) +
      (owner
        ? section(
            adminMessage("version"),
            `
      <form id="tex-image-form" class="form-grid">
        <label>${esc(adminMessage("selectionMethod"))}
          <select id="tex-image-mode" name="mode">
            ${(
              [
                ["latest", "latestVersion"],
                ["date", "date2"],
                ["weekly", "weeklyBuild"],
                ["monthly", "texUpdateMonthly"],
                ["digest", "digestAdvanced"],
              ] as const
            )
              .map(
                ([mode, label]) =>
                  `<option value="${mode}" ${selector.mode === mode ? "selected" : ""}>${esc(adminMessage(label))}</option>`,
              )
              .join("")}
          </select>
        </label>
        <label>${esc(adminMessage("version"))}
          <input id="tex-image-value" name="value" value="${esc(selector.value ?? "")}" list="tex-image-values">
        </label>
        <datalist id="tex-image-values">
          ${[
            ...(images.daily ?? []),
            ...(images.weekly ?? []),
            ...(images.monthly ?? []),
          ]
            .map((value) => `<option value="${esc(value)}"></option>`)
            .join("")}
        </datalist>
        <label class="check">
          <input id="tex-rebuild-missing" type="checkbox" checked>
          <span>${esc(adminMessage("buildOnThisServerIfNo"))}</span>
        </label>
        <label class="check">
          <input id="tex-override-security-update" type="checkbox">
          <span>${esc(adminMessage("overrideTexSecurityUpdate"))}</span>
        </label>
        <p class="notice warning wide">${esc(adminMessage("buildingTheEnvironmentCanTakeTens"))}</p>
      </form>`,
          ) +
          section(adminMessage("updatePolicy"), policyForm) +
          ("<details><summary>" +
            esc(adminMessage("languageDisplaySettings")) +
            '</summary><form id="tex-country-form" class="form-grid"><label>' +
            esc(adminMessage("countryForSortingTwoLetterIso")) +
            '<input name="country" maxlength="2" pattern="[A-Za-z]{2}" value="') +
          esc(savedCountry) +
          ('" placeholder="JP"></label><div class="wide"><p>' +
            esc(adminMessage("current")) +
            " ") +
          esc(languages.effectiveCountry || adminMessage("unknown")) +
          (esc(adminMessage("thisChangesTheDisplayOrderOnly")) +
            '</p><p class="muted">' +
            esc(adminMessage("automaticallyDetected")) +
            " ") +
          esc(languages.detectedCountry || adminMessage("unknown")) +
          ('</p><div class="actions"><button type="submit">' +
            esc(adminMessage("saveCountry")) +
            '</button><button type="button" id="tex-country-clear" class="secondary">' +
            esc(adminMessage("clearOverride")) +
            "</button></div></div></form></details>") +
          section(
            adminMessage("language"),
            '<div class="stack">' +
              (languages.catalogUnavailable
                ? '<div class="notice warning"><strong>' +
                  esc(adminMessage("couldNotFetchTheTexLive")) +
                  "</strong> " +
                  esc(adminMessage("onlySavedLanguagesAreShownYou")) +
                  "</div>"
                : "") +
              ("<label>" +
                esc(adminMessage("search")) +
                '<input id="tex-language-search" type="search" placeholder="Japanese / collection-lang..."></label><div class="actions"><button type="button" id="tex-select-all" class="secondary"') +
              (languages.catalogUnavailable ? " disabled" : "") +
              (">" +
                esc(adminMessage("selectAll")) +
                '</button><button type="button" id="tex-clear-all" class="secondary">' +
                esc(adminMessage("deselectAll")) +
                "</button></div>") +
              (recommended.length
                ? "<h3>" +
                  esc(adminMessage("recommended")) +
                  '</h3><div class="grid" id="tex-recommended-languages">' +
                  languageRows(recommended) +
                  "</div>"
                : "") +
              ("<h3>" +
                esc(adminMessage("other")) +
                '</h3><div class="grid" id="tex-other-languages">') +
              languageRows(others) +
              ("</div><details><summary>" +
                esc(adminMessage("languageIdentifier")) +
                '</summary><dl class="details">') +
              languages.items
                .map(
                  (item) =>
                    "<dt>" +
                    esc(texLanguageLabel(item)) +
                    "</dt><dd><code>" +
                    esc(item.id) +
                    "</code></dd>",
                )
                .join("") +
              "</dl></details></div>",
          ) +
          section(
            adminMessage("change"),
            `
      <div class="actions"><button id="tex-apply">${esc(adminMessage("applyChanges"))}</button></div>
      <details>
        <summary>${esc(adminMessage("maintenanceActions"))}</summary>
        ${
          refreshDisabled
            ? `<p id="tex-refresh-disabled">${esc(adminMessage("normalTexRefreshDisabled"))}</p>`
            : ""
        }
        <div class="actions">
          <button id="tex-refresh" class="secondary" ${refreshDisabled ? 'disabled aria-describedby="tex-refresh-disabled"' : ""}>${esc(refreshTitle)}</button>
          <button id="tex-rollback" class="danger" ${state.previous ? "" : "disabled"}>${esc(adminMessage("rollBackToPrevious"))}</button>
          <button id="tex-revalidate" class="secondary" ${state.current ? "" : "disabled"}>${esc(adminMessage("verifyAgain"))}</button>
          <button id="tex-cleanup" class="secondary">${esc(adminMessage("cleanUpUnusedImages"))}</button>
        </div>
      </details>
      <div id="tex-operation" class="stack"></div>`,
          )
        : section(
            adminMessage("updatePolicy"),
            `<p>${esc(adminMessage("ownerChanges"))}</p>${policyForm}<div id="tex-operation" class="stack"></div>`,
          ) +
          section(
            adminMessage("language"),
            `<p>${esc(
              languages.items
                .filter((item) => selected.has(item.id))
                .map(texLanguageLabel)
                .join(", ") ||
                [...selected].join(", ") ||
                "—",
            )}</p>`,
          )) +
      section(
        adminMessage("packagesAndFonts"),
        '<form id="tex-inventory-form" class="form-grid"><label>' +
          esc(adminMessage("type")) +
          '<select name="kind"><option value="packages">' +
          esc(adminMessage("packages")) +
          '</option><option value="fonts">' +
          esc(adminMessage("fonts")) +
          "</option></select></label><label>" +
          esc(adminMessage("search")) +
          '<input name="query" placeholder="tikz / Noto ..."></label><button>' +
          esc(adminMessage("search")) +
          '</button></form><div id="tex-inventory-result"></div>',
      );

    const operationId = state.activeOperationId || state.lastOperationId;
    operationProgress.restore(
      document.querySelector("#tex-operation"),
      operationId,
    );
    if (owner) {
      const mode = requireElement<HTMLSelectElement>(
          document,
          "#tex-image-mode",
        ),
        value = requireElement<HTMLInputElement>(document, "#tex-image-value");
      const placeholders: Record<string, string> = {
        date: "YYYY-MM-DD",
        weekly: "YYYY-Www",
        monthly: "YYYY-MM",
        digest: "sha256:...",
      };
      const syncImageInput = () => {
        value.disabled = mode.value === "latest";
        value.placeholder = placeholders[mode.value] ?? "";
        if (value.disabled) value.value = "";
      };
      mode.onchange = syncImageInput;
      syncImageInput();
      const languageSearch = requireElement<HTMLInputElement>(
        document,
        "#tex-language-search",
      );
      const form = requireElement<HTMLFormElement>(
        document,
        "#tex-update-policy-form",
      );
      const save = requireElement<HTMLButtonElement>(form, "button");
      const changes = () => {
        const data = new FormData(form);
        const normal = formText(data, "normal");
        const security = formText(data, "security", "");
        return {
          ...(normal === normalMode ? {} : { normalAutoUpdateMode: normal }),
          ...(!security || security === securityValue
            ? {}
            : {
                securityAutoUpdateEnabled: security === "true",
              }),
        };
      };
      form.onchange = () => {
        save.disabled = Object.keys(changes()).length === 0;
      };
      form.onsubmit = adminAction(async () => {
        const updates = changes();
        if (!Object.keys(updates).length) return;
        const reason = formText(new FormData(form), "reason").trim();
        await request("/tex-environment/update-policy", {
          method: "POST",
          ...jsonBody({ ...updates, reason }),
        });
        if (watchSignal.aborted) return;
        ok.textContent = adminMessage("texUpdatePolicySaved");
        await texEnvironment();
      });
      languageSearch.oninput = () => {
        const q = languageSearch.value.trim().toLowerCase();
        document
          .querySelectorAll<HTMLElement>("[data-language-row]")
          .forEach((row) => {
            row.hidden =
              Boolean(q) &&
              !required(row.dataset.label, "TeX language label").includes(q);
          });
      };
      requireElement<HTMLButtonElement>(document, "#tex-select-all").onclick =
        () => {
          if (languages.catalogUnavailable) return;
          document
            .querySelectorAll<HTMLInputElement>('input[name="tex-language"]')
            .forEach((x) => {
              x.checked = true;
            });
        };
      requireElement<HTMLButtonElement>(document, "#tex-clear-all").onclick =
        () =>
          document
            .querySelectorAll<HTMLInputElement>('input[name="tex-language"]')
            .forEach((x) => {
              x.checked = false;
            });
      const countryForm = requireElement<HTMLFormElement>(
        document,
        "#tex-country-form",
      );
      countryForm.onsubmit = adminAction(async (e: SubmitEvent) => {
        e.preventDefault();
        const raw = formText(new FormData(countryForm), "country", "")
          .trim()
          .toUpperCase();
        if (!/^[A-Z]{2}$/.test(raw)) {
          err.textContent = adminMessage("enterATwoLetterIsoCountry");
          return;
        }
        await request("/tex-environment/country", {
          method: "POST",
          ...jsonBody({ country: raw }),
        });
        ok.textContent = adminMessage("countryPreferenceSaved");
        await texEnvironment();
      });
      requireElement<HTMLButtonElement>(
        document,
        "#tex-country-clear",
      ).onclick = adminAction(async () => {
        await request("/tex-environment/country", {
          method: "POST",
          ...jsonBody({ country: null }),
        });
        ok.textContent = adminMessage("countryOverrideRemoved");
        await texEnvironment();
      });
      requireElement<HTMLButtonElement>(document, "#tex-apply").onclick =
        () => {
          try {
            const override = document.querySelector<HTMLInputElement>(
              "#tex-override-security-update",
            )?.checked;
            const input = {
              ...collectTexApply(),
              ...(override ? { overrideSecurityUpdate: true } : {}),
            };
            const details: Array<[string, string]> = [
              [adminMessage("version"), texSelectorDisplay(input.selector)],
              [
                adminMessage("language"),
                input.languages.join(", ") || adminMessage("none"),
              ],
            ];
            if (input.selector.mode !== "latest")
              details.push([
                adminMessage("normalTexUpdates"),
                adminMessage("texUpdateManual"),
              ]);
            details.push([
              adminMessage("buildImagesForUnpublishedDates"),
              adminMessage(input.rebuildIfMissing ? "allow" : "doNotAllow"),
            ]);
            if (override)
              details.push([
                adminMessage("overrideTexSecurityUpdate"),
                adminMessage("allow"),
              ]);
            confirmDialog({
              title: adminMessage("changeTexEnvironment"),
              description: adminMessage("buildAndVerifyTheEnvironmentUsing"),
              summary: `<dl class="details">${details
                .map(
                  ([label, value]) =>
                    `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`,
                )
                .join("")}</dl>`,
              reason: true,
              submitLabel: adminMessage("fetchVerifyAndApply"),
              successMessage: adminMessage("texEnvironmentOperationStarted"),
              reload: false,
              onSubmit: (form) =>
                request("/tex-environment/apply", {
                  method: "POST",
                  ...jsonBody({
                    ...input,
                    reason: formText(form, "reason").trim(),
                  }),
                }) as Promise<TexOperation>,
              afterSuccess: watchNewOperation,
            });
          } catch (error) {
            err.textContent =
              error instanceof Error ? error.message : String(error);
          }
        };
      requireElement<HTMLButtonElement>(document, "#tex-rollback").onclick =
        () => {
          const title = adminMessage("restoreThePreviousWorkingEnvironment");
          confirmDialog({
            title,
            reason: true,
            summary:
              `<p>${esc(adminMessage("switchToThePreviousWorkingEnvironment"))}</p>` +
              (state.previous
                ? `<label class="check"><input type="checkbox" name="overrideSecurityUpdate">
              <span>${esc(adminMessage("overrideTexSecurityUpdate"))}</span></label>`
                : ""),
            submitLabel: title,
            danger: true,
            successMessage: adminMessage("operationStarted"),
            reload: false,
            onSubmit: (form) =>
              request("/tex-environment/rollback", {
                method: "POST",
                ...jsonBody({
                  reason: formText(form, "reason").trim(),
                  ...(form.has("overrideSecurityUpdate")
                    ? { overrideSecurityUpdate: true }
                    : {}),
                }),
              }) as Promise<TexOperation>,
            afterSuccess: watchNewOperation,
          });
        };
      for (const [id, path, title, danger, description] of [
        ["tex-refresh", "refresh", refreshTitle, false, refreshDescription],
        [
          "tex-revalidate",
          "revalidate",
          adminMessage("verifyTheCurrentEnvironmentAgain"),
          false,
          adminMessage("runVerificationInTheCurrentEnvironment"),
        ],
        [
          "tex-cleanup",
          "cleanup",
          adminMessage("cleanUpUnusedImages"),
          false,
          adminMessage("removeUnusedLocalImagesWhileProtecting"),
        ],
      ] as const) {
        const button = document.querySelector<HTMLButtonElement>("#" + id);
        if (!button) continue;
        button.onclick = () =>
          confirmDialog({
            title,
            reason: true,
            summary: "<p>" + esc(description) + "</p>",
            submitLabel: title,
            danger,
            successMessage: adminMessage("operationStarted"),
            reload: false,
            onSubmit: (f) =>
              request("/tex-environment/" + path, {
                method: "POST",
                ...jsonBody({ reason: formText(f, "reason").trim() }),
              }) as Promise<TexOperation>,
            afterSuccess: watchNewOperation,
          });
      }
    }
    const inventoryForm = requireElement<HTMLFormElement>(
      document,
      "#tex-inventory-form",
    );
    const inventoryResult = requireElement<HTMLElement>(
      document,
      "#tex-inventory-result",
    );
    inventoryForm.onsubmit = adminAction(async () => {
      if (watchSignal.aborted) return;
      const signal = watchSignal;
      const form = new FormData(inventoryForm);
      const kind = formText(form, "kind");
      const query = formText(form, "query", "").trim();
      const data = await (
        request(
          "/tex-environment/inventory/" +
            kind +
            (query ? "?q=" + encodeURIComponent(query) : ""),
          { signal },
        ) as Promise<TexInventory>
      ).catch((error: unknown) => {
        if (!signal.aborted) throw error;
      });
      if (signal.aborted || data === undefined) return;
      const summary = document.createElement("p");
      summary.className = "muted";
      summary.textContent =
        adminMessage("itemCount", {
          count: new Intl.NumberFormat(document.documentElement.lang).format(
            data.total,
          ),
        }) + (data.truncated ? adminMessage("showingTheFirst500Entries") : "");
      const pre = document.createElement("pre");
      pre.textContent = data.items.join("\n");
      inventoryResult.replaceChildren(summary, pre);
    });
    if (operationId) {
      const operation = await (
        request(
          "/tex-environment/operations/" + encodeURIComponent(operationId),
          { signal },
        ) as Promise<TexOperation>
      ).catch((error: unknown) => {
        if (!signal.aborted) throw error;
        return undefined;
      });
      if (aborted() || operation === undefined) return;
      if (texOperationPending(operation)) startTexOperation(operation, signal);
      else renderTexOperation(operation, false, state);
    }
  }
  function collectTexApply() {
    const mode = requireElement<HTMLSelectElement>(
      document,
      "#tex-image-mode",
    ).value;
    const value = requireElement<HTMLInputElement>(
      document,
      "#tex-image-value",
    ).value.trim();
    const patterns: Record<string, RegExp> = {
      date: /^\d{4}-\d{2}-\d{2}$/,
      weekly: /^\d{4}-W\d{2}$/,
      monthly: /^\d{4}-(0[1-9]|1[0-2])$/,
      digest: /^sha256:[a-f0-9]{64}$/,
    };
    if (mode !== "latest" && !patterns[mode]?.test(value))
      throw new Error(adminMessage("invalidImageSelector"));
    return {
      selector: { mode, value: mode === "latest" ? null : value },
      languages: [
        ...document.querySelectorAll<HTMLInputElement>(
          'input[name="tex-language"]:checked',
        ),
      ].map((input) => input.value),
      rebuildIfMissing: requireElement<HTMLInputElement>(
        document,
        "#tex-rebuild-missing",
      ).checked,
    };
  }
  function texOperationPending(operation: TexOperation) {
    return operation.status === "running";
  }
  function startTexOperation(operation: TexOperation, signal: AbortSignal) {
    const target = document.querySelector("#tex-operation");
    if (!operation.id || !target) return;
    const buttons = texOperationPending(operation)
      ? (target
          .closest("section")
          ?.querySelectorAll<HTMLButtonElement>("button:enabled") ?? [])
      : [];
    for (const button of buttons) button.disabled = true;
    void adminAction(async () => {
      try {
        await watchManagerOperation(operation, {
          signal,
          read: (id, signal) =>
            request("/tex-environment/operations/" + encodeURIComponent(id), {
              signal,
            }) as Promise<TexOperation | null>,
          target,
          pending: texOperationPending,
          render: renderTexOperation,
          reconnectMessage: adminMessage("couldNotReconnectToTheAdmin"),
          maxFailures: 40,
          finish: async (result) => {
            if (result.status === "succeeded")
              ok.textContent = adminMessage("texEnvironmentOperationSucceeded");
            else
              err.textContent =
                result.error || adminMessage("texEnvironmentOperationFailed");
            await texEnvironment();
          },
        });
      } finally {
        for (const button of buttons) button.disabled = false;
      }
    })();
  }

  return { texEnvironment };
}
