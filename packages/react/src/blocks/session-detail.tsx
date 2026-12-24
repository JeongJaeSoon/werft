import { isApiError } from "@werft-ai/client";
import type {
  ListSessionOutcomesResponse,
  PendingRequest,
  SessionDetail as SessionDetailData,
  SessionOutcome,
  SessionShareView,
  SessionUsageResponse,
} from "@werft-ai/contracts";
import {
  BUDGET_ACCOUNT_EVENT_MESSAGES,
  ENDED_SESSION_STATUSES,
  isCutOffTurnReason,
  TURN_WORKER_DRAINED_REASON,
} from "@werft-ai/contracts";
import {
  Avatar,
  avatarInitials,
  avatarTone,
  Badge,
  Button,
  DetailLayout,
  DetailPanel,
  DetailPanelRoot,
  DetailPanelTrigger,
  formatTimestamp,
  PageFrame,
  PhoneHeaderButton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Text,
  usePageBreadcrumb,
} from "@werft-ai/ui";
import { ArrowDown, Ban, Lock, PanelRight } from "lucide-react";
import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  OPERATIONS_MESSAGES,
  SessionStatusLabel,
  StatusLabel,
  sessionRepositoriesOf,
  sessionWaitMessage,
  shortSessionId,
  withWaitPlace,
} from "../components/index.ts";
import { useFollowEnd } from "../components/session/follow-end.ts";
import { useMinute } from "../components/session/use-minute.ts";
import { useKeptFailure } from "../kept-failure.ts";
import {
  EVENT_WINDOW,
  usePendingRequests,
  useRecheckSessionReads,
  useRetryFailedReadsOnStatus,
  useSession,
  useSessionEgressDenials,
  useSessionEvents,
  useSessionOutcomes,
  useSessionShare,
  useSessionTurns,
  useSessionUsage,
} from "../sessions.ts";
import { CheckpointTimeline } from "./checkpoint-timeline.tsx";
import { LaunchRecords, LEVEL_NAME } from "./launch-records.tsx";
import {
  ContinueTurn,
  PendingAnswers,
  RecoveryDecisions,
  type SessionActionProps,
  SessionComposer,
  SessionControls,
} from "./session-actions.tsx";
import {
  SessionChat,
  StreamRestMark,
  sessionEndedAt,
  sessionFinished,
} from "./session-chat.tsx";
import { hasForkLinks, SessionForkGroup } from "./session-forks.tsx";
import {
  SessionHeadLine,
  SessionInfo,
  SessionInfoMore,
} from "./session-info.tsx";
import {
  blockedReason,
  SessionInputNeeded,
  SessionProgress,
  SessionStepList,
} from "./session-progress.tsx";
import { SessionRecord } from "./session-record.tsx";
import { readSessionSteps, readsDisagree } from "./session-steps.ts";
import { useBlockText } from "./text.ts";
import { SessionContextMeter } from "./turn-figures.tsx";

export interface SessionDetailProps extends SessionActionProps {
  readonly id: string;
  /** Shown until the session arrives. */
  readonly loading: ReactNode;
  /** The host's words for a read that failed, with the way to ask again. */
  readonly renderError: (error: unknown, retry: () => void) => ReactNode;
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
  /** The side panel's open tab; the outputs when absent. */
  readonly tab?: SessionDetailTab | undefined;
  /** A tab was picked; without it the block keeps the choice itself. */
  readonly onTabChange?: ((tab: SessionDetailTab) => void) | undefined;
  /**
   * The phone's header line, where the side panel's button goes instead of
   * beside the title; null or absent where there is none.
   */
  readonly phoneHeaderSlot?: HTMLElement | null | undefined;
  /**
   * The host's notice under the header, such as a takeover a manager may
   * make. It is given undefined when the session is not found for the
   * caller, and drawn under that message, since a manager may act on a
   * session it cannot read.
   */
  readonly notice?: (session: SessionDetailData | undefined) => ReactNode;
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
   * The details tab's way to the admin side: given the link's words, returns
   * the host's link around them. Unset for a viewer who has no such way, and
   * no link is drawn.
   */
  readonly adminView?: ((label: ReactNode) => ReactNode) | undefined;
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
   * The person viewing, by user id. A private session reads as theirs alone
   * only for the person who started it; anyone else who may see it (a key's
   * admin, one who took it over), or a host that does not say, reads it as
   * its creator's.
   */
  readonly viewerUserId?: string | undefined;
}

