import {
  type ContinueRefusal,
  type PendingRequest,
  TURN_WORKER_GONE_REASON,
  type TurnNotice,
  type TurnSummary,
} from "@werft-ai/contracts";
import type { SessionState } from "@werft-ai/contracts/session-state";
import {
  ChatNotice,
  cn,
  REQUEST_ANSWER_LINK,
  RequestMark,
  RequestNotice,
  RequestStack,
} from "@werft-ai/ui";
import { Fragment, type ReactNode, useId } from "react";
import { useWerft } from "../provider.tsx";
import { cutTurnNotes, cutTurnWords } from "./session-steps.ts";
import { useBlockText } from "./text.ts";

const cutOffOf = (turn: TurnSummary) =>
  turn.notices?.find(({ name }) => name === "cut_off");

const CAME_TO = {
  finished: "session.notice.finished",
  broke_off: "session.notice.brokeOff",
} as const;

/**
 * Whether a cut-off turn still asks to be carried on. A server from before
 * the field says nothing, and refuses a press that comes too late.
 */
export const cutTurnAsks = (turn: TurnSummary): boolean =>
  (cutOffOf(turn)?.standing ?? "up") === "up";

const NO_CONTINUE = {
  writer_unnamed: "session.refused.note.writer_unnamed",
  source_edited: "session.refused.note.source_edited",
  source_deleted: "session.notice.noContinue.source_deleted",
  context_restarted: "session.notice.noContinue.context_restarted",
  agent_budget_zero: "session.notice.noContinue.agent_budget_zero",
  agent_deleted: "session.notice.noContinue.agent_deleted",
  emergency_stopped: "session.notice.noContinue.emergency_stopped",
  requester_inactive: "session.refused.requester_inactive",
  checkpoint_unavailable: "session.refused.CHECKPOINT_UNAVAILABLE",
} as const satisfies Record<Exclude<ContinueRefusal, "handed_work">, string>;

/**
 * Why the reader cannot carry a cut-off turn on, as a message key; null when
 * they can. Undefined where nothing is to be said of it: a server from before
 * the field tells only the turns with a writer apart.
 */
export function noContinueWords(
  turn: TurnSummary,
  { agent_hidden }: { readonly agent_hidden: boolean },
) {
  const why = turn.continue_refused;
  if (why === undefined) {
    return turn.created_by?.display_name ? null : undefined;
  }
  // The session says whose work it is in the place of the message box.
  if (why === "handed_work") return undefined;
  if (agent_hidden) return "session.notice.noContinue.agent_private";
  if (why === null) return null;
  return why in NO_CONTINUE
    ? NO_CONTINUE[why as keyof typeof NO_CONTINUE]
    : "session.notice.noContinue";
}

/** Where a turn was cut off, once nobody is asked to carry it on. */
export function CutTurnLine({
  turn,
  time,
}: {
  readonly turn: TurnSummary;
  readonly time: ReactNode;
}) {
  const { t, locale } = useBlockText();
  const lost = cutTurnNotes(
    {
      workerGone: turn.terminal_reason === TURN_WORKER_GONE_REASON,
      outside: turn.may_have_reached_outside,
      goesOn: false,
    },
    t,
    locale,
  );
  const cut = cutOffOf(turn);
  const wentOn = cut?.standing === "went_on";
  return (
    <ChatNotice
      data-slot="session-cut"
      mark={<RequestMark of={wentOn ? "told" : "ended"} />}
      time={time}
      detail={
        <>
          {lost ? <p className="m-0">{lost}</p> : null}
          {wentOn ? (
            <p className="m-0">
              {t(cut.came_to ? CAME_TO[cut.came_to] : "session.notice.wentOn")}
            </p>
          ) : null}
        </>
      }
    >
      {cutTurnWords(turn, t)}
    </ChatNotice>
  );
}

/** The accounts of the reader's own that are asked for, each once. */
export const accountsAsked = (
  turns: readonly TurnSummary[] | undefined,
): readonly TurnNotice[] => [
  ...new Map(
    (turns ?? [])
      .flatMap((turn) => turn.notices ?? [])
      .filter((notice) => notice.server !== undefined)
      .map((notice) => [notice.server, notice]),
  ).values(),
];

/** A card of the host's that waits on the viewer: a `RequestNotice`. */
export type HostAsk = {
  readonly key: string;
  /** Its title, for a screen reader as it comes. */
  readonly title: string;
  readonly card: ReactNode;
  /** What it asks about is the last thing in the conversation, to be read. */
  readonly readsAbove?: boolean;
};

/** What the host knows a session at rest to be at. */
export type HostState = {
  readonly state: SessionState;
  /** In the reader's words. */
  readonly words: string;
};

/**
 * What waits on the reader over the message box besides the requests: a turn
 * cut off, with `goOn` to carry it on or `stays`, why nobody can, accounts
 * of their own to connect, and what the host asks them.
 */
