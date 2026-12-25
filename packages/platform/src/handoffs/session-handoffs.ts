import type {
  ListSessionHandoffsResponse,
  SessionId,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  requirePermitted,
} from "../access-control/index.ts";
import { viewerFor } from "../sessions/index.ts";
import type { HandoffReader } from "./ports/handoff-reader.ts";

/**
 * The work a session was handed and handed on. Whoever may read the session
 * may ask, refused as `GET /v1/sessions/{id}` refuses.
 */
export function createSessionHandoffService(deps: {
  authorization: AuthorizationPolicy;
  handoffs: HandoffReader;
}) {
  const { authorization, handoffs } = deps;
  return {
    async listHandoffs(
      actor: Caller,
      sessionId: SessionId,
    ): Promise<ListSessionHandoffsResponse> {
      await requirePermitted(authorization, actor, "session.read", {
        kind: "session",
        id: sessionId,
      });
      const { viewer } = await viewerFor(authorization, actor);
      return {
        session_id: sessionId,
        ...(await handoffs.ofSession(sessionId, viewer)),
      };
    },
  };
}
