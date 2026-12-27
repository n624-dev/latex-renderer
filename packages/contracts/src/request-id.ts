// API keys, OAuth codes and tokens, and relay credentials have distinct formats.
const credential =
  /^(?:lr[ka]_[a-f0-9]{32}_[A-Za-z0-9_-]{43}|(?:mcp_(?:code|at|rt)|gateway_(?:code|access|refresh))_[A-Za-z0-9_-]{43}|relay_grant_[a-f0-9]{32})$/;

export const relayReferencePrefix = "lrref_";
export const minRelayReferenceBytes = 29;
export const oauthCsrfCookie = "oauth_csrf";
export const oauthLoginCookiePrefix = "__Host-latex_renderer_oauth_login_";
export const relayConsentCookiePrefix = "relay_consent_";

export const consentIdBytes = 24;
export const cookieSecretBytes = 32;

const token = "[A-Za-z0-9_-]";
const encodedLength = (bytes: number) => Math.ceil((bytes * 4) / 3);
const consentId = `${token}{${encodedLength(consentIdBytes)}}`;
const secret = `${token}{${encodedLength(cookieSecretBytes)}}`;
const relayReference = new RegExp(
  `^${relayReferencePrefix}${token}{${encodedLength(minRelayReferenceBytes)},}$`,
);

/** Checks the shape and minimum length only. The gateway still verifies the reference. */
export function looksLikeRelayReference(value: string): boolean {
  return relayReference.test(value);
}

const cookies = [
  `__Host-latex_renderer_(?:session|csrf)=${secret}`,
  `__Host-latex_renderer_oidc_state(?:_${secret})?=${secret}`,
  `${oauthLoginCookiePrefix}${secret}=${secret}`,
  `${oauthCsrfCookie}(?:_${consentId})?=${consentId}`,
  `${relayConsentCookiePrefix}${consentId}=${secret}`,
  `relay_csrf=${secret}`,
];
const cookie = new RegExp(`^(?:${cookies.join("|")})$`);

// Run the generator for every request so the same rule applies at each ingress.
export const requestIdOptions = {
  headerName: "",
  generator({ req }: { req: { header(name: string): string | undefined } }) {
    const value = req.header("X-Request-Id");
    return value &&
      /^[A-Za-z0-9_=-]{1,128}$/.test(value) &&
      !credential.test(value) &&
      !looksLikeRelayReference(value) &&
      !cookie.test(value)
      ? value
      : crypto.randomUUID();
  },
};
