import { isApiError } from "@werft-ai/client";
import type {
  PendingRequest,
  SessionDetail as SessionDetailData,
  SessionShareView,
  SessionUsageResponse,
} from "@werft-ai/contracts";
import {
  BUDGET_ACCOUNT_EVENT_MESSAGES,
  BUDGET_SHORT_EVENT_MESSAGES,
  CLOSING_ADMISSION_STATES,
  ENDED_ADMISSION_STATES,
  isCutOffTurnReason,
  saveBlockOf,
  TURN_WORKER_DRAINED_REASON,
} from "@werft-ai/contracts";
import {
  Badge,
  Button,
  ChatHead,
  cn,
  DetailLayout,
  DetailPanel,
  DetailPanelRoot,
  DetailPanelTrigger,
  formatTimestamp,
  PageFrame,
  PHONE_QUERY,
  PhoneHeaderButton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Text,
  useMediaQuery,
} from "@werft-ai/ui";
import { ArrowDown, Ban, Lock, PanelRight } from "lucide-react";
import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  AgentFace,
  OPERATIONS_MESSAGES,
  SessionStatusLabel,
  StatusLabel,
  sessionWaitMessage,
  shortSessionId,
  TalkState,
  withWaitPlace,
} from "../components/index.ts";
import {
  CHAT_FRAME,
  CHAT_LAYOUT,
  CHAT_PANEL,
  useFollowEnd,
} from "../components/session/follow-end.ts";
import { useMinute } from "../components/session/use-minute.ts";
import {
  sessionStateName,
  stateSaysAdmission,
} from "../components/status/vocabulary.ts";
import { useKeptFailure } from "../kept-failure.ts";
import {
  EVENT_WINDOW,
  usePendingRequests,
  useRecheckSessionReads,
  useRetryFailedReadsOnStatus,
  useSession,
  useSessionEgressDenials,
  useSessionEvents,
  useSessionHandoffs,
  useSessionRestarts,
  useSessionShare,
  useSessionTurns,
  useSessionUsage,
} from "../sessions.ts";
import { CheckpointTimeline } from "./checkpoint-timeline.tsx";
import { ContinueTurn } from "./continue-turn.tsx";
import { LaunchRecords } from "./launch-records.tsx";
import { requestKeys } from "./request-keys.ts";
import { takesTyped } from "./request-row.tsx";
import {
  focusLost,
  PendingAnswers,
  RecoveryDecisions,
  type SessionActionProps,
  SessionComposer,
  SessionControls,
} from "./session-actions.tsx";
import { SessionCarried } from "./session-carry.tsx";
import {
  SessionChat,
  StreamRestMark,
  sessionEndedAt,
} from "./session-chat.tsx";
import { hasForkLinks, SessionForkGroup } from "./session-forks.tsx";
import {
  FromSaveNote,
  savesGoneOnFrom,
  WaitsForSaveNote,
} from "./session-from-save.tsx";
import { isByAgent } from "./session-handoff-lines.ts";
import {
  goesOn,
  HandedComposer,
  HandedCost,
  HandedTab,
  handedCost,
  wentOnFrom,
} from "./session-handoffs.tsx";
import {
  type RoutineScheduleText,
  SessionHeadLine,
  SessionInfo,
} from "./session-info.tsx";
import {
  blockedReason,
  SessionBlocked,
  SessionProgress,
  SessionStepList,
} from "./session-progress.tsx";
import { SessionRecord } from "./session-record.tsx";
import { RestartLine } from "./session-restart-line.tsx";
import { SessionReturnPanel } from "./session-return.tsx";
import { readSessionSteps, readsDisagree } from "./session-steps.ts";
import {
  ClosedComposer,
  StoppedBeforeAnswer,
  startsOver,
} from "./session-stopped.tsx";
import type { SessionWatching } from "./session-watching.ts";
import { useBlockText } from "./text.ts";
import { instructionOf, SessionBriefs } from "./turn-words.tsx";

export interface SessionDetailProps extends SessionActionProps {
  readonly id: string;
  /** Shown until the session arrives. */
  readonly loading: ReactNode;
  /** The host's words for a read that failed, with the way to ask again. */
  readonly renderError: (error: unknown, retry: () => void) => ReactNode;
  /**
   * Whether the panel is asked for where it has no column. On a phone it
   * covers the screen, so a host with addresses keeps this in the address.
   */
  readonly panelOpen?: boolean | undefined;
  readonly onPanelOpenChange?: ((open: boolean) => void) | undefined;
  /**
   * The host's sections of the outputs tab, such as the session's pull
   * requests and `out/` files. The tab's label counts what `report` was
   * last given; the tab stays mounted while another is picked, so it keeps
   * reading and reporting.
   */
  readonly panel?: (
    session: SessionDetailData,
    report: (summary: SessionOutputsSummary) => void,
  ) => ReactNode;
  /**
   * The side panel's open tab. Absent, what the session handed on when it has
   * by the time it opens, else the outputs.
   */
  readonly tab?: SessionDetailTab | undefined;
  /** A tab was picked; without it the block keeps the choice itself. */
  readonly onTabChange?: ((tab: SessionDetailTab) => void) | undefined;
  /**
   * The phone's header line, where the side panel's button goes instead of
   * beside the title; null or absent where there is none.
   */
  readonly phoneHeaderSlot?: HTMLElement | null | undefined;
  /**
   * The host's notice under the header, such as an admin's stop. It is given
   * undefined when the session is not found for the caller, and drawn under
   * that message.
   */
  readonly notice?: (session: SessionDetailData | undefined) => ReactNode;
  /** The host's menu at the end of the head. */
  readonly menu?: ReactNode;
  /**
   * The host's whole screen for a session an admin hid, which the API says
   * only to one who could see it. It is given the words for one not found.
   */
  readonly hidden?: (notFound: ReactNode) => ReactNode;
  /** The host's section of the details tab, such as a task's closing rules. */
  readonly info?: (session: SessionDetailData) => ReactNode;
  /** Under the chat's line that the session finished: why, and what is left. */
  readonly finishedNote?: (session: SessionDetailData) => ReactNode;
  /** What the session watches, as the host reads it for this viewer. */
  readonly watching?: SessionWatching | undefined;
  /**
   * Drawn after the chat's notice of a request no one may answer: the host's
   * way to where the agent's admins are named, for a viewer who may.
   */
  readonly noApproverAction?: (session: SessionDetailData) => ReactNode;
  /**
   * Drawn after who sees the session, once that is read: the host's way
   * for the session's owner to change it.
   */
  readonly shareAction?: (
    session: SessionDetailData,
    share: SessionShareView,
  ) => ReactNode;
  /**
   * The host's way to go on in a new session: at the `foot`, in the message
   * box's place for one who may only view this one; at the `tab`, among the
   * commands of the details tab.
   */
  readonly carryOn?: (
    session: SessionDetailData,
    at: "foot" | "tab",
  ) => ReactNode;
  /** The host's link to its guide, after the line that a session runs Docker. */
  readonly dockerGuide?: ReactNode;
  /**
   * The host's words for when a routine runs, in the reader's language.
   * Without it the head shows the API's English `schedule_text`.
   */
  readonly routineSchedule?: RoutineScheduleText | undefined;
  /**
   * The host's link to the budget of the session's agent, drawn after a
   * refusal that tells its amounts: only who may read that budget gets them.
   */
  readonly budgetLink?: ReactNode;
  /** The viewer may set that budget; anyone else is told to ask who may. */
  readonly setsBudget?: boolean | undefined;
  /**
   * The host says in `notice` or `unavailable.send` that the agent's monthly
   * budget is 0, so the failed turn and the line over the composer do not
   * repeat it. Without it both say so.
   */
  readonly budgetZeroSaid?: boolean | undefined;
  /**
   * The viewer opened the session after long away from it: the panel over the
   * composer says where the work stands.
   */
  readonly longAway?: boolean | undefined;
  /**
   * The person viewing, by user id. A private session reads as theirs alone
   * only for the person who started it; anyone else who may see it (a key's
   * admin, one who took it over), or a host that does not say, reads it as
   * its creator's.
   */
  readonly viewerUserId?: string | undefined;
}

