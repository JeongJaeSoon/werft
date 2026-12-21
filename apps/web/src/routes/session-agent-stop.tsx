import { useQuery } from "@tanstack/react-query";
import type { AgentDetail, SessionDetail } from "@werft-ai/contracts";
import { useSession, useWerft } from "@werft-ai/react";
import type { SessionActionProps } from "@werft-ai/react/blocks";
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button,
  formatTableDateTime,
  Text,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import { agentQuery } from "../api/queries.ts";
import { isolatedLine, useI18n } from "../i18n/i18n.tsx";

const ENDED = new Set(["stopping", "stopped", "closing", "closed"]);

/**
 * `held`: the session's agent is emergency-stopped, so the session takes no
 * message or resume. `lifted`: the agent is on again and the session is still
 * paused by the stop. Only an agent's stop pauses a session that did not come
 * from Slack (a channel's stop pauses that channel's), so `lifted` is read
 * only there, and never while a channel's stop holds the session.
 */
export function agentStopOnSession(
  session: SessionDetail | undefined,
  agent: AgentDetail | undefined,
): "held" | "lifted" | null {
  if (!session || !agent || agent.agent.status === "archived") return null;
  if (ENDED.has(session.admission_state)) return null;
  if (agent.agent.emergency_stop) return "held";
  return session.admission_state === "paused" &&
    session.pause_reason === "emergency_stopped" &&
    !session.emergency_stop_binding_id &&
    session.channel !== "slack"
    ? "lifted"
    : null;
}

/**
 * The session's band and its withheld actions while its agent's emergency
 * stop holds. The agent is the read the page already makes for its link; one
 * the viewer may not read (404) shows nothing.
 */
export function useAgentStopOnSession(id: string): {
  readonly notice: ReactNode;
  readonly unavailable: SessionActionProps["unavailable"];
} {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const session = useSession(id).data;
  const agentId = session?.agent?.id;
  const agent = useQuery({
    ...agentQuery(client, agentId ?? ""),
    enabled: agentId !== undefined,
  }).data;
  const state = agentStopOnSession(session, agent);
  const stop = agent?.agent.emergency_stop;
  const why = t("agent.estop.sessionWhy");
  // Only a session with a checkpoint is paused by the stop; one without takes
  // messages again as soon as the agent is on. The long word on that sits
  // under the composer it switches off.
  const paused =
    session?.admission_state === "paused" ||
    session?.admission_state === "pausing";
  const off =
    state === "held"
      ? t(paused ? "agent.estop.sessionOff" : "agent.estop.sessionOffOpen")
      : why;
  // The server's own read of the stop, of the agent or of it in a channel,
  // holds without the agent read. The server refuses a message, resume,
  // start_fresh and retry_restore while it holds; pause and restart it still
  // takes, but they have no use during a stop, so they are drawn off too.
  // Terminate is never withheld, and no `control` reason may be set: it would
  // switch off every command that has no key of its own.
  const refused =
    session?.emergency_stopped === true || state === "held"
      ? { send: off, pause: why, restart: why, resume: why }
      : {};
  if (state === "held" && stop && session) {
    const at = formatTableDateTime(stop.stopped_at, locale);
    const whyId = `agent-stop-why-${id}`;
    return {
      notice: (
        <Alert variant="red" data-status="agent-emergency-stopped">
          <AlertTitle>{t("agent.estop.noticeText")}</AlertTitle>
          <AlertDescription className="[overflow-wrap:anywhere]">
            {stop.stopped_by
              ? isolatedLine(t("agent.estop.sessionLine", { at }), {
                  who: stop.stopped_by.name,
                  reason: stop.reason,
                })
              : isolatedLine(t("agent.estop.sessionLineUnknown", { at }), {
                  reason: stop.reason,
                })}
          </AlertDescription>
          {/* The one way on, shown off until the agent is on again. */}
          <AlertActions>
            <Text as="span" variant="meta" id={whyId}>
              {why}
            </Text>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={true}
              aria-describedby={whyId}
            >
              {t("session.control.resume")}
            </Button>
          </AlertActions>
        </Alert>
      ),
      unavailable: refused,
    };
  }
  if (state === "lifted") {
    return {
      notice: (
        <Alert variant="blue" data-status="agent-on-again">
          <AlertDescription>{t("agent.estop.sessionOffOn")}</AlertDescription>
        </Alert>
      ),
      unavailable: {},
    };
  }
  return { notice: null, unavailable: refused };
}
