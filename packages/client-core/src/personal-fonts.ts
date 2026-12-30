import {
  fontCheckRequestSchema,
  type FontCheckRequest,
} from "@latex-renderer/contracts";
import {
  fontPreparationViewSchema,
  observeLocalFontPreparationResult,
  type FontPreparationView,
  type FontPreparationResult,
  type localFontPreview,
  type personalFontCancelled,
} from "@latex-renderer/contracts/font-preparation";
import { matchDisplayLocale } from "@latex-renderer/shared/locale";
import { personalFontMessages } from "./personal-font-messages.js";

export interface PersonalFontClient {
  preview(
    input: FontCheckRequest,
    signal?: AbortSignal,
  ): Promise<ReturnType<typeof localFontPreview.parse>>;
  confirm(
    view: FontPreparationView,
    signal?: AbortSignal,
  ): Promise<FontPreparationResult>;
  cancel(
    reference: string,
    signal?: AbortSignal,
  ): Promise<ReturnType<typeof personalFontCancelled.parse>>;
  result(
    view: Pick<FontPreparationView, "reference" | "digest">,
    signal?: AbortSignal,
  ): Promise<"committed" | "unknown">;
}

type Action = "preview" | "confirm" | "cancel" | "result";
export interface FontReview {
  lines: readonly string[];
  actions: { action: Action; label: string; run: () => void }[];
  signal: AbortSignal;
}

function planLines(
  view: FontPreparationView,
  m: typeof personalFontMessages.en,
  locale: string,
) {
  const d = fontPreparationViewSchema.parse(view).details;
  if (d.thirdPartyRender) throw new TypeError();
  const number = new Intl.NumberFormat(locale);
  const lines = [m.scope];
  function field(label: string, value: string | number | boolean) {
    const text =
      typeof value === "boolean"
        ? value
          ? m.yes
          : m.no
        : typeof value === "number"
          ? number.format(value)
          : value;
    if (
      text.includes(view.reference) ||
      text.includes(view.digest) ||
      /(?:lrk|source|project|revision|job|font)_[a-f0-9]{32}|(?:bearer|basic)\s|(?:api[_-]?key|csrf|token|password|secret)[:_ -]/i.test(
        text,
      )
    )
      throw new TypeError();
    lines.push(label + " — " + text);
  }
  field(m.uses, m.rights);
  field(m.engine, d.engine === "lualatex" ? "LuaLaTeX" : "XeLaTeX");
  field(m.outputs, d.outputs.map((output) => output.toUpperCase()).join(", "));
  field(m.selected, d.selectedFiles);
  field(m.files, d.files.length);
  field(m.faces, d.batchFaces);
  field(m.job, d.jobBytes);
  field(m.charged, d.chargedBytes);
  for (const file of d.files) {
    field(m.file, file.filename);
    field(
      m.source,
      {
        "google-fonts": "Google Fonts",
        "github-releases": "GitHub Releases",
        "debian-main": "Debian main",
      }[file.source],
    );
    field(m.sourceVersion, file.sourceVersion);
    field(m.version, file.version);
    field(m.license, file.licenseName);
    field(m.unpack, file.unpack);
    field(m.original, file.originalBytes);
    field(m.output, file.outputBytes);
    field(m.charged, file.chargedBytes);
    for (const face of file.faces) {
      field(m.index, face.index);
      field(m.family, face.family);
      field(m.style, face.style);
      field(m.weight, face.weight);
      field(m.requested, face.requested);
    }
  }
  field(
    m.expiry,
    new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      fractionalSecondDigits: 3,
      timeZoneName: "short",
      timeZone: "UTC",
    }).format(view.expiresAt),
  );
  return lines;
}