/** The side panel's tabs; the conversation is always in the middle. */
export type SessionDetailTab = "handoffs" | "outputs" | "activity" | "info";

/** What the outputs tab lists, for its label. */
export interface SessionOutputsSummary {
  /** Undefined until every list has answered: a slow or failed one is not 0. */
  readonly count: number | undefined;
  /**
   * A GitHub refusal is among them: the count's badge turns danger and says
   * so, and with no count the badge's icon says it alone.
   */
  readonly refused: boolean;
}

const notFoundDetails = (error: unknown) =>
  isApiError(error, "NOT_FOUND")
    ? (error.details as {
        readonly reason_code?: unknown;
        readonly cleaned_up_at?: unknown;
      } | null)
    : null;

/**
 * When the cleanup of unused sessions hid it: the API says so on the 404, and
 * only to one who could see the session.
 */
function cleanedUpAt(error: unknown): string | undefined {
  const details = notFoundDetails(error);
  return details?.reason_code === "cleaned_up" &&
    typeof details.cleaned_up_at === "string"
    ? details.cleaned_up_at
    : undefined;
}

export function SessionDetail({
  id,
  loading,
  renderError,
  panel: panelSections,
  panelOpen,
  onPanelOpenChange,
  tab,
  onTabChange,
  phoneHeaderSlot,
  notice,
  menu,
  hidden,
  info,
  finishedNote,
  watching,
  noApproverAction,
  shareAction,
  carryOn,
  dockerGuide,
  routineSchedule,
  budgetLink,
  setsBudget = false,
  budgetZeroSaid = false,
  longAway = false,
  viewerUserId,
  unavailable,
  refusal,
}: SessionDetailProps) {
  const { t, locale } = useBlockText();
  const session = useSession(id);
  const [draft, setDraft] = useState("");
  const [draftFor, setDraftFor] = useState(id);
  // The session whose unanswered request was put in the composer.
  const [filledFor, setFilledFor] = useState<string | null>(null);
  const [ownTab, setOwnTab] = useState(tab);
  const [openedOn, setOpenedOn] = useState<{
    readonly id: string;
    readonly tab: SessionDetailTab;
  } | null>(null);
  // Below the wide layout the panel is a sheet, opened by the head's button.
  const [ownOpen, setOwnOpen] = useState(false);
  const sheetOpen = panelOpen ?? ownOpen;
  const setSheetOpen = onPanelOpenChange ?? setOwnOpen;
  // Kept with the session it came from, so another session's never shows.
  const [reported, setReported] = useState<{
    readonly id: string;
    readonly summary: SessionOutputsSummary;
  } | null>(null);
  const report = useCallback(
    (summary: SessionOutputsSummary) => setReported({ id, summary }),
    [id],
  );
  const summary = reported?.id === id ? reported.summary : undefined;
  const [returnFolded, setReturnFolded] = useState(false);
  const phone = useMediaQuery(PHONE_QUERY, false);
  // Whether the state under the last message is in sight, and whether the
  // conversation has gone under the head.
  const [stateSeen, setStateSeen] = useState(false);
  const [under, setUnder] = useState(false);
  if (draftFor !== id) {
    setDraftFor(id);
    setDraft("");
    setReturnFolded(false);
  }
  const changeTab = onTabChange ?? setOwnTab;
  const lostAccess =
    isApiError(session.error, "NOT_FOUND") ||
    isApiError(session.error, "FORBIDDEN");
  const cleanedUp = cleanedUpAt(session.error);
  const detail = lostAccess ? undefined : session.data;
  const readable = detail !== undefined;
  const usage = useSessionUsage(id, readable);
  const pending = usePendingRequests(id, readable);
  const events = useSessionEvents(id, readable);
  const turns = useSessionTurns(id, readable);
  const restarts = useSessionRestarts(id, readable);
  const handoffs = useSessionHandoffs(id, readable).data;
  const given = handoffs?.given ?? [];
  const received = handoffs?.received ?? undefined;
  // Settled once: work handed on later does not turn the reader's tab.
  if (handoffs && openedOn?.id !== id) {
    setOpenedOn({ id, tab: given.length > 0 ? "handoffs" : "outputs" });
  }
  const picked =
    (onTabChange ? tab : ownTab) ??
    (openedOn?.id === id ? openedOn.tab : "outputs");
  const current =
    picked === "handoffs" && given.length === 0 ? "outputs" : picked;
  const turnItems = turns.data?.items;
  const watched = useMemo<SessionWatching>(
    () => ({
      rows: [],
      reminders: [],
      ...watching,
      continued: new Map([
        ...(watching?.continued ?? []),
        ...wentOnFrom(t, turnItems ?? [], received),
      ]),
    }),
    [watching, turnItems, received, t],
  );
  // When the reader's own restart was: its line in the chat takes the focus.
  const [landedOn, setLandedOn] = useState<string | null>(null);
  // Only those who may read them ask: each read is kept in the audit log.
  const egressDenials = useSessionEgressDenials(
    id,
    detail?.egress_denials_readable === true,
  );
  const share = useSessionShare(id, readable);
  const shareFailure = useKeptFailure(share, id);
  useRetryFailedReadsOnStatus(id, detail?.status);
  useRecheckSessionReads(
    id,
    detail !== undefined &&
      turns.data !== undefined &&
      readsDisagree(detail, turns.data.items),
    detail?.last_event_at,
  );
  // The time of a running turn, or of work handed on, moves on its own.
  const now = useMinute(Boolean(detail?.current_turn_id) || goesOn(given));
  const lapseNow = useLapseClock(pending.data?.items);
  // The event window keeps its length once full, so the newest event's id
  // tells an arrival, not the count.
  const follow = useFollowEnd(
    id,
    `${events.events.at(-1)?.id ?? ""}/${turns.data?.items.length ?? 0}/${pending.data?.items.length ?? 0}`,
  );
  // Ending the session from its stopped notice takes the notice away, and the
  // keyboard with it: the conversation takes it.
  const list = follow.element;
  const noticed = detail?.stopped_before_answer != null;
  useEffect(() => {
    if (!noticed) return;
    return () => {
      if (focusLost(list)) list?.focus({ preventScroll: true });
    };
  }, [noticed, list]);

  if (detail === undefined) {
    const words = session.isPending ? (
      loading
    ) : isApiError(session.error, "NOT_FOUND") ? (
      <>
        <p className="m-0 text-destructive" role="alert">
          {cleanedUp === undefined
            ? t("session.notFound")
            : t("session.cleanedUp", {
                at: formatTimestamp(cleanedUp, locale),
              })}
        </p>
        {notice?.(undefined)}
      </>
    ) : (
      renderError(session.error, () => void session.refetch())
    );
    return (
      <PageFrame>
        {hidden &&
        notFoundDetails(session.error)?.reason_code === "conversation_hidden"
          ? hidden(words)
          : words}
      </PageFrame>
    );
  }
  const working =
    detail.status === "running" ||
    detail.status === "queued" ||
    detail.status === "needs_input";
  // The last turn cut off (a lost lease, an emergency stop), while nothing
  // follows it but input cancelled before it ran:
  // the session rests, but on work cut short, which the head says. The session
  // also says so of a turn held after repeated shutdowns, which no press takes
  // (lostTurnId).
  const last = turns.data?.items
    .filter((turn) => turn.status !== "cancelled")
    .at(-1);
  // One that goes on from its last save says so over the composer instead:
  // nothing of the turn cut off is left to carry on.
  const fromSave = detail.continues_from_save ?? null;
  const lostTurnId =
    fromSave === null &&
    last?.status === "failed" &&
    isCutOffTurnReason(last.terminal_reason)
      ? last.turn_id
      : null;
  const cutOff =
    fromSave === null &&
    detail.status === "idle" &&
    (lostTurnId !== null || detail.last_turn_cut_off);
  // While the platform opens the work again the stored status still reads as
  // rest, so the head says what the line under it says.
  const reopening = blockedReason(t, detail.attention)?.pending === true;
  // Work another agent handed over: a person sends this session nothing, and
  // does not start it again themselves.
  const first = turns.data?.items[0];
  const handedOver =
    received !== undefined || (first !== undefined && isByAgent(first));
  // Whether one of those goes on is its giver's to say: the chat says the cut.
  const saveNoted = handedOver && fromSave?.waits !== true ? null : fromSave;
  const stopped = (!handedOver && detail.stopped_before_answer) || null;
  // Ended, with its worker not yet seen gone: what its last turn came to is
  // not known, so the head does not say how it ended.
  const ending = detail.ending === true;
  // The chat's own notice says why such a session goes no further.
  const said = stopped ? { ...detail, attention: null } : detail;
  // Pressed, and still there to be started over.
  const filled = filledFor === id && startsOver(detail);
  const ownState =
    stopped || ending
      ? "stopped"
      : sessionStateName({
          ...detail,
          // One stopped by an older version still reads as failed.
          ...(fromSave?.waits ? { status: "idle" as const } : {}),
          last_turn_cut_off: cutOff && !reopening,
        });
  // It goes on by itself once the answer is back. Held work waits on a person.
  const state =
    ownState === "idle" && goesOn(given.filter((one) => one.state !== "held"))
      ? "running"
      : ownState;
  // Abandon settles the earliest first, as the server does. Until the turns
  // are read, nobody knows whether one is unknown, so nothing is offered.
  const unknownTurnId =
    turns.data?.items.find((turn) => turn.status === "outcome_unknown")
      ?.turn_id ?? null;
  const requests = pending.data?.items ?? [];
  const listCurrent =
    pending.data !== undefined &&
    pending.dataUpdatedAt >= session.dataUpdatedAt;
  // A viewer who only sees the session through its share has nothing to
  // answer, unless a request says otherwise; a lapsed request takes none,
  // nor does one a newer session read no longer counts.
  const outdated = !listCurrent && detail.pending_request_count === 0;
  // A credential without sessions:approve answers nothing, whoever holds it.
  const canAnswer = unavailable?.answer === undefined;
  const mine = (outdated || !canAnswer ? [] : requests).filter(
    (request) =>
      Date.parse(request.expires_at) > lapseNow &&
      (request.answerable ?? pending.data?.answerable ?? false),
  );
  const steps = turns.data
    ? readSessionSteps({
        session: detail,
        turns: turns.data.items,
        requests,
        events: events.events,
        windowFull: events.events.length >= EVENT_WINDOW,
        now: lapseNow,
        listCurrent,
        turnsCurrent: turns.dataUpdatedAt >= session.dataUpdatedAt,
      })
    : undefined;
  const progress =
    longAway && (working || detail.progress?.waits_for)
      ? detail.progress
      : null;
  // What takes the reader's words, if anything does.
  const onlyViews = detail.view_only === true && detail.controllable === false;
  const viewer =
    detail.view_only === true &&
    !detail.admin_termination &&
    draft === "" &&
    // Whoever started it still stops a turn, from the message box.
    (onlyViews || !working)
      ? carryOn
      : undefined;
  const foot = handedOver
    ? "handed"
    : viewer
      ? "viewer"
      : stopped && !filled
        ? null
        : detail.admission_state === "closed" && draft === ""
          ? "closed"
          : "composer";
  const [only] = mine;
  // The message box answers the one question that waits, where it takes
  // words of the reader's own and the box itself is open.
  const asked =
    foot === "composer" &&
    mine.length === 1 &&
    only?.kind === "question" &&
    takesTyped(only) &&
    unavailable?.send === undefined &&
    (detail.admission_state === "active" ||
      detail.pause_reason === "awaiting_input")
      ? only
      : undefined;
  const joined = foot === "composer" && !saveNoted && requests.length > 0;
  const waiting = pending.data ? (
    <PendingAnswers
      layout="composer"
      typed={asked !== undefined}
      joined={joined}
      sessionId={id}
      items={pending.data.items}
      answerable={pending.data.answerable}
      status={detail.status}
      continueIn={detail.channel === "slack" ? "thread" : "session"}
      showEmpty={false}
      unavailable={unavailable}
      refusal={refusal}
      title={{ id: WAITING_ID, text: t("session.pending") }}
    />
  ) : pending.error ? (
    renderError(pending.error, () => void pending.refetch())
  ) : null;
  // Paused for an answer that a denial or a stop made needless: it rests as
  // any other, and the next message goes on with it. One held on a lapsed
  // request still lists it.
  const waitGivenUp =
    detail.status === "idle" &&
    detail.pause_reason === "awaiting_input" &&
    pending.data?.items.length === 0;
  const standing = (
    <>
      <SessionStatusLabel
        status={state}
        label={
          reopening
            ? t("session.status.reopening")
            : ending
              ? t("sessions.admission.stopping")
              : t(`sessions.status.${state}`)
        }
        wait={detail}
        waitLabel={(reason) => {
          const key = sessionWaitMessage(reason);
          return (
            key &&
            withWaitPlace(t(key), detail.wait_position, {
              at: (place) => t("sessions.waitPlace", { place }),
              past: (counted) => t("sessions.waitPlacePast", { counted }),
            })
          );
        }}
        axisLabel={t("sessions.column.status")}
        appearance="dot"
        // The kit's dot and words sit as close as StatusText's.
        className="min-w-0 gap-1.5 text-description"
      />
      {/* A paused session otherwise reads the same as an idle one; a stopped
          or waiting one has said it already, and why one is closed has a line
          of its own. */}
      {detail.admission_state === "active" ||
      detail.admission_state === "closed" ||
      stopped !== null ||
      fromSave?.waits ||
      waitGivenUp ||
      stateSaysAdmission(detail) ? null : (
        <StatusLabel
          axis="admission"
          state={detail.admission_state}
          label={t(`sessions.admission.${detail.admission_state}`)}
          axisLabel={t("sessions.column.admission")}
          appearance="dot"
          className="shrink-0 gap-1.5 text-description"
        />
      )}
    </>
  );
  const continueTurn = (turnId: string, label?: string) =>
    cutOff &&
    turnId === lostTurnId &&
    // Whoever presses asks for these words as their own: whose they were is
    // to be seen first.
    last?.created_by?.display_name &&
    detail.admission_state === "active" ? (
      <ContinueTurn
        sessionId={id}
        turnId={turnId}
        {...(label ? { label } : {})}
        unavailable={unavailable}
        refusal={refusal}
      />
    ) : null;

  // A fork count in the head opens the details tab, as a sheet where the
  // panel is not a column; the column drops that ask by itself.
  const showForks = () => {
    changeTab("info");
    setSheetOpen(true);
  };
  const title = detail.title ? (
    <span className="[overflow-wrap:anywhere]">{detail.title}</span>
  ) : detail.title_deleted_at ? (
    // A server from before titles sends none at all.
    <span className="text-muted-foreground">{t("session.sourceDeleted")}</span>
  ) : (
    <span className="font-mono">{shortSessionId(id)}</span>
  );
  // On a phone it goes up with the conversation, whose header line keeps
  // the title.
  const head = (
    <ChatHead
      face={
        detail.agent ? (
          <AgentFace agent={detail.agent} className="size-10" />
        ) : null
      }
      title={title}
      state={
        <span className="flex items-center gap-1.5 text-description">
          {standing}
        </span>
      }
      stateSaid={stateSeen}
      tags={
        <>
          {detail.preview ? (
            <Badge variant="gray">{t("session.preview")}</Badge>
          ) : null}
          {share.data?.scope === "private" && !shareFailure ? (
            <Badge variant="gray">
              <Lock aria-hidden="true" />
              {t("session.head.private")}
            </Badge>
          ) : null}
        </>
      }
      line={
        <SessionHeadLine
          session={detail}
          routineSchedule={routineSchedule}
          onShowForks={showForks}
          received={received}
          share={share.data}
          shareFailure={shareFailure}
          // A second press joins the read already going, data or not.
          retryShare={() => void share.refetch({ cancelRefetch: false })}
          viewerUserId={viewerUserId}
        />
      }
      under={under && !phone}
      actions={
        <>
          {stopped || onlyViews ? null : (
            <SessionControls
              at="head"
              session={detail}
              unavailable={unavailable}
              refusal={refusal}
            />
          )}
          {menu}
          <DetailPanelTrigger
            asChild={true}
            className={phoneHeaderSlot ? "max-md:hidden" : undefined}
          >
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("session.panel.open")}
              title={t("session.panel.open")}
            >
              <PanelRight strokeWidth={1.5} aria-hidden="true" />
            </Button>
          </DetailPanelTrigger>
        </>
      }
    />
  );

  const chat = (
    <div
      className="flex h-full min-h-0 min-w-0 flex-col gap-4"
      // Whoever sends wants to see the reply, wherever they had scrolled.
      onSubmit={follow.toEnd}
    >
      {/* Refused: a session open to someone its cost is not told to. */}
      {usage.error && !isApiError(usage.error, "FORBIDDEN")
        ? renderError(usage.error, () => void usage.refetch())
        : null}
      <div className="relative flex min-h-64 min-w-0 flex-[1_1_0px] flex-col">
        <div
          ref={follow.ref}
          // A keyboard needs a stop to scroll it once it overflows.
          {...(follow.scrollable
            ? {
                tabIndex: 0,
                role: "group",
                "aria-label": t("session.events"),
              }
            : { tabIndex: -1 })}
          // Scroll anchoring would move a list resized at its end away from
          // it, and the scroll that causes reads as the reader's.
          className="relative min-h-0 flex-1 overflow-y-auto pb-2 [overflow-anchor:none] md:pt-6"
          onScroll={(event) => setUnder(event.currentTarget.scrollTop > 0)}
        >
          {phone ? head : null}
          <SessionProgress
            session={said}
            steps={steps}
            now={now}
            usage={
              // Nothing spent is not worth a figure.
              usage.data &&
              (hasCost(usage.data) || handedCost(given) !== null) ? (
                <span>
                  <UsageFigures usage={usage.data} />
                  <HandedCost given={given} />
                </span>
              ) : null
            }
          />
          <SessionCarried
            key={`carried:${detail.id}`}
            session={detail}
            renderError={renderError}
          />
          <SessionChat
            events={events.events}
            state={events.state}
            failedAttempts={events.failedAttempts}
            onReconnect={events.reconnect}
            rest={events.rest}
            onWake={events.wake}
            lostTurnAction={(turnId) => continueTurn(turnId)}
            {...(noApproverAction === undefined
              ? {}
              : { noApproverAction: () => noApproverAction(detail) })}
            turns={turns.data?.items}
            restarts={restarts.data?.items}
            restartLine={(restart) => (
              <RestartLine
                sessionId={id}
                restart={restart}
                canRearm={
                  restarts.data?.can_rearm === true &&
                  unavailable?.send === undefined &&
                  (restart.closed ||
                    !CLOSING_ADMISSION_STATES.includes(detail.admission_state))
                }
                landed={restart.at === landedOn}
                refusal={refusal}
              />
            )}
            agentName={detail.agent?.name}
            agentId={detail.agent?.id}
            viewerUserId={viewerUserId}
            routine={
              detail.routine_source
                ? {
                    name:
                      "name" in detail.routine_source
                        ? detail.routine_source.name
                        : null,
                    deleted: detail.routine_deleted === true,
                  }
                : undefined
            }
            cutTold={
              saveNoted
                ? turns.data?.items
                    .filter(
                      (turn) =>
                        turn.status === "failed" &&
                        isCutOffTurnReason(turn.terminal_reason),
                    )
                    .at(-1)?.turn_id
                : undefined
            }
            budgetZeroSaid={budgetZeroSaid}
            finishedAt={
              detail.admission_state === "closed" && !ending
                ? sessionEndedAt(detail, events.events)
                : undefined
            }
            unconfirmed={detail.unconfirmed_work}
            finishedNote={finishedNote?.(detail)}
            watching={watched}
            settled={pending.data?.settled}
            handoffs={handoffs}
            ended={ENDED_ADMISSION_STATES.includes(detail.admission_state)}
            after={
              <>
                <ClosedRequests items={pending.data?.cancelled} />
                {stopped ? (
                  <StoppedBeforeAnswer
                    key={detail.id}
                    session={detail}
                    stopped={stopped}
                    filled={filled}
                    onStart={() => {
                      setDraft(
                        turns.data?.items.find(
                          (turn) => turn.turn_id === stopped.turn_id,
                        )?.message ?? "",
                      );
                      setFilledFor(id);
                    }}
                    unavailable={unavailable}
                    refusal={refusal}
                  />
                ) : null}
                <TalkState
                  agent={detail.agent}
                  state={state}
                  onSeen={setStateSeen}
                >
                  {standing}
                  <StreamRestMark rest={events.rest} onWake={events.wake} />
                </TalkState>
                <SessionBlocked session={said} steps={steps} />
              </>
            }
          />
        </div>
        {follow.behind ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="-translate-x-1/2 absolute bottom-3 left-1/2 shadow-md"
            onClick={() => {
              follow.toEnd();
              // The button goes away; the list it scrolled keeps focus.
              follow.element?.focus({ preventScroll: true });
            }}
          >
            <ArrowDown strokeWidth={1.5} aria-hidden="true" />
            {t("session.events.newer")}
          </Button>
        ) : null}
      </div>
      {turns.data !== undefined && (
        <RecoveryDecisions
          // What was decided belongs to this session, not to the revision
          // another session shares.
          key={detail.id}
          session={detail}
          unknownTurnId={unknownTurnId}
          unavailable={unavailable}
          refusal={refusal}
        />
      )}
      <BudgetExceeded
        usage={usage.data}
        attention={detail.attention}
        budgetLink={budgetLink}
        setsBudget={setsBudget}
        budgetZeroSaid={budgetZeroSaid}
      />
      {progress ? (
        <SessionReturnPanel
          progress={progress}
          waiting={detail.status === "needs_input"}
          folded={returnFolded}
          onFoldedChange={setReturnFolded}
        />
      ) : null}
      {/* Held at the screen's end while the page scrolls under it, its box
          16px above that end. */}
      {foot === null && waiting === null ? null : (
        // biome-ignore lint/a11y/noStaticElementInteractions: the keys only move between the controls in it
        <div
          data-slot="chat-foot"
          className={cn(
            "sticky bottom-0 bg-background pb-4",
            joined ? null : "flex flex-col gap-2",
          )}
          onKeyDown={requestKeys}
        >
          {waiting}
          {saveNoted && foot !== null ? (
            <FromSaveNote
              from={saveNoted}
              reader={unavailable?.send !== undefined}
              handedOver={handedOver}
            />
          ) : null}
          {detail.durability.next_turn_waits_for_save && foot !== null ? (
            <WaitsForSaveNote
              restarts={
                !onlyViews &&
                detail.available_actions?.includes("restart") === true
              }
            />
          ) : null}
          {/* Words not sent yet stay in the field, to be copied. */}
          {foot === null ? null : foot === "handed" ? (
            <HandedComposer received={received} />
          ) : foot === "viewer" ? (
            viewer?.(detail, "foot")
          ) : foot === "closed" ? (
            <ClosedComposer session={detail} />
          ) : (
            <SessionComposer
              question={asked}
              joined={joined}
              // A stop on its way is this session's; the draft is kept here.
              key={detail.id}
              session={detail}
              unavailable={unavailable}
              refusal={refusal}
              draft={draft}
              onDraftChange={setDraft}
              startsOver={filled}
              waitsAfterDrain={
                detail.status === "idle" &&
                last?.status === "interrupted" &&
                last.terminal_reason === TURN_WORKER_DRAINED_REASON
              }
            />
          )}
        </div>
      )}
    </div>
  );

  // Every tab stays mounted, so the outputs' own reads, a rename being typed
  // and a command in flight survive a switch; Radix leaves a force-mounted
  // panel visible and in the tab order. The class hides it where the host
  // has no Tailwind preflight to honour `hidden` over `flex`.
  const tabPanel = (name: SessionDetailTab) => ({
    value: name,
    forceMount: true as const,
    hidden: name !== current,
    tabIndex: name === current ? 0 : -1,
  });
  const inactiveHidden = "data-[state=inactive]:hidden";
  const panel = (
    <Tabs
      value={current}
      onValueChange={(next) => changeTab(next as SessionDetailTab)}
      className="min-w-0 gap-3"
    >
      {/* overflow-y-hidden: the active underline overhangs the row by 1px. */}
      <div className="overflow-x-auto overflow-y-hidden border-b">
        <TabsList variant="line" aria-label={t("session.tabs.label")}>
          {given.length > 0 ? (
            <TabsTrigger
              value="handoffs"
              count={given.length}
              countLabel={t("session.handoff.count", { count: given.length })}
            >
              {t("session.handoff.tab")}
            </TabsTrigger>
          ) : null}
          <TabsTrigger
            value="outputs"
            count={summary?.count}
            countTone={summary?.refused ? "danger" : undefined}
            // A refusal must not wait on a list that failed to read: with
            // no count, the badge holds its icon alone.
            countLabel={
              summary?.count === undefined
                ? summary?.refused
                  ? t("session.tabs.outputs.refusedUncounted")
                  : undefined
                : t(
                    summary.refused
                      ? "session.tabs.outputs.refused"
                      : "session.tabs.outputs.count",
                    { count: summary.count },
                  )
            }
          >
            {t("session.tabs.outputs")}
          </TabsTrigger>
          <TabsTrigger value="activity">
            {t("session.tabs.activity")}
          </TabsTrigger>
          <TabsTrigger value="info">{t("session.tabs.info")}</TabsTrigger>
        </TabsList>
      </div>
      {given.length > 0 ? (
        <TabsContent
          {...tabPanel("handoffs")}
          className={`min-w-0 ${inactiveHidden}`}
        >
          <HandedTab
            key={detail.id}
            session={detail}
            given={given}
            now={now}
            unavailable={unavailable}
            refusal={refusal}
          />
        </TabsContent>
      ) : null}
      <TabsContent
        {...tabPanel("outputs")}
        className={`flex min-w-0 flex-col gap-[var(--werft-space-section)] ${inactiveHidden}`}
      >
        {/* Mounted anew for another session, so it reports for that one. */}
        <Fragment key={detail.id}>{panelSections?.(detail, report)}</Fragment>
      </TabsContent>
      <TabsContent
        {...tabPanel("activity")}
        className={`flex min-w-0 flex-col ${inactiveHidden}`}
      >
        {steps ? (
          <SessionStepList
            session={said}
            steps={steps}
            continued={watched.continued}
            cutOffAction={(step) =>
              continueTurn(step.turn.turn_id, t("session.steps.continue"))
            }
            leftBehind={(turnId) =>
              fromSave !== null ||
              savesGoneOnFrom(events.events).some(
                ({ after }) => Number(turnId) <= after,
              )
            }
          />
        ) : turns.error ? (
          renderError(turns.error, () => void turns.refetch())
        ) : (
          <Text variant="meta" role="status" className="m-0 py-2">
            {t("sessions.loadingMore")}
          </Text>
        )}
        {/* The size-limit notice stands here only, above the checkpoints it
            is about. */}
        <CheckpointTimeline
          key={detail.id}
          session={detail}
          turns={turns.data?.items}
          renderError={renderError}
          now={now}
          held={<CheckpointHeld session={detail} />}
        />
        {/* Drawn while its tab shows only: it repeats the chat's lines,
            and holds nothing a switch could lose. */}
        {current === "activity" ? (
          <SessionRecord
            key={`record:${detail.id}`}
            session={detail}
            events={events.events}
            turns={turns.data?.items}
            egressDenials={egressDenials}
            watching={watched}
            now={now}
          />
        ) : null}
      </TabsContent>
      <TabsContent
        {...tabPanel("info")}
        className={`flex min-w-0 flex-col gap-6 ${inactiveHidden}`}
      >
        {hasForkLinks(detail) ? <SessionForkGroup session={detail} /> : null}
        <SessionInfo
          // A rename begun here is this session's, never the next one's.
          key={detail.id}
          session={detail}
          title={title}
          received={received}
          firstMessage={
            // Work handed over reads as its request, first in the chat.
            first === undefined || handedOver
              ? undefined
              : first.source_deleted_at || first.message === ""
                ? t("session.sourceDeleted")
                : instructionOf(first, t)
          }
          share={share.data}
          shareFailure={shareFailure}
          retryShare={() => void share.refetch({ cancelRefetch: false })}
          shareAction={shareAction}
          dockerGuide={dockerGuide}
          viewerUserId={viewerUserId}
          tokens={usage.data?.token_count}
          cost={usage.data ? <Cost usage={usage.data} /> : null}
        />
        <SessionBriefs turns={turns.data?.items} />
        {info?.(detail)}
        {/* Read only when looked at: a record list nobody opened is not. */}
        {detail.launch_records_readable && current === "info" ? (
          <LaunchRecords sessionId={id} renderError={renderError} />
        ) : null}
        {/* Start over and end stand apart at the tab's foot, pause in the
            head; a session stopped before its first answer has its two in the
            chat. */}
        {stopped || onlyViews ? null : (
          <div className="border-t pt-3">
            <SessionControls
              at="tab"
              beforeEnd={carryOn?.(detail, "tab")}
              session={detail}
              unavailable={unavailable}
              refusal={refusal}
              endsToo={
                goesOn(given)
                  ? `${locale === "ja" ? "" : " "}${t("session.handoff.endsToo")}`
                  : undefined
              }
              onRestarted={() => {
                setSheetOpen(false);
                void restarts
                  .refetch()
                  .then(({ data }) => setLandedOn(data?.items[0]?.at ?? null));
              }}
            />
          </div>
        )}
      </TabsContent>
    </Tabs>
  );

  return (
    <PageFrame className={CHAT_FRAME}>
      <DetailPanelRoot open={sheetOpen} onOpenChange={setSheetOpen}>
        {phone ? null : head}
        {phoneHeaderSlot
          ? createPortal(
              <DetailPanelTrigger asChild={true}>
                <PhoneHeaderButton
                  aria-label={t("session.panel.open")}
                  title={t("session.panel.open")}
                >
                  <PanelRight aria-hidden="true" />
                </PhoneHeaderButton>
              </DetailPanelTrigger>,
              phoneHeaderSlot,
            )
          : null}
        <div className="flex min-w-0 flex-col gap-2 pb-4 empty:hidden">
          {notice?.(detail)}
        </div>
        <DetailLayout beside="chat" className={CHAT_LAYOUT}>
          {chat}
          <DetailPanel
            label={t("session.panel.label")}
            closeLabel={t("session.panel.close")}
            className={CHAT_PANEL}
          >
            {panel}
          </DetailPanel>
        </DetailLayout>
      </DetailPanelRoot>
    </PageFrame>
  );
}

