import { importServerSetupReview } from "../../packages/server-setup-core/src/runtime-review.mjs";
import { validateLanHttpsClientConfiguration } from "../lan-https/configuration.mjs";

export const lanStateRoot = "/var/lib/latex-renderer-lan";

export function lanConfiguration(ingress) {
  return {
    format: 1,
    role: "client",
    stateDirectory: lanStateRoot,
    provider: ingress.lanHttps.provider,
    issuerId: ingress.lanHttps.issuerId,
    termsAccepted: ingress.lanHttps.termsAccepted,
    allowedNetworks: ingress.allowedNetworks,
    invitationFile: lanStateRoot + "/invitation.json",
  };
}

export function validateInstallationLanFiles(files) {
  const { ingress } = importServerSetupReview(files.environment).deployment;
  if (ingress.tlsProvider === "automatic") {
    const config = validateLanHttpsClientConfiguration(
      JSON.parse(files.lanConfig),
    );
    const expected = validateLanHttpsClientConfiguration(
      lanConfiguration(ingress),
    );
    if (JSON.stringify(config) !== JSON.stringify(expected))
      throw new Error("LAN configuration differs from the reviewed deployment");
  } else if (files.lanConfig != null) {
    throw new Error("Unexpected LAN HTTPS configuration");
  }
  if (files.lanInvitation != null) {
    const invitation = JSON.parse(files.lanInvitation);
    if (
      !invitation ||
      Object.keys(invitation).join(",") !== "invitationCode" ||
      typeof invitation.invitationCode !== "string" ||
      (invitation.invitationCode !== "" &&
        !/^[A-Za-z0-9_-]{43}$/.test(invitation.invitationCode))
    )
      throw new Error("Invalid LAN HTTPS invitation");
  }
  return ingress;
}
