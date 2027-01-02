// Browser-only subpath. Keep the Node client and its dependencies out of pages.
export type RefreshMode =
  "progress" | "list" | "overview" | "system" | "return";
export type RefreshEvent = {
  state:
    | "fresh"
    | "stale"
    | "offline"
    | "recovered"
    | "signed-out"
    | "forbidden"
    | "conflict";
  status: number;
  lastSuccess: number | undefined;
};
export interface RefreshSource {
  url: string;
  /** Skip this pass while another job in the batch needs more frequent reads. */
  ready?(): boolean;
  /** Custom transport, including reads that renew job tickets. */
  read?(url: string, init: RequestInit): Promise<Response>;
  /** A bounded monitor can release its slot on repeated transport or parse failures. */
  failed?(error: unknown): void;
  /** Validate the payload and patch changed fields synchronously. Return
   * false when a patch had to wait, to receive the same value again. */
  change(value: unknown): unknown;
  /** Refresh related data even when the source's own snapshot is current. */
  unchanged?(): void;
  /** Reject a version older than local state, including after a mutation. */
  accept?(value: unknown): boolean;
}
export interface RefreshOptions {
  sources: readonly RefreshSource[];
  /** Default transport for all sources, including those added later. */
  read?: RefreshSource["read"];
  mode: RefreshMode;
  event(event: RefreshEvent): void;
  headers?: HeadersInit;
  timeoutMs?: number;
  /** A foreground read already supplied the initial view. */
  initialSuccess?: number;
  /** Back off after a failed foreground read. Null denotes a network failure. */
  initialFailure?: Response | null;
  onFocus?: boolean;
  /** Preserve a service-specific backoff such as host resource waits. */
  minimumDelay?(): number;
}

const idleMs = 600_000;
const minute = 60_000;

function interval(mode: RefreshMode, steady: number) {
  switch (mode) {
    case "progress":
      return Math.min(10_000, 1200 * 2 ** Math.floor(steady / 10));
    case "list":
      return Math.min(15_000, 5000 * (1 + steady));
    case "overview":
      return 15_000;
    case "system":
      return 30_000;
    case "return":
      return 0;
  }
}

function retryTime(response: Response) {
  const value = response.headers.get("Retry-After")?.trim();
  if (!value) return 0;
  const time = /^\d+$/.test(value)
    ? Date.now() + Number(value) * 1000
    : Date.parse(value);
  return Number.isFinite(time) ? time : 0;
}