const TIMER_MAX = 2 ** 31 - 1;

/** Date.now(), read again when the soonest of these requests lapses. */
function useLapseClock(
  requests: readonly PendingRequest[] | undefined,
): number {
  const [now, setNow] = useState(Date.now);
  const next = Math.min(
    ...(requests ?? [])
      .map((request) => Date.parse(request.expires_at))
      .filter((at) => at > now),
  );
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const id = setTimeout(
      () => setNow(Date.now()),
      Math.min(Math.max(0, next - Date.now()), TIMER_MAX),
    );
    return () => clearTimeout(id);
  }, [next]);
  return now;
}

/** Names the chat's waiting requests, where focus lands once all are answered. */
const WAITING_ID = "session-waiting";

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
 * The session's requests closed unanswered and kept on it, under the open
 * ones; none takes an answer. Each says why by its `closed_reason` alone:
 * its `state` still reads as it was before it closed.
 */
function ClosedRequests({
  items,
}: {
  readonly items: readonly PendingRequest[] | undefined;
}) {
  const { t } = useBlockText();
  if (items === undefined || items.length === 0) return null;
  return (
    <ul
      data-slot="closed-requests"
      className="m-0 ml-11 flex list-none flex-col gap-2 p-0"
    >
      {items.map((request) => (
        <li
          key={request.request_id}
          data-request={request.request_id}
          className="flex min-w-0 flex-col gap-1 rounded-card border px-4 py-3 text-control"
        >
          <span className="flex items-center gap-2 font-medium text-muted-foreground">
            <Ban
              className="size-4 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            {request.kind === "permission"
              ? t("session.pending.permission", { tool: request.tool })
              : t("session.pending.question")}
          </span>
          {request.kind === "question"
            ? request.questions.map((question) => (
                <p
                  key={question.question_id}
                  className="m-0 [overflow-wrap:anywhere]"
                >
                  {question.prompt}
                </p>
              ))
            : null}
          <Text variant="meta">
            {t(
              request.closed_reason === undefined
                ? "session.pending.closed"
                : CLOSED_BY[request.closed_reason],
            )}
          </Text>
        </li>
      ))}
    </ul>
  );
}

