import { watchDateLegend } from "./date-legend.js";
import type { DisplayLocale } from "@latex-renderer/shared/locale";

// Safari does not necessarily focus a clicked button. Remember it for the
// duration of the event, including a dialog opened from a disclosure menu.
let clicked: HTMLElement | null = null;
export function installDialogTriggers() {
  document.addEventListener(
    "click",
    (event) => {
      clicked =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("button,summary,a")
          : null;
      setTimeout(() => {
        clicked = null;
      });
    },
    true,
  );
}

function returnTarget(trigger: HTMLElement | null) {
  const menu = trigger?.closest<HTMLDetailsElement>(
    "details.menu, details.row-options",
  );
  const control = menu?.querySelector("summary") ?? trigger;
  const row = control?.closest("tr");
  const table = row?.closest("table");
  const index = row?.sectionRowIndex ?? 0;
  const tables = table
    ? [...document.querySelectorAll<HTMLTableElement>("main table")].indexOf(
        table,
      )
    : -1;
  const id = control?.id;
  if (menu) menu.open = false;
  return () => {
    if (document.querySelector("dialog[open]")) return;
    const rows = (
      table?.isConnected
        ? table
        : document.querySelectorAll<HTMLTableElement>("main table")[tables]
    )?.tBodies[0]?.rows;
    const candidate = control?.isConnected
      ? control
      : id
        ? document.getElementById(id)
        : null;
    const focusable =
      ".act summary, .row-options summary, button:enabled, a[href], summary";
    const heading = document.querySelector<HTMLElement>("main h1");
    if (heading) heading.tabIndex = -1;
    for (const target of [
      candidate,
      rows?.[index]?.querySelector<HTMLElement>(focusable),
      rows?.[index - 1]?.querySelector<HTMLElement>(focusable),
      heading,
    ]) {
      if (!target || target === document.body) continue;
      target.focus();
      if (document.activeElement === target) break;
    }
  };
}

const discardText: Record<DisplayLocale, readonly [string, string, string]> = {
  en: ["Discard your changes?", "Keep editing", "Discard changes"],
  ja: ["変更を破棄しますか？", "編集を続ける", "破棄する"],
  "zh-CN": ["要放弃更改吗？", "继续编辑", "放弃更改"],
  ko: ["변경 사항을 버릴까요?", "계속 편집", "변경 사항 버리기"],
  es: ["¿Descartar los cambios?", "Seguir editando", "Descartar cambios"],
  pt: [
    "Descartar as alterações?",
    "Continuar a editar",
    "Descartar alterações",
  ],
  fr: [
    "Abandonner les modifications ?",
    "Continuer la modification",
    "Abandonner",
  ],
  de: ["Änderungen verwerfen?", "Weiter bearbeiten", "Verwerfen"],
  it: ["Scartare le modifiche?", "Continua a modificare", "Scarta"],
  ru: [
    "Отменить изменения?",
    "Продолжить редактирование",
    "Отменить изменения",
  ],
  tr: [
    "Değişiklikler silinsin mi?",
    "Düzenlemeye devam et",
    "Değişiklikleri sil",
  ],
  pl: ["Odrzucić zmiany?", "Edytuj dalej", "Odrzuć"],
  cs: ["Zahodit změny?", "Pokračovat v úpravách", "Zahodit"],
  nl: ["Wijzigingen verwerpen?", "Verder bewerken", "Verwerpen"],
  sv: ["Kasta ändringarna?", "Fortsätt redigera", "Kasta"],
  no: ["Forkaste endringene?", "Fortsett å redigere", "Forkast"],
  da: ["Kassér ændringerne?", "Fortsæt med at redigere", "Kassér"],
  fi: ["Hylätäänkö muutokset?", "Jatka muokkaamista", "Hylkää"],
};

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

export function discardLabels(locale: string) {
  return Object.hasOwn(discardText, locale)
    ? discardText[locale as DisplayLocale]
    : discardText.en;
}

function snapshot(field: Field) {
  if (
    field instanceof HTMLInputElement &&
    ["checkbox", "radio"].includes(field.type)
  ) {
    const checked = field.checked;
    return {
      changed: () => field.checked !== checked,
      reset: () => {
        field.checked = checked;
      },
    };
  }
  if (field instanceof HTMLSelectElement && field.multiple) {
    const selected = new Set(field.selectedOptions);
    return {
      changed: () =>
        [...field.options].some((o) => o.selected !== selected.has(o)),
      reset: () => {
        for (const o of field.options) o.selected = selected.has(o);
      },
    };
  }
  if (field instanceof HTMLInputElement && field.type === "file") {
    const files = [...(field.files ?? [])];
    return {
      changed: () =>
        field.files?.length !== files.length ||
        files.some((file, index) => field.files?.item(index) !== file),
      reset: () => {
        field.value = "";
      },
    };
  }
  const value = field.value;
  return {
    changed: () => field.value !== value,
    reset: () => {
      field.value = value;
    },
  };
}

