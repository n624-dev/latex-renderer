type InspectService = (...args: string[]) => string;
export function inspectReturnReaders(
  root: string,
  release: string,
  updaterUid: number,
  systemctl: InspectService,
  stage?: (name: string) => void,
): Promise<string>;
export function installedReturnReaders(
  release: string,
  updaterUid: number,
  systemctl: InspectService,
): Promise<string>;
