import {
  projectRetentionSchema,
  projectRetentionUpdateSchema,
} from "@latex-renderer/api-client";
import { confirmTerminal } from "../../../packages/server-setup-core/src/terminal-picker.mjs";
import { textView } from "../../../packages/server-setup-core/src/text-view.mjs";
import type { Command } from "commander";
import { humanText } from "./messages.js";
import { menuText as t } from "./menu-messages.js";
import { documentHelp } from "./terminal.js";
import { writeMenuLine, type MenuTerminal } from "./menu-terminal.js";
import { back, navigation, type Run } from "./picker.js";

type Resolve = (io: MenuTerminal, run: Run, warning: string) => Promise<void>;

// Keep Commander’s required arguments and options for unattended callers.
// Resolve missing operands after option parsing but before the existing action.
export function configureTargetSelection(
  program: Command,
  interactive: boolean,
  session: (resolve: Resolve) => Promise<void>,
) {
  for (const group of program.commands) {
    const family = group.name();
    if (
      !["jobs", "source", "projects", "draft", "requirements"].includes(family)
    )
      continue;
    for (const leaf of group.commands) {
      const args = leaf.registeredArguments;
      if (
        !["id", "project-id", "job-id", "before-job-id"].includes(
          args[0]?.name() ?? "",
        ) ||
        args[1]?.name() === "version"
      )
        continue;
      const help =
        leaf.name() === "cleanup-status"
          ? t.statusHelp
          : ["cleanup", "set-retention"].includes(leaf.name())
            ? documentHelp.pick +
              "\n" +
              documentHelp.planHelp +
              "\n" +
              t.boundPlan
            : documentHelp.pick;
      leaf.addHelpText("after", "\n" + help);
      if (!interactive) continue;
      for (const arg of args) arg.argOptional();
      const yes = leaf.options.find(
        (option) => option.long === "--yes" && option.mandatory,
      );
      yes?.makeOptionMandatory(false);
      if (leaf.name() === "cleanup")
        leaf.options
          .find((option) => option.long === "--plan-hash")
          ?.makeOptionMandatory(false);
      leaf.hook("preAction", async () => {
        const name = leaf.name();
        // These commands have only string operands, except the cleanup
        // revision array, which Commander collects in slot 1.
        const values = leaf.processedArgs as (string | undefined)[];
        const specified = leaf.args.length;
        const cleanup = name === "cleanup" || name === "plan-cleanup";
        const retention = name === "set-retention";
        const revisionOnly =
          (cleanup || args[1]?.name() === "revision-id") &&
          /^revision_[a-f0-9]{32}$/.test(values[0] ?? "");
        const shift =
          specified === 1 &&
          (["rename", "save"].includes(name) ||
            (name === "cleanup-status" &&
              /^[a-f0-9]{64}$/.test(values[0] ?? "")) ||
            name === "unmark-final") &&
          !String(values[0]).startsWith("project_");
        if (
          shift ||
          revisionOnly ||
          (retention &&
            specified > 0 &&
            /^(timed|final|latest|all|individual|pin|release|release-all|hours|inherit|cleanup)$/.test(
              values[0] ?? "",
            ))
        ) {
          if (!cleanup && specified >= args.length)
            leaf.error(humanText("invalidAuthoringInput"));
          values.splice(0, values.length, undefined, ...values.slice(0, -1));
        }
        const required =
          name === "retention"
            ? 1
            : retention
              ? ["pin", "release"].includes(values[1] ?? "") ||
                values[2] !== undefined
                ? 4
                : 2
              : args.length;
        const opts = leaf.opts<{
          planHash?: string;
          expectedSelectionRevision?: string;
          cursor?: string;
        }>();
        const complete =
          !shift && specified >= required && values[0] !== undefined;
        const review = name === "cleanup" && opts.planHash === undefined;
        // Never reuse a reviewed value while changing its target.
        if (
          !complete &&
          (opts.planHash !== undefined ||
            opts.expectedSelectionRevision !== undefined ||
            (retention && opts.cursor !== undefined))
        )
          leaf.error(
            opts.planHash !== undefined
              ? t.boundPlan
              : humanText("invalidAuthoringInput"),
            { code: "commander.missingArgument" },
          );
        if (name === "cleanup-status" && !complete && !shift)
          leaf.error(t.statusHelp, { code: "commander.missingArgument" });
        if (complete && !review) {
          if (yes && !leaf.opts<{ yes?: boolean }>().yes)
            leaf.error(
              "error: required option '" + yes.flags + "' not specified",
              { code: "commander.missingMandatoryOptionValue" },
            );
          return;
        }
        if ((name === "unmark-final" && shift) || (retention && !values[1]))
          leaf.error(humanText("invalidAuthoringInput"));
        await session(async (io, run, warning) => {
          const {
            pick,
            confirm,
            ask,
            pickRevisions,
            reviewCleanup,
            currentSelection,
            pdfHash,
            write,
            last,
          } = navigation(io, run);
          const targets: string[] = [];
          function add(label: string | undefined, id: string) {
            targets.push(label || id);
          }
          if (family === "jobs") {
            if (name === "compare") {
              const hashes =
                specified === 2 && !String(values[0]).startsWith("job_")
                  ? values.slice(0, 2)
                  : [];
              if (hashes.length) values.fill(undefined);
              for (const i of [0, 2]) {
                write("PDF " + String(i / 2 + 1));
                const jobId = (values[i] ??= await pick(
                  "Job",
                  [],
                  [],
                  [],
                  "compare",
                ));
                if (values[i + 1] === undefined) {
                  const hash = await pdfHash(jobId);
                  if (!hash || (hashes.length && hash !== hashes[i / 2]))
                    leaf.error(humanText("invalidAuthoringInput"));
                  values[i + 1] = hash;
                }
              }
              return;
            }
            const { pdfOnly, previewPage } = leaf.opts<{
              pdfOnly?: boolean;
              previewPage?: string[];
            }>();
            values[0] = await pick(
              "Job",
              [],
              [],
              [],
              name === "download" && (pdfOnly || previewPage)
                ? "download-pdf"
                : name,
            );
            add(last.Job?.label, values[0]);
            if (name === "delete" || name === "cancel")
              await confirm(
                name === "delete" ? t.remove : t.cancel,
                ...targets,
              );
            return;
          }
          if (family === "source") {
            values[0] = await pick(
              "Source",
              [],
              [],
              undefined,
              "source " + name,
            );
            return;
          }

          const needsRevision =
            cleanup ||
            args[1]?.name() === "revision-id" ||
            (retention && required === 4);
          const id = (values[0] ??= await pick(
            "Project",
            [],
            [],
            undefined,
            name,
            needsRevision,
          ));
          add(last.Project?.label, id);
          if (cleanup) {
            const supplied = leaf.args.slice(revisionOnly ? 0 : 1);
            const revisions = supplied.length
              ? supplied.map((id) => ({ id, label: id }))
              : await pickRevisions(id);
            leaf.processedArgs[1] = revisions.map((row) => row.id);
            if (review) {
              const hash = await reviewCleanup(
                id,
                last.Project?.label ?? id,
                revisions,
              );
              leaf.setOptionValue("planHash", hash);
              leaf.setOptionValue("yes", true);
            }
          } else if (name === "rename" || name === "save") {
            values[1] ??= await ask(name === "rename" ? t.name : t.path);
            targets.push(values[1]);
          } else if (name === "cleanup-status") {
            // A receipt can only be read using its original hash.
            return;
          } else if (name === "unmark-final") {
            if (values[1] === undefined) {
              const token = await currentSelection(id);
              if (!token) leaf.error(t.empty);
              values[1] = token;
            }
            targets.push(values[1], t.expiry);
          } else {
            const index = retention ? 2 : 1;
            if (required > index) {
              const revision = (values[index] ??= await pick(
                "revision",
                [id],
                [],
                undefined,
                name,
              ));
              add(last.revision?.label, revision);
              if (required > index + 1) {
                const jobId = (values[index + 1] ??= await pick(
                  "Job",
                  [id, revision],
                  [],
                  undefined,
                  retention ? values[1] : name,
                ));
                add(last.Job?.label, jobId);
              }
            }
          }
          if (name === "delete") await confirm(t.remove, ...targets, warning);
          if (name === "unprotect") await confirm(t.unprotect, ...targets);
          if (name === "rename") await confirm(t.rename, ...targets);
          if (
            name === "mark-final" &&
            leaf.opts<{ expectedSelectionRevision?: string }>()
              .expectedSelectionRevision === undefined
          ) {
            const token = await currentSelection(id);
            if (token) {
              leaf.setOptionValue("expectedSelectionRevision", token);
              targets.push(t.expiry);
            }
          }
          if (name === "unmark-final" || name === "mark-final")
            await confirm(
              name === "unmark-final" ? t.unmark : t.mark,
              ...targets,
            );
        });
      });
    }
  }
}

