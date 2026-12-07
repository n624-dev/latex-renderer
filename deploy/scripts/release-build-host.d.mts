export function writeBuildCredentials(
  directory: string,
  managed: boolean,
  options?: {
    readSettings?: (
      names: string[],
      managed: boolean,
    ) => Promise<Record<string, string | undefined>>;
    readCertificate?: (path: string) => Promise<Buffer>;
  },
): Promise<string[]>;

export function collectBuildWorkspaces(options: {
  stateRoot?: string;
  uid?: number;
  run: (...args: string[]) => Promise<string>;
  units?: string[];
}): Promise<void>;