/** The side panel's tabs; the conversation is always in the middle. */
export type SessionDetailTab = "outputs" | "activity" | "info";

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

// The chat keeps the composer on screen: the frame takes the screen under
// the shell's notice, and only the chat scrolls; the page itself does not.
// Below md the shell's menu line is above it too; from md there is no line
// across the top. min-content lets a screen too short for that fall back to
// the page scroll. The side panel scrolls inside itself.
const CHAT_FRAME =
  "h-[calc(100dvh-var(--werft-layout-mobile-header-height)-var(--werft-shell-notice-h))] min-h-min pb-0 md:h-[calc(100dvh-var(--werft-shell-notice-h))] md:pb-0 [&>[data-slot=page-frame-body]]:min-h-0";

/**
 * When the cleanup of unused sessions hid it: the API says so on the 404, and
 * only to one who could see the session.
 */
function cleanedUpAt(error: unknown): string | undefined {
  if (!isApiError(error, "NOT_FOUND")) return undefined;
  const details = error.details as {
    readonly reason_code?: unknown;
    readonly cleaned_up_at?: unknown;
  } | null;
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
  tab,
  onTabChange,
  phoneHeaderSlot,
  notice,
  noApproverAction,
  shareAction,
  adminView,
  budgetLink,
  setsBudget = false,
  budgetZeroSaid = false,
  viewerUserId,
  unavailable,
  refusal,
}: SessionDetailProps) {
  const { t, locale } = useBlockText();
  const breadcrumb = usePageBreadcrumb();
  const session = useSession(id);
  const [draft, setDraft] = useState("");
  const [draftFor, setDraftFor] = useState(id);
  const [ownTab, setOwnTab] = useState<SessionDetailTab>(tab ?? "outputs");
  // Below the wide layout the panel is a sheet, opened by the head's button.
  const [sheetOpen, setSheetOpen] = useState(false);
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
  if (draftFor !== id) {
    setDraftFor(id);
    setDraft("");
  }
  const current = onTabChange ? (tab ?? "outputs") : ownTab;
  const changeTab = onTabChange ?? setOwnTab;
  const lostAccess =
    isApiError(session.error, "NOT_FOUND") ||
    isApiError(session.error, "FORBIDDEN");
  const cleanedUp = cleanedUpAt(session.error);
  const detail = lostAccess ? undefined : session.data;
  const readable = detail !== undefined;
  const usage = useSessionUsage(id, readable);
  // A session with no repository opens no pull request: nothing to read.
  const withRepository =
    detail !== undefined && sessionRepositoriesOf(detail).length > 0;
  const outcomes = useSessionOutcomes(id, withRepository);
  const counted = withRepository ? outcomes.data : NO_OUTCOMES;
  const pending = usePendingRequests(id, readable);
  const events = useSessionEvents(id, readable);
  const turns = useSessionTurns(id, readable);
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
  // A running turn's time moves on its own.
  const now = useMinute(Boolean(detail?.current_turn_id));
  const waitingTitle = useRef<HTMLHeadingElement>(null);
  const lapseNow = useLapseClock(pending.data?.items);
  // The event window keeps its length once full, so the newest event's id
  // tells an arrival, not the count.
  const follow = useFollowEnd(
    id,
    `${events.events.at(-1)?.id ?? ""}/${turns.data?.items.length ?? 0}/${pending.data?.items.length ?? 0}`,
  );

  if (detail === undefined) {
    return (
      <PageFrame>
        {session.isPending ? (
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
        )}
      </PageFrame>
    );
  }
  const waiting = pending.data ? (
    <PendingAnswers
      sessionId={id}
      items={pending.data.items}
      answerable={pending.data.answerable}
      status={detail.status}
      continueIn={detail.channel === "slack" ? "thread" : "session"}
      showEmpty={false}
      unavailable={unavailable}
      refusal={refusal}
      title={{ id: WAITING_ID, ref: waitingTitle, text: t("session.pending") }}
    />
  ) : pending.error ? (
    renderError(pending.error, () => void pending.refetch())
  ) : null;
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
  const lostTurnId =
    last?.status === "failed" && isCutOffTurnReason(last.terminal_reason)
      ? last.turn_id
      : null;
  const cutOff =
    detail.status === "idle" &&
    (lostTurnId !== null || detail.last_turn_cut_off);
  // While the platform opens the work again the stored status still reads as
  // rest, so the head says what the line under it says.
  const reopening = blockedReason(t, detail.attention)?.pending === true;
  const finished = sessionFinished(detail);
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
  // The requests sit at the conversation's end: land on them.
  const showRequests = () => {
    requestAnimationFrame(() => {
      const title = waitingTitle.current;
      title?.parentElement?.scrollIntoView?.({ block: "nearest" });
      title?.focus({ preventScroll: true });
    });
  };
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

  const chat = (
    <div
      className="flex h-full min-h-0 min-w-0 flex-col gap-4"
      // Whoever sends wants to see the reply, wherever they had scrolled.
      onSubmit={follow.toEnd}
    >
      <SessionProgress
        session={detail}
        steps={steps}
        now={now}
        usage={usage.data ? <UsageFigures usage={usage.data} /> : null}
        after={<StreamRestMark rest={events.rest} onWake={events.wake} />}
      />
      {detail.isolation_level ? (
        <Text variant="meta" className="m-0 text-muted-foreground">
          {t("session.isolation.line", {
            level: t(LEVEL_NAME[detail.isolation_level]),
          })}
        </Text>
      ) : null}
      <SessionInputNeeded requests={mine} onShow={showRequests} />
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
            : undefined)}
          // Scroll anchoring would move a list resized at its end away from
          // it, and the scroll that causes reads as the reader's.
          className="relative min-h-0 flex-1 overflow-y-auto py-2 pr-1 [overflow-anchor:none]"
        >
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
            agentName={detail.agent?.name}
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
            working={working}
            budgetZeroSaid={budgetZeroSaid}
            finishedAt={
              finished ? sessionEndedAt(detail, events.events) : undefined
            }
            ended={ENDED_SESSION_STATUSES.some(
              (status) => status === detail.status,
            )}
            after={
              <>
                {waiting}
                <ClosedRequests items={pending.data?.cancelled} />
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
      {/* Held at the screen's end while the page scrolls under it, its box
          16px above that end. */}
      <div className="sticky bottom-0 bg-surface pb-4">
        <SessionComposer
          session={detail}
          unavailable={unavailable}
          refusal={refusal}
          draft={draft}
          onDraftChange={setDraft}
          waitsAfterDrain={
            detail.status === "idle" &&
            last?.status === "interrupted" &&
            last.terminal_reason === TURN_WORKER_DRAINED_REASON
          }
        />
      </div>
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
  // The message the session was started with: its first turn's.
  const first = turns.data?.items[0];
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

  const panel = (
    <Tabs
      value={current}
      onValueChange={(next) => changeTab(next as SessionDetailTab)}
      className="min-w-0 gap-3"
    >
      {/* overflow-y-hidden: the active underline overhangs the row by 1px. */}
      <div className="overflow-x-auto overflow-y-hidden border-b">
        <TabsList variant="line" aria-label={t("session.tabs.label")}>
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
            session={detail}
            steps={steps}
            cutOffAction={(step) =>
              continueTurn(step.turn.turn_id, t("session.steps.continue"))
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
            requests={pending.data?.items}
            egressDenials={egressDenials}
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
          firstMessage={
            first === undefined
              ? undefined
              : first.source_deleted_at || first.message === ""
                ? t("session.sourceDeleted")
                : first.message
          }
          share={share.data}
          shareFailure={shareFailure}
          retryShare={() => void share.refetch({ cancelRefetch: false })}
          shareAction={shareAction}
          adminView={adminView}
          viewerUserId={viewerUserId}
          cost={
            usage.data ? (
              <span className="flex min-w-0 flex-col gap-1">
                <Cost usage={usage.data} />
                {counted ? (
                  <CostPerOutcome usage={usage.data} outcomes={counted} />
                ) : null}
              </span>
            ) : null
          }
        />
        {/* Read only when looked at: a record list nobody opened is not. */}
        {detail.launch_records_readable && current === "info" ? (
          <LaunchRecords sessionId={id} renderError={renderError} />
        ) : null}
        {/* Pause, end and the rest stand apart at the tab's foot. */}
        <div className="border-t pt-3">
          <SessionControls
            session={detail}
            unavailable={unavailable}
            refusal={refusal}
          />
        </div>
        <SessionInfoMore
          session={detail}
          tokens={usage.data?.token_count}
          context={<SessionContextMeter turns={turns.data?.items} />}
        />
      </TabsContent>
    </Tabs>
  );

  return (
    <PageFrame className={CHAT_FRAME}>
      <DetailPanelRoot open={sheetOpen} onOpenChange={setSheetOpen}>
        <header
          data-slot="page-header"
          className="flex min-w-0 items-start justify-between gap-4"
        >
          <div className="flex min-w-0 flex-col">
            {breadcrumb}
            <h1 className="m-0 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 font-medium text-title">
              {/* On a phone the header line already says the title: the
                  status comes first under it, as the design draws it. */}
              <span className="flex min-w-0 items-center gap-3 max-md:sr-only">
                {detail.agent ? (
                  <Avatar
                    size="lg"
                    shape="square"
                    tone={avatarTone(detail.agent.name)}
                    initials={avatarInitials(detail.agent.name)}
                  />
                ) : null}
                <span data-page-name="">{title}</span>
              </span>
              <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 font-normal text-control">
                {finished ? (
                  <StatusLabel
                    axis="turn"
                    state="completed"
                    label={t("session.status.finished")}
                    axisLabel={t("sessions.column.status")}
                    appearance="dot"
                    className="shrink-0 gap-1.5 text-control"
                  />
                ) : (
                  <SessionStatusLabel
                    status={cutOff && !reopening ? "failed" : detail.status}
                    label={
                      reopening
                        ? t("session.status.reopening")
                        : cutOff
                          ? t("session.status.ownershipLost")
                          : t(`sessions.status.${detail.status}`)
                    }
                    wait={detail}
                    waitLabel={(reason) => {
                      const key = sessionWaitMessage(reason);
                      return (
                        key &&
                        withWaitPlace(t(key), detail.wait_position, {
                          at: (place) => t("sessions.waitPlace", { place }),
                          past: (counted) =>
                            t("sessions.waitPlacePast", { counted }),
                        })
                      );
                    }}
                    axisLabel={t("sessions.column.status")}
                    appearance="dot"
                    // The kit's dot and words sit as close as StatusText's.
                    className="min-w-0 gap-1.5 text-control"
                  />
                )}
                {/* A paused session otherwise reads the same as an idle one. */}
                {detail.admission_state === "active" || finished ? null : (
                  <StatusLabel
                    axis="admission"
                    state={detail.admission_state}
                    label={t(`sessions.admission.${detail.admission_state}`)}
                    axisLabel={t("sessions.column.admission")}
                    appearance="dot"
                    className="shrink-0 gap-1.5 text-control"
                  />
                )}
                {detail.preview ? (
                  <Badge variant="violet" className="shrink-0">
                    {t("session.preview")}
                  </Badge>
                ) : null}
                {share.data?.scope === "private" && !shareFailure ? (
                  <Badge variant="gray" className="shrink-0">
                    <Lock aria-hidden="true" />
                    {t("session.head.private")}
                  </Badge>
                ) : null}
              </span>
            </h1>
            <SessionHeadLine
              session={detail}
              onShowForks={showForks}
              share={share.data}
              shareFailure={shareFailure}
              // A second press joins the read already going, data or not.
              retryShare={() => void share.refetch({ cancelRefetch: false })}
              viewerUserId={viewerUserId}
            />
          </div>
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
        </header>
        <div className="mt-4 flex min-w-0 flex-col gap-2 empty:hidden">
          {notice?.(detail)}
        </div>
        <DetailLayout
          beside="chat"
          // The conversation takes the height left under the head, so only
          // it scrolls and the composer stays on screen.
          className="mt-6 min-h-0 flex-1 *:h-full lg:*:grid-rows-[minmax(0,1fr)]"
        >
          {chat}
          <DetailPanel
            label={t("session.panel.label")}
            closeLabel={t("session.panel.close")}
            className="self-start"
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
      className="m-0 flex list-none flex-col gap-2 p-0"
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

const NO_OUTCOMES: ListSessionOutcomesResponse = { items: [] };

// The state each kind of outcome counts in.
const COUNTED_OUTCOMES: Partial<Record<SessionOutcome["type"], string>> = {
  github_pull_request: "merged",
};

/**
 * What the session cost, with the conversation turn that opened it, against
 * what it got merged: the same sum the usage outcomes divide.
 */
function CostPerOutcome({
  usage,
  outcomes,
}: {
  readonly usage: SessionUsageResponse;
  readonly outcomes: ListSessionOutcomesResponse;
}) {
  const { t, locale } = useBlockText();
  const { usd } = OPERATIONS_MESSAGES[locale].format;
  const opening = usage.opening_turn;
  const work = usage.cost.amount_usd;
  const cost = usd(Number(work) + Number(opening?.cost_usd ?? 0));
  const count = outcomes.items.filter(
    (outcome) => COUNTED_OUTCOMES[outcome.type] === outcome.state,
  ).length;
  return (
    <Text as="p" variant="meta" className="flex flex-col">
      <span className="tabular-nums">
        {count === 1
          ? t("session.costOutcome.one", { cost })
          : count > 0
            ? t("session.costOutcome", { cost, count })
            : t("session.costOutcome.none", { cost })}
      </span>
      {opening ? (
        <span className="text-caption text-muted-foreground tabular-nums">
          {t("session.costOutcome.parts", {
            work: usd(work),
            talk: usd(opening.cost_usd),
          })}
        </span>
      ) : null}
      {usage.cost.complete && (opening?.complete ?? true) ? null : (
        <span className="text-caption text-muted-foreground">
          {t("session.costOutcome.notFinal")}
        </span>
      )}
    </Text>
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
 * its worker until a checkpoint lands (the Slack thread is told once).
 */
function CheckpointHeld({ session }: { readonly session: SessionDetailData }) {
  const { t } = useBlockText();
  const reason = session.durability.checkpoint_pending_reason;
  const text =
    session.admission_state !== "active"
      ? null
      : reason === "workspace_too_large"
        ? t("session.checkpointHeld.tooLarge")
        : reason === "publish_failed"
          ? t("session.checkpointHeld.failed")
          : null;
  return text === null ? null : (
    <output
      data-slot="session-checkpoint-held"
      className="rounded-control border border-[var(--werft-tone-attention-border)] bg-card px-3 py-2 text-body"
    >
      {text}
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
  // An older API answers the cost alone, without budget_short.
  const short =
    !usage?.budget_exceeded &&
    (refused?.budget_short === true || reserve !== undefined);
  // UTC, or none as an older API answers, keeps the UTC words.
  const zone =
    refused?.budget_time_zone === "UTC" ? undefined : refused?.budget_time_zone;
  const date = refused?.budget_lifts_on;
  const text = usage?.budget_exceeded
    ? t("session.usage.budgetExceeded")
    : refused?.budget_zero
      ? budgetZeroSaid
        ? null
        : t("session.event.error.agentBudgetZero")
      : short
        ? reserve !== undefined && left !== undefined
          ? t(
              setsBudget
                ? "session.event.error.budgetReserve"
                : "session.usage.budgetReserveAsk",
              { cost: usd(reserve), left: usd(left) },
            )
          : t("session.event.error.budgetShort")
        : owner !== undefined &&
            Object.hasOwn(BUDGET_ACCOUNT_EVENT_MESSAGES, owner)
          ? date !== undefined
            ? t(BUDGET_ACCOUNT_EVENT_MESSAGES[owner].dated, {
                date,
                zone: zone ?? "UTC",
              })
            : zone === undefined
              ? t(BUDGET_ACCOUNT_EVENT_MESSAGES[owner].plain)
              : t(BUDGET_ACCOUNT_EVENT_MESSAGES[owner].zoned, { zone })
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