// Preview and apply use the same connection, target, policy and page.
export async function reviewRetention(
  io: MenuTerminal,
  projectId: string,
  options: Record<string, unknown>,
  send: (input: Record<string, unknown>) => Promise<unknown>,
) {
  const input = projectRetentionUpdateSchema.parse(options);
  if (input.planHash !== undefined) throw back;
  const preview = projectRetentionSchema.parse(
    await send({ projectId, ...input }),
  );
  const plan = preview.plan;
  const duration = input.change === "hours" || input.change === "inherit";
  const reviewed = duration ? plan?.job : plan?.target;
  if (
    preview.projectId !== projectId ||
    !plan ||
    !/^[a-f0-9]{64}$/.test(plan.planHash) ||
    plan.change !== input.change ||
    plan.immediate !== (input.immediate ?? false) ||
    reviewed?.jobId !== input.target?.jobId ||
    reviewed?.revisionId !== input.target?.revisionId ||
    (duration ? plan.target !== null : plan.job !== undefined) ||
    (input.change === "hours" && plan.proposedHours !== input.hours) ||
    (input.change === "release-all" && !plan.releaseAll) ||
    (input.change === "cleanup" &&
      (!plan.cleanup ||
        plan.cleanup.applied ||
        plan.cleanup.planHash !== plan.planHash))
  )
    throw Error(humanText("invalidAuthoringInput"));
  const view: Record<string, unknown> = { projectId, ...plan };
  delete view.planHash;
  if (plan.cleanup) {
    const cleanup: Record<string, unknown> = { ...plan.cleanup };
    delete cleanup.planHash;
    view.cleanup = cleanup;
  }
  for (const line of textView(view).trimEnd().split("\n"))
    writeMenuLine(io, line);
  writeMenuLine(io, t.expiry);
  if (!(await confirmTerminal(io, documentHelp.retentionQuestion))) throw back;
  return send({ projectId, ...input, planHash: plan.planHash });
}