/** One controller per screen. Reads run serially, even across visibility changes. */
export function startRefresh(options: RefreshOptions) {
  const snapshots = new Map<
    RefreshSource,
    { tag: string | null; body: string }
  >();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | undefined;
  // A batch can fill a freed slot during a read. Append that new source to
  // this pass without interrupting the request or re-reading completed slots.
  const pending = new Set<RefreshSource>();
  let version = 0,
    failures = 0,
    steady = 0,
    retryAt = 0;
  let stopped = false,
    queued = false,
    conflict = false,
    lastActivity = Date.now();
  let lastSuccess = options.initialSuccess;

  function schedule(delay: number) {
    clearTimeout(timer);
    if (stopped || document.hidden) return;
    const wait = Math.max(delay, retryAt - Date.now());
    timer = setTimeout(() => void run(), Math.min(wait, 2_147_483_647));
  }

  function stop() {
    stopped = true;
    version++;
    clearTimeout(timer);
    active?.abort();
    snapshots.clear();
    pending.clear();
    document.removeEventListener("visibilitychange", visibility);
    for (const type of actions)
      document.removeEventListener(type, activity, true);
    window.removeEventListener("focus", focus);
  }

  function refresh() {
    if (stopped) return;
    version++;
    steady = 0;
    if (active) {
      queued = true;
      active.abort();
    } else schedule(0);
  }

  function visibility() {
    if (!document.hidden) refresh();
    else {
      version++;
      clearTimeout(timer);
      active?.abort();
    }
  }
  function focus() {
    if (document.hidden) return;
    // A read begun before focus can miss an edit made in another tab.
    // Return-only screens have no periodic pass to pick it up later.
    if (active) {
      if (options.mode === "return") queued = true;
    } else if (options.mode === "return" || options.onFocus) schedule(0);
  }
  function activity() {
    const idle = Date.now() - lastActivity >= idleMs;
    lastActivity = Date.now();
    if (idle && options.mode !== "return" && !active) refresh();
  }
  function notify(state: RefreshEvent["state"], status: number) {
    options.event({ state, status, lastSuccess });
  }

  function finish(
    generation: number,
    changed: boolean,
    deferred: boolean,
    error: number,
  ) {
    active = undefined;
    if (stopped || document.hidden) return;
    if (generation !== version) {
      if (queued) schedule(0);
      return;
    }
    const idle = Date.now() - lastActivity >= idleMs;
    if (error) {
      failures++;
      const base = Math.max(1000, interval(options.mode, steady));
      const delay = idle ? minute : Math.min(minute, base * 2 ** failures);
      schedule(delay * (0.95 + Math.random() * 0.1));
      // The server answered, so a conflict is not a connection problem.
      if (error === 409) {
        if (!conflict) notify("conflict", error);
        conflict = true;
      } else if (failures <= 2 || conflict) {
        conflict = false;
        notify(failures === 1 ? "stale" : "offline", Math.max(0, error));
      }
      return;
    }
    lastSuccess = Date.now();
    const previousFailures = failures;
    failures = 0;
    conflict = false;
    steady = changed && options.mode !== "progress" ? 0 : steady + 1;
    // A deferred value has to reach the screen without another return to it.
    const delay = interval(options.mode, steady) || (deferred ? 2000 : 0);
    if (queued) schedule(0);
    else if (delay) {
      const normal = (idle ? minute : delay) * (0.95 + Math.random() * 0.1);
      schedule(Math.max(options.minimumDelay?.() ?? 0, normal));
    }
    if (previousFailures)
      notify(previousFailures >= 2 ? "recovered" : "fresh", 200);
  }

  async function run() {
    if (stopped || document.hidden || active) return;
    if (Date.now() < retryAt) return schedule(0);
    const generation = version;
    queued = false;
    let changed = false,
      deferred = false,
      error = 0;
    try {
      for (const previous of snapshots.keys())
        if (!options.sources.includes(previous)) snapshots.delete(previous);
      pending.clear();
      for (const source of options.sources) pending.add(source);
      for (const source of pending) {
        if (source.ready?.() === false) continue;
        const controller = new AbortController();
        active = controller;
        const previous = snapshots.get(source);
        const headers = new Headers(options.headers);
        headers.set("X-Background-Refresh", "1");
        headers.set("X-Requested-With", "XMLHttpRequest");
        headers.delete("If-None-Match");
        if (previous?.tag) headers.set("If-None-Match", previous.tag);
        const timeout = setTimeout(
          () => controller.abort(),
          options.timeoutMs ?? 30_000,
        );
        try {
          const response = await (source.read ?? options.read ?? fetch)(
            source.url,
            {
              headers,
              signal: controller.signal,
              cache: "no-store",
              mode: "same-origin",
              redirect: "error",
            },
          );
          if (generation !== version) return;
          controller.signal.throwIfAborted();
          if (response.status === 304 && previous?.tag) {
            source.unchanged?.();
            continue;
          }
          if (response.status !== 200) {
            error = response.status;
            if (error === 401 || error === 403) {
              stop();
              notify(error === 401 ? "signed-out" : "forbidden", error);
              return;
            }
            retryAt = Math.max(retryAt, retryTime(response));
            break;
          }
          const body = await response.text();
          if (generation !== version) return;
          controller.signal.throwIfAborted();
          const tag = response.headers.get("ETag");
          if (tag ? tag === previous?.tag : body === previous?.body) {
            source.unchanged?.();
            continue;
          }
          const value: unknown = JSON.parse(body);
          if (source.accept && !source.accept(value)) continue;
          const applied = source.change(value) !== false;
          if (generation !== version) return;
          if (applied && options.sources.includes(source))
            snapshots.set(source, { tag, body });
          else {
            snapshots.delete(source);
            deferred ||= !applied;
          }
          changed = true;
        } catch (caught) {
          if (generation !== version || !source.failed) throw caught;
          source.failed(caught);
          if (generation !== version) return;
          // A monitored job owns its failure budget. Continue this pass
          // with the next job's independent deadline.
          error = -1;
        } finally {
          clearTimeout(timeout);
        }
      }
    } catch {
      error = -1;
    } finally {
      finish(generation, changed, deferred, error);
    }
  }
  const actions = ["pointerdown", "keydown", "input", "wheel", "touchstart"];
  for (const type of actions)
    document.addEventListener(type, activity, { capture: true, passive: true });
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("focus", focus);
  const first = interval(options.mode, 0);
  if (options.initialFailure !== undefined) {
    if (options.initialFailure) retryAt = retryTime(options.initialFailure);
    finish(version, false, false, options.initialFailure?.status ?? -1);
  } else if (lastSuccess === undefined) schedule(0);
  else if (first) schedule(Math.max(first, options.minimumDelay?.() ?? 0));
  return {
    refresh,
    enqueue(source: RefreshSource) {
      if (stopped || !options.sources.includes(source)) return;
      if (active) pending.add(source);
      else schedule(0);
    },
    stop,
    get lastSuccess() {
      return lastSuccess;
    },
  };
}

