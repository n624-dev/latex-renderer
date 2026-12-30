import { isRecord } from "./relay-references.js";
import { currentMcpLog } from "./request-context.js";

const methods = [
  "initialize",
  "notifications/initialized",
  "notifications/cancelled",
  "ping",
  "server/discover",
  "tools/list",
  "tools/call",
  "resources/list",
  "resources/templates/list",
  "resources/read",
  "resources/subscribe",
  "resources/unsubscribe",
  "prompts/list",
  "prompts/get",
  "completion/complete",
  "logging/setLevel",
  "subscriptions/listen",
];
const revisions = [
  "2024-10-07",
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
  "2026-07-28",
];
const envelopeKeys = [
  "_meta",
  "io.modelcontextprotocol/protocolVersion",
  "io.modelcontextprotocol/clientCapabilities",
];
const codes = [
  -32700, -32600, -32601, -32602, -32603, -32000, -32001, -32020, -32021,
  -32022,
];

const headerChecks = {
  "MCP-Protocol-Version": [
    "initialize-with-modern-header",
    "header-body-version-mismatch",
    "notification-header-body-version-mismatch",
    "version-header-missing",
  ],
  "Mcp-Method": [
    "method-header-mismatch",
    "notification-method-header-mismatch",
    "method-header-missing",
  ],
  "Mcp-Name": [
    "name-header-missing",
    "name-header-invalid-encoding",
    "name-header-mismatch",
  ],
};

export interface McpRequestLog {
  header?: string;
  sdk?: { status: number; fields: ReturnType<typeof classify> };
}

// SDK 2.4 reports the check only in this prefix. mismatch.header in the
// response can be the client's VALUE. Never retain the error or its suffix.
export function recordMcpCheck(error: Error) {
  const log = currentMcpLog();
  if (!log) return;
  for (const [header, checks] of Object.entries(headerChecks))
    if (
      checks.some((check) =>
        error.message.startsWith(`Rejected inbound request (${check}):`),
      )
    ) {
      log.header = header;
      return;
    }
}

function classify(body: unknown, status: number, header: string | undefined) {
  if (!isRecord(body) || body.jsonrpc !== "2.0" || !isRecord(body.error))
    return {};
  const { code, data, message } = body.error;
  const mcpErrorCode = codes.find((value) => value === code);
  switch (mcpErrorCode) {
    case -32020:
      return { mcpErrorCode, mcpReason: "header_mismatch", mcpHeader: header };
    case -32021:
      return { mcpErrorCode, mcpReason: "missing_client_capability" };
    case -32022:
      return { mcpErrorCode, mcpReason: "unsupported_protocol_version" };
    case -32602: {
      const envelope =
        isRecord(data) && isRecord(data.envelope) ? data.envelope : {};
      const missing: unknown = Array.isArray(envelope.missing)
        ? envelope.missing[0]
        : envelope.problem === "missing"
          ? envelope.key
          : undefined;
      if (missing !== undefined)
        return {
          mcpErrorCode,
          mcpReason: "missing_envelope_key",
          mcpEnvelopeKey: envelopeKeys.find((key) => key === missing),
        };
      return { mcpErrorCode, mcpReason: "invalid_params" };
    }
    case -32600:
      return { mcpErrorCode, mcpReason: "invalid_message" };
    case -32700:
      if (message === "Parse error: Invalid JSON")
        return { mcpErrorCode, mcpReason: "invalid_json" };
      if (message === "Parse error: Invalid JSON-RPC message")
        return { mcpErrorCode, mcpReason: "invalid_message" };
      if (message === "Parse error: the request body could not be read")
        return { mcpErrorCode, mcpReason: "unreadable_body" };
      break;
    case -32000:
      if (
        status === 400 &&
        typeof message === "string" &&
        message.startsWith("Bad Request: Unsupported protocol version: ")
      )
        return { mcpErrorCode, mcpReason: "unsupported_protocol_version" };
  }
  return { mcpErrorCode };
}

// The stateless transport can send an error (including -32021) without
// calling onerror. Its Response.json emits one chunk. Inspect only that
// chunk before dispatch hands off the body, preserving any remainder.
export async function observeMcpResponse(
  response: Response,
): Promise<Response> {
  const log = currentMcpLog();
  if (
    !log ||
    response.status < 400 ||
    !response.body ||
    response.body.locked ||
    !response.headers.get("Content-Type")?.startsWith("application/json")
  )
    return response;
  const reader = response.body.getReader();
  let first: ReadableStreamReadResult<Uint8Array>;
  try {
    first = await reader.read();
  } catch (error) {
    reader.releaseLock();
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(error);
        },
      }),
      response,
    );
  }
  reader.releaseLock();
  if (first.done) return new Response(null, response);
  const chunk = first.value;
  if (chunk.byteLength <= 16 * 1024) {
    try {
      log.sdk = {
        status: response.status,
        fields: classify(
          JSON.parse(new TextDecoder().decode(chunk)),
          response.status,
          log.header,
        ),
      };
    } catch {
      // Unrecognized or split JSON. Leave only the HTTP diagnostics.
    }
  }
  return new Response(
    response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        start(controller) {
          controller.enqueue(chunk);
        },
      }),
    ),
    response,
  );
}

function httpReason(status: number) {
  switch (status) {
    case 401:
      return "unauthorized";
    case 403:
      return "forbidden";
    case 405:
      return "method_not_allowed";
    case 406:
      return "not_acceptable";
    case 413:
      return "body_too_large";
    case 415:
      return "unsupported_media_type";
    default:
      return status >= 500 ? "server_error" : "request_rejected";
  }
}

export function mcpFailureFields(
  request: Request,
  status: number,
  log: McpRequestLog,
) {
  const method = request.headers.get("Mcp-Method");
  const version = request.headers.get("MCP-Protocol-Version");
  return {
    mcpMethod: methods.find((label) => label === method),
    mcpProtocolVersion: revisions.find((label) => label === version),
    mcpReason: httpReason(status),
    ...(status === 400 &&
      !log.sdk &&
      log.header && { mcpReason: "header_mismatch", mcpHeader: log.header }),
    ...(log.sdk?.status === status && log.sdk.fields),
  };
}
