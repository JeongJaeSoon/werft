import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  ErrorCode,
  isJSONRPCErrorResponse,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import {
  type AgentError,
  agentError,
  agentErrorJson,
  readAgentError,
  WERFT_ERROR_HEADER,
  withOutsideText,
} from "@werft-ai/contracts/agent-error";
import { messageOf } from "@werft-ai/runtime-core";
import { maskOrWithhold } from "@werft-ai/system";

const ERROR_START = '{"error":';

/** The error a text is, when it is Werft's. */
function werftErrorOf(text: string): AgentError | null {
  if (!text.startsWith(ERROR_START)) return null;
  try {
    return readAgentError(JSON.parse(text).error);
  } catch {
    return null;
  }
}

/** A call the HTTP answer refused, with whose words that answer holds. */
export class McpHttpError extends StreamableHTTPError {
  constructor(
    readonly status: number,
    readonly told: AgentError | null,
    readonly said: string,
  ) {
    super(
      status,
      told === null
        ? `The MCP server answered ${status}`
        : agentErrorJson(told),
    );
  }
}

/**
 * `fetch` for the SDK's transport, which reads a JSON-RPC error only from a
 * 200: one that came as a 400 is handed on as one, so its code is kept. Any
 * other refused message says whose words it holds, which the SDK would lose.
 */
export async function fetchReadingRefusals(
  url: string | URL,
  init?: RequestInit,
): Promise<Response> {
  const response = await fetch(url, init);
  // The SDK reads the status of its other requests by itself.
  if (response.ok || init?.method !== "POST") return response;
  const body = await response.text();
  if (response.status === 400) {
    let refusal: unknown;
    try {
      refusal = JSON.parse(body);
    } catch {
      // Not JSON: the refusal of something on the way.
    }
    if (isJSONRPCErrorResponse(refusal)) return Response.json(refusal);
  }
  // A proxy from before the header marks neither, and its errors are read.
  const theirs = response.headers.get(WERFT_ERROR_HEADER) === "0";
  throw new McpHttpError(
    response.status,
    theirs ? null : werftErrorOf(body),
    body,
  );
}

const masked = (text: string) => maskOrWithhold(text);

/**
 * Why a call failed, or a list of tools: Werft's own error as it is, and any
 * other words only as `outside_text`. What broke on this side is named to
 * nobody.
 */
export function mcpFailure(
  error: unknown,
  failed: "MCP_ANSWER_FAILED" | "MCP_TOOLS_NOT_LISTED" = "MCP_ANSWER_FAILED",
): AgentError {
  if (error instanceof McpHttpError) {
    return (
      error.told ??
      withOutsideText(
        agentError(failed, { fill: { status: ` (HTTP ${error.status})` } }),
        error.said,
        masked,
      )
    );
  }
  const unanswered =
    failed === "MCP_ANSWER_FAILED"
      ? agentError("MCP_UNANSWERED")
      : agentError(failed, { fill: { status: "" } });
  if (error instanceof McpError) {
    return error.code === ErrorCode.RequestTimeout ||
      error.code === ErrorCode.ConnectionClosed
      ? unanswered
      : withOutsideText(
          agentError(failed, { fill: { status: "" } }),
          error.message,
          masked,
        );
  }
  // An answer that is no MCP message: the SDK's words of it are not passed on.
  return error instanceof StreamableHTTPError || error instanceof SyntaxError
    ? agentError(failed, { fill: { status: "" } })
    : (werftErrorOf(messageOf(error)) ?? unanswered);
}

const UNAVAILABLE_LINE = "[Werft] Not available in this turn:";

/** What a turn starts with when servers of its run have no tools to give. */
export function unavailableLines(
  errors: readonly AgentError[],
): string | undefined {
  const lines = new Set(errors.map(agentErrorJson));
  return lines.size === 0 ? undefined : [UNAVAILABLE_LINE, ...lines].join("\n");
}
