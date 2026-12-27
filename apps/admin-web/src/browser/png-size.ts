import type { PreviewVariant } from "@latex-renderer/contracts";
import { loginLink } from "./login-link.js";
import { openDialog, requestDialogClose } from "./dialogs.js";
import {
  chosenPreviewWaitMs,
  previewRetryDelay,
  sleep,
} from "@latex-renderer/shared/retry";
import {
  defaultPreviewDpi,
  plannedPreviewSize,
  fitsPreviewLimits,
  type PreviewResolutionLimits,
  type PreviewSize as Size,
  maxPreviewResolutionValue,
  previewFileName,
  previewResolutionLimits,
  type PreviewResolutionMode,
} from "@latex-renderer/contracts/preview-resolution-limits";

type Message =
  | "pngSizeTitle"
  | "pngSizeBasis"
  | "pngSizeDpi"
  | "pngSizeLongEdge"
  | "pngSizeWidth"
  | "pngSizeHeight"
  | "pngSizeValueDpi"
  | "pngSizeValuePixels"
  | "pngSizeSave"
  | "pngSizeEstimate"
  | "pngSizeUnknown"
  | "pngSizeSaved"
  | "pngSizeInvalid"
  | "pngSizeLimit"
  | "pngSizeUseDefault"
  | "pngSizeTooLarge"
  | "pngSizeUnsupported"
  | "pngSizeTooMany"
  | "pngSizeStorage"
  | "pngSizePending"
  | "pngSizeFailed"
  | "waitingForPreviewGeneration";

const tooLarge = new Set([
  "OUTPUT_LIMIT",
  "PREVIEW_PIXEL_LIMIT",
  "PREVIEW_MEMORY_LIMIT",
  "PREVIEW_CONVERSION_TIMEOUT",
]);

async function pngSize(blob: Blob): Promise<Size | undefined> {
  const view = new DataView(await blob.slice(0, 24).arrayBuffer());
  return view.byteLength === 24 && view.getUint32(0) === 0x89504e47
    ? { width: view.getUint32(16), height: view.getUint32(20) }
    : undefined;
}

// Only new conversions follow this continuous range. A saved PNG or the
// default preview can still be requested above it.
function pageMaximum(
  mode: PreviewResolutionMode,
  base: Size | null | undefined,
  limits: PreviewResolutionLimits,
) {
  let low = 0,
    high = maxPreviewResolutionValue(mode, limits);
  if (!base) return high;
  // Search integer settings so both edge and area limits use the renderer's rounding.
  while (low < high) {
    const value = Math.ceil((low + high) / 2);
    if (fitsPreviewLimits(plannedPreviewSize(base, { mode, value }), limits))
      low = value;
    else high = value - 1;
  }
  return low;
}

function matches(mode: PreviewResolutionMode, value: number, size: Size) {
  if (mode === "dpi") return true;
  if (mode === "widthPx") return size.width === value;
  if (mode === "heightPx") return size.height === value;
  return Math.max(size.width, size.height) === value;
}

