export function installManagerTmpfiles(
  directory?: string,
  apply?: (path: string) => unknown | Promise<unknown>,
): Promise<void>;
export function migrateManagerDirectory(
  path: string,
  previous: string,
  uid: number,
  gid: number,
  verifyParent?: (parent: string, uid: number) => void | Promise<void>,
): Promise<void>;
