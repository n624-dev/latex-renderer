import type { hostnameEvidenceEndpoint } from "@latex-renderer/auth";
import type { DestinationObserver } from "./public-address-return-store.mjs";

export function hostnameEvidenceReader(
  identity: { databasePath: string; uid: number; gid: number },
  assertLock: () => void | Promise<void>,
  fixture?: ReturnType<typeof hostnameEvidenceEndpoint>,
  ready?: () => void,
  stage?: (name: string) => void,
): DestinationObserver["attest"];
