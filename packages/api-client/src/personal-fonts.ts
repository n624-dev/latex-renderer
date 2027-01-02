import {
  fontCheckRequestSchema,
  type FontCheckRequest,
} from "@latex-renderer/contracts";
import {
  fontPreparationResultSchema,
  fontPreparationViewSchema,
  localFontPreview,
  localFontLookup,
  personalFontResult,
  personalFontCancelled,
  type FontPreparationResult,
  type FontPreparationView,
  type personalFontRequest,
} from "@latex-renderer/contracts/font-preparation";

type Post = (
  body: ReturnType<typeof personalFontRequest.parse>,
  signal?: AbortSignal,
) => Promise<unknown>;

// Transport is supplied by the offline harness. Never retry a confirmation.
export function personalFontClient(post: Post) {
  return {
    async preview(input: FontCheckRequest, signal?: AbortSignal) {
      const reply = localFontPreview.parse(
        await post(
          { action: "preview", input: fontCheckRequestSchema.parse(input) },
          signal,
        ),
      );
      if (
        reply.status === "confirmation_required" &&
        reply.details.thirdPartyRender
      )
        throw new TypeError();
      return reply;
    },
    async confirm(
      view: FontPreparationView,
      signal?: AbortSignal,
    ): Promise<FontPreparationResult> {
      const reference = fontPreparationViewSchema.shape.reference.parse(
        view.reference,
      );
      try {
        return fontPreparationResultSchema.parse(
          await post({ action: "confirm", reference, view }, signal),
        );
      } catch {
        return {
          status: "unknown",
          reason: signal?.aborted ? "cancelled" : "failed",
        };
      }
    },
    async result(
      view: Pick<FontPreparationView, "reference" | "digest">,
      signal?: AbortSignal,
    ) {
      try {
        const { reference, digest } = view;
        const result = personalFontResult.parse(
          await post(
            {
              action: "result",
              ...localFontLookup.parse({ reference, digest }),
            },
            signal,
          ),
        );
        return signal?.aborted ? ("unknown" as const) : result;
      } catch {
        return "unknown" as const;
      }
    },
    async cancel(reference: string, signal?: AbortSignal) {
      return personalFontCancelled.parse(
        await post(
          {
            action: "cancel",
            reference:
              fontPreparationViewSchema.shape.reference.parse(reference),
          },
          signal,
        ),
      );
    },
  };
}
