import { openDialog } from "./dialogs.js";
import {
  defaultPreviewDpi,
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
  | "pngSizeTooLarge"
  | "pngSizeUnsupported"
  | "pngSizeTooMany"
  | "pngSizeStorage"
  | "pngSizePending"
  | "pngSizeFailed"
  | "waitingForPreviewGeneration";

interface Size {
  width: number;
  height: number;
}

const tooLarge = new Set([
  "OUTPUT_LIMIT",
  "PREVIEW_PIXEL_LIMIT",
  "PREVIEW_MEMORY_LIMIT",
  "PREVIEW_CONVERSION_TIMEOUT",
]);

/** Pixels of the page at a setting. `base` is its size at 150 DPI. */
function estimate(
  mode: PreviewResolutionMode,
  value: number,
  base: Size,
): Size {
  const scale =
    mode === "dpi"
      ? value / defaultPreviewDpi
      : value /
        (mode === "widthPx"
          ? base.width
          : mode === "heightPx"
            ? base.height
            : Math.max(base.width, base.height));
  return {
    width: Math.max(1, Math.round(base.width * scale)),
    height: Math.max(1, Math.round(base.height * scale)),
  };
}

function withinLimits({ width, height }: Size) {
  const { maxEdgePixels, maxPixels } = previewResolutionLimits;
  return (
    Math.max(width, height) <= maxEdgePixels && width * height <= maxPixels
  );
}

function presets(mode: PreviewResolutionMode, base: Size | undefined) {
  const values =
    mode === "dpi" ? [72, 150, 300, 600] : [1024, 2048, 3072, 4096];
  return base
    ? values.filter((value) => withinLimits(estimate(mode, value, base)))
    : // Many pages exceed the pixel limit at these values.
      values.filter(
        (value) => value !== 600 && (value !== 4096 || mode === "longEdgePx"),
      );
}

async function pngSize(blob: Blob): Promise<Size | undefined> {
  const view = new DataView(await blob.slice(0, 24).arrayBuffer());
  return view.byteLength === 24 && view.getUint32(0) === 0x89504e47
    ? { width: view.getUint32(16), height: view.getUint32(20) }
    : undefined;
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
  pageSize = () => undefined,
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
  /** Size of the selected page at 150 DPI, when it is known. */
  pageSize?: () => Size | undefined;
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
  status.setAttribute("role", "status");
  fields.append(modeLabel, valueLabel, list, save);
  form.noValidate = true;
  form.append(fields, expected, status);
  let element: HTMLElement = details;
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
    trigger.textContent = message("pngSizeSave") + "…";
    trigger.setAttribute("aria-haspopup", "dialog");
    heading.textContent = message("pngSizeTitle");
    heading.id = list.id + "-heading";
    dialog.setAttribute("aria-labelledby", heading.id);
    cancel.textContent = cancelLabel;
    cancel.onclick = () => dialog.close();
    trigger.onclick = () => {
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

  const selectedMode = () => mode.value as PreviewResolutionMode;
  const selectedValue = () => {
    const number = /^[1-9][0-9]*$/.test(value.value) ? Number(value.value) : 0;
    return number <= maxPreviewResolutionValue(selectedMode()) ? number : 0;
  };
  function update() {
    const name = selectedMode(),
      number = selectedValue(),
      base = pageSize(),
      size = base && number ? estimate(name, number, base) : undefined;
    value.max = String(maxPreviewResolutionValue(name));
    valueText.textContent = message(
      name === "dpi" ? "pngSizeValueDpi" : "pngSizeValuePixels",
    );
    list.replaceChildren(
      ...presets(name, base).map((preset) => {
        const option = document.createElement("option");
        option.value = String(preset);
        return option;
      }),
    );
    expected.textContent = size
      ? message(withinLimits(size) ? "pngSizeEstimate" : "pngSizeTooLarge", {
          ...size,
        })
      : message("pngSizeUnknown");
  }
  function changed() {
    status.textContent = "";
    update();
  }
  mode.onchange = () => {
    value.value = selectedMode() === "dpi" ? String(defaultPreviewDpi) : "2048";
    changed();
  };
  value.oninput = changed;
  // The page or its size may have changed while the settings were closed.
  details.ontoggle = update;

  async function download(name: PreviewResolutionMode, number: number) {
    const selected = page(),
      url = `${jobUrl}/previews/page-${selected}.png?${name}=${number}`;
    // One conversion can take over a minute, and others may be queued first.
    for (let attempt = 0; attempt < 12 && element.isConnected; attempt++) {
      const response = await fetcher(url, {
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Accept-Language": document.documentElement.lang || "en" },
      });
      if (response.status === 503) {
        await response.body?.cancel();
        status.textContent = message("waitingForPreviewGeneration");
        await new Promise((resolve) => setTimeout(resolve, 2000));
        continue;
      }
      if (response.status === 401) {
        if (signInLabel) {
          const login = document.createElement("a");
          login.href =
            "/login/?return_to=" +
            encodeURIComponent(location.pathname + location.search);
          login.className = "btn";
          login.target = "_blank";
          login.rel = "noopener";
          login.textContent = signInLabel;
          return login;
        }
        location.replace(
          `/login/?return_to=${encodeURIComponent(location.pathname + location.search)}`,
        );
        return "";
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: { code?: string; previewErrorCode?: string };
        } | null;
        const code = body?.error?.previewErrorCode ?? body?.error?.code ?? "";
        throw new Error(
          tooLarge.has(code)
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
    const name = selectedMode(),
      number = selectedValue();
    if (!number) {
      status.textContent = message("pngSizeInvalid", {
        maximum: maxPreviewResolutionValue(name),
      });
      value.focus();
      return;
    }
    // Settings stay fixed until this result is known.
    fields.disabled = save.disabled = true;
    status.textContent = message("waitingForPreviewGeneration");
    void download(name, number)
      .catch((error: unknown) =>
        error instanceof Error ? error.message : String(error),
      )
      .then((result) => {
        status.replaceChildren(result);
        fields.disabled = save.disabled = false;
        if (!cancelLabel || element.querySelector("dialog[open]")) save.focus();
      });
  };
  update();
  return { element, update };
}
