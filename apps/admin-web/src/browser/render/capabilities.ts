import { formatEngine } from "../format.js";
import type { RenderEngine } from "@latex-renderer/contracts";
import {
  DEFAULT_RESOURCE_LIMITS,
  type ResourceLimits,
} from "@latex-renderer/shared/resource-limits";
import { type RenderFetch, responseJson } from "./responses.js";

export function readSourceLimits(value: unknown): Readonly<ResourceLimits> {
  if (typeof value !== "object" || value === null)
    return DEFAULT_RESOURCE_LIMITS;
  const limits = value as Partial<ResourceLimits>;
  if (
    Object.keys(DEFAULT_RESOURCE_LIMITS).every((key) => {
      const limit = limits[key as keyof ResourceLimits];
      return (
        typeof limit === "number" && Number.isSafeInteger(limit) && limit > 0
      );
    })
  )
    return limits as ResourceLimits;
  return DEFAULT_RESOURCE_LIMITS;
}

export function fetchRenderCapabilities(
  fetcher: RenderFetch = globalThis.fetch,
): Promise<unknown> {
  return fetcher("/app/api/v1/environment", {
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
  }).then(responseJson);
}

export function populateRenderEngines(
  select: HTMLSelectElement,
  capabilities: unknown,
): ReadonlyMap<string, boolean> {
  const { engines, engineOutputs } = capabilities as {
    engines?: RenderEngine[];
    engineOutputs?: Array<{ engine: RenderEngine; svg: boolean }>;
  };
  const listed = new Set(Array.from(select.options, (option) => option.value));
  for (const engine of new Set(engines ?? [])) {
    if (!listed.has(engine))
      select.add(new Option(formatEngine(engine), engine));
  }
  return new Map(engineOutputs?.map(({ engine, svg }) => [engine, svg]));
}
