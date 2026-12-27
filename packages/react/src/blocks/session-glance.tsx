import type { JSX } from "react";
import { useMinute } from "../components/session/use-minute.ts";
import { useKeptFailure } from "../kept-failure.ts";
import {
  useSession,
  useSessionEvents,
  useSessionShare,
  useSessionTurns,
} from "../sessions.ts";
import { SessionRename } from "./session-forks.tsx";
import { SessionShare, startedBy } from "./session-info.tsx";
import { SessionRecord } from "./session-record.tsx";

/*
 * Parts of a session's own page for a list's panel, each reading what it needs
 * by the session's id.
 */

export interface SessionGlanceProps {
  readonly sessionId: string;
}

/** The rename button, for a viewer the server says may rename the session. */
export function SessionGlanceRename({
  sessionId,
}: SessionGlanceProps): JSX.Element | null {
  const session = useSession(sessionId).data;
  return session ? <SessionRename session={session} /> : null;
}

/** Who sees the session, as the value of a row that names it. */
export function SessionGlanceShare({
  sessionId,
  viewerUserId,
}: SessionGlanceProps & {
  readonly viewerUserId: string | undefined;
}): JSX.Element {
  const session = useSession(sessionId).data;
  const share = useSessionShare(sessionId, true);
  const failure = useKeptFailure(share, sessionId);
  return (
    <SessionShare
      share={share.data}
      failure={failure}
      onRetry={() => void share.refetch({ cancelRefetch: false })}
      mine={session !== undefined && startedBy(session, viewerUserId)}
      labelled
    />
  );
}

/** The session's log, once it is read; what it waits for now is the panel's to say. */
export function SessionGlanceRecord({
  sessionId,
}: SessionGlanceProps): JSX.Element | null {
  const now = useMinute(true);
  const session = useSession(sessionId).data;
  const turns = useSessionTurns(sessionId, true);
  const { events } = useSessionEvents(sessionId, true);
  if (!session || turns.isPending) return null;
  return (
    <SessionRecord
      session={session}
      events={events}
      turns={turns.data?.items}
      requests={undefined}
      alone
      now={now}
    />
  );
}
