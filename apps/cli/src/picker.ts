import { terminalDisplayLocale } from "@latex-renderer/shared/locale";
import {
  formatTerminal,
  terminalMessages,
} from "../../../packages/server-setup-core/src/terminal-messages.mjs";
import {
  chooseTerminal,
  actionQuestion,
  writeReviewFields,
  interrupted,
  menuBack,
  targetRows,
} from "../../../packages/server-setup-core/src/terminal-picker.mjs";
import { AppError } from "@latex-renderer/shared";
import { humanText } from "./messages.js";
import { menuText as t } from "./menu-messages.js";
import { documentHelp } from "./terminal.js";
import {
  pageOf,
  selectable,
  resultLine,
  finalLines,
  planLines,
  type Plan,
  type Entry,
} from "./menu-results.js";
import { writeMenuLine, type MenuTerminal } from "./menu-terminal.js";
export type Run = (
  command: string,
  operands?: string[],
  options?: string[],
) => Promise<unknown>;
export const back = menuBack;
export const exit = interrupted;

export function navigation(io: MenuTerminal, run: Run) {
  const locale = terminalDisplayLocale(process.env);
  const words = terminalMessages(locale);
  const write = (value: string) => writeMenuLine(io, value);
  async function read(selection?: (step: number) => string) {
    const answer = await io.ask(selection);
    if (answer === null) throw exit;
    if (answer === undefined) throw back;
    return answer.trim();
  }
  async function ask(label: string, fallback?: string) {
    write(
      fallback === undefined
        ? label
        : label + " [" + (fallback || t.optional) + "]",
    );
    const value = await read();
    if (!value && fallback === undefined) throw back;
    return value || fallback || "";
  }
  async function yes(label: string) {
    write(label + " [y/N]");
    const answer = await io.ask();
    if (answer === null) throw exit;
    if (answer === undefined) throw back;
    return answer === "y";
  }
  async function confirm(label: string, ...targets: string[]) {
    const [target, ...rest] = targets;
    if (target && label === t.remove) {
      rest.forEach(write);
      label = formatTerminal(words.deleteTarget, { target });
    } else {
      const irreversible = [
        t.cancel,
        humanText("confirmRemoval"),
        humanText("confirmReplace"),
        t.replaceOutput,
        humanText("removePlannedRevisions"),
      ].includes(label);
      const labels =
        label === t.rename
          ? [t.project, t.name]
          : [t.mark, t.unmark, t.unprotect].includes(label)
            ? [t.project, t.revision, t.job]
            : label === t.cancel
              ? [t.job]
              : label === humanText("removePlannedRevisions")
                ? [t.project, ...rest.map(() => t.revision)]
                : [];
      writeReviewFields(
        io,
        targets.map((value, i) => (labels[i] ? [labels[i], value] : [value])),
      );
      label =
        actionQuestion(label, locale) +
        (irreversible ? " " + words.cannotUndo : "");
    }
    if (!(await yes(label))) throw back;
  }
  async function choose(title: string, items: readonly string[], root = false) {
    const index = await chooseTerminal(
      io,
      title,
      items,
      root ? t.exit : t.back,
      locale,
    );
    if (index === null) throw exit;
    if (index === undefined) throw back;
    return index;
  }
  type Kind = "Project" | "revision" | "Job" | "Source";
  type Choice = Entry & { projectId?: string; revisionId?: string };
  const last: Partial<Record<Kind, Choice>> = {};

  const lines = (values: string[]) => values.forEach(write);
  const titles = {
    Project: t.project,
    revision: t.revision,
    Job: t.job,
    Source: t.source,
  };
  const commands = {
    Project: "projects list",
    revision: "projects get",
    Job: "projects jobs",
    Source: "source list",
  };
  function remember(kind: Kind, entry: Entry, parents: string[] = []) {
    last[kind] = {
      ...entry,
      ...(parents[0] ? { projectId: parents[0] } : {}),
      ...(parents[1] ? { revisionId: parents[1] } : {}),
    };
    return entry.id;
  }
  function choiceLabel({ label }: Entry, recent: boolean) {
    return recent ? resultLine(t.recent, label) : label;
  }
  const actions: Record<string, string> = {
    get: t.details,
    show: t.details,
    download: t.download,
    delete: t.remove,
    cancel: t.cancel,
    retry: t.retry,
    "retry-svg": words.retrySvg,
    manifest: t.manifest,
    compare: t.compare,
    render: t.render,
    rename: t.rename,
    save: t.save,
    protect: t.protect,
    unprotect: t.unprotect,
    cleanup: t.cleanup,
    "plan-cleanup": t.cleanup,
    "cleanup-status": t.result,
    "mark-final": t.mark,
    "unmark-final": t.unmark,
    final: t.final,
    storage: t.storage,
    jobs: t.jobs,
    source: t.source,
    open: t.open,
    revision: t.revision,
    "set-retention": words.showOutputRetention,
    retention: words.showOutputRetention,
  };
  function titleFor(kind: Kind, operation: string) {
    if (
      kind === "Job" &&
      (operation === "download" || operation === "download-pdf")
    )
      return words.pickDownload;
    const key = operation.replace(/^source /, "");
    return [actions[key] ?? key, titles[kind], words.pickTarget]
      .filter(Boolean)
      .join("  ");
  }
  async function page(
    command: string,
    args: string[],
    cursor?: string,
    options: string[] = [],
  ) {
    return pageOf(
      command,
      await run(
        command,
        args,
        cursor ? [...options, "--cursor=" + cursor] : options,
      ),
    );
  }
  async function list(command: string, args: string[] = []) {
    let cursor: string | undefined;
    const seen = new Set<string>();
    for (;;) {
      const { heading, rows, next } = await page(command, args, cursor);
      if (heading) lines(heading);
      if (!rows.length) write(t.empty);
      for (const { label, id } of rows) {
        write(label);
        if (id) write(id);
      }
      if (!next) return;
      if (seen.has(next)) throw back;
      seen.add(next);
      await choose(t.list, [t.next]);
      cursor = next;
    }
  }
  async function pick(
    kind: Kind,
    parents: string[] = [],
    excluded: string[] = [],
    historyOptions?: string[],
    operation = "",
    needsRevision = operation === "revision",
  ) {
    const title = titleFor(kind, operation);
    const recent = last[kind];
    let cursor: string | undefined;
    const seen = new Set<string>();
    for (;;) {
      let rows: Entry[] = [];
      let next: string | null = null;
      let denied = false;
      try {
        ({ rows, next } = await page(
          historyOptions ? "jobs list" : commands[kind],
          parents,
          cursor,
          historyOptions,
        ));
      } catch (error) {
        // Some keys can act on a known ID without permission to list.
        if (error instanceof AppError && error.status === 403) {
          denied = true;
          write(documentHelp.deniedList);
        } else throw error;
      }
      if (next && seen.has(next)) throw back;
      const containsRecent = rows.some((row) => row.id === recent?.id);
      rows = rows.filter(
        (row) =>
          !excluded.includes(row.id) &&
          (!operation ||
            (kind === "Project" && !needsRevision) ||
            selectable(row, needsRevision ? "revision" : operation)),
      );
      if (!denied && !rows.length && !next) write(t.empty);
      const current = rows.find((row) => row.id === recent?.id);
      if (
        (current ||
          (!containsRecent &&
            (!operation ||
              kind === "revision" ||
              (kind === "Project" &&
                (!needsRevision || recent?.hasRevisions === undefined)) ||
              (kind === "Source" && recent?.ready === undefined)))) &&
        !historyOptions &&
        !cursor &&
        recent &&
        recent.projectId === parents[0] &&
        recent.revisionId === parents[1] &&
        !excluded.includes(recent.id)
      ) {
        const entry = current ?? recent;
        rows = [entry, ...rows.filter((row) => row.id !== recent.id)];
      }
      const { labels, targets } = targetRows(
        rows.map((row) => ({
          id: row.id,
          name: row.name ?? row.label,
          date: row.when ?? "",
          annotation: row.annotation ?? "",
          details: row.details ?? [],
        })),
        locale,
      );
      const index = await choose(title, [
        ...labels.map((label, i) =>
          recent && rows[i]?.id === recent.id && !historyOptions && !cursor
            ? recent.name === undefined
              ? resultLine(t.recent, label)
              : label + "  (" + t.recent + ")"
            : label,
        ),
        ...(next ? [t.next] : []),
        t.manual,
      ]);
      const row = rows[index];
      if (row)
        return remember(
          kind,
          { ...row, label: targets[index] ?? row.label },
          parents,
        );
      if (next && index === rows.length) {
        seen.add(next);
        cursor = next;
        continue;
      }
      const id = await ask(titles[kind] + " ID");
      if (!excluded.includes(id))
        return remember(kind, { id, label: id }, parents);
    }
  }
  async function currentSelection(projectId: string) {
    const current = (await run("projects final", [projectId])) as {
      projectId: string;
      selectionRevision: string | null;
    };
    if (
      current.projectId !== projectId ||
      (current.selectionRevision !== null && !current.selectionRevision)
    )
      throw Error(humanText("invalidAuthoringInput"));
    lines(finalLines(current));
    return current.selectionRevision;
  }
  async function pdfHash(id: string) {
    const manifest = (await run("jobs manifest", [id])) as {
      jobId: string;
      pdfSha256: string | null;
    };
    if (manifest.jobId !== id) throw Error(humanText("invalidAuthoringInput"));
    return manifest.pdfSha256;
  }
  async function reviewCleanup(
    projectId: string,
    projectLabel: string,
    selected: Entry[],
  ) {
    const ids = selected.map((row) => row.id);
    if (!ids.length || new Set(ids).size !== ids.length) throw back;
    const plan = (await run("projects plan-cleanup", [
      projectId,
      ...ids,
    ])) as Plan;
    if (
      plan.projectId !== projectId ||
      !/^[a-f0-9]{64}$/.test(plan.planHash) ||
      plan.entries.length !== ids.length ||
      new Set(plan.entries.map((entry) => entry.revisionId)).size !==
        ids.length ||
      plan.entries.some((entry) => !ids.includes(entry.revisionId))
    )
      throw Error(humanText("invalidAuthoringInput"));
    const summary = planLines(plan, selected);
    lines(summary.lines);
    if (summary.blocked) throw back;
    await confirm(
      humanText("removePlannedRevisions"),
      projectLabel,
      ...selected.map((row) => row.label),
    );
    return plan.planHash;
  }
  async function pickRevisions(id: string) {
    const selected: Entry[] = [];
    do {
      const revisionId = await pick(
        "revision",
        [id],
        selected.map((item) => item.id),
        undefined,
        "cleanup",
      );
      selected.push(last.revision ?? { id: revisionId, label: revisionId });
    } while (selected.length < 50 && (await yes(t.another)));
    return selected;
  }
  return {
    write,
    ask,
    yes,
    confirm,
    choose,
    last,
    lines,
    remember,
    choiceLabel,
    titleFor,
    list,
    pick,
    pickRevisions,
    reviewCleanup,
    currentSelection,
    pdfHash,
  };
}
