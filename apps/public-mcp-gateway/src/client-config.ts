import { z } from "zod";
import { validCimdClientId, type CimdClientTrust } from "./oauth-clients.js";
import type { OAuthClientMode } from "./oauth-http.js";
import {
  hasResponseParameter,
  isLoopbackRedirect,
  safeHttpsUrl,
  validHttpsRedirect,
} from "./oauth-redirects.js";

const clientConfigSchema = z
  .object({
    mode: z.enum(["open", "restricted"]).optional(),
    blockedHosts: z
      .array(
        z
          .string()
          .refine(
            (host) => URL.parse("https://" + host + "/")?.hostname === host,
          ),
      )
      .default([]),
    dcr: z.array(z.url()).default([]),
    cimd: z
      .array(
        z
          .object({
            id: z.url(),
            jwksUri: z.url().optional(),
            redirectUris: z.array(z.url()).min(1),
          })
          .strict(),
      )
      .default([]),
  })
  .strict();

export interface GatewayClientConfig {
  mode: OAuthClientMode;
  legacyPins: boolean;
  blockedHosts: ReadonlySet<string>;
  dcrRedirectUris: ReadonlySet<string>;
  cimdClients: ReadonlyMap<string, CimdClientTrust>;
  /** Operator-facing notes about defaults. */
  warnings: string[];
}

/**
 * Reads the operator's client file. A file without `mode` keeps the
 * allowlist-only behaviour of earlier releases. With a mode, invalid pins stop startup
 * so they cannot become unlisted clients in open mode.
 */
export function parseGatewayClientConfig(
  raw: unknown,
  gatewayOrigin: string,
): GatewayClientConfig {
  const parsed = clientConfigSchema.parse(raw);
  const warnings: string[] = [];
  const legacyPins = parsed.mode === undefined;
  if (legacyPins)
    warnings.push(
      'The client file has no "mode". It is treated as "restricted". Review the pins before setting "mode" to "open" or "restricted".',
    );
  const mode = parsed.mode ?? "restricted";
  const dcrRedirectUris = new Set<string>();
  function issue(entry: string, requirement: string) {
    if (!legacyPins)
      throw new Error(`Invalid ${entry} in the client file. ${requirement}`);
    warnings.push(
      `${entry} uses legacy rules. With an explicit mode, ${requirement}`,
    );
  }
  /** Legacy rules match HTTPS callbacks only. An explicit mode also accepts loopback. */
  function unusedLoopback(entry: string) {
    warnings.push(
      `${entry} lists a loopback callback, which legacy rules do not accept. Set "mode" to use it.`,
    );
  }
  const callbackRequirement =
    "remove reserved OAuth response parameters from callback URLs.";
  for (const [index, uri] of parsed.dcr.entries()) {
    if (!isLoopbackRedirect(uri) && !validHttpsRedirect(uri, gatewayOrigin))
      issue(
        `dcr[${index}]`,
        "use a valid HTTPS callback outside the gateway or a loopback callback.",
      );
    if (hasResponseParameter(uri)) issue(`dcr[${index}]`, callbackRequirement);
    if (legacyPins && isLoopbackRedirect(uri) && !safeHttpsUrl(uri, true))
      unusedLoopback(`dcr[${index}]`);
    dcrRedirectUris.add(uri);
  }
  const cimdClients = new Map<string, CimdClientTrust>();
  for (const [index, client] of parsed.cimd.entries()) {
    const entry = `cimd[${index}]`;
    const usable = (uri: string) =>
      isLoopbackRedirect(uri) ||
      (validHttpsRedirect(uri, gatewayOrigin) &&
        new URL(uri).origin === new URL(client.id).origin);
    if (!validCimdClientId(client.id, gatewayOrigin))
      issue(
        entry,
        "use a canonical HTTPS identifier on an external DNS host with a non-root path and no query or fragment (maximum 1024 characters).",
      );
    if (
      client.jwksUri !== undefined &&
      (!safeHttpsUrl(client.jwksUri) ||
        new URL(client.jwksUri).origin !== new URL(client.id).origin)
    )
      issue(entry, "use a canonical HTTPS key URL on the identifier's origin.");
    if (!client.redirectUris.every(usable))
      issue(
        entry,
        "use HTTPS callbacks on the identifier's origin or loopback callbacks.",
      );
    if (client.redirectUris.some(hasResponseParameter))
      issue(entry, callbackRequirement);
    // Without a pinned key URL the current callback rules already apply.
    if (
      legacyPins &&
      client.jwksUri !== undefined &&
      client.redirectUris.some(
        (uri) => isLoopbackRedirect(uri) && !safeHttpsUrl(uri, true),
      )
    )
      unusedLoopback(entry);
    if (cimdClients.has(client.id))
      issue(
        entry,
        "list each identifier once. Legacy files use the last entry.",
      );
    cimdClients.set(client.id, {
      redirectUris: new Set(client.redirectUris),
      ...(client.jwksUri === undefined ? {} : { jwksUri: client.jwksUri }),
    });
  }
  if (mode === "restricted" && !dcrRedirectUris.size && !cimdClients.size)
    throw new Error(
      "The restricted client file lists no usable DCR callback or CIMD client",
    );
  return {
    mode,
    legacyPins,
    blockedHosts: new Set(parsed.blockedHosts),
    dcrRedirectUris,
    cimdClients,
    warnings,
  };
}
