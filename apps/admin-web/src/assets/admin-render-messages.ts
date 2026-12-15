import { hostResourceWaitMessageKeys } from "@latex-renderer/contracts/host-resource-wait";
import type { AdminMessage } from "../admin-messages.js";

export const adminRenderMessageKeys = [
  "actions",
  "couldNotSignIn",
  "document",
  "failed",
  "jobId2",
  "loading",
  "noSourceOwnerKeys",
  "processing",
  "registerInputFiles",
  "result",
  "selectSourceOwnerKey",
  "sourceRegistered",
  "startSelectedDocuments",
  "status",
  "succeeded",
  ...hostResourceWaitMessageKeys,
] as const satisfies readonly AdminMessage[];

export type AdminRenderMessage = (typeof adminRenderMessageKeys)[number];
