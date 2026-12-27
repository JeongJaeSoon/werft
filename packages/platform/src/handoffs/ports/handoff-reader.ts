import type {
  ListSessionHandoffsResponse,
  SessionId,
} from "@werft-ai/contracts";
import type { SessionViewer } from "../../sessions/ports/session-share-store.ts";

/** What people read of the work a session was handed and handed on. */
export interface HandoffReader {
  /**
   * As `viewer`, who sees the session itself, may read it now: what was
   * written goes with the session that does the work, so whoever may not see
   * that one is told only who wrote and how often. An agent the viewer is not
   * told of elsewhere has neither its id nor its name here.
   */
  ofSession(
    sessionId: SessionId,
    viewer: SessionViewer,
  ): Promise<Omit<ListSessionHandoffsResponse, "session_id">>;
}
