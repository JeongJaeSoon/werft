import { THREAD_POST_REQUEST_TOOL } from "@werft-ai/contracts";
import type { JSX } from "react";

import { useSessionEvents, useSessionTurns } from "../sessions.ts";
import { chatItems } from "./session-chat.tsx";
import { ToolCalls } from "./session-tool-calls.tsx";
import { useBlockText } from "./text.ts";

export interface TurnToolCallsProps {
  readonly sessionId: string;
  /** Unset, the newest turn's. */
  readonly turnId?: string | undefined;
}

/**
 * What one turn did with its tools, as the session's own screen folds it, for
 * a place outside that session. It reads the session as the viewer: one who
 * may not see the session is shown nothing. A post it asked to make is left
 * out: it is asked about where it goes.
 */
export function TurnToolCalls({
  sessionId,
  turnId,
}: TurnToolCallsProps): JSX.Element | null {
  const { formatMessage } = useBlockText();
  const { events } = useSessionEvents(sessionId, true);
  const turns = useSessionTurns(sessionId, true).data?.items;
  const shown = turnId ?? turns?.at(-1)?.turn_id;
  if (shown === undefined) return null;
  const calls = chatItems(
    events.filter((frame) => frame.turnId === shown),
    turns,
    formatMessage,
  ).flatMap((item) =>
    item.kind === "tool" && item.name !== THREAD_POST_REQUEST_TOOL
      ? [item]
      : [],
  );
  return calls.length === 0 ? null : <ToolCalls calls={calls} />;
}
