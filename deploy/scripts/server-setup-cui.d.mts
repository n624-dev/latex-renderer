import type { ServerSetupSessionHost } from "../../packages/server-setup-core/src/index.mjs";
export function runServerSetupCui(
  host: ServerSetupSessionHost,
  io: {
    interfaces?: unknown;
    askSecret?(prompt: string): Promise<string>;
    readFile?(path: string, maximum: number): Promise<string>;
    ask(this: void, prompt: string): Promise<string>;
    print(this: void, message: string): void;
  },
): Promise<{ applied: boolean }>;
