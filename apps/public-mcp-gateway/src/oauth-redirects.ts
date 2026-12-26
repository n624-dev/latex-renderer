const loopbackHosts = new Set(["127.0.0.1", "[::1]", "localhost"]);

export const maxRedirectUriLength = 2048;

const responseParameters = [
  "code",
  "state",
  "iss",
  "error",
  "error_description",
  "error_uri",
];

export function hasResponseParameter(uri: string): boolean {
  const query = URL.parse(uri)?.searchParams;
  return responseParameters.some((name) => query?.has(name));
}

/** HTTPS on port 443, in canonical form, without credentials or a fragment. */
export function safeHttpsUrl(value: string, legacy = false): boolean {
  const url = URL.parse(value);
  return (
    url !== null &&
    url.protocol === "https:" &&
    url.port === "" &&
    (legacy || !url.hostname.endsWith(".")) &&
    !url.username &&
    !url.password &&
    !value.includes("#") &&
    url.href === value
  );
}

/** An HTTPS callback that does not return to the gateway itself. */
export function validHttpsRedirect(
  value: string,
  gatewayOrigin: string,
): boolean {
  return (
    value.length <= maxRedirectUriLength &&
    safeHttpsUrl(value) &&
    new URL(value).origin !== gatewayOrigin
  );
}

function loopbackParts(value: string): URL | undefined {
  if (value.length > maxRedirectUriLength) return undefined;
  const url = URL.parse(value);
  return url !== null &&
    (url.protocol === "http:" || url.protocol === "https:") &&
    loopbackHosts.has(url.hostname) &&
    !url.username &&
    !url.password &&
    !value.includes("#") &&
    (url.href === value ||
      value ===
        url.origin +
          (url.protocol === "http:" ? ":80" : ":443") +
          url.href.slice(url.origin.length))
    ? url
    : undefined;
}

/** Include the effective loopback port even when URL normalizes a default port. */
export function callbackHost(redirectUri: string): string {
  const url = new URL(redirectUri);
  if (!url.port && loopbackHosts.has(url.hostname))
    return `${url.hostname}:${url.protocol === "http:" ? 80 : 443}`;
  return url.host;
}

/** A callback on this computer's loopback interface (RFC 8252). */
export function isLoopbackRedirect(value: string): boolean {
  return loopbackParts(value) !== undefined;
}

/**
 * HTTPS callbacks match exactly. A loopback callback matches a registered
 * loopback callback with the same host, path and query on any port.
 */
export function redirectUriRegistered(
  registered: readonly string[],
  requested: string,
  exact = false,
): boolean {
  if (registered.includes(requested)) return true;
  if (exact) return false;
  const wanted = loopbackParts(requested);
  if (!wanted) return false;
  return registered.some((candidate) => {
    const known = loopbackParts(candidate);
    return (
      known !== undefined &&
      known.protocol === wanted.protocol &&
      known.hostname === wanted.hostname &&
      known.href.slice(known.origin.length) ===
        wanted.href.slice(wanted.origin.length)
    );
  });
}