/** Set plain text with an optional, already localized date. */
export function setReadoutText(element: Element, text: string, date?: string) {
  const index = date && date !== "—" ? text.indexOf(date) : -1;
  if (date && index >= 0) {
    const time = document.createElement("time");
    time.dataset.readout = "";
    time.textContent = date;
    element.replaceChildren(
      text.slice(0, index),
      time,
      text.slice(index + date.length),
    );
  } else element.textContent = text;
}

/** Patch display-only leaves. A false result means defer this field until
 * selection/focus leaves it. Never replace rows, forms, or subtrees. */
export function patchReadout(
  element: HTMLElement,
  text: string,
  date?: string,
): boolean {
  const doc = element.ownerDocument;
  if (
    (element.childElementCount &&
      !(
        date !== undefined &&
        element.childElementCount === 1 &&
        element.firstElementChild?.matches("time[data-readout]") &&
        !element.firstElementChild.childElementCount
      )) ||
    element.isContentEditable ||
    element.closest(
      "input,textarea,select,button,summary,details:not([open]),dialog, [role=dialog]",
    ) ||
    element.contains(doc.activeElement) ||
    doc.getSelection()?.containsNode(element, true)
  )
    return false;
  if (element.textContent === text) return true;
  const positions = new Map<Element, [number, number]>();
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (node.scrollTop || node.scrollLeft)
      positions.set(node, [node.scrollLeft, node.scrollTop]);
  }
  setReadoutText(element, text, date);
  for (const [node, [x, y]] of positions) {
    if (node.scrollLeft !== x) node.scrollLeft = x;
    if (node.scrollTop !== y) node.scrollTop = y;
  }
  return true;
}

/** Keep existing rows in place. The caller marks missing IDs as deleted
 * only for a complete list, never for a moving pagination boundary. */
export function planRows<T extends { id: string }>(
  current: readonly string[],
  incoming: readonly T[],
  view: {
    atTop: boolean;
    selected: boolean;
    focused: boolean;
    dialogOpen: boolean;
  },
) {
  const rows = new Map(incoming.map((row) => [row.id, row]));
  const existing = current.map((id) => ({ id, row: rows.get(id) }));
  for (const id of current) rows.delete(id);
  const added = [...rows.values()];
  const defer = !view.atTop || view.selected || view.focused || view.dialogOpen;
  return { existing, prepend: defer ? [] : added, pending: defer ? added : [] };
}

/** Setup wizard only. Call from actual input/click events. The final
 * interaction in a burst gets a trailing keepalive, even after typing stops. */
export function setupActivity(send: () => void) {
  let next = 0,
    timer: ReturnType<typeof setTimeout> | undefined;
  function cancel() {
    clearTimeout(timer);
    timer = undefined;
  }
  function keepAlive() {
    cancel();
    next = Date.now() + minute;
    send();
  }
  function interact() {
    if (Date.now() >= next) keepAlive();
    else timer ??= setTimeout(keepAlive, next - Date.now());
  }
  return { interact, keepAlive, cancel };
}

/** Read setup response headers after session exchange and foreground actions.
 * Pass the request start time so network delay never adds to either lifetime.
 * Call remaining() on return to a suspended tab as well as on timer ticks. */
export function setupDeadlines() {
  let idle = Infinity,
    absolute = Infinity,
    latest = -Infinity;
  function observe(headers: Headers, started: number) {
    if (started < latest) return;
    const lifetime = headers.get("X-Setup-Lifetime-Ms"),
      inactivity = headers.get("X-Setup-Idle-Ms");
    if (lifetime === null || !/^\d+$/.test(lifetime)) return;
    latest = started;
    absolute = Math.min(absolute, started + Number(lifetime));
    if (inactivity !== null && /^\d+$/.test(inactivity))
      idle = started + Number(inactivity);
  }
  function remaining(now = Date.now()) {
    const ms = Math.max(0, Math.min(idle, absolute) - now);
    return {
      ms,
      warning: ms > 0 && ms <= 2 * minute,
      canContinue: ms > 0 && idle < absolute,
    };
  }
  return { observe, remaining };
}
