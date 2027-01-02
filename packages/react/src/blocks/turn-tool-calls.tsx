import { THREAD_POST_REQUEST_TOOL } from "@werft-ai/contracts";
import type { JSX } from "react";

import { useSessionEvents, useSessionTurns } from "../sessions.ts";
import { chatItems } from "./session-chat.tsx";
import { cutTurnWords } from "./session-steps.ts";
import { ToolCalls } from "./session-tool-calls.tsx";
import { useBlockText } from "./text.ts";

export interface TurnToolCallsProps {
  readonly sessionId: string;
  /** Unset, the newest turn's. */
  readonly turnId?: string | undefined;
}

/**
 * What the session's own screen shows of one turn, for a place outside that
 * session. It reads the session as the viewer: one who may not see the
 * session is shown nothing.
 */
function useTurnItems({ sessionId, turnId }: TurnToolCallsProps) {
  const { formatMessage } = useBlockText();
  const { events } = useSessionEvents(sessionId, true);
  const turns = useSessionTurns(sessionId, true).data?.items;
  const shown = turnId ?? turns?.at(-1)?.turn_id;
  if (shown === undefined) return [];
  return chatItems(
    events.filter((frame) => frame.turnId === shown),
    turns?.filter((turn) => turn.turn_id === shown),
    formatMessage,
  );
}

/**
 * What one turn did with its tools. A post it asked to make is left out: it
 * is asked about where it goes.
 */
export function TurnToolCalls(props: TurnToolCallsProps): JSX.Element | null {
  const calls = useTurnItems(props).flatMap((item) =>
    item.kind === "tool" && item.name !== THREAD_POST_REQUEST_TOOL
      ? [item]
      : [],
  );
  return calls.length === 0 ? null : <ToolCalls calls={calls} />;
}

/** Why one turn gave no answer; nothing where its session does not say. */
export function TurnFailure(props: TurnToolCallsProps): JSX.Element | null {
  const { t } = useBlockText();
  const items = useTurnItems(props);
  const why =
    items
      .map((item) =>
        item.kind === "cut"
          ? cutTurnWords(item.turn, t)
          : item.kind === "overQuota"
            ? t("session.chat.workspaceQuotaExceeded")
            : item.kind === "reply" && item.error
              ? item.text
              : "",
      )
      .filter(Boolean)
      .at(-1) ??
    // What held it is said as a line of the session's.
    items.filter((item) => item.kind === "notice").at(-1)?.text;
  return why === undefined ? null : (
    <p className="m-0 min-w-0 whitespace-pre-line text-body wrap-anywhere">
      {why}
    </p>
  );
}
