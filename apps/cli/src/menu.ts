import { canSelectJobResult } from "@latex-renderer/shared";
import type { RenderFontReceipt } from "@latex-renderer/api-client";
import { operationMessages } from "@latex-renderer/shared/ai-messages";
import { terminalDisplayLocale } from "@latex-renderer/shared/locale";
import { readdir } from "node:fs/promises";
import { basename, extname } from "node:path";
import {
  selectedTargets,
  type SetupStatus,
  type SystemClientPackage,
} from "@latex-renderer/setup-core";
import {
  type PackageCheck,
  renderEngineSchema,
  jobStatuses,
  renderFailureRecovery,
} from "@latex-renderer/client-core";
import { humanDiagnostic, humanJobStatus, humanText } from "./messages.js";
import { menuText as t } from "./menu-messages.js";
import type { MenuTerminal } from "./menu-terminal.js";
import { targetRows } from "../../../packages/server-setup-core/src/terminal-picker.mjs";
import { navigation, back, exit, type Run } from "./picker.js";
import {
  resultLine,
  selectable,
  sourceLines,
  jobLines,
  jobLabel,
  manifestLines,
  pinnedFontLines,
  receiptLines,
  comparisonLines,
  finalLines,
  versionLine,
  draftLines,
  conditionLines,
  storageLines,
  cleanupLines,
  type Job,
  type DraftResult,
  type Conditions,
  type Cleanup,
} from "./menu-results.js";

