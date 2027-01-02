import {
  Navigate,
  useLocation,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import type { ApiError } from "@werft-ai/client";
import { useSession } from "@werft-ai/react";
import {
  type SessionActionProps,
  SessionDetail,
  type SessionDetailProps,
} from "@werft-ai/react/blocks";
import { sessionStateName } from "@werft-ai/react/components";
import { Fragment, type ReactNode, useMemo, useState } from "react";
import { useDmAgent } from "../api/dm-agent.ts";
import { useMe } from "../auth/guard.tsx";
import {
  budgetZeroRefusal,
  useBudgetZeroOnSession,
} from "../components/budget-zero.tsx";
import { useConversationActs } from "../components/conversation-menu.tsx";
import { DockerGuide } from "../components/docker-guide.tsx";
import { useListBefore } from "../components/list-before.tsx";
import { NoApproverAdminsLink } from "../components/no-approver-admins-link.tsx";
import { HiddenSession } from "../components/own-conversation-hiding.tsx";
import { usePhoneHeaderSlot } from "../components/phone-header-slot.tsx";
import { reasonCode, reasonKey } from "../components/refusal.ts";
import { useBackAfterLong } from "../components/session-seen.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider } from "../components/toast.tsx";
import { useOpened } from "../components/window-steps.tsx";
import { errorKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import { scheduleText } from "./agent-detail/routines.tsx";
import { useDmThread } from "./dm-talk-data.ts";
import { useCardsUnderAnswers } from "./routine-cards.tsx";
import { SessionAddressAsk } from "./session-address-ask.tsx";
import { AdminStopNotice } from "./session-admin-stop.tsx";
import {
  useAgentStopOnSession,
  useControlReason,
  viewOnlyReason,
} from "./session-agent-stop.tsx";
import { CarryFoot, carryOnItem } from "./session-carry.tsx";
import { useSessionEmergencyStop } from "./session-emergency-stop.tsx";
import { SessionOutputsPanel } from "./session-outputs.tsx";
import { useSessionOwnAccount } from "./session-own-account.tsx";
import { useRefusedUnderAnswers } from "./session-refused-addresses.tsx";
import { SessionShareAction } from "./session-share-change.tsx";
import {
  SessionPlace,
  SessionTaskClosed,
  SessionTaskNotice,
} from "./session-task.tsx";
import { useSessionWatching } from "./session-watching.tsx";
import { loadError, sessionSearch, useUnavailable } from "./sessions.tsx";
import {
  hasTeamTalk,
  useSessionConversation,
  useTeamTalk,
} from "./team-talk-data.ts";

const SESSION_REFUSALS = {
  terminated: "session.adminStop.refused",
  agent_deleted: "session.agentDeleted",
  restricted_by_policy: "guard.restricted",
  share_view_only: "session.viewOnly.refused",
} as const;

/** Why the server refused what the reader did in a session, in their words. */
export const sessionRefusal = (t: Translate, error: ApiError): string =>
  reasonCode(error) === "agent_budget_zero"
    ? budgetZeroRefusal(t)
    : t(reasonKey(error, SESSION_REFUSALS) ?? errorKey(error.code));

/**
 * What a session's chat needs of the console, on its own screen or as a thread
 * beside a conversation. `agentNotices` say what holds the agent itself, which
 * a conversation with it says over both. `stop` is the session's emergency
 * stop: its notice and its dialog are the caller's to place. `session` is what
 * was read of it for these.
 */
export function useSessionChatProps(id: string): {
  readonly session: ReturnType<typeof useSession>["data"];
  readonly chat: Omit<SessionDetailProps, "loading">;
  readonly agentNotices: ReactNode;
  readonly stop: ReturnType<typeof useSessionEmergencyStop>;
} {
  const { t, locale } = useI18n();
  const unavailable = useUnavailable();
  const agentStop = useAgentStopOnSession(id);
  const budgetZero = useBudgetZeroOnSession(id);
  const watching = useSessionWatching(id);
  // Interrupting is not among them: whoever may write may also stop a turn.
  const session = useSession(id).data;
  const stop = useSessionEmergencyStop(session);
  const control = useControlReason(session);
  const { underAnswers: refused, ...offers } = useRefusedUnderAnswers(
    session?.id,
  );
  const cards = useCardsUnderAnswers(session?.id);
  const ownAccount = useSessionOwnAccount(
    session?.id,
    session?.channel === "slack"
      ? { channel: session.slack_channel?.name ?? null }
      : null,
    session !== undefined && sessionStateName(session) === "idle",
  );
  const own = ownAccount.underAnswers;
  const underAnswers = useMemo(
    () =>
      new Map(
        [...new Set([...own.keys(), ...cards.keys(), ...refused.keys()])].map(
          (turnId) => [
            turnId,
            <Fragment key={turnId}>
              {own.get(turnId)}
              {cards.get(turnId)}
              {refused.get(turnId)}
            </Fragment>,
          ],
        ),
      ),
    [own, cards, refused],
  );
  const viewOnly = viewOnlyReason(t, session);
  const why = viewOnly ?? control;
  const withheld: SessionActionProps["unavailable"] = {
    ...(session?.controllable === false && why
      ? { pause: why, resume: why, restart: why, terminate: why, recover: why }
      : {}),
    // Whoever started it still stops it, and does nothing more.
    ...(viewOnly && {
      send:
        session?.controllable === false ? viewOnly : t("session.viewOnly.send"),
      resume: viewOnly,
      restart: viewOnly,
      recover: viewOnly,
    }),
    ...(viewOnly && session?.controllable === false && { interrupt: viewOnly }),
  };
  const principal = useMe()?.principal;
  // What a link to one of the session's requests carries after `#request=`.
  const requestId = useLocation({
    select: ({ hash }) =>
      new URLSearchParams(hash.replace(/^#/, "")).get("request") ?? undefined,
  });
  return {
    session,
    stop,
    agentNotices: (
      <>
        {agentStop.notice}
        {budgetZero.notice}
      </>
    ),
    chat: {
      id,
      routineSchedule: ({ schedule, time_zone }) =>
        scheduleText(t, locale, schedule, time_zone),
      budgetLink: budgetZero.link,
      setsBudget: budgetZero.sets,
      budgetZeroSaid: budgetZero.said,
      requestId,
      viewerUserId: principal?.kind === "user" ? principal.id : undefined,
      renderError: loadError,
      hidden: (notFound) => (
        <HiddenSession sessionId={id} notFound={notFound} />
      ),
      finishedNote: (one) => <SessionTaskClosed session={one} />,
      watching,
      carryOn: (one) => <CarryFoot session={one} />,
      noApproverAction: ({ agent }) =>
        agent ? <NoApproverAdminsLink agentId={agent.id} /> : null,
      addressAsk: (ask) =>
        session?.agent ? (
          <SessionAddressAsk
            sessionId={id}
            agentId={session.agent.id}
            ask={ask}
            over={session.admission_state === "closed"}
            {...offers}
          />
        ) : null,
      underAnswers,
      asks: ownAccount.asks,
      hostState: ownAccount.hostState,
      unavailable: {
        ...budgetZero.unavailable,
        ...agentStop.unavailable,
        ...stop.unavailable,
        ...withheld,
        ...unavailable,
      },
      refusal: (error) => sessionRefusal(t, error),
    },
  };
}

/**
 * A session at its own address. The work of a conversation the reader is in
 * opens there, as its thread, while that conversation opens; an address that
 * names a tab asks for the session's details.
 */
export function SessionDetailScreen() {
  const { id } = useParams({ from: "/authed/sessions/$id" });
  const { tab } = sessionSearch(useSearch({ from: "/authed/sessions/$id" }));
  const before = useListBefore();
  // Held as the session was opened: once the address moves on, that list is no
  // longer the page before.
  const [opened, setOpened] = useState({
    id,
    listBefore: before,
    drawn: false,
  });
  if (opened.id !== id) setOpened({ id, listBefore: before, drawn: false });
  const { listBefore } = opened;
  const { data: session, isPending: reading } = useSession(id);
  const agentId = tab === undefined ? (session?.agent?.id ?? null) : null;
  const ownId = session?.parent_conversation_id ? agentId : null;
  const thread = useDmThread(ownId, { sessionId: id });
  const talk = useDmAgent(agentId ?? "", agentId !== null);
  const own = Boolean(thread.data && (talk.agent || talk.assistant));
  const mayBeTeams =
    !own && talk.agent !== undefined && hasTeamTalk(talk.agent);
  const around = useSessionConversation(id, mayBeTeams);
  const place = around.data?.conversation;
  const teams =
    mayBeTeams &&
    place !== undefined &&
    place !== null &&
    place.kind !== "dm" &&
    place.agent_id === agentId;
  // Closed to the reader, the talk would send them back here.
  const team = useTeamTalk(agentId ?? "", teams);
  const finding =
    agentId !== null &&
    (talk.pending ||
      (ownId !== null && thread.isPending) ||
      (mayBeTeams && around.isPending) ||
      (teams && team.isPending));
  // Once drawn here the session stays: a read that failed is pending again
  // when what is drawn asks for it.
  if (finding && !(opened.id === id && opened.drawn))
    return <StatusScreen kind="loading" />;
  const inTeams = teams && Boolean(team.data?.pages[0]);
  if (agentId !== null && (own || inTeams))
    return (
      <Navigate
        to="/dm/$agentId"
        params={{ agentId }}
        search={
          own && thread.data
            ? { topic: thread.data.id }
            : { tab: "team", session: id }
        }
        hash={true}
        state={listBefore === null ? {} : { listBefore }}
        replace
      />
    );
  if (!reading && opened.id === id && !opened.drawn)
    setOpened({ ...opened, drawn: true });
  return <SessionScreen id={id} />;
}

function SessionScreen({ id }: { readonly id: string }) {
  const { t } = useI18n();
  const { tab } = sessionSearch(useSearch({ from: "/authed/sessions/$id" }));
  const navigate = useNavigate({ from: "/sessions/$id" });
  const {
    session: current,
    chat,
    agentNotices,
    stop,
  } = useSessionChatProps(id);
  const hiding = useConversationActs(id, {
    leave: () => navigate({ to: "/my-sessions" }),
  });
  const phoneHeaderSlot = usePhoneHeaderSlot();
  const longAway = useBackAfterLong(id);
  const info = useOpened("panel");
  return (
    // The screen fills the shell's main area, so the chat reaches the bottom.
    <div className="flex flex-1 flex-col">
      <ToastProvider dismissLabel={t("common.dismiss")}>
        <SessionDetail
          {...chat}
          longAway={longAway}
          phoneHeaderSlot={phoneHeaderSlot}
          tab={tab}
          onTabChange={(next) =>
            void navigate({
              search: (rest) => ({ ...rest, tab: next }),
              replace: true,
            })
          }
          loading={<StatusScreen kind="loading" />}
          panelOpen={info.open}
          onPanelOpenChange={info.setOpen}
          panel={(session, report) => (
            <SessionOutputsPanel session={session} onSummary={report} />
          )}
          notice={(session) => (
            <>
              {session ? stop.notice : null}
              {agentNotices}
              {session ? <AdminStopNotice session={session} /> : null}
              {session ? <SessionTaskNotice session={session} /> : null}
            </>
          )}
          menu={{
            beforeEnd: carryOnItem(current),
            items: hiding.items,
            adminItems:
              hiding.adminItems || stop.item
                ? (close) => (
                    <>
                      {hiding.adminItems?.(close)}
                      {stop.item?.(close)}
                    </>
                  )
                : undefined,
          }}
          info={(session) => <SessionPlace session={session} />}
          shareAction={(session, share) => (
            <SessionShareAction session={session} share={share} />
          )}
          dockerGuide={<DockerGuide />}
        />
        {stop.dialog}
        {hiding.dialog}
      </ToastProvider>
    </div>
  );
}