/** Whether the amount says anything: spent, or not known to be nothing. */
const hasCost = ({ cost, unknown_price }: SessionUsageResponse): boolean =>
  cost.kind === "unmetered" ||
  Number(cost.amount_usd) > 0 ||
  (unknown_price?.call_count ?? 0) > 0;

/** The progress line's last part: what the session cost, its amount alone. */
function UsageFigures({ usage }: { readonly usage: SessionUsageResponse }) {
  const { t } = useBlockText();
  return (
    <span className="inline-flex items-center">
      <span className="sr-only">{t("session.info.cost")}: </span>
      <Cost usage={usage} brief />
    </span>
  );
}

/**
 * The cost so far with its tokens, and why it may still grow when it is not
 * final. Brief on the progress line, the amount alone: the details tab's cost
 * says the rest.
 */
function Cost({
  usage,
  brief = false,
}: {
  readonly usage: SessionUsageResponse;
  readonly brief?: boolean;
}) {
  const { t, locale } = useBlockText();
  const { cost } = usage;
  // Calls nothing prices have no amount, so the amount is the others' alone
  // and those are named beside it: with nothing else, no figure is shown that
  // could read as free. An API from before the field answers without it.
  const unknownCalls = usage.unknown_price?.call_count ?? 0;
  // Counted from an estimate, not from what the answer said; an API from
  // before the field answers without it.
  const estimatedCalls = cost.estimated_call_count ?? 0;
  const { usd, count, tokens } = OPERATIONS_MESSAGES[locale].format;
  // Calls an admin set to cost nothing; an older API leaves it out.
  const zeroed = usage.admin_zeroed;
  const amount = (
    <span className="tabular-nums">
      {cost.kind === "unmetered"
        ? t("session.usage.unmetered")
        : unknownCalls === 0
          ? usd(cost.amount_usd)
          : Number(cost.amount_usd) > 0
            ? t("session.usage.knownAndUnknownPrice", {
                amount: usd(cost.amount_usd),
                count: unknownCalls,
              })
            : t("session.usage.unknownPrice", { count: unknownCalls })}
    </span>
  );
  if (brief) return amount;
  return (
    <span className="flex min-w-0 flex-col">
      <span>{amount}</span>
      {unknownCalls > 0 ? (
        <span className="text-caption text-muted-foreground">
          {t("session.usage.unknownPriceNote")}
        </span>
      ) : null}
      {zeroed !== undefined && zeroed.call_count > 0 ? (
        <span
          data-slot="session-usage-admin-zeroed"
          className="text-caption text-muted-foreground"
        >
          {t("session.usage.adminZeroed", {
            models: zeroed.models.map((row) => row.model).join(", "),
            count: count(zeroed.call_count),
            tokens: tokens(zeroed.token_count),
          })}
        </span>
      ) : null}
      {estimatedCalls > 0 && cost.kind !== "unmetered" ? (
        <span
          data-slot="session-usage-estimated"
          className="text-caption text-muted-foreground"
        >
          {t(
            estimatedCalls === 1
              ? "session.usage.estimatedCalls.one"
              : "session.usage.estimatedCalls",
            { count: estimatedCalls },
          )}
        </span>
      ) : null}
      {cost.complete ? null : (
        <span className="text-caption text-muted-foreground">
          {cost.open_turn_count > 0
            ? t("session.usage.incomplete")
            : t("session.usage.unreported")}
        </span>
      )}
    </span>
  );
}

