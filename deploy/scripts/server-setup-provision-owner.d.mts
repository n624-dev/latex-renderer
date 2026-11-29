export const ownerPasswordPepperPath: string;
export const ownerProvisionDatabasePath: string;
export function writeSetupOwnerCredential(
  request: { ownerId: string } & (
    | { method: "password"; password: string; loginName: string }
    | { method: "oidc" | "cloudflare-access"; issuer: string; subject: string }
  ),
  databasePath?: string,
  pepperPath?: string,
): Promise<void>;
