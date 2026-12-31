import type { Command } from "commander";
import { humanText } from "./messages.js";
import { menuText as t } from "./menu-messages.js";
import { documentHelp } from "./terminal.js";
import type { MenuTerminal } from "./menu-terminal.js";
import { finalLines } from "./menu-results.js";
import { navigation, type Run } from "./picker.js";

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
      leaf.addHelpText("after", "\n" + documentHelp.pick);
      if (!interactive) continue;
      for (const arg of args) arg.argOptional();
      const yes = leaf.options.find(
        (option) => option.long === "--yes" && option.mandatory,
      );
      yes?.makeOptionMandatory(false);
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
          ["rename", "save", "cleanup-status", "unmark-final"].includes(name) &&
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
        if (!shift && specified >= required && values[0] !== undefined) {
          if (yes && !leaf.opts<{ yes?: boolean }>().yes)
            leaf.error(
              "error: required option '" + yes.flags + "' not specified",
              { code: "commander.missingMandatoryOptionValue" },
            );
          return;
        }
        if (retention && !values[1])
          leaf.error(humanText("invalidAuthoringInput"));
        await session(async (io, run, warning) => {
          const { pick, confirm, ask, pickRevisions, write, last } = navigation(
            io,
            run,
          );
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
                  const hash =
                    hashes[i / 2] ??
                    (
                      (await run("jobs manifest", [jobId])) as {
                        pdfSha256: string | null;
                      }
                    ).pdfSha256;
                  if (!hash) leaf.error(humanText("invalidAuthoringInput"));
                  values[i + 1] = hash;
                }
              }
              return;
            }
            values[0] = await pick("Job", [], [], [], name);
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
            const revisions = revisionOnly
              ? leaf.args.map((id) => ({ id, label: id }))
              : await pickRevisions(id);
            for (const row of revisions) add(row.label, row.id);
            leaf.processedArgs[1] = revisions.map((row) => row.id);
          } else if (name === "rename" || name === "save") {
            values[1] ??= await ask(name === "rename" ? t.name : t.path);
            targets.push(values[1]);
          } else if (name === "cleanup-status") {
            values[1] ??= await ask("--plan-hash");
          } else if (name === "unmark-final") {
            if (values[1] === undefined) {
              const current = (await run("projects final", [id])) as {
                selectionRevision: string | null;
              };
              finalLines(current).forEach(write);
              if (!current.selectionRevision) leaf.error(t.empty);
              values[1] = current.selectionRevision;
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
          if (name === "cleanup")
            await confirm(humanText("removePlannedRevisions"), ...targets);
          if (name === "unprotect") await confirm(t.unprotect, ...targets);
          if (name === "rename") await confirm(t.rename, ...targets);
          if (
            name === "mark-final" &&
            leaf.opts<{ expectedSelectionRevision?: string }>()
              .expectedSelectionRevision === undefined
          ) {
            const current = (await run("projects final", [id])) as {
              selectionRevision: string | null;
            };
            finalLines(current).forEach(write);
            if (current.selectionRevision) {
              leaf.setOptionValue(
                "expectedSelectionRevision",
                current.selectionRevision,
              );
              targets.push(t.expiry);
            }
          }
          if (name === "unmark-final" || name === "mark-final")
            await confirm(
              name === "unmark-final" ? t.unmark : t.mark,
              ...targets,
            );
          if (retention && values[1])
            await confirm(t.expiry, ...targets, values[1]);
        });
      });
    }
  }
}
