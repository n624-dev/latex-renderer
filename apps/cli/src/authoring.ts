import { InvalidArgumentError, type Command } from "commander";
import type { RendererClient } from "@latex-renderer/api-client";
import {
  downloadDraftFile,
  draftChanges,
  readRequirements,
  submitDraftOperation,
} from "@latex-renderer/client-core";
import { AppError, pageSize } from "@latex-renderer/shared";
import { humanText } from "./messages.js";

function version(value: string) {
  if (!/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new InvalidArgumentError(humanText("invalidAuthoringInput"));
  return Number(value);
}

function draftVersion(value: string) {
  if (value === "0")
    throw new InvalidArgumentError(humanText("invalidAuthoringInput"));
  return version(value);
}

type Run = (
  name: string,
  operation: (client: RendererClient, signal: AbortSignal) => Promise<unknown>,
  manifestJobId?: string,
) => Promise<void>;
type Key = { idempotencyKey?: string };

export function registerJobReads(jobs: Command, run: Run) {
  jobs
    .command("manifest")
    .description(humanText("jobManifest"))
    .argument("<job-id>")
    .option("--offset <number>", "0–1000000", version)
    .option("--limit <number>", "1–50", draftVersion)
    .action((jobId: string, page: { offset?: number; limit?: number }) =>
      run(
        "jobs.manifest",
        (client, signal) =>
          client.runAuthoringOperation(
            "get_render_manifest",
            { jobId, ...page },
            { signal },
          ),
        jobId,
      ),
    );
  jobs
    .command("compare")
    .description(humanText("compareJobs"))
    .argument("<before-job-id>")
    .argument("<before-pdf-sha256>")
    .argument("<after-job-id>")
    .argument("<after-pdf-sha256>")
    .action((left: string, a: string, right: string, b: string) =>
      run("jobs.compare", (client, signal) =>
        client.runAuthoringOperation(
          "compare_render_quality",
          {
            before: { jobId: left, pdfSha256: a },
            after: { jobId: right, pdfSha256: b },
          },
          { signal },
        ),
      ),
    );
}

export function registerAuthoring(program: Command, run: Run) {
  const draft = program.command("draft").description(humanText("sharedDraft"));
  draft
    .command("show")
    .argument("<project-id>")
    .option("--page-size <number>", "1–50", (value: string) =>
      pageSize(value, { maxSize: 50 }),
    )
    .option("--cursor <cursor>")
    .action((projectId: string, page: { pageSize?: number; cursor?: string }) =>
      run("draft.show", (client, signal) =>
        client.runAuthoringOperation(
          "get_project_draft",
          { projectId, ...page },
          { signal },
        ),
      ),
    );
  draft
    .command("open")
    .argument("<project-id>")
    .action((projectId: string) =>
      run("draft.open", (client, signal) =>
        client.runAuthoringOperation(
          "open_project_draft",
          { projectId },
          { signal },
        ),
      ),
    );

  const exact = (name: string) =>
    draft
      .command(name)
      .argument("<project-id>")
      .argument("<version>", "", draftVersion);
  exact("get")
    .argument("<path>")
    .requiredOption("-o, --output <new-file>")
    .action(
      (
        projectId: string,
        version: number,
        path: string,
        options: { output: string },
      ) =>
        run("draft.get", (client, signal) =>
          downloadDraftFile(
            client,
            { projectId, version, path },
            options.output,
            signal,
          ),
        ),
    );

  const write = (name: string) =>
    exact(name).option(
      "--idempotency-key <key>",
      humanText("idempotencyKeyHelp"),
    );
  write("put")
    .argument("<path-file-pairs...>")
    .requiredOption("--yes", humanText("confirmReplace"))
    .action(
      (projectId: string, version: number, pairs: string[], options: Key) =>
        run("draft.put", async (client, signal) =>
          submitDraftOperation(
            client,
            "apply_project_changes",
            {
              projectId,
              version,
              files: await draftChanges(pairs),
              storageDiagnostics: "v2",
            },
            { ...options, signal },
          ),
        ),
    );
  write("save")
    .argument("<name>")
    .action(
      (projectId: string, version: number, displayName: string, options: Key) =>
        run("draft.save", (client, signal) =>
          submitDraftOperation(
            client,
            "save_project_draft",
            {
              projectId,
              version,
              displayName,
            },
            { ...options, signal },
          ),
        ),
    );
  write("render").action((projectId: string, version: number, options: Key) =>
    run("draft.render", (client, signal) =>
      submitDraftOperation(
        client,
        "render_project_draft",
        {
          projectId,
          version,
        },
        { ...options, signal },
      ),
    ),
  );

  const requirements = program
    .command("requirements")
    .description(humanText("documentRequirements"));
  requirements
    .command("show")
    .argument("<project-id>")
    .action((projectId: string) =>
      run("requirements.show", (client, signal) =>
        client.runAuthoringOperation(
          "get_project_document_state",
          { projectId },
          { signal },
        ),
      ),
    );
  requirements
    .command("edit")
    .argument("<project-id>")
    .argument("<version>", "", version)
    .argument("<entries.json>")
    .requiredOption("--yes", humanText("confirmReplace"))
    .action((projectId: string, expectedVersion: number, file: string) =>
      run("requirements.edit", async (client, signal) =>
        client.runAuthoringOperation(
          "update_project_document_conditions",
          {
            projectId,
            expectedVersion,
            ...(await readRequirements(file, "edit")),
          },
          { signal },
        ),
      ),
    );
  requirements
    .command("check")
    .argument("<request.json>")
    .action((file: string) =>
      run("requirements.check", async (client, signal) =>
        client.runAuthoringOperation(
          "check_document_requirements",
          await readRequirements(file, "check"),
          { signal },
        ),
      ),
    );

  const renderer = program
    .command("renderer")
    .description(humanText("rendererEnvironment"));
  renderer
    .command("capabilities")
    .action(() =>
      run("renderer.capabilities", (client, signal) =>
        client.runAuthoringOperation(
          "get_renderer_capabilities",
          {},
          { signal },
        ),
      ),
    );
  for (const resource of ["packages", "fonts"] as const) {
    const group = renderer.command(resource);
    group
      .command("search")
      .argument("<query>")
      .option("--cursor <cursor>")
      .action((query: string, options: { cursor?: string }) =>
        run(`renderer.${resource}.search`, (client, signal) =>
          client.runAuthoringOperation(
            `search_${resource}`,
            { query, cursor: options.cursor },
            { signal },
          ),
        ),
      );
    group
      .command("check")
      .argument("<names...>")
      .action((names: string[]) =>
        run(`renderer.${resource}.check`, (client, signal) =>
          client.runAuthoringOperation(
            `check_${resource}`,
            { names },
            { signal },
          ),
        ),
      );
  }
}

export function authoringError(error: unknown, command?: string): never {
  if (error instanceof AppError) {
    if (command === "draft.show" && error.code === "DRAFT_VERSION_CONFLICT")
      throw new AppError(
        error.code,
        humanText("restartDraftFiles"),
        error.status,
        error.details,
      );
    if (
      error.code === "DRAFT_VERSION_CONFLICT" ||
      error.code === "DOCUMENT_CONDITIONS_CONFLICT"
    )
      throw new AppError(
        error.code,
        humanText("authoringConflict", {
          command:
            error.code === "DRAFT_VERSION_CONFLICT"
              ? "draft show"
              : "requirements show",
        }),
        error.status,
        error.details,
      );
    if (error.code === "OUTPUT_CONFLICT")
      throw new AppError(error.code, humanText("fileExists"), error.status);
    if (
      error.code === "INVALID_AUTHORING_INPUT" ||
      error.code === "INVALID_DRAFT_FILE"
    )
      throw new AppError(
        error.code,
        humanText(
          error.code === "INVALID_DRAFT_FILE"
            ? "invalidDraftFile"
            : "invalidAuthoringInput",
        ),
        error.status,
      );
  }
  throw error;
}
