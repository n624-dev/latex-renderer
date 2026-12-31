import { chooseTerminal } from "../../../packages/server-setup-core/src/terminal-picker.mjs";
import { AppError } from "@latex-renderer/shared";
import { menuText as t } from "./menu-messages.js";
import { documentHelp } from "./terminal.js";
import { pageOf, selectable, resultLine, type Entry } from "./menu-results.js";
import { writeMenuLine, type MenuTerminal } from "./menu-terminal.js";
export type Run = (
  command: string,
  operands?: string[],
  options?: string[],
) => Promise<unknown>;
export const back = new Error("back");
export const exit = new Error("exit");

export function navigation(io: MenuTerminal, run: Run) {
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
    return /^y(es)?$/i.test(await read());
  }
  async function confirm(label: string, ...targets: string[]) {
    for (const target of targets) write(target);
    if (!(await yes(label))) throw back;
  }
  async function choose(title: string, items: readonly string[], root = false) {
    const index = await chooseTerminal(
      io,
      title,
      items,
      root ? t.exit : t.back,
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
  function choiceLabel({ id, label }: Entry, recent: boolean) {
    const choice =
      label === id || label.endsWith(id)
        ? label
        : label + " (" + id.slice(-6) + ")";
    return recent ? resultLine(t.recent, choice) : choice;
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
    for (;;) {
      const { heading, rows, next } = await page(command, args, cursor);
      if (heading) lines(heading);
      if (!rows.length) write(t.empty);
      for (const { label, id } of rows) {
        write(label);
        if (id) write(id);
      }
      if (!next) return;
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
  ) {
    const title = titles[kind];
    const recent = last[kind];
    let cursor: string | undefined;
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
      rows = rows.filter(
        (row) =>
          !excluded.includes(row.id) &&
          (!operation || selectable(row, operation)),
      );
      if (!denied && !rows.length && !next) write(t.empty);
      if (
        (!operation ||
          rows.some((row) => row.id === recent?.id) ||
          (kind === "Project" && recent?.hasRevisions === undefined) ||
          (recent &&
            !recent.job &&
            recent.ready === undefined &&
            kind === "Source")) &&
        !historyOptions &&
        !cursor &&
        recent &&
        recent.projectId === parents[0] &&
        recent.revisionId === parents[1] &&
        !excluded.includes(recent.id)
      ) {
        const entry = rows.find((row) => row.id === recent.id) ?? recent;
        rows = [entry, ...rows.filter((row) => row.id !== recent.id)];
      }
      const index = await choose(title, [
        ...rows.map((row) => choiceLabel(row, row.id === recent?.id)),
        ...(next ? [t.next] : []),
        t.manual,
      ]);
      const row = rows[index];
      if (row) return remember(kind, row, parents);
      if (next && index === rows.length) {
        cursor = next;
        continue;
      }
      const id = await ask(title + " ID");
      if (!excluded.includes(id))
        return remember(kind, { id, label: id }, parents);
    }
  }
  async function pickRevisions(id: string) {
    const selected: Entry[] = [];
    do {
      const revisionId = await pick(
        "revision",
        [id],
        selected.map((item) => item.id),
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
    list,
    pick,
    pickRevisions,
  };
}
