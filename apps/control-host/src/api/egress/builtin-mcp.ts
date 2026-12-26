import { randomUUID } from "node:crypto";
import type { StructuredLogger } from "@werft-ai/observability";
import { verifyBuiltinMcpGrant } from "@werft-ai/platform";
import type { EgressAuthorizerDeps } from "./deps.ts";
import { problem, readAtMost } from "./http.ts";

// What a built-in server takes in one message: a dispatch's inputs are
// the largest argument (25 inputs of up to 64 KiB).
const BUILTIN_MCP_MAX_BODY_BYTES = 2 * 1024 * 1024;

// Streamable HTTP without sessions or streams: one message in, one JSON
// answer out. The grant alone names the session.
export async function serveBuiltinMcp(
  logger: StructuredLogger,
  request: Request,
  mcp: EgressAuthorizerDeps["githubMcp"] | EgressAuthorizerDeps["werftMcp"],
  label: "GitHub" | "Werft",
): Promise<Response> {
  if (mcp === undefined) return problem(404, "NOT_FOUND", "Not found");
  const bearer = /^Bearer (.+)$/.exec(
    request.headers.get("authorization") ?? "",
  )?.[1];
  let grant: ReturnType<typeof verifyBuiltinMcpGrant> = null;
  if (bearer !== undefined) {
    try {
      const key = await mcp.grantKey();
      grant = verifyBuiltinMcpGrant(key, bearer, (mcp.now ?? Date.now)());
    } catch (error) {
      logger.error(`${label} MCP grant not checked`, {
        error: error instanceof Error ? error.name : "error",
      });
      return problem(503, "BACKEND_UNAVAILABLE", `${label} MCP unavailable`);
    }
  }
  if (grant === null) {
    return problem(401, "UNAUTHORIZED", `A ${label} MCP grant is required`);
  }
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { allow: "POST" } });
  }
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (!Number.isFinite(declared) || declared > BUILTIN_MCP_MAX_BODY_BYTES) {
    return problem(413, "PAYLOAD_TOO_LARGE", "Request body is too large");
  }
  const bytes = await readAtMost(request, BUILTIN_MCP_MAX_BODY_BYTES);
  if (bytes === null) {
    return problem(413, "PAYLOAD_TOO_LARGE", "Request body is too large");
  }
  let message: unknown;
  try {
    message = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return Response.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      },
      { status: 400 },
    );
  }
  try {
    const answer = await mcp.handle(grant, message, randomUUID());
    return answer === null
      ? new Response(null, { status: 202 })
      : Response.json(answer);
  } catch (error) {
    logger.error(`${label} MCP call failed`, {
      session_id: grant.sessionId,
      error: error instanceof Error ? error.name : "error",
    });
    return problem(503, "BACKEND_UNAVAILABLE", `${label} MCP unavailable`);
  }
}