type Action = readonly [string, () => Promise<unknown>];
export async function clientMenu(
  io: MenuTerminal,
  run: Run,
  initialProfile: string | undefined,
  selectProfile: (profile: string | undefined) => void,
  explain: (error: unknown) => string[] = (error) => [
    error instanceof Error
      ? humanDiagnostic(error.message)
      : humanText("jobFailed"),
  ],
  manager?: SystemClientPackage["manager"],
) {
  let profile = initialProfile;
  const submitted: { projectId: string; hash: string; label: string }[] = [];
  const {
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
  } = navigation(io, run);
  function report(error: unknown) {
    for (const line of explain(error)) write(line);
  }
  let actionTitle = "";
  async function group(
    title: string,
    actions: readonly Action[],
    root = false,
  ): Promise<void> {
    for (;;) {
      let index;
      try {
        index = await choose(
          root && profile ? title + " (--profile " + profile + ")" : title,
          actions.map(([label]) => label),
          root,
        );
      } catch (error) {
        if (error === back || (root && error === exit)) return;
        throw error;
      }
      try {
        actionTitle = actions[index]?.[0] ?? title;
        await actions[index]?.[1]();
      } catch (error) {
        if (error === exit) {
          if (root) return;
          throw error;
        }
        if (error !== back) report(error);
      }
    }
  }
  const project = () => pick("Project", [], [], undefined, actionTitle);
  const revision = (id: string) =>
    pick("revision", [id], [], undefined, actionTitle);
  async function saved() {
    const id = await pick("Project", [], [], undefined, actionTitle, true);
    return [id, await revision(id)];
  }
  async function history(operation = "") {
    const index = await choose(t.history, [
      t.all,
      ...jobStatuses.map(humanJobStatus),
    ]);
    const status = jobStatuses[index - 1];
    return pick("Job", [], [], status ? ["--status=" + status] : [], operation);
  }
  async function job(operation = "get") {
    const recent =
      last.Job && selectable(last.Job, operation) ? last.Job : undefined;
    const index = await choose(titleFor("Job", operation), [
      ...(recent ? [choiceLabel(recent, true)] : []),
      t.project + " → " + t.revision,
      t.manual,
      t.history,
    ]);
    if (recent && index === 0) return recent.id;
    if (index === (recent ? 1 : 0))
      return pick("Job", await saved(), [], undefined, operation);
    if (index === (recent ? 3 : 2)) return history(operation);
    const id = await ask(t.job + " ID");
    return remember("Job", { id, label: id });
  }
  async function source(details = false) {
    const id = await pick(
      "Source",
      [],
      [],
      undefined,
      details ? "get" : "source download",
    );
    try {
      lines(sourceLines(await run("source get", [id])));
    } catch (error) {
      // Reuse and reading the archive can have different permissions.
      if (details) throw error;
      report(error);
    }
    return id;
  }
  async function requirements(id: string) {
    const { conditions, adoptedRevisionId } = (await run("requirements show", [
      id,
    ])) as {
      conditions: Conditions | null;
      adoptedRevisionId: string | null;
    };
    lines(conditionLines(conditions));
    if (adoptedRevisionId) lines([t.adopted, adoptedRevisionId]);
    return conditions === null ? 0 : conditions.version;
  }
  async function exact() {
    const id = await project();
    const result = (await run("draft show", [id])) as DraftResult;
    if (!result.draft) {
      lines(draftLines(result));
      throw back;
    }
    write(versionLine(result.draft.version));
    return [id, String(result.draft.version)];
  }
  const path = () => ask(humanText("projectDirectoryOrZip"));
  const svg = async () => ((await yes("PDF + SVG?")) ? ["--svg"] : []);
  const entrypoint = async () =>
    "--entrypoint=" + (await ask(humanText("texEntrypoint"), "main.tex"));
  async function output(replace = false) {
    const dir = await ask(humanText("outputDirectory"), ".render");
    if (replace) await confirm(t.replaceOutput, dir);
    return "--output=" + dir;
  }
  async function compile() {
    const files = (await readdir(".", { withFileTypes: true }))
      .filter((file) => file.isFile() && /\.tex$/i.test(file.name))
      .map((file) => file.name);
    const selected = files.length
      ? await choose(t.document, [t.path, ...files])
      : 0;
    const file = files[selected - 1] ?? (await ask(t.path + " (.tex)"));
    const engines = renderEngineSchema.options;
    const engine =
      engines[(await choose(t.engine, [t.auto, ...engines])) - 1] ?? "compile";
    const pdf = await ask(
      humanText("writeThePdfToThisPath"),
      basename(file, extname(file)) + ".pdf",
    );
    await confirm(t.replaceOutput, file, pdf);
    return rendered(await run(engine, [file], ["--output=" + pdf]));
  }
  async function render(reuse: boolean) {
    const input = await (reuse ? source() : path());
    const options = [await entrypoint(), ...(await svg()), await output(true)];
    return rendered(
      await (reuse
        ? run("render", [], [...options, "--source=" + input])
        : run("render", [input], options)),
    );
  }
  async function changeFinal(clear: boolean) {
    const id = await project();
    const selectionRevision = await currentSelection(id);
    if (clear && selectionRevision === null) return;
    const target: string[] = [];
    if (!clear) {
      const rev = await revision(id);
      target.push(
        rev,
        await pick("Job", [id, rev], [], undefined, "mark-final"),
      );
    }
    if (selectionRevision) write(t.expiry);
    await confirm(
      clear ? t.unmark : t.mark,
      last.Project?.label ?? id,
      ...(clear
        ? []
        : [
            last.revision?.label ?? target[0] ?? "",
            last.Job?.label ?? target[1] ?? "",
          ]),
    );
    if (clear && selectionRevision)
      return lines(
        finalLines(await run("projects unmark-final", [id, selectionRevision])),
      );
    return lines(
      finalLines(
        await run(
          "projects mark-final",
          [id, ...target],
          selectionRevision
            ? ["--expected-selection-revision=" + selectionRevision]
            : [],
        ),
      ),
    );
  }
  async function download(id: string) {
    const selected = last.Job?.id === id ? last.Job.job : undefined;
    const formats =
      selected && !canSelectJobResult(selected, true)
        ? [t.all]
        : [t.all, "PDF", t.preview];
    const kind = await choose(t.download, formats);
    const options = kind === 1 ? ["--pdf-only"] : [];
    if (kind === 2) {
      const pages = await ask(t.pages + " (1 2 3)");
      if (!/^\d+(\s+\d+)*$/.test(pages))
        throw Error(humanText("invalidAuthoringInput"));
      options.push("--preview-page", ...pages.split(/\s+/));
    }
    if (await yes(humanText("includeJobSource")))
      options.push("--include-source");
    options.push(await output(true));
    const { job } = (await run("jobs download", [id], options)) as { job: Job };
    lines(jobLines(job));
  }
  type RenderResult = {
    jobId?: string;
    fontReceipt?: RenderFontReceipt;
    job?: Job;
    source?: { sourceId: string };
    diagnostics?: {
      errors: { file: string; line: number | null; message: string }[];
    };
  };
  function recentJob(job: Job) {
    return (
      targetRows(
        [
          {
            id: job.id,
            name: job.entrypoint ?? "",
            date: job.createdAt,
            details: [humanJobStatus(job.status)],
          },
        ],
        terminalDisplayLocale(process.env),
      ).labels[0] ?? job.id
    );
  }
  async function jobDetails(id: string) {
    const { job } = (await run("jobs get", [id])) as { job: Job };
    if (last.Job?.id === id) {
      if (!last.Job.job) last.Job.label = recentJob(job);
      last.Job.job = { ...last.Job.job, ...job };
    }
    return job;
  }
  async function rendered(
    value: unknown,
    parents: string[] = [],
    rerender = false,
  ) {
    const { jobId, job, source, diagnostics, fontReceipt } =
      value as RenderResult;
    const id = job?.id ?? jobId;
    if (!id) return;
    remember(
      "Job",
      job
        ? {
            id,
            label: recentJob(job),
            job: {
              ...job,
              revisionId: parents[1],
            },
          }
        : { id, label: id },
      parents,
    );
    const sourceId = source?.sourceId ?? job?.sourceId;
    if (sourceId) remember("Source", { id: sourceId, label: sourceId });
    // Keep an accepted Job reachable even if its status cannot be read.
    write(id);
    if (rerender) lines(receiptLines(fontReceipt));
    let current = job ?? (await jobDetails(id));
    for (;;) {
      write(jobLabel(current));
      const failed = ["failed", "rejected", "timeout", "canceled"].includes(
        current.status,
      );
      if (["expired", "deleted", "deleting"].includes(current.status)) return;
      const pending = !failed && current.status !== "succeeded";
      const options: ("refresh" | "error" | "download" | "pinnedFonts")[] = [];
      if (pending) options.push("refresh");
      if (failed) options.push("error");
      if (canSelectJobResult(current)) options.push("download");
      if (rerender) options.push("pinnedFonts");
      if (!options.length) return;
      const choice =
        options[
          await choose(
            t.job,
            options.map((key) =>
              key === "pinnedFonts" ? t[key] + " (render:read:own)" : t[key],
            ),
          )
        ];
      if (choice === "pinnedFonts") {
        try {
          lines(pinnedFontLines(await run("jobs manifest", [id]), id));
          write(t.pinNotice);
        } catch (error) {
          report(error);
          write(resultLine(t.pinnedFonts, t.pinsUnknown));
        }
        continue;
      }
      if (choice === "refresh") {
        current = await jobDetails(id);
        continue;
      }
      if (choice === "error") {
        if (current.errorCode) write(current.errorCode);
        write(
          current.errorMessage
            ? humanDiagnostic(current.errorMessage)
            : humanJobStatus(current.status),
        );
        for (const item of diagnostics?.errors.slice(0, 10) ?? [])
          write(
            item.file +
              (item.line === null ? "" : `:${item.line}`) +
              " " +
              item.message,
          );
        return;
      }
      return download(id);
    }
  }
  async function cleanup() {
    const id = await project();
    const selected = await pickRevisions(id);
    const args = [id, ...selected.map((item) => item.id)];
    const hash = await reviewCleanup(id, last.Project?.label ?? id, selected);
    // Preserve the receipt key even when the apply response is lost.
    submitted.unshift({
      projectId: id,
      hash,
      label: selected.map((row) => row.label + " [" + row.id + "]").join(", "),
    });
    const result = (await run("projects cleanup", args, [
      "--plan-hash=" + hash,
      "--yes",
    ])) as Cleanup;
    lines(cleanupLines(result));
    delete last.revision;
  }
  function savedRevision(value: unknown, name: string) {
    const { revision, source } = value as {
      revision: {
        id: string;
        projectId: string;
        revisionNumber: number;
        sourceId: string;
      };
      source?: { sourceId: string };
    };
    const label = `#${revision.revisionNumber} ${name}`;
    remember("revision", { id: revision.id, label }, [revision.projectId]);
    const id = source?.sourceId ?? revision.sourceId;
    remember("Source", { id, label: id });
    if (!source) lines([label, revision.id]);
  }
  async function connection() {
    const { connections } = (await run("connection list")) as {
      connections: { name: string; origin: string }[];
    };
    const index = await choose(t.connection, [
      t.reset,
      ...connections.map(({ name, origin }) => name + "  " + origin),
    ]);
    const next = connections[index - 1]?.name ?? initialProfile;
    if (next !== profile) {
      for (const key of Object.keys(last)) Reflect.deleteProperty(last, key);
      submitted.length = 0;
    }
    profile = next;
    selectProfile(profile);
  }
  async function integrations() {
    const preview = (await run("setup status")) as SetupStatus;
    if (manager === "apt" || (!manager && !preview.state))
      return write(t.unavailable);
    const clients = selectedTargets("both");
    const targets = ["none", ...clients, "both"];
    const target = async (label: string) =>
      targets[
        await choose(label, [t.empty, ...clients, clients.join(" + ")])
      ] ?? "none";
    const mcp = await target(humanText("mcpTarget"));
    const skill = await target(humanText("skillTarget"));
    if (mcp === "none" && skill === "none") return;
    const command = manager ? "setup integrations" : "setup repair";
    const options = ["--mcp-target=" + mcp, "--skill-target=" + skill];
    await confirm(
      t.integrations,
      preview.paths.installDirectory,
      preview.state?.binDirectory ?? preview.paths.binDirectory,
      [command, ...options].join(" "),
    );
    await run(command, [], options);
  }
  async function removeClient() {
    const { paths, state } = (await run("setup status")) as SetupStatus;
    if (manager || !state) return write(t.unavailable);
    const credentials = await yes(resultLine(t.remove, t.allKeys) + "?");
    const skills = await yes(resultLine(t.remove, "Skill?"));
    const options = [
      ...(credentials ? [] : ["--keep-credential"]),
      ...(skills ? [] : ["--keep-skills"]),
    ];
    await confirm(
      humanText("confirmRemoval"),
      paths.installDirectory,
      state.binDirectory,
      resultLine(
        t.remove + " MCP",
        state.managedMcpClients.join(", ") || t.empty,
      ),
      resultLine(credentials ? t.remove : t.keep, t.allKeys),
      paths.credentialPath,
      resultLine(skills ? t.remove : t.keep, "Skill"),
      ["setup remove", ...options].join(" "),
    );
    const result = (await run("setup remove", [], [...options, "--yes"])) as {
      removed: boolean;
    };
    if (result.removed) {
      write(t.removed);
      throw exit;
    }
  }
  async function compare() {
    write("PDF 1");
    const before = await job("compare");
    write("PDF 2");
    const after = await job("compare");
    const operands: string[] = [];
    for (const id of [before, after]) {
      let hash = await ask(resultLine(id, "PDF SHA-256 (" + t.auto + ")"), "");
      if (!hash) {
        const current = await pdfHash(id);
        if (!current) return write(resultLine("PDF", t.unavailable));
        hash = current;
      }
      operands.push(id, hash);
    }
    lines(comparisonLines(await run("jobs compare", operands)));
  }
  const environment: Action[] = [
    [
      t.capabilities,
      async () => {
        const { capabilities } = (await run("renderer capabilities")) as {
          capabilities: {
            rendererVersion: string;
            texliveVersion: string;
            engines: string[];
          };
        };
        lines([
          t.renderer + " " + capabilities.rendererVersion,
          "TeX Live " + capabilities.texliveVersion,
          ...capabilities.engines,
        ]);
      },
    ],
  ];
  for (const [resource, label] of [
    ["packages", t.packages],
    ["fonts", t.fonts],
  ] as const) {
    const prefix = "renderer " + resource;
    environment.push(
      [
        label + " " + t.search,
        async () => list(prefix + " search", [await ask(t.search)]),
      ],
      [
        label + " " + t.check,
        async () => {
          const result = (await run(prefix + " check", [
            await ask(t.name),
          ])) as Record<typeof resource, PackageCheck[]>;
          for (const item of result[resource]) {
            const suggestion =
              item.suggestedName ?? item.suggestedNames?.join(", ");
            const usage =
              (item.available || item.reason === "wrong_kind") && item.kind
                ? [
                    item.kind !== "class" &&
                      !(item.available && item.name.endsWith(".cls")) &&
                      "\\usepackage",
                    item.kind !== "package" &&
                      !(item.available && item.name.endsWith(".sty")) &&
                      "\\documentclass",
                  ]
                    .filter(Boolean)
                    .join(" / ")
                : "";
            write(
              item.name +
                " " +
                (item.state === "not_checked"
                  ? t.unchecked
                  : item.available
                    ? t.available
                    : t.unavailable) +
                (usage
                  ? " " +
                    usage +
                    (item.reason === "wrong_kind"
                      ? "{" + item.name.slice(0, -4) + "}"
                      : "")
                  : item.reason === "distribution_only"
                    ? " TeX Live"
                    : "") +
                (suggestion
                  ? ` → ${suggestion}${item.suggestionsTruncated ? " …" : ""} ${t.available}`
                  : ""),
            );
            if (item.provides?.length)
              write(
                t.distributionNames +
                  " — " +
                  item.provides.join(", ") +
                  (item.providesTruncated ? " …" : ""),
              );
            if (item.externalProcessing?.state === "depends_on_use")
              write(
                humanText(
                  item.externalProcessing.requires === "shell_escape"
                    ? "packageShell"
                    : "packageProgram",
                ),
              );
          }
        },
      ],
    );
  }

  const submenu = (label: string, actions: Action[]): Action => [
    label,
    () => group(label, actions),
  ];
  await group(
    "n624-latex",
    [
      submenu(t.render, [
        [t.document, compile],
        [humanText("projectDirectoryOrZip"), () => render(false)],
        [humanText("reuseAnUploadedSource"), () => render(true)],
      ]),
      submenu(t.source, [
        [
          t.upload,
          async () => {
            const { sourceId, size, files } = (await run("source upload", [
              await path(),
            ])) as { sourceId: string; size: number; files: number };
            remember("Source", {
              id: sourceId,
              label: `${size} B, ${t.files} × ${files}`,
            });
          },
        ],
        [t.list, () => list("source list")],
        [t.details, () => source(true)],
        [
          t.download,
          async () => {
            const id = await source();
            const file = await ask(t.path + " [ZIP]", "");
            return run(
              "source download",
              [id],
              [await output(), ...(file ? ["--file=" + file] : [])],
            );
          },
        ],
      ]),
      submenu(t.projects, [
        [t.list, () => list("projects list")],
        [t.details, async () => list("projects get", [await project()])],
        [
          t.create,
          async () => {
            const name = await ask(t.name);
            let key: string | undefined;
            for (;;) {
              try {
                const { id } = (await (key
                  ? run("projects create", [name], ["--idempotency-key=" + key])
                  : run("projects create", [name]))) as { id: string };
                remember("Project", { id, label: name });
                return;
              } catch (error) {
                const recovery = renderFailureRecovery(error);
                if (!recovery?.projectCreation || !recovery.idempotencyKey)
                  throw error;
                key = recovery.idempotencyKey;
                report(error);
                if (!(await yes(t.retry))) return;
              }
            }
          },
        ],
        [
          t.rename,
          async () => {
            const args = [await project(), await ask(t.name)];
            await confirm(
              t.rename,
              last.Project?.label ?? args[0] ?? "",
              args[1] ?? "",
            );
            const { id, displayName } = (await run(
              "projects rename",
              args,
            )) as { id: string; displayName: string };
            remember("Project", { id, label: displayName });
          },
        ],
        [
          t.remove,
          async () => {
            const id = await project();
            await confirm(
              t.remove,
              last.Project?.label ?? id,
              operationMessages[terminalDisplayLocale(process.env)].revisionZip,
            );
            await run("projects delete", [id], ["--yes"]);
            delete last.Project;
            if (last.revision?.projectId === id) delete last.revision;
            if (last.Job?.projectId === id) delete last.Job;
          },
        ],
        [
          t.final,
          async () =>
            lines(finalLines(await run("projects final", [await project()]))),
        ],
        [t.mark, () => changeFinal(false)],
        [t.unmark, () => changeFinal(true)],
      ]),
      submenu(t.revision, [
        [
          t.save,
          async () => {
            const args = [await project(), await path()];
            const name = await ask(humanText("revisionDisplayName"), "");
            savedRevision(
              await run("projects save", args, [
                await entrypoint(),
                ...(await svg()),
                ...(name ? ["--name=" + name] : []),
              ]),
              name,
            );
          },
        ],
        [
          t.render,
          async () => {
            const args = await saved();
            return rendered(
              await run("projects render", args, await svg()),
              args,
              true,
            );
          },
        ],
        [t.jobs, async () => list("projects jobs", await saved())],
        [
          t.download + " (ZIP)",
          async () => run("projects source", await saved(), [await output()]),
        ],
      ]),
      submenu(humanText("sharedDraft"), [
        [
          t.details,
          async () =>
            lines(
              draftLines(
                (await run("draft show", [await project()])) as DraftResult,
              ),
            ),
        ],
        [
          t.open,
          async () =>
            lines(
              draftLines(
                (await run("draft open", [await project()])) as DraftResult,
              ),
            ),
        ],
        [
          t.download,
          async () => {
            const { output } = (await run(
              "draft get",
              [...(await exact()), await ask(t.path)],
              ["--output=" + (await ask(t.newFile))],
            )) as { output: string };
            write(output);
          },
        ],
        [
          t.upload,
          async () => {
            const args = await exact();
            do {
              args.push(await ask(t.path), await ask(t.localFile));
            } while (await yes(t.more));
            await confirm(
              humanText("confirmReplace"),
              last.Project?.label ?? args[0] ?? "",
              ...args.slice(1),
            );
            const { version } = (await run("draft put", args, ["--yes"])) as {
              version: number;
            };
            write(versionLine(version));
          },
        ],
        [
          t.save,
          async () => {
            const args = await exact();
            const name = await ask(t.name);
            savedRevision(await run("draft save", [...args, name]), name);
          },
        ],
        [
          t.render,
          async () => {
            const args = await exact();
            await confirm(
              t.render,
              last.Project?.label ?? args[0] ?? "",
              ...args.slice(1),
            );
            return rendered(await run("draft render", args));
          },
        ],
      ]),
      submenu(t.jobs, [
        [t.details, async () => lines(jobLines(await jobDetails(await job())))],
        [
          t.cancel,
          async () => {
            const id = await job("cancel");
            await confirm(t.cancel, last.Job?.label ?? id);
            return run("jobs cancel", [id]);
          },
        ],
        [
          t.remove,
          async () => {
            const id = await job("delete");
            await confirm(t.remove, last.Job?.label ?? id);
            await run("jobs delete", [id], ["--yes"]);
            delete last.Job;
          },
        ],
        [
          t.download,
          async () => download(await pick("Job", [], [], [], "download")),
        ],
        [
          t.retry,
          async () =>
            rendered(await run("jobs retry", [await job("retry")]), [], true),
        ],
        [
          t.retry + " (SVG)",
          async () =>
            rendered(
              await run(
                "jobs retry-svg",
                [await job("retry-svg")],
                [await output(true)],
              ),
            ),
        ],
        [t.history, history],
        [
          t.manifest,
          async () => {
            const id = await job("manifest");
            lines(manifestLines(await run("jobs manifest", [id]), id));
          },
        ],
        [t.compare, compare],
      ]),
      submenu(t.storage, [
        [
          t.details,
          async () =>
            lines(
              storageLines(await run("projects storage", [await project()])),
            ),
        ],
        [
          t.protect,
          async () => {
            const args = await saved();
            await run("projects protect", args);
            lines([t.protected, ...args]);
          },
        ],
        [
          t.unprotect,
          async () => {
            const args = await saved();
            await confirm(
              t.unprotect,
              last.Project?.label ?? "",
              last.revision?.label ?? "",
            );
            await run("projects unprotect", args);
            lines([t.unprotect, ...args]);
          },
        ],
        [t.cleanup, cleanup],
        [
          t.result,
          async () => {
            const id = await project();
            const receipts = submitted.filter((plan) => plan.projectId === id);
            if (!receipts.length) return write(t.statusHelp);
            const receipt =
              receipts[
                await choose(
                  t.result,
                  receipts.map(
                    (item) => item.hash.slice(0, 12) + "  " + item.label,
                  ),
                )
              ];
            if (!receipt) throw back;
            const hash = receipt.hash;
            const result = (await run("projects cleanup-status", [
              id,
              hash,
            ])) as { cleanup: Cleanup | null };
            lines(cleanupLines(result.cleanup));
          },
        ],
      ]),
      submenu(humanText("documentRequirements"), [
        [t.details, async () => requirements(await project())],
        [
          t.edit,
          async () => {
            const id = await project();
            const args = [
              id,
              String(await requirements(id)),
              await ask("entries.json"),
            ];
            await confirm(
              humanText("confirmReplace"),
              last.Project?.label ?? args[0] ?? "",
              ...args.slice(1),
            );
            lines(
              conditionLines(
                (await run("requirements edit", args, ["--yes"])) as Conditions,
              ),
            );
          },
        ],
        [
          t.check,
          async () => {
            const { engine, items } = (await run("requirements check", [
              await ask("request.json"),
            ])) as { engine: string; items: { name: string; state: string }[] };
            write(engine);
            for (const item of items) write(resultLine(item.name, item.state));
          },
        ],
      ]),
      submenu(t.renderer, environment),
      submenu(t.installation, [
        [t.details, () => run("setup status")],
        [t.check, () => run("doctor")],
        [
          t.repair,
          async () => {
            await confirm(humanText("repairOnlySettingsOwnedByThis"));
            return run("setup repair");
          },
        ],
        [t.integrations, integrations],
        [humanText("removeTheManagedClientAndOwned"), removeClient],
      ]),
      [t.connection, connection],
    ],
    true,
  );
}
