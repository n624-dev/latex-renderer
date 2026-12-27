import type { Stats } from "node:fs";
export function controlled(file: string): Promise<string>;
export function optional(path: string): Promise<Stats | undefined>;
type Report = Record<string, string | number | boolean>;
export function freshPreflight(report?: Report): Promise<string[]>;
export function inspectFreshHost(options?: {
  optional?(path: string): Promise<unknown>;
  controlled?(path: string): Promise<unknown>;
  report?: Report;
  print?: (line: string) => void;
  read?: (path: string) => Promise<string>;
  space?: (path: string) => Promise<{ bsize: bigint; bavail: bigint }>;
  arch?: string;
}): Promise<string[]>;
