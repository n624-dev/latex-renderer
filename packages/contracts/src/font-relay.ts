import { z } from "zod";
import {
  rendererRelayRequestSchema,
  rendererRelaySocketProofSchema,
  rendererRelayScopesSchema,
  type RendererRelayRequest,
} from "./renderer-relay.js";
export const fontToolName = "prepare_personal_fonts";
// Only this tool accepts a correlated relay request.
export function personalPreparation({
  operation,
}: Pick<RendererRelayRequest, "operation">) {
  return operation.method === "tools/call" && operation.name === fontToolName;
}

// Renderer and updated Agent, before the existing strict request check.
// The absolute Unix millisecond deadline is required by the live Renderer.
// The earlier offline RPC fixture omits it. Ordinary requests stay strict.
export const extendedFontRelay = rendererRelayRequestSchema
  .extend({
    fontRpcId: z.uuidv4(),
    fontDeadline: z.int().positive().optional(),
  })
  .refine(personalPreparation);
export function readFontRelayRequest(input: unknown): {
  request: RendererRelayRequest;
  fontRpcId: string | undefined;
  fontDeadline?: number;
} {
  const legacy = rendererRelayRequestSchema.safeParse(input);
  if (legacy.success) return { request: legacy.data, fontRpcId: undefined };
  const { fontRpcId, fontDeadline, ...request } =
    extendedFontRelay.parse(input);
  return {
    request,
    fontRpcId,
    ...(fontDeadline !== undefined && { fontDeadline }),
  };
}

export const availability = z.strictObject({
  available: z.literal(true),
  scopes: rendererRelayScopesSchema.optional(),
  generation: z.string().optional(),
  fontRpc: z.literal(1),
  fontTool: z.literal(1).optional(),
});
const agentGeneration =
  rendererRelaySocketProofSchema.shape.generation.unwrap();
export const agentAvailability = availability.extend({
  agentFontRpc: agentGeneration,
});
export const fontRelayHeader = "Renderer-Font-Rpc";

// Updated Agent only, after a successful authenticated local availability call.
// Only the two ends of the files channel know its authenticated generation.
// Never reflect an Agent marker supplied in the Renderer JSON.
export function agentFontAvailability(
  reply: unknown,
  headers: Headers,
  generation: string,
) {
  const body = availability.safeParse(reply).data;
  if (
    !body ||
    headers.get(fontRelayHeader) !== "1" ||
    !agentGeneration.safeParse(generation).success
  )
    return undefined;
  return { ...body, agentFontRpc: generation };
}

export const fontRelaySuccess = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.uuidv4(),
  result: z.object({ isError: z.literal(false).optional() }),
  error: z.never().optional(),
  revoked: z.never().optional(),
});
