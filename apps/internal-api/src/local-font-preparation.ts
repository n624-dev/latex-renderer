import type {
  AuthenticatedServiceAccount,
  ApiKeyService,
} from "@latex-renderer/auth";
import {
  localFontPreparationScopes,
  localFontPreparationGuidance,
  localFontPreparationPurpose,
} from "@latex-renderer/contracts";
import { AppError, parseBearer } from "@latex-renderer/shared";
import { localizedDiagnostic } from "@latex-renderer/shared/diagnostic-locale";

// Only an explicit render grant counts.
export function missingLocalFontPreparationScopes(
  identity: Pick<AuthenticatedServiceAccount, "keyKind" | "scopes">,
) {
  return localFontPreparationScopes.filter(
    (scope) =>
      identity.keyKind !== "render" || !identity.scopes.includes(scope),
  );
}

// Recheck the live key against server-resolved ownership and visibility before
// each sensitive step. A listing or an earlier authorization is not a grant.
export function authorizeLocalFontPreparation(
  apiKeys: ApiKeyService,
  authorization: string | undefined,
  target: {
    ownerUserId: string;
    scope: "private" | "shared";
    thirdParty: boolean | undefined;
  },
  acceptLanguage?: string,
  options?: { recordUsage?: boolean },
) {
  const identity = authenticateLocalFontKey(
    apiKeys,
    authorization,
    acceptLanguage,
    options,
  );
  if (
    identity.userId !== target.ownerUserId ||
    target.scope !== "private" ||
    target.thirdParty !== false
  )
    throw new AppError(
      "FORBIDDEN",
      localizedDiagnostic("Font is missing or unavailable", acceptLanguage),
      403,
    );
  return identity;
}

// New registrations derive the private target exclusively from this key.
export function authenticateLocalFontKey(
  apiKeys: ApiKeyService,
  authorization: string | undefined,
  acceptLanguage?: string,
  options?: { recordUsage?: boolean },
) {
  const identity = apiKeys.authenticate(
    parseBearer(authorization),
    undefined,
    options,
  );
  const missingScopes = missingLocalFontPreparationScopes(identity);
  if (missingScopes.length)
    throw new AppError(
      "INSUFFICIENT_SCOPE",
      localFontPreparationGuidance(missingScopes, (template) =>
        localizedDiagnostic(template, acceptLanguage),
      ),
      403,
      {
        purpose: localFontPreparationPurpose,
        missingScopes,
        alternative: { surface: "api_key" },
      },
    );
  if (!identity.userId)
    throw new AppError(
      "FORBIDDEN",
      localizedDiagnostic("Font is missing or unavailable", acceptLanguage),
      403,
    );
  return identity;
}
