import { Command } from "commander";
import { expect, it, vi } from "vitest";
import { RendererClient } from "@latex-renderer/api-client";
import { registerJobReads } from "./authoring.js";

it("shows the accepted manifest paging ranges in help", () => {
  const jobs = new Command("jobs");
  registerJobReads(jobs, vi.fn());
  const help = jobs.commands
    .find((command) => command.name() === "manifest")
    ?.helpInformation();
  expect(help).toMatch(/--offset <number>\s+0–1000000/);
  expect(help).toMatch(/--limit <number>\s+1–50/);
});

it("passes a manifest window and both exact PDFs through the existing client", async () => {
  const client = new RendererClient("https://example.test", "test");
  const call = vi.spyOn(client, "runAuthoringOperation").mockResolvedValue({});
  const signal = new AbortController().signal;
  const run = async (...args: string[]) => {
    const jobs = new Command("jobs");
    registerJobReads(jobs, async (_, operation) => {
      await operation(client, signal);
    });
    await jobs.parseAsync(args, { from: "user" });
  };
  await run("manifest", "a", "--offset", "0", "--limit", "2");
  expect(call).toHaveBeenCalledWith(
    "get_render_manifest",
    { jobId: "a", offset: 0, limit: 2 },
    { signal },
  );
  await run("compare", "a", "first", "b", "second");
  expect(call).toHaveBeenCalledWith(
    "compare_render_quality",
    {
      before: { jobId: "a", pdfSha256: "first" },
      after: { jobId: "b", pdfSha256: "second" },
    },
    { signal },
  );
});
