import type { StructuredLogger } from "@werft-ai/observability";
import {
  derivedSecretKey,
  type SecretKey,
  type SessionGitPush,
  verifyBuiltinMcpGrant,
} from "@werft-ai/platform";
import { problem, readAtMost } from "./http.ts";

// `/git-push/<repository id>` is the upstream of a push grant; the rest is
// what git asks of a repository's URL.
const GIT_PUSH_PATH =
  /^\/git-push\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})\/(info\/refs|git-receive-pack)$/;
// The proxy's own largest body for the repository route.
const MAX_PUSH_BYTES = 32 * 1024 * 1024;

/**
 * The key a push's grants are signed with, derived as the built-in MCP
 * servers' are and for its own use: neither opens the other.
 */
export function gitPushGrantKeyOf(masterKey: SecretKey): Buffer {
  return derivedSecretKey(masterKey, "git-push-grant");
}

/**
 * The authorizer's listener with a session's `git push` taken off the front.
 * The proxy brings it with a grant the gateway signed for one session and
 * attempt, as it does a built-in MCP server's calls; the push itself is
 * session-push.ts's.
 */
export function routeGitPush<
  Listener extends { timeout(request: Request, seconds: number): void },
>(
  deps: {
    push: SessionGitPush;
    grantKey: Uint8Array;
    logger: StructuredLogger;
  },
  rest: (request: Request) => Promise<Response>,
): (request: Request, listener: Listener) => Promise<Response> {
  return async (request, listener) => {
    const { pathname } = new URL(request.url);
    const [, repositoryId, operation] = GIT_PUSH_PATH.exec(pathname) ?? [];
    if (repositoryId === undefined) return rest(request);
    const asked = operation === "info/refs";
    if (request.method !== (asked ? "GET" : "POST")) {
      return problem(404, "NOT_FOUND", "Not found");
    }
    const grant = verifyBuiltinMcpGrant(
      deps.grantKey,
      (request.headers.get("authorization") ?? "").replace(/^Bearer /, ""),
      Date.now(),
    );
    if (grant === null) {
      return problem(401, "UNAUTHORIZED", "A git push grant is required");
    }
    // Checking and sending are silent for longer than the idle clock allows.
    listener.timeout(request, 0);
    try {
      if (asked) {
        return answer(
          "advertisement",
          await deps.push.advertise(grant, repositoryId, request.signal),
        );
      }
      const result = await deps.push.receive(
        grant,
        repositoryId,
        () => readAtMost(request, MAX_PUSH_BYTES),
        request.signal,
      );
      return result === null
        ? problem(413, "PAYLOAD_TOO_LARGE", "The push is too large")
        : answer("result", result);
    } catch (error) {
      deps.logger.error("Session push failed", {
        session_id: grant.sessionId,
        repository_id: repositoryId,
        error: error instanceof Error ? error.name : "error",
      });
      return problem(503, "BACKEND_UNAVAILABLE", "The push was not taken");
    }
  };
}

function answer(kind: "advertisement" | "result", body: string): Response {
  return new Response(body, {
    headers: {
      "content-type": `application/x-git-receive-pack-${kind}`,
      "cache-control": "no-cache",
    },
  });
}