/**
 * A running session whose workspace the worker could not checkpoint keeps
 * its worker until a checkpoint lands (the Slack thread is told once). While
 * a message waits for that, the agent takes no word on what to do about it:
 * `WaitsForSaveNote` says so instead.
 */
function CheckpointHeld({ session }: { readonly session: SessionDetailData }) {
  const { t } = useBlockText();
  const {
    checkpoint_pending_reason: reason,
    checkpoint_pending_cause: cause,
    next_turn_waits_for_save: waited,
  } = session.durability;
  const block =
    session.admission_state === "active" && waited !== true
      ? saveBlockOf(reason, cause ?? null)
      : null;
  if (block === null) return null;
  const { kind, path } = block;
  const about = kind.startsWith("submodule_")
    ? "submodule"
    : kind === "nested_repository"
      ? "repository"
      : "file";
  return (
    <output
      data-slot="session-checkpoint-held"
      className="rounded-control border border-[var(--werft-tone-attention-border)] bg-card px-3 py-2 text-body"
    >
      {kind === "too_large"
        ? t("session.checkpointHeld.tooLarge")
        : `${t("session.checkpointHeld.failed")} ${t(
            `session.saveBlock.${kind}`,
            {
              it:
                path === null
                  ? t(`session.saveBlock.it.${about}.unnamed`)
                  : t(`session.saveBlock.it.${about}`, { name: path }),
            },
          )}`}
    </output>
  );
}

