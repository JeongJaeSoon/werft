import { useQuery } from "@tanstack/react-query";
import type { AgentDetail, SessionDetail } from "@werft-ai/contracts";
import { ENDED_ADMISSION_STATES } from "@werft-ai/core";
import { useSession, useSessionControl, useWerft } from "@werft-ai/react";
import type { SessionActionProps } from "@werft-ai/react/blocks";
import {
  Alert,
  AlertDescription,
  Button,
  formatTableDateTime,
  RefusalNote,
  Text,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import { agentQuery } from "../api/queries.ts";
import { useScopeReason } from "../auth/guard.tsx";
import { errorKey, isolatedLine, useI18n } from "../i18n/i18n.tsx";
import { SessionStopBand } from "./session-stop-band.tsx";

/**
 * `held`: the session's agent is emergency-stopped, so the session takes no
 * message or resume. `lifted`: the agent is on again and the session is still
 * paused by the stop, never while a stop the server reads (a channel's, the
 * workspace's) still holds it. A server that
 * names the agent stop that paused it says so for a Slack session too; an
 * older one is read as before: only an agent's stop pauses a session that did
 * not come from Slack.
 */
export function agentStopOnSession(
  session: SessionDetail | undefined,
  agent: AgentDetail | undefined,
): "held" | "lifted" | null {
  if (!session || !agent || agent.agent.status === "archived") return null;
  if (ENDED_ADMISSION_STATES.includes(session.admission_state)) return null;
  if (agent.agent.emergency_stop) return "held";
  return session.admission_state === "paused" &&
    session.pause_reason === "emergency_stopped" &&
    session.emergency_stopped !== true &&
    !session.emergency_stop_binding_id &&
    (session.agent_emergency_stop != null || session.channel !== "slack")
    ? "lifted"
    : null;
}

type Translate = ReturnType<typeof useI18n>["t"];
type StopRecord = {
  readonly stopped_by: { readonly name: string } | null;
  readonly reason: string | null;
};

/** "Emergency stop · who · when · Reason: why", without who when none is named. */
function stopLine(t: Translate, stop: StopRecord, at: string) {
  // Withheld from a reader who may not read the agent: when alone.
  if (stop.reason === null) return t("agent.estop.sessionLineAt", { at });
  return stop.stopped_by
    ? isolatedLine(t("agent.estop.sessionLine", { at }), {
        who: stop.stopped_by.name,
        reason: stop.reason,
      })
    : isolatedLine(t("agent.estop.sessionLineUnknown", { at }), {
        reason: stop.reason,
      });
}

/**
 * Why the viewer may not control the session. A server that does not say
 * whether they may leaves it to its answer.
 */
export function useControlReason(
  session: SessionDetail | undefined,
): string | undefined {
  const { t } = useI18n();
  const scope = useScopeReason("sessions:control");
  return (
    scope ??
    (session?.controllable === false ? t("session.controlWithheld") : undefined)
  );
}

/**
 * Why the reader only views the session, where they do. Its starter, who
 * alone still stops it, does so only for what it has read.
 */
export const viewOnlyReason = (
  t: Translate,
  session: Pick<SessionDetail, "view_only" | "controllable"> | undefined,
): string | undefined =>
  session?.view_only !== true
    ? undefined
    : t(
        session.controllable === false
          ? "session.viewOnly.shared"
          : "session.viewOnly.control",
      );

/** The way on once the agent is on again: resume the session here. */
function ResumeAction({ session }: { readonly session: SessionDetail }) {
  const { id, revision } = session;
  const { t } = useI18n();
  const withheld = useControlReason(session);
  // Whoever started it may still stop it, and not have it go on.
  const reason = viewOnlyReason(t, session) ?? withheld;
  const control = useSessionControl(id);
  const whyId = `agent-on-why-${id}`;
  return (
    <>
      {reason === undefined ? null : (
        <Text as="span" variant="meta" id={whyId}>
          {reason}
        </Text>
      )}
      <Button
        type="button"
        size="sm"
        disabled={reason !== undefined || control.isPending}
        aria-describedby={reason === undefined ? undefined : whyId}
        once={true}
        onClick={() =>
          control.mutate({
            action: "resume",
            body: { expected_revision: revision },
          })
        }
      >
        {t("session.control.resume")}
      </Button>
      {control.error ? (
        <RefusalNote>{t(errorKey(control.error.code))}</RefusalNote>
      ) : null}
    </>
  );
}

/**
 * The session's band and its withheld actions while an emergency stop of its
 * agent, or of its agent in a Slack channel, holds. The agent is the read the session's head makes for its link,
 * never asked for again here. One the viewer may not read (404, or none on the session) leaves the session's
 * own word on the stop: when, in a band with no way on.
 */
export function useAgentStopOnSession(id: string): {
  readonly notice: ReactNode;
  readonly unavailable: SessionActionProps["unavailable"];
} {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const session = useSession(id).data;
  const agentId = session?.agent?.id;
  const agentRead = useQuery({
    ...agentQuery(client, agentId ?? ""),
    enabled: false,
  });
  const agent = agentRead.data;
  const state = agentStopOnSession(session, agent);
  const stop = agent?.agent.emergency_stop;
  const why = t("agent.estop.sessionWhy");
  // Only a session with a checkpoint is paused by the stop; one without takes
  // messages again as soon as the agent is on. The long word on that sits
  // under the composer it switches off.
  const paused =
    session?.admission_state === "paused" ||
    session?.admission_state === "pausing";
  // The agent's own stop, which the session names to a reader who may not read
  // the agent; not a channel's, which has other words for the way on.
  const told = session?.agent_emergency_stop;
  const off =
    state === "held" || (told && !agent)
      ? t(paused ? "agent.estop.sessionOff" : "agent.estop.sessionOffOpen")
      : why;
  const now = Date.now();
  if (
    session?.agent?.archived &&
    !ENDED_ADMISSION_STATES.includes(session.admission_state)
  ) {
    const deleted = t("session.agentDeleted");
    return {
      notice: (
        <Alert data-status="agent-deleted">
          <AlertDescription>{deleted}</AlertDescription>
        </Alert>
      ),
      unavailable: {
        send: deleted,
        pause: deleted,
        restart: deleted,
        resume: deleted,
      },
    };
  }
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
    const at = formatTableDateTime(stop.stopped_at, locale, { now });
    const whyId = `agent-stop-why-${id}`;
    return {
      notice: (
        <SessionStopBand
          data-status="agent-emergency-stopped"
          title={t("agent.estop.noticeText")}
          meta={stopLine(t, stop, at)}
          // A paused session's one way on, shown off until the agent is on.
          action={
            <>
              <Text
                as="span"
                variant="meta"
                id={whyId}
                className="text-muted-foreground"
              >
                {why}
              </Text>
              {paused ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="border-border-strong"
                  disabled={true}
                  aria-describedby={whyId}
                >
                  {t("session.control.resume")}
                </Button>
              ) : null}
            </>
          }
        />
      ),
      unavailable: refused,
    };
  }
  if (state === "lifted" && told && session) {
    return {
      notice: (
        <SessionStopBand
          data-status="agent-on-again"
          title={t("agent.estop.noticeText")}
          meta={stopLine(
            t,
            told,
            formatTableDateTime(told.stopped_at, locale, { now }),
          )}
          action={<ResumeAction session={session} />}
        />
      ),
      // Said under the composer it leaves off until the session goes on.
      unavailable: { send: t("agent.estop.sessionOffOn") },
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
  const channel = session?.emergency_stop_channel;
  // Lifting the channel's stop is the way on only where it alone holds.
  const alone = session?.emergency_stop_channel_only === true;
  const agentUnread = agentId === undefined || agentRead.isError;
  if (
    state !== "held" &&
    channel &&
    (alone || !(told && agentUnread)) &&
    !ENDED_ADMISSION_STATES.includes(session.admission_state)
  ) {
    const inChannel = t("agent.estop.channelWhy");
    return {
      notice: (
        <SessionStopBand
          data-status="channel-emergency-stopped"
          title={
            channel.name === null
              ? t("agent.estop.channelPrivate")
              : isolatedLine(t("agent.estop.channel"), {
                  channel: channel.name,
                })
          }
          meta={t(
            alone
              ? paused
                ? "agent.estop.channelOff"
                : "agent.estop.channelOffOpen"
              : paused
                ? "agent.estop.channelOthers"
                : "agent.estop.channelOthersOpen",
          )}
        />
      ),
      unavailable: {
        send: inChannel,
        pause: inChannel,
        restart: inChannel,
        resume: inChannel,
      },
    };
  }
  if (told && agentUnread) {
    // Read off the session, as the agent is not theirs to read. A server
    // older than the field says neither, and the band claims neither.
    const onAgain =
      session?.admission_state === "paused" &&
      session.emergency_stopped === false;
    return {
      notice: (
        <SessionStopBand
          data-status="agent-stop-told"
          title={t(onAgain ? "agent.estop.onAgain" : "agent.estop.noticeText")}
          meta={stopLine(
            t,
            told,
            formatTableDateTime(told.stopped_at, locale, { now }),
          )}
        />
      ),
      unavailable: onAgain
        ? { send: t("agent.estop.sessionOffTold") }
        : refused,
    };
  }
  return { notice: null, unavailable: refused };
}