/** Settings for saving the selected page as a PNG in another size. */
export function pngSizeControl({
  message,
  fetcher,
  jobUrl,
  page,
  pageSize,
  limitsForJob,
  savedSizes,
  defaultSize,
  cancelLabel,
  signInLabel,
}: {
  signInLabel?: string;
  cancelLabel?: string;
  message: (key: Message, values?: Record<string, string | number>) => string;
  fetcher: typeof fetch;
  /** Same-origin Job URL; the page URL is below it. */
  jobUrl: string;
  page: () => number;
  /** Displayed MediaBox in points. A rounded preview cannot recover it. */
  pageSize: () => Size | null | undefined;
  defaultSize: () => Size | undefined;
  savedSizes: () =>
    | readonly Pick<
        PreviewVariant,
        "page" | "resolution" | "pixelWidth" | "pixelHeight"
      >[]
    | undefined;
  limitsForJob: () => PreviewResolutionLimits | undefined;
}) {
  const details = document.createElement("details"),
    summary = document.createElement("summary"),
    form = document.createElement("form"),
    fields = document.createElement("fieldset"),
    modeLabel = document.createElement("label"),
    mode = document.createElement("select"),
    valueLabel = document.createElement("label"),
    valueText = document.createElement("span"),
    value = document.createElement("input"),
    list = document.createElement("datalist"),
    expected = document.createElement("p"),
    save = document.createElement("button"),
    status = document.createElement("p");
  details.className = "png-size";
  summary.textContent = message("pngSizeTitle");
  for (const [name, label] of [
    ["dpi", "pngSizeDpi"],
    ["longEdgePx", "pngSizeLongEdge"],
    ["widthPx", "pngSizeWidth"],
    ["heightPx", "pngSizeHeight"],
  ] as const) {
    const option = document.createElement("option");
    option.value = name;
    option.textContent = message(label);
    mode.append(option);
  }
  modeLabel.append(message("pngSizeBasis"), mode);
  value.type = "number";
  value.inputMode = "numeric";
  value.min = "1";
  value.step = "1";
  value.required = true;
  value.value = String(defaultPreviewDpi);
  list.id = `png-size-${crypto.randomUUID()}`;
  value.setAttribute("list", list.id);
  valueLabel.append(valueText, value);
  save.className = "secondary";
  save.textContent = message("pngSizeSave");
  expected.setAttribute("aria-live", "polite");
  status.setAttribute("role", "status");
  status.id = list.id + "-status";
  value.setAttribute("aria-describedby", status.id);
  fields.append(modeLabel, valueLabel, list, save);
  form.noValidate = true;
  form.append(fields, expected, status);
  let element: HTMLElement = details;
  let pending: AbortController | undefined;
  function cancelSave() {
    if (!pending) return;
    pending.abort();
    pending = undefined;
    fields.disabled = false;
    status.replaceChildren();
    update();
  }
  if (cancelLabel) {
    element = document.createElement("div");
    element.className = "png-size";
    const trigger = document.createElement("button"),
      dialog = document.createElement("dialog"),
      heading = document.createElement("h2"),
      foot = document.createElement("div"),
      cancel = document.createElement("button");
    trigger.type = cancel.type = "button";
    trigger.className = "btn quiet";
    trigger.textContent = message("pngSizeSave");
    trigger.setAttribute("aria-haspopup", "dialog");
    heading.textContent = message("pngSizeTitle");
    heading.id = list.id + "-heading";
    dialog.setAttribute("aria-labelledby", heading.id);
    cancel.textContent = cancelLabel;
    cancel.onclick = () => requestDialogClose(dialog);
    dialog.onclose = () => {
      if (!dialog.open) cancelSave();
    };
    trigger.onclick = () => {
      cancelSave();
      update();
      openDialog(dialog, { trigger, initial: "select" });
    };
    foot.className = "foot";
    save.className = "btn primary";
    foot.append(cancel, save);
    form.prepend(heading);
    form.append(foot);
    dialog.append(form);
    element.append(trigger, dialog);
  } else details.append(summary, form);

  // Old servers omit the settings and use the original fixed limits.
  const limits = () => limitsForJob() ?? previewResolutionLimits;
  const maximum = (name: PreviewResolutionMode) =>
    maxPreviewResolutionValue(name, limits());
  // A lower limit applies only to new conversions. A stored PNG already
  // has exact dimensions, even for older Jobs without page metadata.
  const saved = (mode: PreviewResolutionMode, value: number) =>
    savedSizes()?.find(
      (item) =>
        item.page === page() &&
        item.resolution.mode === mode &&
        item.resolution.value === value,
    );
  const planned = (
    base: Size | null | undefined,
    mode: PreviewResolutionMode,
    value: number,
  ) => {
    if (!value) return undefined;
    const existing = saved(mode, value);
    if (existing)
      return { width: existing.pixelWidth, height: existing.pixelHeight };
    if (mode === "dpi" && value === defaultPreviewDpi) {
      const actual = defaultSize();
      if (actual) return actual;
    }
    return base ? plannedPreviewSize(base, { mode, value }) : undefined;
  };
  const selectedMode = () => mode.value as PreviewResolutionMode;
  function update() {
    const name = selectedMode(),
      base = pageSize(),
      limit = pageMaximum(name, base, limits()),
      allowed = (n: number) =>
        n <= limit ||
        (name === "dpi" && n === defaultPreviewDpi) ||
        saved(name, n) !== undefined,
      number =
        /^[1-9][0-9]*$/.test(value.value) &&
        Number.isSafeInteger(value.valueAsNumber)
          ? value.valueAsNumber
          : 0,
      valid = number > 0 && allowed(number),
      size = planned(base, name, number),
      presets = name === "dpi" ? [72, 150, 300, 600] : [1024, 2048, 3072, 4096];
    value.max = String(maximum(name));
    valueText.textContent = message(
      name === "dpi" ? "pngSizeValueDpi" : "pngSizeValuePixels",
    );
    list.replaceChildren(
      ...presets
        .filter((n) => n <= maximum(name) && allowed(n))
        .map((preset) => {
          const option = document.createElement("option");
          option.value = String(preset);
          return option;
        }),
    );
    let warning = "";
    if (!number || (!base && !valid))
      warning = message("pngSizeInvalid", { maximum: limit || maximum(name) });
    else if (!valid)
      warning = limit
        ? message("pngSizeLimit", {
            maximum: `${limit} ${name === "dpi" ? "DPI" : "px"}`,
          })
        : message("pngSizeUseDefault", { dpi: defaultPreviewDpi });
    expected.textContent = size
      ? message("pngSizeEstimate", { ...size })
      : valid
        ? message("pngSizeUnknown")
        : "";
    // Preview loads and Job refreshes must leave download feedback intact.
    if (!pending && (!valid || value.getAttribute("aria-invalid") === "true"))
      status.textContent = warning;
    value.setAttribute("aria-invalid", String(!valid));
    save.disabled = !!pending || !valid;
    return valid ? { name, number } : undefined;
  }
  function changed() {
    status.textContent = "";
    update();
  }
  mode.onchange = () => {
    value.value =
      selectedMode() === "dpi"
        ? String(defaultPreviewDpi)
        : String(Math.min(2048, maximum(selectedMode())));
    changed();
  };
  value.oninput = changed;
  // The page or its size may have changed while the settings were closed.
  details.ontoggle = update;

  async function download(
    name: PreviewResolutionMode,
    number: number,
    signal: AbortSignal,
  ) {
    const active = () =>
      !signal.aborted &&
      element.isConnected &&
      (!cancelLabel || !!element.querySelector("dialog[open]"));
    const selected = page(),
      url = `${jobUrl}/previews/page-${selected}.png?${name}=${number}`;
    const deadline = Date.now() + chosenPreviewWaitMs;
    for (let attempt = 0; Date.now() < deadline && active(); attempt++) {
      const response = await fetcher(url, {
        signal,
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Accept-Language": document.documentElement.lang || "en" },
      });
      if (!active()) return;
      if (
        response.status === 503 &&
        response.headers.get("X-Renderer-Error") !== "LOCKDOWN"
      ) {
        await response.body?.cancel();
        if (!active()) return;
        status.textContent = message("waitingForPreviewGeneration");
        const delay = previewRetryDelay(
          attempt,
          response.headers.get("Retry-After"),
          deadline,
        );
        if (delay === 0) break;
        await sleep(delay, signal);
        continue;
      }
      if (response.status === 401) {
        if (signInLabel) {
          const login = document.createElement("a");
          login.href = loginLink();
          login.className = "btn";
          login.target = "_blank";
          login.rel = "noopener";
          login.textContent = signInLabel;
          return login;
        }
        location.replace(loginLink());
        return "";
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: { code?: string; previewErrorCode?: string };
        } | null;
        const code = body?.error?.previewErrorCode ?? body?.error?.code ?? "";
        throw new Error(
          tooLarge.has(code) || code === "PREVIEW_RESOLUTION_INVALID"
            ? message("pngSizeTooLarge")
            : code === "PREVIEW_RESOLUTION_UNSUPPORTED"
              ? message("pngSizeUnsupported")
              : code === "PREVIEW_VARIANT_LIMIT"
                ? message("pngSizeTooMany")
                : code === "INSUFFICIENT_STORAGE" ||
                    code.startsWith("USER_STORAGE_QUOTA")
                  ? message("pngSizeStorage")
                  : message("pngSizeFailed", { status: response.status }),
        );
      }
      const blob = await response.blob(),
        size = await pngSize(blob),
        digest = [
          ...new Uint8Array(
            await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()),
          ),
        ]
          .map((byte) => byte.toString(16).padStart(2, "0"))
          .join("");
      if (
        !size ||
        !matches(name, number, size) ||
        digest !== response.headers.get("X-Artifact-SHA256")
      )
        throw new Error(message("pngSizeFailed", { status: response.status }));
      if (!active()) return;
      const objectUrl = URL.createObjectURL(blob),
        anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = previewFileName(selected, {
        mode: name,
        value: number,
      });
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
      return message("pngSizeSaved", { page: selected, ...size });
    }
    throw new Error(message("pngSizePending"));
  }
  form.onsubmit = (event) => {
    event.preventDefault();
    if (pending) return;
    const selection = update();
    if (!selection) {
      value.focus();
      return;
    }
    const { name, number } = selection;
    // Settings stay fixed until this result is known.
    fields.disabled = save.disabled = true;
    status.textContent = message("waitingForPreviewGeneration");
    pending = new AbortController();
    const { signal } = pending;
    const timeout = AbortSignal.timeout(chosenPreviewWaitMs);
    void download(name, number, AbortSignal.any([signal, timeout]))
      .catch((error: unknown) =>
        error instanceof Error ? error.message : String(error),
      )
      .then((result) => {
        if (signal.aborted) return;
        pending = undefined;
        status.replaceChildren(
          timeout.aborted ? message("pngSizePending") : (result ?? ""),
        );
        fields.disabled = false;
        update();
        if (!cancelLabel || element.querySelector("dialog[open]")) save.focus();
      });
  };
  update();
  return { element, update };
}