/**
 * The session's own limit, as its usage reads it, else the budget account
 * that refused its last calls (attention.budget_owner), else the session's
 * limit that refused one at its open (attention.session_limit): one only.
 */
function BudgetExceeded({
  usage,
  attention,
  budgetLink,
  setsBudget,
  budgetZeroSaid,
}: {
  readonly usage: SessionUsageResponse | undefined;
  readonly attention: SessionDetailData["attention"];
  readonly budgetLink: ReactNode;
  readonly setsBudget: boolean;
  readonly budgetZeroSaid: boolean;
}) {
  const { t, locale } = useBlockText();
  const refused = attention?.code === "BUDGET_EXCEEDED" ? attention : undefined;
  const owner = refused?.budget_owner;
  const reserve = refused?.budget_reserve_cost_usd;
  const left = refused?.budget_left_usd;
  const { usd } = OPERATIONS_MESSAGES[locale].format;
  const held = refused?.budget_held === true;
  // An older API answers the cost alone, without budget_short.
  const short =
    !usage?.budget_exceeded &&
    !held &&
    (refused?.budget_short === true || reserve !== undefined);
  // UTC, or none as an older API answers, keeps the UTC words.
  const zone =
    refused?.budget_time_zone === "UTC" ? undefined : refused?.budget_time_zone;
  const date = refused?.budget_lifts_on;
  const words = short
    ? BUDGET_SHORT_EVENT_MESSAGES
    : owner !== undefined && Object.hasOwn(BUDGET_ACCOUNT_EVENT_MESSAGES, owner)
      ? BUDGET_ACCOUNT_EVENT_MESSAGES[owner]
      : undefined;
  const text = usage?.budget_exceeded
    ? t("session.usage.budgetExceeded")
    : refused?.budget_zero
      ? budgetZeroSaid
        ? null
        : t("session.event.error.agentBudgetZero")
      : held
        ? t("session.event.error.budgetHeld")
        : short && reserve !== undefined && left !== undefined
          ? t(
              setsBudget
                ? "session.event.error.budgetReserve"
                : "session.usage.budgetReserveAsk",
              { cost: usd(reserve), left: usd(left) },
            )
          : words !== undefined
            ? date !== undefined
              ? t(words.dated, { date, zone: zone ?? "UTC" })
              : zone === undefined
                ? t(words.plain)
                : t(words.zoned, { zone })
            : refused?.session_limit === "spend"
              ? t("session.event.error.sessionSpend")
              : refused?.session_limit === "unknown_price_tokens"
                ? t("session.event.error.sessionUnknownPriceTokens")
                : null;
  return text === null ? null : (
    <output className="rounded-control border border-[var(--werft-tone-attention-border)] bg-card px-3 py-2 text-body">
      {text}
      {short && reserve !== undefined && budgetLink ? <> {budgetLink}</> : null}
    </output>
  );
}
