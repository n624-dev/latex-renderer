import { createHash } from "node:crypto";
import {
  INGRESS_PROFILE_KEYS,
  serverIngressFromEnvironment,
  validateServerIngressReview,
} from "./ingress-review.mjs";

// Same canonical, secret-free review as setup's inputSha256.
export function ingressGeneration(input) {
  const review = validateServerIngressReview(input);
  if (review.mode !== "standalone")
    throw new Error("Standalone profile required");
  return createHash("sha256").update(JSON.stringify(review)).digest("hex");
}

export function environmentIngressGeneration(env) {
  const values = new Map();
  for (const key of [
    "DEPLOYMENT_MODE",
    "PUBLIC_ORIGIN",
    ...INGRESS_PROFILE_KEYS,
  ])
    if (Object.hasOwn(env, key)) values.set(key, env[key]);
  return ingressGeneration(serverIngressFromEnvironment(values));
}