function guardChanges(dialog: HTMLDialogElement, signal: AbortSignal) {
  const fields = new Map<Field, ReturnType<typeof snapshot>>();
  const remember = () => {
    for (const field of dialog.querySelectorAll<Field>(
      "input:not([type=hidden]):not([readonly]),textarea:not([readonly]),select",
    )) {
      if (!fields.has(field)) fields.set(field, snapshot(field));
    }
  };
  remember();
  // A form can add fields after opening, for example when fonts arrive.
  dialog.addEventListener("focusin", remember, { signal });
  dialog.addEventListener("pointerdown", remember, { signal });
  // The close event arrives a frame later, so ask the question itself.
  let asked: HTMLDialogElement | undefined;
  dialog.addEventListener(
    "cancel",
    (event) => {
      if (event.defaultPrevented) return;
      if (asked?.open || dialog.dataset.busy === "true") {
        event.preventDefault();
        return;
      }
      const pending = [...fields].filter(
        ([field, state]) => dialog.contains(field) && state.changed(),
      );
      if (!pending.length) return;
      event.preventDefault();
      const locale =
        dialog.closest<HTMLElement>("[lang]")?.lang ||
        document.documentElement.lang;
      const [title, keep, discard] = discardLabels(locale);
      const question = document.createElement("dialog");
      asked = question;
      const heading = document.createElement("h2");
      heading.id = "discard-title-" + crypto.randomUUID();
      heading.textContent = title;
      question.lang = locale;
      question.setAttribute("aria-labelledby", heading.id);
      const actions = document.createElement("div");
      actions.className = "dialog-actions";
      const back = document.createElement("button");
      back.autofocus = true;
      back.textContent = keep;
      back.onclick = () => question.close();
      const remove = document.createElement("button");
      remove.className = "danger solid";
      remove.textContent = discard;
      remove.onclick = () => question.close("discard");
      actions.append(back, remove);
      question.append(heading, actions);
      document.body.append(question);
      const cleanup = () => question.remove();
      signal.addEventListener("abort", cleanup, { once: true });
      question.onclose = () => {
        signal.removeEventListener("abort", cleanup);
        question.remove();
        if (
          question.returnValue !== "discard" ||
          !dialog.open ||
          dialog.dataset.busy === "true"
        )
          return;
        for (const [, state] of pending) state.reset();
        dialog.close();
      };
      openDialog(question, { immediate: true });
    },
    { signal },
  );
}

export function requestDialogClose(dialog: HTMLDialogElement) {
  if (
    dialog.dispatchEvent(new Event("cancel", { cancelable: true })) &&
    dialog.open
  )
    dialog.close();
}

function closeFromOutside(dialog: HTMLDialogElement, signal: AbortSignal) {
  let pressed = false;
  const outside = (event: MouseEvent) => {
    if (event.target !== dialog || event.button !== 0) return false;
    const box = dialog.getBoundingClientRect();
    return (
      event.clientX < box.left ||
      event.clientX > box.right ||
      event.clientY < box.top ||
      event.clientY > box.bottom
    );
  };
  dialog.addEventListener(
    "pointerdown",
    (event) => (pressed = outside(event)),
    { signal },
  );
  dialog.addEventListener(
    "click",
    (event) => {
      const close = pressed && outside(event);
      pressed = false;
      if (close) requestDialogClose(dialog);
    },
    { signal },
  );
}

export function openDialog(
  dialog: HTMLDialogElement,
  options: {
    trigger?: HTMLElement;
    initial?: string;
    locked?: boolean;
    immediate?: boolean;
  } = {},
) {
  const restore = returnTarget(
    options.trigger ??
      clicked ??
      (document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null),
  );
  const listeners = new AbortController();
  const signal = listeners.signal;
  if (options.locked) {
    dialog.setAttribute("closedby", "none");
    dialog.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape") event.preventDefault();
      },
      { signal },
    );
    dialog.addEventListener("cancel", (event) => event.preventDefault(), {
      signal,
    });
  } else {
    closeFromOutside(dialog, signal);
    if (!options.immediate) guardChanges(dialog, signal);
  }
  dialog.addEventListener(
    "close",
    () => {
      listeners.abort();
      if (options.locked) dialog.removeAttribute("closedby");
      // This event can arrive late. Keep focus that the user already moved.
      const { activeElement: active } = document;
      if (
        active === null ||
        active === document.body ||
        active === previous ||
        dialog.contains(active)
      )
        restore();
    },
    { once: true },
  );
  // The browser itself returns focus here when the dialog closes.
  const previous = document.activeElement;
  watchDateLegend(dialog);
  dialog.showModal();
  const initial = options.initial
    ? dialog.querySelector<HTMLElement>(options.initial)
    : dialog.querySelector<HTMLElement>("[autofocus]");
  initial?.focus();
  return restore;
}
