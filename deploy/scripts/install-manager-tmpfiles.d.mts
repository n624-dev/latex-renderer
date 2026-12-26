export function installManagerTmpfiles(
  directory?: string,
  apply?: (path: string) => unknown | Promise<unknown>,
): Promise<void>;
export function validateManagerStateOverrides(
  environment: NodeJS.ProcessEnv,
  path?: string,
  previous?: string,
): void;
export function migrateManagerDirectory(
  path: string,
  previous: string,
  uid: number,
  gid: number,
  options?: {
    environment?: NodeJS.ProcessEnv;
    verifyParent?: (parent: string, uid: number) => void | Promise<void>;
    prepareAlias?: () => void | Promise<void>;
    activateAlias?: (path: string, previous: string) => void | Promise<void>;
    copyDirectory?: (previous: string, stage: string) => void | Promise<void>;
  },
): Promise<void>;

export function configureRuntimeRestore(
  source: string,
  units?: string,
  values?: NodeJS.ProcessEnv,
): Promise<boolean>;
