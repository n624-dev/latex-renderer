export function setupAgent(
  action: "register" | "rotate" | "stop" | "retire" | "status",
  origin?: string,
): Promise<Record<string, string> | undefined>;
export function setupUpdateRecovery(): Promise<{
  pending: boolean;
  bytes: number;
  points: { id: string; createdAt: number; archive: { bytes: number } }[];
}>;
export function setupDashboardAgent(
  action: "status",
): Promise<Record<string, string>>;
export function setupDashboardAgent(
  action: "register" | "rotate" | "stop" | "retire",
  origin: string,
  release: string,
): Promise<void>;
export function startAgent(restart?: boolean, enabled?: boolean): Promise<void>;
export function httpsOrigin(input: string): string;
export const runtimeGuard: string;
export function runRecoveryPoint(
  args: ["status"] | ["acknowledge", string],
  run?: (file: string, args: string[]) => unknown,
): Promise<unknown>;
export function runAgentCommand(
  flags: string[],
  handlers: {
    systemctl(...args: string[]): unknown;
    agent(...args: string[]): unknown;
  },
  usage?: string,
): Promise<unknown>;