export function StandingNotices({
  cut,
  goOn,
  stays,
  accounts,
  asks,
  alone,
  joined,
}: {
  readonly cut: TurnSummary | undefined;
  readonly goOn: ReactNode;
  readonly stays: string | null;
  readonly accounts: readonly TurnNotice[];
  readonly asks: readonly HostAsk[];
  /** Nobody else sees the session, so nothing in it is for them alone. */
  readonly alone: boolean;
  /** The message box stands right under it. */
  readonly joined: boolean;
}) {
  const { t, locale } = useBlockText();
  const { renderLink } = useWerft();
  const id = useId();
  const cutTitle = t("session.event.workerGone");
  const accountTitle = (notice: TurnNotice) =>
    t("session.notice.account", { server: notice.server ?? "" });
  const cards = [
    ...(cut === undefined
      ? []
      : [
          <RequestNotice
            key="cut"
            rowId={`${id}-cut`}
            mark="ended"
            title={cutTitle}
            answer={goOn}
          >
            <CutTurnFacts turn={cut} goesOn={stays === null} />
            {stays === null ? null : <p className="m-0">{stays}</p>}
          </RequestNotice>,
        ]),
    ...accounts.map((notice) => (
      <RequestNotice
        key={notice.server}
        rowId={`${id}-${notice.server}`}
        mark="mine"
        title={accountTitle(notice)}
        onlyYou={alone ? undefined : t("session.notice.onlyYou")}
        answer={renderLink({
          to: "account",
          id: "linked-accounts",
          className: cn(REQUEST_ANSWER_LINK),
          children: t("session.record.ownAccount.open"),
        })}
      >
        {t(
          notice.name === "reconnect_account"
            ? "session.notice.account.reconnect"
            : "session.notice.account.connect",
        )}
      </RequestNotice>
    )),
    ...asks.map(({ key, card }) => <Fragment key={key}>{card}</Fragment>),
  ];
  return (
    <>
      <output className="sr-only">
        {[
          ...(cut === undefined ? [] : [cutTitle]),
          ...accounts.map(accountTitle),
          ...asks.map(({ title }) => title),
        ].join(locale === "ja" ? "" : " ")}
      </output>
      {cards.length === 0 ? null : (
        <RequestStack
          data-slot="session-notices"
          joined={joined}
          className={joined ? undefined : "mb-2"}
        >
          <div className="divide-y">{cards}</div>
        </RequestStack>
      )}
    </>
  );
}

/** Why a turn was cut off and what to know of it, under the card's title. */
function CutTurnFacts({
  turn,
  goesOn,
}: {
  readonly turn: TurnSummary;
  readonly goesOn: boolean;
}) {
  const { t, locale } = useBlockText();
  const gone = turn.terminal_reason === TURN_WORKER_GONE_REASON;
  const notes = cutTurnNotes(
    {
      workerGone: gone,
      outside: turn.may_have_reached_outside,
      goesOn,
    },
    t,
    locale,
  );
  const words = cutTurnWords(turn, t);
  return (
    <>
      {gone ? null : (
        <p className="m-0">
          {/* The title has said the first of these words. */}
          {words === t("session.event.workerOwnershipLost")
            ? t("session.notice.cutLost")
            : words}
        </p>
      )}
      {notes ? <p className="m-0">{notes}</p> : null}
    </>
  );
}

const CLOSED_BY = {
  agent_emergency_stopped: "session.pending.closedEmergencyStop",
  workspace_emergency_stopped: "session.pending.closedWorkspaceEmergencyStop",
  agent_deleted: "session.pending.closedAgentDeleted",
  conversation_hidden: "session.pending.closedConversationHidden",
  managing_team_changed: "session.pending.closedTeamChanged",
} as const satisfies Record<
  NonNullable<PendingRequest["closed_reason"]>,
  string
>;

/**
 * The session's requests closed unanswered and kept on it; none takes an
 * answer. Each says why by its `closed_reason` alone: its `state` still reads
 * as it was before it closed.
 */
export function ClosedRequests({
  items,
}: {
  readonly items: readonly PendingRequest[] | undefined;
}) {
  const { t } = useBlockText();
  if (items === undefined || items.length === 0) return null;
  return (
    <ul
      data-slot="closed-requests"
      className="m-0 flex list-none flex-col gap-2 p-0"
    >
      {items.map((request) => (
        <li key={request.request_id} data-request={request.request_id}>
          <ChatNotice
            mark={<RequestMark of="refused" />}
            detail={
              request.kind === "permission"
                ? t("session.pending.permission", { tool: request.tool })
                : request.questions.map((question) => (
                    <p key={question.question_id} className="m-0">
                      {question.prompt}
                    </p>
                  ))
            }
          >
            {t(
              request.closed_reason === undefined
                ? "session.pending.closed"
                : CLOSED_BY[request.closed_reason],
            )}
          </ChatNotice>
        </li>
      ))}
    </ul>
  );
}
