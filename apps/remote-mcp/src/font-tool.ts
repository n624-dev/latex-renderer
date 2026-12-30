import { isDeepStrictEqual } from "node:util";
import {
  privateFontView,
  type OfflineFontReview,
  type FontToolRequest,
} from "@latex-renderer/contracts/renderer-mcp-definitions";
import type { FontCheckRequest } from "@latex-renderer/contracts";
import type { previewRemoteRegistration } from "./font-registration.js";

type Registration = Awaited<ReturnType<typeof previewRemoteRegistration>>;
type Caller = { userId: string; token: string; clientId: string };
export interface OfflineDirectFonts {
  review: OfflineFontReview;
  preview(caller: Caller, input: FontCheckRequest): Promise<Registration>;
  // The authenticated API retains handles through the receipt window.
  resolve(caller: Caller, reference: string): Registration | undefined;
}
const displayed = new WeakMap<Registration, OfflineFontReview>();
export function takeFontApproval(
  registration: Registration,
  review: OfflineFontReview,
) {
  if (
    displayed.get(registration) !== review ||
    !isDeepStrictEqual(
      review.take(registration.view.reference),
      registration.view,
    )
  )
    return false;
  return displayed.delete(registration);
}
export async function reviewRegistration(
  registration: Registration,
  request: FontToolRequest,
  review: OfflineFontReview,
  signal: AbortSignal,
) {
  const { view, binding } = registration;
  if (request.action === "preview") {
    try {
      signal.throwIfAborted();
      if (
        !registration.matchesInput(request.input) ||
        displayed.has(registration)
      )
        throw new Error();
      await review.display(privateFontView(view));
      signal.throwIfAborted();
      displayed.set(registration, review);
      return privateFontView(view);
    } catch {
      registration.cancel();
      return;
    }
  }
  if (
    view.reference !== request.reference ||
    view.digest !== request.digest ||
    binding.planDigest !== request.digest
  )
    return;
  if (request.action === "result")
    return registration.read(binding)?.state === "committed"
      ? "committed"
      : "unknown";
  if (request.action === "cancel") {
    displayed.delete(registration);
    registration.cancel();
    return true;
  }
  if (!takeFontApproval(registration, review)) return false;
  signal.throwIfAborted();
  signal.addEventListener("abort", registration.cancel, { once: true });
  try {
    await registration.confirm(view);
  } finally {
    signal.removeEventListener("abort", registration.cancel);
  }
}
export async function directFontCall(
  fonts: OfflineDirectFonts,
  caller: Caller,
  request: FontToolRequest,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const registration =
    request.action === "preview"
      ? await fonts.preview(caller, request.input)
      : fonts.resolve(caller, request.reference);
  if (
    !registration ||
    registration.binding.kind !== "direct" ||
    registration.binding.userId !== caller.userId ||
    (request.action !== "result" &&
      !registration.directCaller(caller.userId, caller.token, caller.clientId))
  )
    return;
  return reviewRegistration(registration, request, fonts.review, signal);
}