// Each prompt owns its actions. Even a retained button or delayed terminal
// answer cannot operate on the next prompt.
export function reviewPersonalFonts(
  client: PersonalFontClient,
  language: string,
  read: () => unknown,
  show: (review: FontReview) => void,
) {
  const locale = matchDisplayLocale(language) ?? "en";
  const m = personalFontMessages[locale];
  const parsed = fontCheckRequestSchema.safeParse(read());
  if (!parsed.success) {
    const controller = new AbortController();
    show({ lines: [m.stopped], actions: [], signal: controller.signal });
    return () => controller.abort();
  }
  const input = parsed.data;
  const snapshot = JSON.stringify(input);
  let prompt = new AbortController();
  let view: FontPreparationView | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reference: string | undefined;
  let reviewed = "";
  let confirming = false;
  let sent = false;
  let cancelled = false;
  let closed = false;

  function current() {
    try {
      return (
        JSON.stringify(fontCheckRequestSchema.parse(read())) === snapshot &&
        (!view || JSON.stringify(view) === reviewed)
      );
    } catch {
      return false;
    }
  }
  function render(lines: string[], ...actions: Action[]) {
    if (closed) return;
    const previous = prompt;
    prompt = new AbortController();
    previous.abort();
    const { signal } = prompt;
    show({
      lines,
      signal,
      actions: actions.map((action) => ({
        action,
        label: m[action],
        run() {
          if (signal.aborted || closed) return;
          if (action === "cancel") return stop();
          if (!current()) return stop(m.stopped);
          if (action === "preview") void preview();
          else if (action === "confirm") void confirm();
          else void lookup();
        },
      })),
    });
    return signal;
  }
  async function cancelOne(target: string) {
    try {
      await client.cancel(target);
    } catch {
      // No response, including a cancellation acknowledgement, proves rollback.
    }
  }
  function stop(reason?: string) {
    clearTimeout(timer);
    if (!cancelled) {
      cancelled = true;
      if (reference) void cancelOne(reference);
    }
    if (sent && !reason) render([m.cancellation, m.unknown], "result");
    else if (sent) render([m.unknown]);
    else render([reason ?? m.cancellation]);
  }
  function expire() {
    if (!view || closed || sent || cancelled) return;
    const remaining = view.expiresAt - Date.now();
    if (remaining <= 0) return stop(m.expired);
    timer = setTimeout(expire, Math.min(remaining, 2147483647));
  }
  async function preview() {
    const signal = render([m.waiting], "cancel");
    if (!signal) return;
    try {
      const reply = await client.preview(input, signal);
      if (signal.aborted) {
        if (reply.status === "confirmation_required")
          void cancelOne(reply.reference);
        return;
      }
      if (reply.status !== "confirmation_required") return render([m.stopped]);
      reference = reply.reference;
      view = reply;
      const lines = planLines(reply, m, locale);
      reviewed = JSON.stringify(reply);
      if (!current()) return stop(m.stopped);
      expire();
      if (!cancelled) render(lines, "confirm", "cancel");
    } catch {
      if (!signal.aborted) stop(m.stopped);
    }
  }
  async function confirm() {
    if (!view || sent || cancelled) return;
    if (Date.now() >= view.expiresAt) return stop(m.expired);
    clearTimeout(timer);
    sent = true;
    confirming = true;
    const signal = render([m.waiting], "cancel");
    if (!signal) return;
    try {
      await client.confirm(view, signal);
    } catch {
      // Even an attempted response cannot establish registration.
    }
    confirming = false;
    if (!signal.aborted) render([m.unknown], "result", "cancel");
  }
  async function lookup() {
    if (!view || !sent) return;
    const signal = render([m.waiting], "cancel");
    if (!signal) return;
    try {
      const result = await client.result(view, signal);
      if (signal.aborted) return;
      if (!current()) return stop(m.stopped);
      if (observeLocalFontPreparationResult(result) === "committed") {
        reference = undefined;
        view = undefined;
        render([m.committed]);
        return;
      }
    } catch {
      // A lost lookup may only be repeated by the owner.
    }
    if (!signal.aborted)
      render([m.unknown], "result", ...(!cancelled ? ["cancel" as const] : []));
  }
  render([], "preview");
  return () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    prompt.abort();
    if (reference && !cancelled && (!sent || confirming))
      void cancelOne(reference);
  };
}
