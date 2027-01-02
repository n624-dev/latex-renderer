import { showSelectedName } from "../selected-name.js";
import { dateHtml, formatDate } from "../format.js";
import {
  record,
  isString,
  isBoolean,
  optional,
  nullable,
  arrayOf,
  strings,
  readResponseField,
  isNumber,
} from "./response-fields.js";
import { statusBadge } from "../status.js";
import { hasText, readPage } from "./list-responses.js";
import {
  managementRefresh,
  adminSource,
  updatePanel,
  invalidateDialog,
} from "./management-refresh.js";
import type { AdminView } from "./view.js";
import { formText, requireElement, required } from "./view.js";
import {
  createOperationProgress,
  type ProgressOperation,
} from "./operation-progress.js";

// ISO 3166-1 alpha-2. DisplayNames also recognises non-country regions.
const countryCodes = new Set(
  `AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ
BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ
CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ
EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY
HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ
LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ
NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW
SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ
TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW`.split(
    /\s+/,
  ),
);

interface TexSelector {
  mode: string;
  value?: string | null;
}

interface TexRuntime {
  languages?: string[];
  effectiveLanguageCollections?: string[];
  snapshotDate?: string | null;
  debianSnapshot?: string;
  debianImageDigest?: string;
  updateReason?: keyof typeof reasonLabels;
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

const reasonLabels = {
  manual: "texUpdateManual",
  normal: "normalTexUpdates",
  security: "securityTexUpdates",
  rollback: "rollBackToPrevious",
  reconcile: "texReconcile",
} as const;

const severityLabels = {
  CRITICAL: "texCritical",
  HIGH: "texHigh",
  MEDIUM: "texMedium",
  LOW: "texLow",
  UNKNOWN: "unknown",
} as const;

const securityStatusLabels = {
  "paused-for-downgrade": "paused",
  "awaiting-trusted-evidence": "texSecurityAwaitingEvidence",
  "no-applicable-advisory": "texSecurityNoApplicableAdvisory",
  "base-unidentified": "texSecurityBaseUnidentified",
  "security-update-applied": "texSecurityUpdateApplied",
  affected: "texRunningAffectedImage",
  "advisory-check-failed": "texAdvisoryFailed",
  "security-update-failed": "texFixFailed",
} as const;

interface TexDowngradePause {
  releaseId: string;
  pausedAt: string;
  reason: string;
}

interface TexState {
  desired?: {
    selector?: TexSelector | null;
    periodSelector?: TexSelector | null;
    languages?: string[];
    autoUpdate?: boolean;
  } | null;
  updatePolicy?: {
    effectiveNormalAutoUpdateMode: keyof typeof cadenceLabels;
    securityAutoUpdateEnabled?: boolean | null;
    securityAutoUpdateStatus?:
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
    advisories?: {
      id: string;
      severity: keyof typeof severityLabels;
      fixedDigest: string | null;
      cves: string[];
    }[];
    retryAt: string | null;
  };
  rollbackAffectedImage?: { advisoryIds: string[]; cves: string[] };
  unresolvedAdvisoryApplicability?: TexState["runningAffectedImage"];
  lastApplyError?: string | null;
  activeOperationId?: string | null;
  lastOperationId?: string | null;
}

interface TexImages {
  registryUnavailable?: boolean;
  repository?: string | null;
  daily?: string[];
  digests?: string[];
  revisions?: string[];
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
  state?: "not_checked";
  total: number;
  items: string[];
  truncated?: boolean;
}

type TexOperation = ProgressOperation & {
  updateReason?: keyof typeof reasonLabels;
};

const selector = (v: unknown) =>
  record(v) && isString(v.mode) && nullable(v.value, isString);
const selection = (v: Record<string, unknown>) =>
  nullable(v.selector, selector) &&
  nullable(v.periodSelector, selector) &&
  optional(v.languages, strings);
const advisory = (v: unknown) =>
  record(v) && strings(v.advisoryIds) && strings(v.cves);
const affected = (v: unknown) =>
  record(v) &&
  advisory(v) &&
  nullable(v.retryAt, isString) &&
  optional(
    v.advisories,
    arrayOf(
      (a) =>
        record(a) &&
        isString(a.id) &&
        isString(a.severity) &&
        Object.hasOwn(severityLabels, a.severity) &&
        nullable(a.fixedDigest, isString) &&
        strings(a.cves),
    ),
  );
const reason = (v: unknown) => isString(v) && Object.hasOwn(reasonLabels, v);
const securityStatus = (v: unknown) =>
  isString(v) && Object.hasOwn(securityStatusLabels, v);
const runtime = (v: unknown) =>
  record(v) &&
  selection(v) &&
  optional(v.effectiveLanguageCollections, strings) &&
  [
    "snapshotDate",
    "debianSnapshot",
    "debianImageDigest",
    "appliedAt",
    "baseDigest",
  ].every((k) => nullable(v[k], isString)) &&
  nullable(v.updateReason, reason) &&
  nullable(v.securityUpdate, advisory);
const pause = (v: unknown) => hasText(v, "releaseId", "pausedAt", "reason");
export function isTexState(v: unknown): v is TexState {
  return (
    record(v) &&
    nullable(v.current, runtime) &&
    nullable(v.previous, runtime) &&
    nullable(
      v.desired,
      (d) => record(d) && selection(d) && optional(d.autoUpdate, isBoolean),
    ) &&
    optional(
      v.updatePolicy,
      (p) =>
        record(p) &&
        isString(p.effectiveNormalAutoUpdateMode) &&
        Object.hasOwn(cadenceLabels, p.effectiveNormalAutoUpdateMode) &&
        nullable(p.securityAutoUpdateEnabled, isBoolean) &&
        optional(
          p.securityAutoUpdateStatus,
          (x) => x === "disabled" || x === "unconfigured" || securityStatus(x),
        ) &&
        nullable(p.securityCheckedAt, isString) &&
        nullable(p.lastSecurityCheckStatus, securityStatus),
    ) &&
    nullable(v.securityDowngradePause, pause) &&
    nullable(
      v.lastSecurityDowngradeCheck,
      (c) =>
        record(c) &&
        pause(c) &&
        isString(c.checkedAt) &&
        securityStatus(c.status),
    ) &&
    nullable(v.runningAffectedImage, affected) &&
    nullable(v.unresolvedAdvisoryApplicability, affected) &&
    nullable(v.rollbackAffectedImage, advisory) &&
    ["lastApplyError", "activeOperationId", "lastOperationId"].every((k) =>
      nullable(v[k], isString),
    )
  );
}
export function isTexImages(v: unknown): v is TexImages {
  return (
    record(v) &&
    optional(v.registryUnavailable, isBoolean) &&
    nullable(v.repository, isString) &&
    ["daily", "digests", "revisions", "weekly", "monthly"].every((k) =>
      optional(v[k], strings),
    )
  );
}
export function isTexLanguages(v: unknown): v is TexLanguages {
  return (
    record(v) &&
    arrayOf(
      (x) =>
        record(x) &&
        isString(x.id) &&
        optional(x.description, isString) &&
        optional(x.name, isString) &&
        optional(x.recommended, isBoolean),
    )(v.items) &&
    optional(v.catalogUnavailable, isBoolean) &&
    ["countryOverride", "effectiveCountry", "detectedCountry"].every((k) =>
      nullable(v[k], isString),
    )
  );
}
function isTexOperation(v: unknown): v is TexOperation {
  return (
    record(v) &&
    hasText(v, "id", "status") &&
    optional(v.type, isString) &&
    nullable(v.startedAt, isString) &&
    nullable(v.finishedAt, isString) &&
    nullable(v.error, isString) &&
    optional(v.log, isString) &&
    nullable(v.updateReason, reason)
  );
}
function isInventory(v: unknown): v is TexInventory {
  return (
    record(v) &&
    isNumber(v.total) &&
    optional(v.state, isString) &&
    strings(v.items) &&
    optional(v.truncated, isBoolean)
  );
}

export function createTex(view: AdminView) {
  const {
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
    formDialog,
  } = view;
  const t = adminMessage;
  const label = (key: Parameters<typeof t>[0]) => esc(t(key));
  const locale = document.documentElement.lang || "en";
  const regions = new Intl.DisplayNames(locale, { type: "region" });
  const countryName = (code: string) =>
    countryCodes.has(code) ? (regions.of(code) ?? code) : code;
  const languageSettings = (country?: string | null) =>
    t("languageDisplaySettings") +
    (country ? " (" + countryName(country) + ")" : "");
  function countryOptions(saved?: string | null) {
    const codes = new Set(countryCodes);
    // Keep previously accepted two-letter overrides even outside the ISO list.
    const selected = saved && /^[A-Z]{2}$/.test(saved) ? saved : "";
    if (selected) codes.add(selected);
    const collator = new Intl.Collator(locale);
    const options = Array.from(codes, (code) => ({
      code,
      name: countryName(code),
    }))
      .sort((a, b) => collator.compare(a.name, b.name))
      .map(
        ({ code, name }) =>
          `<option value="${esc(code)}"${code === selected ? " selected" : ""}>${esc(name)}</option>`,
      )
      .join("");
    return `<option value="" disabled${selected ? "" : " selected"}>${label("selectAnOption")}</option>${options}`;
  }
  const errorText = (error: string) =>
    error === "Verification failed" ? t("texVerificationFailed") : error;
  const operationNames = new Map(
    Object.entries({
      apply: t("texApplyHistory"),
      reconcile: t("texReconcile"),
      refresh: t("checkForScheduledTexUpdates"),
      rollback: t("stepTexRestore"),
      revalidate: t("stepTexVerify"),
      cleanup: t("cleanUpUnusedImages"),
    }),
  );
  const languageCodes = new Map(
    Object.entries({
      arabic: "ar",
      chinese: "zh",
      english: "en",
      french: "fr",
      german: "de",
      greek: "el",
      italian: "it",
      japanese: "ja",
      korean: "ko",
      polish: "pl",
      portuguese: "pt",
      spanish: "es",
    }),
  );
  // TeX Live also has collections for several languages.
  const languageGroups = new Map(
    Object.entries({
      cjk: "texLangCjk",
      cyrillic: "texLangCyrillic",
      czechslovak: "texLangCzechSlovak",
      european: "texLangEuropean",
      other: "texLangOther",
    } as const),
  );
  let languageLabels: Intl.DisplayNames | undefined;
  function texLanguageLabel(item: TexLanguage) {
    const name = item.id.replace(/^collection-lang/, "");
    const group = languageGroups.get(name);
    if (group) return t(group);
    const code =
      languageCodes.get(name) ?? (/^[a-z]{2}$/i.test(name) ? name : undefined);
    if (code) {
      languageLabels ??= new Intl.DisplayNames(locale, { type: "language" });
      return languageLabels.of(code) ?? item.id;
    }
    return item.description || item.name || item.id;
  }
  function texSelectorDisplay(
    selector: TexSelector | null | undefined,
    showDigest = false,
  ) {
    if (!selector) return adminMessage("notSet");
    if (selector.mode === "latest") return adminMessage("latestVersion");
    if (selector.mode === "weekly")
      return `${adminMessage("weeklyBuild")} ${selector.value}`;
    if (selector.mode === "monthly")
      return `${adminMessage("texUpdateMonthly")} ${selector.value}`;
    if (!showDigest && selector.mode === "digest")
      return adminMessage("digestAdvanced");
    return selector.value || selector.mode;
  }
  function texRuntimeVersion(runtime: TexRuntime) {
    // Revisions of one date differ only in this selector.
    const selector = runtime.periodSelector ?? runtime.selector;
    return (
      (selector?.mode === "revision" && selector.value) ||
      runtime.snapshotDate ||
      texSelectorDisplay(runtime.selector)
    );
  }
  let names = new Map<string, string>();
  const languageNames = (ids: string[]) =>
    new Intl.ListFormat(locale, { type: "unit" }).format(
      ids.map((id) => names.get(id) ?? texLanguageLabel({ id })),
    ) || t("none");
  function runtime(value: TexRuntime | null | undefined) {
    if (!value) return label("none");
    return `<dl class="kv"><dt>${label("version")}</dt><dd><strong>${esc(texRuntimeVersion(value))}</strong></dd>
 <dt>${label("texLanguages")}</dt><dd>${esc(languageNames(value.languages ?? []))}</dd>
 ${value.appliedAt ? `<dt>${label("appliedAt")}</dt><dd><time>${esc(fmt(value.appliedAt))}</time></dd>` : ""}</dl>`;
  }
  function fingerprint(value: TexRuntime | null | undefined, title: string) {
    if (!value) return "";
    return `<h3>${esc(title)}</h3><dl class="kv"><dt>TeX Live</dt><dd>${esc(value.snapshotDate || "—")}</dd>
    <dt>Debian SHA-256</dt><dd><code>${esc(value.debianImageDigest || "—")}</code></dd>
    <dt>APT</dt><dd><code>${esc(value.debianSnapshot || "—")}</code></dd>
    ${value.updateReason ? `<dt>${label("reason")}</dt><dd>${label(reasonLabels[value.updateReason])}</dd>` : ""}
    <dt>SHA-256</dt><dd><code>${esc(value.baseDigest || "—")}</code></dd><dt>${label("requiredLanguageCollections")}</dt><dd><code>${esc(value.effectiveLanguageCollections?.join(", ") || "—")}</code></dd></dl><p>${label("builtAndVerifiedOnThisServer")}</p>`;
  }
  const operationProgress = createOperationProgress("tex", {
    adminMessage,
    bytes,
    err,
  });
  let unconfirmedReceipt: string | null | undefined;
  // `state` is passed only when it was read after the operation ended.
  function renderTexOperation(
    operation: TexOperation,
    reconnecting = false,
    state?: TexState,
  ) {
    const target = document.querySelector("#tex-operation");
    if (!target) return;
    const complete = operation.status === "succeeded";
    return operationProgress.render(operation, {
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
            version: texRuntimeVersion(state.current),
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
    const initialRead = { signal, retryInitialRead: true };
    const responses = await Promise.all([
      request("/tex-environment/state", initialRead),
      request("/tex-environment/images", initialRead),
      request("/tex-environment/languages", initialRead),
    ]).catch((error: unknown) => {
      if (!signal.aborted) throw error;
      return undefined;
    });
    if (aborted() || responses === undefined) return;
    const invalid = t("theServerReturnedAnInvalidResponse");
    let state = readResponseField(responses[0], isTexState, invalid);
    const images = readResponseField(responses[1], isTexImages, invalid);
    let languages = readResponseField(responses[2], isTexLanguages, invalid);
    names = new Map(
      languages.items.map((item) => [item.id, texLanguageLabel(item)]),
    );
    const live = managementRefresh(view, signal);
    let last: TexOperation | undefined;
    let inventory: AbortController | undefined;
    let imageBaseline = "";
    let imageConflict = false;
    signal.addEventListener("abort", () => inventory?.abort(), { once: true });

    const setBusy = (busy: boolean) => {
      const warning = document.querySelector<HTMLElement>(
        "#tex-receipt-warning",
      );
      if (warning) warning.hidden = unconfirmedReceipt === undefined;
      for (const button of document.querySelectorAll<HTMLButtonElement>(
        "[data-tex-action]",
      )) {
        button.disabled =
          busy ||
          (button.id === "tex-apply" && imageConflict) ||
          (button.id === "tex-rollback" && !state.previous) ||
          (button.id === "tex-revalidate" && !state.current) ||
          (button.id === "tex-refresh" &&
            normalModeOf(state) === "manual" &&
            state.updatePolicy?.securityAutoUpdateEnabled !== true);
      }
    };
    function normalModeOf(data: TexState) {
      return (
        data.updatePolicy?.effectiveNormalAutoUpdateMode ??
        (data.desired?.autoUpdate &&
        (data.desired.selector?.mode ?? "latest") === "latest"
          ? "daily"
          : "manual")
      );
    }
    function watchState(immediate = false) {
      live.watch(
        "system",
        [
          adminSource("/tex-environment/state", (value) => {
            const next = readResponseField(value, isTexState, invalid);
            const target = (s: TexState) => [
              s.current,
              s.previous,
              s.rollbackAffectedImage,
              s.desired,
              s.updatePolicy?.effectiveNormalAutoUpdateMode,
              s.updatePolicy?.securityAutoUpdateEnabled,
              s.activeOperationId,
            ];
            if (JSON.stringify(target(state)) !== JSON.stringify(target(next)))
              invalidateDialog(view);
            const desiredChanged =
              JSON.stringify(state.desired) !== JSON.stringify(next.desired);
            state = next;
            const applied = render(false, desiredChanged);
            const id = state.activeOperationId || state.lastOperationId;
            if (id && last?.id !== id)
              monitor(id, Boolean(state.activeOperationId));
            else {
              setBusy(Boolean(state.activeOperationId));
              if (last && last.id === id)
                renderTexOperation(last, false, state);
            }
            return applied;
          }),
        ],
        undefined,
        immediate ? undefined : Date.now(),
      );
    }
    function monitor(id: string, started = false) {
      setBusy(true);
      live.watch(
        "progress",
        [
          adminSource(
            "/tex-environment/operations/" + encodeURIComponent(id),
            (data) => {
              const op = readResponseField(data, isTexOperation, invalid);
              if (op.id !== id)
                throw new Error(t("theServerReturnedAnInvalidResponse"));
              last = op;
              if (
                renderTexOperation(op, false, started ? undefined : state) ===
                false
              )
                return false;
              if (texOperationPending(op)) {
                started = true;
                return;
              }
              if (unconfirmedReceipt === id) unconfirmedReceipt = undefined;
              if (started && unconfirmedReceipt === undefined) {
                if (op.status === "succeeded")
                  ok.textContent = t("texEnvironmentOperationSucceeded");
                else if (op.status === "failed") ok.textContent = "";
                else
                  err.textContent = op.error
                    ? errorText(op.error)
                    : t("texEnvironmentOperationFailed");
              }
              setBusy(started);
              watchState(started);
            },
          ),
        ],
        (connection) => {
          if (last?.id === id)
            renderTexOperation(
              last,
              connection === "offline" || connection === "stale",
            );
        },
      );
    }
    function watchNewOperation(value: unknown, applying = false) {
      if (signal.aborted) return;
      const operation = value as TexOperation | null;
      const id =
        typeof operation?.id === "string" &&
        /^[A-Za-z0-9_-]+$/.test(operation.id)
          ? operation.id
          : null;
      if (
        !operation ||
        !id ||
        !["running", "succeeded", "failed"].includes(operation.status)
      ) {
        ok.textContent = "";
        unconfirmedReceipt = id;
        setBusy(true);
        if (id) monitor(id, true);
        else watchState(true);
        return;
      }
      unconfirmedReceipt = undefined;
      ok.textContent = t(
        applying ? "texEnvironmentOperationStarted" : "operationStarted",
      );
      last = operation;
      renderTexOperation(operation);
      if (texOperationPending(operation)) monitor(operation.id, true);
      else watchState(true);
      return operation;
    }
    function render(first: boolean, desiredChanged = false) {
      const heavy = `<p class="warnline" data-icon="warning"><span>${label("buildingTheEnvironmentCanTakeTens")}</span></p>`;
      const owner = me.role === "owner";
      const desired = state.desired || {};
      const activeSelector =
        state.current?.periodSelector ?? state.current?.selector;
      const selector =
        activeSelector?.mode === "revision" ||
        (activeSelector?.mode === "monthly" &&
          (!desired.selector ||
            (desired.selector.mode === "latest" &&
              normalModeOf(state) === "monthly")))
          ? activeSelector
          : (desired.selector ?? { mode: "latest", value: null });
      const imageMode = selector.mode === "revision" ? "date" : selector.mode;
      const selected = new Set(desired.languages || []),
        recommended = languages.items.filter((x) => x.recommended),
        others = languages.items.filter((x) => !x.recommended),
        languageRows = (items: readonly TexLanguage[]) =>
          items
            .map(
              (item) =>
                '<label class="check" data-language-row data-label="' +
                esc(
                  [texLanguageLabel(item), item.description, item.name, item.id]
                    .join(" ")
                    .toLowerCase(),
                ) +
                '"><input type="checkbox" name="tex-language" value="' +
                esc(item.id) +
                '"' +
                (selected.has(item.id) ? " checked" : "") +
                "><span>" +
                esc(texLanguageLabel(item)) +
                "</span></label>",
            )
            .join("");

      const normalMode = normalModeOf(state);
      const securityEnabled = state.updatePolicy?.securityAutoUpdateEnabled;
      const refreshDisabled =
        normalMode === "manual" && securityEnabled !== true;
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
      const checkedAt = state.securityDowngradePause
        ? undefined
        : state.updatePolicy?.securityCheckedAt;
      const lastStatus = state.updatePolicy?.lastSecurityCheckStatus;
      const lastStatusLabel = lastStatus
        ? securityStatusLabels[lastStatus]
        : undefined;
      const inWarning = (key: typeof statusLabel) =>
        (key === "texRunningAffectedImage" && state.runningAffectedImage) ||
        (key === "texSecurityBaseUnidentified" &&
          state.unresolvedAdvisoryApplicability);
      const checkTime = checkedAt
        ? `<time datetime="${esc(checkedAt)}">${esc(fmt(checkedAt))}</time>`
        : "";
      const securityUpdate = state.current?.securityUpdate;
      const advisories = securityUpdate
        ? [...securityUpdate.advisoryIds, ...securityUpdate.cves].join(", ")
        : "";
      const pause =
        state.securityDowngradePause ?? state.lastSecurityDowngradeCheck;
      const downgradeCheck = state.securityDowngradePause
        ? undefined
        : state.lastSecurityDowngradeCheck;
      const downgradeNotice = pause
        ? `<div class="notice warning wide" data-icon="warning"><div>
    <p>${esc(pause.reason === "Signed-advisory protection and automatic TeX image refresh are paused while the recovery release is active." ? t("texRecoveryPause") : pause.reason)} <code>${esc(pause.releaseId)}</code></p><p class="small muted" data-dated>${dateHtml(fmt(pause.pausedAt))}</p>
    ${
      downgradeCheck
        ? `<dl class="kv"><dt>${label("lastVerification")}</dt><dd><time>${esc(fmt(downgradeCheck.checkedAt))}</time></dd>
      <dt>${label("result")}</dt><dd>${label(securityStatusLabels[downgradeCheck.status])}</dd></dl>`
        : ""
    }
  </div></div>`
        : "";
      function fix(digest: string | null) {
        if (!digest) return label("texNoFix");
        // Advisory expiry and the currently selected version are not fix dates.
        const date = [state.current, state.previous].find(
          (runtime) => runtime?.baseDigest === digest && runtime.snapshotDate,
        )?.snapshotDate;
        return `<details><summary>${label("texFixCandidate")}${date ? ` <time>${esc(date)}</time>` : ""}</summary><code>${esc(digest)}</code></details>`;
      }
      const advisoryNotices = (
        [
          [state.runningAffectedImage, "texRunningAffectedImage"],
          [
            state.unresolvedAdvisoryApplicability,
            "texSecurityBaseUnidentified",
          ],
        ] as const
      )
        .map(([warning, messageKey]) =>
          warning
            ? `<div class="notice warning" data-icon="warning" role="alert"><div><strong>${label(messageKey)}</strong>
        ${warning.advisories?.length ? "" : `<p><code>${esc([...warning.advisoryIds, ...warning.cves].join(", "))}</code></p>`}
        <ul class="attributes">${(warning.advisories ?? [])
          .map(
            (
              entry,
            ) => `<li><code>${esc([entry.id, ...entry.cves].join(", "))}</code><span>${label("texSeverity")} ${label(severityLabels[entry.severity])}</span>
        <div>${fix(entry.fixedDigest)}</div></li>`,
          )
          .join("")}</ul>
        ${warning.retryAt && !state.securityDowngradePause ? `<p data-dated>${dateHtml(fmt(warning.retryAt), (time) => adminMessage("texSecurityRetryDue", { time }))}</p>` : ""}
      </div></div>`
            : "",
        )
        .join("");
      const securitySetting =
        securityEnabled === undefined && status !== "unconfigured"
          ? "couldNotVerifyStatus"
          : securityEnabled == null
            ? "notSet"
            : securityEnabled
              ? "enabled"
              : "disabled";
      const securityValue =
        securityEnabled == null ? "" : String(securityEnabled);

      const info = `${advisoryNotices}${downgradeNotice}
    ${state.lastApplyError ? `<div class="notice warning previous-failure" data-icon="warning"><div><strong>${label("thePreviousTexEnvironmentChangeFailed")}</strong><p>${esc(errorText(state.lastApplyError))}</p></div></div>` : ""}
    <div class="pair" id="tex-environments"><section><h2>${label("currentEnvironment")}</h2>${runtime(state.current)}</section>
    <section><h2>${label("previousWorkingEnvironment")}</h2>${runtime(state.previous)}
    ${owner ? `<div class="actions after-block"><button data-tex-action type="button" id="tex-rollback" ${state.previous ? "" : "disabled"}>${label("restoreThePreviousWorkingEnvironment")}</button></div>` : ""}</section></div>
    <details class="after-block" id="tex-fingerprints"><summary>${label("environmentDetails")}</summary>${fingerprint(state.current, t("currentEnvironment"))}${fingerprint(state.previous, t("previousWorkingEnvironment"))}<p>${label("distributionSourceDetails")} <code>${esc(images.repository || "—")}</code></p></details>
    <section class="sec" id="tex-policy"><h2>${label("updatePolicy")}</h2>
    <dl class="kv"><dt>${label("selectionMethod")}</dt><dd>${esc(texSelectorDisplay(desired.periodSelector ?? desired.selector))}</dd>
    <dt id="tex-normal-label">${label("normalTexUpdates")}</dt><dd id="tex-normal-mode">${label(cadenceLabels[normalMode])}</dd>
    <dt id="tex-security-label">${label("securityTexUpdates")}</dt><dd id="tex-security-mode">${label(securitySetting)}</dd>
    ${statusLabel && !inWarning(statusLabel) ? `<dt>${label("status")}</dt><dd class="${status?.endsWith("-failed") ? "warnline" : "muted"}">${label(statusLabel)}</dd>` : ""}
    ${lastStatusLabel && !inWarning(lastStatusLabel) && lastStatus !== status && checkTime ? `<dt>${label("lastVerification")}</dt><dd>${label(lastStatusLabel)}</dd>` : ""}
    ${checkTime && (lastStatusLabel || (statusLabel && !lastStatus)) ? `<dt>${label("checkedAt")}</dt><dd>${checkTime}</dd>` : ""}
    ${advisories ? `<dt>${label("securityAdvisories")}</dt><dd><code>${esc(advisories)}</code></dd>` : ""}</dl>
    ${
      owner
        ? `<div class="actions"><button id="tex-policy-edit" data-tex-action>${label("changeUpdatePolicy")}</button><button id="tex-refresh" data-tex-action ${refreshDisabled ? 'disabled aria-describedby="tex-normal-label tex-normal-mode tex-security-label tex-security-mode"' : ""}>${esc(refreshTitle)}</button></div>`
        : ""
    }</section>`;
      let applied = true;
      if (!first)
        applied = updatePanel(
          requireElement<HTMLElement>(out, "#tex-info"),
          info,
        );
      else
        out.innerHTML = `${owner ? "" : `<p class="meta">${label("ownerChanges")}</p>`}
    <p id="tex-receipt-warning" class="notice warning" role="alert" hidden>${label("updateOperationReceiptUnconfirmed")}</p>
    <div id="tex-operation"></div><div id="tex-info">${info}</div>
    <details class="after-block" id="tex-history"><summary>${label("texHistory")}</summary><div aria-live="polite"></div></details>
    <p id="tex-changed" class="notice" data-icon="warning" role="alert" hidden>${label("managementChanged")} <a href="">${label("refresh")}</a></p>
    ${
      owner
        ? `<section class="sec"><h2>${label("changeTexEnvironment")}</h2>
    <div class="stack" id="tex-image-form">
    ${images.registryUnavailable ? `<p class="notice warning" data-icon="warning">${label("couldNotFetchTheListOf")}</p>` : ""}
    ${languages.catalogUnavailable ? `<div class="notice warning" data-icon="warning"><div><strong>${label("couldNotFetchTheTexLive")}</strong> ${label("onlySavedLanguagesAreShownYou")}</div></div>` : ""}
    <div class="cols"><label class="field">${esc(adminMessage("selectionMethod"))}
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
                  `<option value="${mode}" ${imageMode === mode ? "selected" : ""}>${esc(adminMessage(label))}</option>`,
              )
              .join("")}
          </select>
        </label>
        <label class="field">${esc(adminMessage("version"))}
          <input id="tex-image-value" name="value" value="${esc(selector.value ?? "")}" list="tex-image-values">
        </label>
        <datalist id="tex-image-values">
          ${[
            ...(images.revisions ?? []),
            ...(images.daily ?? []),
            ...(images.weekly ?? []),
            ...(images.monthly ?? []),
            ...(images.digests ?? []),
          ]
            .map((value) => `<option value="${esc(value)}"></option>`)
            .join("")}
        </datalist>
        </div>
    <p id="tex-manual" class="small">${label("texPinned")}</p>
    <label class="check">
          <input id="tex-rebuild-missing" type="checkbox" checked>
          <span>${esc(adminMessage("buildOnThisServerIfNo"))}</span>
        </label>
        <label class="check">
          <input id="tex-override-security-update" type="checkbox">
          <span>${esc(adminMessage("overrideTexSecurityUpdate"))}</span>
        </label>

    <fieldset class="langs-set"><legend>${label("texLanguages")} <span id="language-count" class="muted"></span></legend>
    <div class="filter"><label class="field q">${label("search")}<input id="tex-language-search" type="search"></label>
    <div class="actions"><button id="tex-select-all" ${languages.catalogUnavailable ? "disabled" : ""}>${label("selectAll")}</button><button id="tex-clear-all">${label("deselectAll")}</button></div></div>
    <p class="small muted" id="tex-recommended-title" ${recommended.length ? "" : "hidden"}>${label("recommended")}</p><div class="checks" id="tex-recommended-languages">${languageRows(recommended)}</div>
    <p class="small muted">${label("other")}</p><div class="checks" id="tex-other-languages">${languageRows(others)}</div></fieldset>
    <details><summary>${esc(languageSettings(languages.effectiveCountry))}</summary>
    <button id="tex-country">${label("texChooseCountry")}</button></details>
    ${heavy}<div class="actions"><button id="tex-apply" data-tex-action class="primary">${label("applyChanges")}</button></div>
    </div></section>`
        : ""
    }
    ${section(
      adminMessage("packagesAndFonts"),
      '<form id="tex-inventory-form" class="filter"><label class="field">' +
        esc(adminMessage("type")) +
        '<select name="kind"><option value="packages">' +
        esc(adminMessage("packages")) +
        '</option><option value="fonts">' +
        esc(adminMessage("fonts")) +
        "</option></select></label><label class=field>" +
        esc(adminMessage("search")) +
        '<input name="query" placeholder="' +
        label("texSearchExample") +
        '"></label><button>' +
        esc(adminMessage("search")) +
        '</button></form><div id="tex-inventory-result"></div>',
    )}
    ${
      owner
        ? `<section class="sec"><h2>${label("maintenanceActions")}</h2><ul class="ops">
    <li><div><strong>${label("verifyTheCurrentEnvironmentAgain")}</strong><p>${label("runVerificationInTheCurrentEnvironment")}</p></div><div class="actions"><button id="tex-revalidate" data-tex-action>${label("verifyAgain")}</button></div></li>
    <li><div><strong>${label("cleanUpUnusedImages")}</strong><p>${label("removeUnusedLocalImagesWhileProtecting")}</p></div><div class="actions"><button id="tex-cleanup" data-tex-action>${label("cleanUpUnusedImages")}</button></div></li></ul></section>`
        : ""
    }`;
      if (first) {
        const history = requireElement<HTMLDetailsElement>(out, "#tex-history");
        const results = requireElement<HTMLElement>(history, "div");
        let loading = false;
        history.ontoggle = () => {
          void readHistory();
        };
        async function readHistory() {
          if (!history.open || loading) return;
          loading = true;
          results.textContent = t("loading");
          try {
            const { items } = readPage(
              await request("/tex-environment/operations", {
                signal,
              }),
              isTexOperation,
              invalid,
            );
            results.innerHTML = items.length
              ? '<ul class="tex-operations">' +
                items
                  .map((op) => {
                    const result =
                      op.status === "succeeded"
                        ? "completedSuccessfully"
                        : op.status === "running"
                          ? "processing"
                          : "failed";
                    return `<li><strong>${esc(operationNames.get(op.type ?? "") ?? op.type ?? "")}</strong>
                  ${statusBadge(result === "failed" ? "failed" : op.status, t(result))}
                  ${op.startedAt ? `<time class="num" datetime="${esc(op.startedAt)}">${esc(formatDate(op.startedAt, document.documentElement.lang, "log"))}</time>` : `<span>${esc(formatDate(op.startedAt, document.documentElement.lang, "log"))}</span>`}
                  ${op.updateReason ? `<span class="tex-reason">${label(reasonLabels[op.updateReason])}</span>` : ""}
                  ${op.error ? '<p class="warnline">' + esc(errorText(op.error)) + "</p>" : ""}
                  <details><summary>${label("detailedLog")}</summary><p>${label("operationId")} <code>${esc(op.id)}</code></p><pre class="update-log" tabindex="0" role="region" aria-label="${label("detailedLog")}"></pre></details></li>`;
                  })
                  .join("") +
                "</ul>"
              : label("none");
            results.querySelectorAll("details").forEach((detail, index) => {
              const op = required(items[index], "history operation");
              const log = requireElement<HTMLElement>(detail, "pre");
              let reading = false;
              detail.ontoggle = () => {
                if (detail.open && !reading) void readLog();
              };
              async function readLog() {
                reading = true;
                log.textContent = t("loading");
                try {
                  const current =
                    op.log !== undefined
                      ? op
                      : readResponseField(
                          await request(
                            "/tex-environment/operations/" +
                              encodeURIComponent(op.id),
                            { signal },
                          ),
                          isTexOperation,
                          invalid,
                        );
                  if (current.id !== op.id) throw new Error(invalid);
                  log.textContent = current.log || t("none");
                } catch (error) {
                  if (!aborted())
                    log.textContent =
                      error instanceof Error ? error.message : t("failed");
                } finally {
                  reading = false;
                }
              }
            });
          } catch (error) {
            if (!aborted())
              results.textContent =
                error instanceof Error ? error.message : t("failed");
          } finally {
            loading = false;
          }
        }
      }
      if (owner) {
        const mode = requireElement<HTMLSelectElement>(
            document,
            "#tex-image-mode",
          ),
          value = requireElement<HTMLInputElement>(
            document,
            "#tex-image-value",
          );
        const placeholders: Record<string, string> = {
          date: "YYYY-MM-DD",
          weekly: "YYYY-Www",
          monthly: "YYYY-MM",
          digest: "sha256:...",
        };
        const syncImageInput = () => {
          value.disabled = mode.value === "latest";
          value.placeholder = placeholders[mode.value] ?? "";
          requireElement<HTMLElement>(document, "#tex-manual").hidden =
            value.disabled;
          required(value.closest("label"), "version").hidden = value.disabled;
        };
        mode.onchange = syncImageInput;
        const count = () => {
          requireElement<HTMLElement>(document, "#language-count").textContent =
            t("itemCount", {
              count: document.querySelectorAll('[name="tex-language"]:checked')
                .length,
            });
        };
        // Compare actual inputs so typing before blur and undoing edits
        // both work. Filtering or reordering languages is not an edit.
        const imageValues = () =>
          JSON.stringify([
            mode.value,
            value.value,
            ...[
              ...document.querySelectorAll<HTMLInputElement>(
                "#tex-image-form input[type=checkbox]:checked",
              ),
            ]
              .map((box) => box.id || box.value)
              .sort(),
          ]);
        if (first || desiredChanged) {
          const boxes = [
            ...document.querySelectorAll<HTMLInputElement>(
              "[name=tex-language]",
            ),
          ];
          imageConflict ||=
            (!first && imageValues() !== imageBaseline) ||
            [...selected].some((id) => !boxes.some((box) => box.value === id));
          requireElement<HTMLElement>(document, "#tex-changed").hidden =
            !imageConflict;
          if (!imageConflict) {
            mode.value = imageMode;
            value.value = selector.value ?? "";
            for (const box of boxes) box.checked = selected.has(box.value);
            imageBaseline = imageValues();
          }
          syncImageInput();
          count();
          requireElement<HTMLElement>(document, "#tex-image-form").onchange =
            count;
        }
        const languageSearch = requireElement<HTMLInputElement>(
          document,
          "#tex-language-search",
        );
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
            count();
          };
        requireElement<HTMLButtonElement>(document, "#tex-clear-all").onclick =
          () => {
            document
              .querySelectorAll<HTMLInputElement>('input[name="tex-language"]')
              .forEach((x) => {
                x.checked = false;
              });
            count();
          };

        requireElement<HTMLButtonElement>(
          document,
          "#tex-policy-edit",
        ).onclick = () => {
          const dialog = formDialog({
            title: t("changeUpdatePolicy"),
            fields: `<label class="wide">${label("normalTexUpdates")}<select name="normal" autofocus>${Object.entries(
              cadenceLabels,
            )
              .map(
                ([mode, key]) =>
                  `<option value="${mode}" ${mode === normalMode ? "selected" : ""}>${label(key)}</option>`,
              )
              .join("")}</select></label>
          <label class="wide">${label("securityTexUpdates")}<select name="security">${securityValue ? "" : `<option value="" selected disabled>${label(securitySetting)}</option>`}<option value="true" ${securityEnabled === true ? "selected" : ""}>${label("enabled")}</option><option value="false" ${securityEnabled === false ? "selected" : ""}>${label("disabled")}</option></select></label>
          <p id="tex-risk" class="wide warnline" data-icon="warning">${label("texSecurityOff")}</p>
          <label class="wide">${label("reasonForThisActionSavedIn")}<textarea name="reason" required maxlength="500"></textarea><small>${label("doNotEnterSecretsOrApi")}</small></label>`,
            submitLabel: t("savePolicy"),
            reload: false,
            successMessage: t("texUpdatePolicySaved"),
            onSubmit: async (data) => {
              const updates = changes(data);
              if (!Object.keys(updates).length)
                throw new Error(t("selectAnOption"));
              await request("/tex-environment/update-policy", {
                method: "POST",
                ...jsonBody({
                  ...updates,
                  reason: formText(data, "reason").trim(),
                }),
              });
              live.refresh();
            },
          });
          function changes(data: FormData) {
            const normal = formText(data, "normal"),
              security = formText(data, "security", "");
            return {
              ...(normal === normalMode
                ? {}
                : { normalAutoUpdateMode: normal }),
              ...(!security || security === securityValue
                ? {}
                : { securityAutoUpdateEnabled: security === "true" }),
            };
          }
          const form = requireElement<HTMLFormElement>(dialog, "form");
          form.id = "tex-update-policy-form";
          const sync = () => {
            const data = new FormData(form);
            requireElement<HTMLElement>(form, "#tex-risk").hidden =
              data.get("security") !== "false";
            requireElement<HTMLButtonElement>(form, "[type=submit]").disabled =
              Boolean(dialog.dataset.changed || dialog.dataset.stale) ||
              !Object.keys(changes(data)).length;
          };
          form.onchange = sync;
          sync();
        };
        requireElement<HTMLButtonElement>(document, "#tex-country").onclick =
          () => {
            const save = async (country: string | null) => {
              await request("/tex-environment/country", {
                method: "POST",
                ...jsonBody({ country }),
              });
              const raw = await request("/tex-environment/languages", {
                signal,
              });
              if (signal.aborted) return;
              const updated = readResponseField(raw, isTexLanguages, invalid);
              // Cleared overrides and unavailable detection are omitted by the API.
              languages = updated;
              requireElement<HTMLElement>(
                out,
                "#tex-recommended-title",
              ).hidden = !updated.items.some((item) => item.recommended);
              const boxes = [
                ...out.querySelectorAll<HTMLInputElement>(
                  "[name=tex-language]",
                ),
              ];
              for (const item of updated.items) {
                const row = boxes
                  .find((box) => box.value === item.id)
                  ?.closest("label");
                const group = out.querySelector(
                  item.recommended
                    ? "#tex-recommended-languages"
                    : "#tex-other-languages",
                );
                if (row && group) group.append(row);
              }
              requireElement<HTMLElement>(
                out,
                "#tex-image-form summary",
              ).textContent = languageSettings(updated.effectiveCountry);
              live.refresh();
            };
            const dialog = formDialog({
              title: t("languageDisplaySettings"),
              description: t("thisChangesTheDisplayOrderOnly"),
              fields: `${
                languages.detectedCountry
                  ? `<dl class="meta tex-detected-country">
                <dt>${label("automaticallyDetected")}</dt>
                <dd>${esc(countryName(languages.detectedCountry))}</dd>
              </dl>`
                  : ""
              }
              <label class="wide">${label("texCountry")}
                <select required autofocus name="country">${countryOptions(languages.countryOverride)}</select>
                <small data-selected aria-hidden="true" hidden></small>
              </label>
              <button type="button" class="quiet" id="tex-country-clear">${label("clearOverride")}</button>`,
              submitLabel: t("saveCountry"),
              successMessage: t("countryPreferenceSaved"),
              reload: false,
              onSubmit: (form) => save(formText(form, "country")),
            });
            const select = requireElement<HTMLSelectElement>(
              dialog,
              "select[name=country]",
            );
            const fullName = requireElement<HTMLElement>(
              dialog,
              "[data-selected]",
            );
            const observer = showSelectedName(select, fullName);
            dialog.addEventListener("close", () => observer.disconnect(), {
              once: true,
            });
            requireElement<HTMLButtonElement>(
              dialog,
              "#tex-country-clear",
            ).onclick = adminAction(async () => {
              await save(null);
              view.closeAdminDialog(dialog);
              ok.textContent = t("countryOverrideRemoved");
            });
          };
        requireElement<HTMLButtonElement>(document, "#tex-apply").onclick =
          () => {
            if (imageConflict) return;
            try {
              const override = document.querySelector<HTMLInputElement>(
                "#tex-override-security-update",
              )?.checked;
              const input = {
                ...collectTexApply(),
                ...(override ? { overrideSecurityUpdate: true } : {}),
              };
              const details: Array<[string, string]> = [
                [
                  adminMessage("version"),
                  texSelectorDisplay(input.selector, true),
                ],
                [adminMessage("texLanguages"), languageNames(input.languages)],
              ];

              details.push([
                adminMessage("normalTexUpdates"),
                input.selector.mode === "latest"
                  ? t(cadenceLabels[normalMode])
                  : t(cadenceLabels[normalMode]) + " → " + t("texUpdateManual"),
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

                summary: `<dl class="kv">${details
                  .map(
                    ([label, value]) =>
                      `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`,
                  )
                  .join("")}</dl>${heavy}`,
                reason: true,
                submitLabel: adminMessage("applyChanges"),
                reload: false,
                onSubmit: (form) =>
                  request("/tex-environment/apply", {
                    method: "POST",
                    allowUnconfirmedOperationReceipt: true,
                    ...jsonBody({
                      ...input,
                      reason: formText(form, "reason").trim(),
                    }),
                  }),
                afterSuccess: (op) => {
                  if (watchNewOperation(op, true))
                    imageBaseline = imageValues();
                },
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
                `<p>${esc(adminMessage("switchToThePreviousWorkingEnvironment"))}</p>${runtime(state.previous)}` +
                (state.rollbackAffectedImage
                  ? `<p class="warnline" data-icon="warning">${label("overrideTexSecurityUpdate")} <code>${esc([...state.rollbackAffectedImage.advisoryIds, ...state.rollbackAffectedImage.cves].join(", "))}</code></p>`
                  : "") +
                (state.previous
                  ? `<label class="check"><input type="checkbox" name="overrideSecurityUpdate">
              <span>${esc(adminMessage("overrideTexSecurityUpdate"))}</span></label>`
                  : ""),
              submitLabel: title,
              danger: true,
              reload: false,
              onSubmit: (form) =>
                request("/tex-environment/rollback", {
                  method: "POST",
                  allowUnconfirmedOperationReceipt: true,
                  ...jsonBody({
                    reason: formText(form, "reason").trim(),
                    ...(form.has("overrideSecurityUpdate")
                      ? { overrideSecurityUpdate: true }
                      : {}),
                  }),
                }),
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
            true,
            adminMessage("removeUnusedLocalImagesWhileProtecting"),
          ],
        ] as const) {
          const button = document.querySelector<HTMLButtonElement>("#" + id);
          if (!button) continue;
          button.onclick = () =>
            confirmDialog({
              title,
              reason: true,
              summary:
                "<p>" +
                esc(description) +
                "</p>" +
                (path === "refresh" ? heavy : ""),
              submitLabel: title,
              danger,
              reload: false,
              onSubmit: (f) =>
                request("/tex-environment/" + path, {
                  method: "POST",
                  allowUnconfirmedOperationReceipt: true,
                  ...jsonBody({ reason: formText(f, "reason").trim() }),
                }),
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
      inventoryForm.onsubmit = (event) => {
        event.preventDefault();
        inventory?.abort();
        inventory = new AbortController();
        const { signal } = inventory;
        void adminAction(async () => {
          const form = new FormData(inventoryForm);
          const kind = formText(form, "kind");
          const query = formText(form, "query", "").trim();
          const raw = await request(
            "/tex-environment/inventory/" +
              kind +
              (query ? "?q=" + encodeURIComponent(query) : ""),
            { signal },
          ).catch((error: unknown) => {
            if (!signal.aborted) throw error;
          });
          if (signal.aborted) return;
          const data = readResponseField(raw, isInventory, invalid);
          const summary = document.createElement("p");
          summary.className = "muted";
          summary.textContent =
            adminMessage("itemCount", {
              count: new Intl.NumberFormat(
                document.documentElement.lang,
              ).format(data.total),
            }) +
            (data.truncated ? adminMessage("showingTheFirst500Entries") : "") +
            (data.state === "not_checked"
              ? " " + adminMessage("healthUnverified")
              : "");
          const pre = document.createElement("pre");
          pre.textContent = data.items.join("\n");
          inventoryResult.replaceChildren(summary, pre);
        })();
      };

      setBusy(Boolean(state.activeOperationId));
      return applied;
    }
    render(true);
    const id = state.activeOperationId || state.lastOperationId;
    if (id) monitor(id, Boolean(state.activeOperationId));
    else watchState();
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
      date: /^\d{4}-\d{2}-\d{2}(-r([2-9]|[1-9]\d))?$/,
      weekly: /^\d{4}-W\d{2}$/,
      monthly: /^\d{4}-(0[1-9]|1[0-2])$/,
      digest: /^sha256:[a-f0-9]{64}$/,
    };
    if (mode !== "latest" && !patterns[mode]?.test(value))
      throw new Error(adminMessage("invalidImageSelector"));
    return {
      selector: {
        mode: mode === "date" && value.includes("-r") ? "revision" : mode,
        value: mode === "latest" ? null : value,
      },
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
  return { texEnvironment };
}
