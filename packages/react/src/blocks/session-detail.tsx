import { isApiError } from "@werft-ai/client";
import type {
  ListSessionOutcomesResponse,
  PendingRequest,
  ReleaseUnappliedReason,
  SessionDetail as SessionDetailData,
  SessionOutcome,
  SessionShareView,
  SessionUsageResponse,
} from "@werft-ai/contracts";
import {
  BUDGET_ACCOUNT_EVENT_MESSAGES,
  isCutOffTurnReason,
} from "@werft-ai/contracts";
import {
  Badge,
  Button,
  formatClockTime,
  formatTimestamp,
  PageFrame,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Text,
  usePageBreadcrumb,
} from "@werft-ai/ui";
import {
  ArrowDown,
  Ban,
  Bot,
  Copy,
  Gauge,
  Globe,
  KeyRound,
  UserRound,
  UsersRound,
} from "lucide-react";
import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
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
import type { ModuleMessageKey } from "../messages/index.ts";
import { useWerft } from "../provider.tsx";
import {
  EVENT_WINDOW,
  useAgentOpenable,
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
import {
  ContinueTurn,
  focusLost,
  PendingAnswers,
  RecoveryDecisions,
  type SessionActionProps,
  SessionComposer,
  SessionControls,
} from "./session-actions.tsx";
import { SessionChat, StreamRestMark } from "./session-chat.tsx";
import {
  hasForkLinks,
  SessionForkGroup,
  SessionUnderTitle,
} from "./session-forks.tsx";
import {
  blockedReason,
  SessionInputNeeded,
  SessionProgress,
  SessionStepList,
} from "./session-progress.tsx";
import { readSessionSteps, readsDisagree } from "./session-steps.ts";
import { SlackMark } from "./slack-mark.tsx";
import { SlackMessageLink } from "./slack-message-link.tsx";
import { type BlockText, useBlockText } from "./text.ts";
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
   * last given; the panel stays mounted while the chat shows, so it keeps
   * reading and reporting.
   */
  readonly panel?: (
    session: SessionDetailData,
    report: (summary: SessionOutputsSummary) => void,
  ) => ReactNode;
  /** The open tab; the chat when absent. */
  readonly tab?: SessionDetailTab | undefined;
  /** A tab was picked; without it the block keeps the choice itself. */
  readonly onTabChange?: ((tab: SessionDetailTab) => void) | undefined;
  /**
   * Drawn at the chat's end with the requests waiting for an answer, for
   * work that arrives after a turn ends and has no event of its own, such
   * as a push waiting for approval.
   */
  readonly timelineExtra?: (session: SessionDetailData) => ReactNode;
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
   * The person viewing, by user id. A private session reads as theirs alone
   * only for the person who started it; anyone else who may see it (a key's
   * admin, one who took it over), or a host that does not say, reads it as
   * its creator's.
   */
  readonly viewerUserId?: string | undefined;
}

export type SessionDetailTab = "chat" | "outputs" | "info";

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
// the shell's notice, and only the chat scrolls. Below md the shell's menu
// line is above it too; from md there is no line across the top. min-content
// lets a screen too short for that fall back to the page scroll. The outputs
// tab scrolls the page. From md the frame keeps a page's 64px under the
// composer and runs that much past the screen, so the composer meets the
// screen's end and the 64px shows only once the page is scrolled to its end;
// below md nothing is under it.
const CHAT_FRAME =
  "h-[calc(100dvh-var(--werft-topbar-h)-var(--werft-shell-notice-h))] min-h-min pb-0 md:h-[calc(100dvh-var(--werft-shell-notice-h)+var(--werft-space-page-bottom))] [&>[data-slot=page-frame-body]]:min-h-0";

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
  timelineExtra,
  notice,
  noApproverAction,
  shareAction,
  viewerUserId,
  unavailable,
  refusal,
}: SessionDetailProps) {
  const { t, locale } = useBlockText();
  const breadcrumb = usePageBreadcrumb();
  const session = useSession(id);
  const [draft, setDraft] = useState("");
  const [draftFor, setDraftFor] = useState(id);
  const [ownTab, setOwnTab] = useState<SessionDetailTab>(tab ?? "chat");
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
  const asked = onTabChange ? (tab ?? "chat") : ownTab;
  const changeTab = onTabChange ?? setOwnTab;
  const lostAccess =
    isApiError(session.error, "NOT_FOUND") ||
    isApiError(session.error, "FORBIDDEN");
  const cleanedUp = cleanedUpAt(session.error);
  const detail = lostAccess ? undefined : session.data;
  // The details tab holds the fork links alone for now: without any, no tab.
  const current = asked === "info" && !hasForkLinks(detail) ? "chat" : asked;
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
  const stepListId = useId();
  // The session whose step list was opened: every other one starts closed.
  const [stepsOpenFor, setStepsOpenFor] = useState<string | null>(null);
  const stepsOpen = stepsOpenFor === id;
  // Left behind, a session starts closed again on the way back.
  if (stepsOpenFor !== null && !stepsOpen) setStepsOpenFor(null);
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
  // the session rests, but on work cut short, which the head says.
  const last = turns.data?.items
    .filter((turn) => turn.status !== "cancelled")
    .at(-1);
  const lostTurnId =
    last?.status === "failed" && isCutOffTurnReason(last.terminal_reason)
      ? last.turn_id
      : null;
  const cutOff = lostTurnId !== null && detail.status === "idle";
  // While the platform opens the work again the stored status still reads as
  // rest, so the head says what the line under it says.
  const reopening = blockedReason(t, detail.attention)?.pending === true;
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
  // The requests sit at the chat's end: open the chat and land on them.
  const showRequests = () => {
    changeTab("chat");
    requestAnimationFrame(() => {
      const title = waitingTitle.current;
      title?.parentElement?.scrollIntoView?.({ block: "nearest" });
      title?.focus({ preventScroll: true });
    });
  };
  const continueTurn = (turnId: string, label?: string) =>
    cutOff && turnId === lostTurnId && detail.admission_state === "active" ? (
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
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-4"
      // Whoever sends wants to see the reply, wherever they had scrolled.
      onSubmit={follow.toEnd}
    >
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
            egressDenials={egressDenials}
            agentName={detail.agent?.name}
            working={working}
            after={
              <>
                {waiting}
                <ClosedRequests items={pending.data?.cancelled} />
                {timelineExtra?.(detail)}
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
      <BudgetExceeded usage={usage.data} attention={detail.attention} />
      <CheckpointHeld session={detail} />
      {/* Held at the screen's end while the page scrolls under it, its box
          16px above that end. */}
      <div className="sticky bottom-0 bg-surface pb-4">
        <SessionComposer
          session={detail}
          unavailable={unavailable}
          refusal={refusal}
          draft={draft}
          onDraftChange={setDraft}
        />
      </div>
    </div>
  );

  // Both panels stay mounted, so a reply being written, an answer in flight
  // and the outputs' own reads survive a switch; Radix leaves a
  // force-mounted panel visible and in the tab order. The class hides it
  // where the host has no Tailwind preflight to honour `hidden` over `flex`.
  const tabPanel = (name: SessionDetailTab) => ({
    value: name,
    forceMount: true as const,
    hidden: name !== current,
    tabIndex: name === current ? 0 : -1,
  });
  const inactiveHidden = "data-[state=inactive]:hidden";

  return (
    <PageFrame className={current === "chat" ? CHAT_FRAME : undefined}>
      <header data-slot="page-header" className="flex min-w-0 flex-col gap-2">
        {/* Top-aligned, so an outcome under the buttons does not move the
            title down. As on every detail page the buttons stand beside the
            way up and the title, level with the first line; the title is a
            button tall to stay level with them where there is no way up. */}
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="flex min-w-0 flex-col">
            {breadcrumb}
            <h1 className="m-0 flex min-h-[var(--werft-control-height-sm)] min-w-0 flex-wrap items-center gap-x-3 gap-y-1 font-medium text-title">
              {/* A server from before titles sends none at all. */}
              {detail.title ? (
                <span className="[overflow-wrap:anywhere]">{detail.title}</span>
              ) : detail.title_deleted_at ? (
                <span className="text-muted-foreground">
                  {t("session.sourceDeleted")}
                </span>
              ) : (
                <span className="font-mono">{shortSessionId(id)}</span>
              )}
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-normal text-body">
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
                  // A wait with its place in line runs wider than a 320px row:
                  // it wraps inside its pill rather than push the page wider.
                  className="min-w-0"
                />
                {/* A paused session otherwise reads the same as an idle one. */}
                {detail.admission_state === "active" ? null : (
                  <StatusLabel
                    axis="admission"
                    state={detail.admission_state}
                    label={t(`sessions.admission.${detail.admission_state}`)}
                    axisLabel={t("sessions.column.admission")}
                    className="shrink-0 whitespace-nowrap"
                  />
                )}
                {detail.preview ? (
                  <Badge variant="violet" className="shrink-0">
                    {t("session.preview")}
                  </Badge>
                ) : null}
              </span>
            </h1>
            <SessionUnderTitle
              // A rename begun here is this session's, never the next one's.
              key={detail.id}
              session={detail}
              onShowForks={() => changeTab("info")}
            />
          </div>
          <div className="flex min-h-[var(--werft-control-height-sm)] flex-wrap items-center gap-x-4 gap-y-2">
            <StreamRestMark rest={events.rest} onWake={events.wake} />
            <SessionControls
              session={detail}
              unavailable={unavailable}
              refusal={refusal}
            />
          </div>
        </div>
        <SessionMeta
          session={detail}
          share={share.data}
          shareFailure={shareFailure}
          // A second press joins the read already going, data or not.
          retryShare={() => void share.refetch({ cancelRefetch: false })}
          shareAction={shareAction}
          viewerUserId={viewerUserId}
        />
        <SessionProgress
          session={detail}
          steps={steps}
          now={now}
          listId={stepListId}
          listOpen={stepsOpen}
          onListToggle={() => setStepsOpenFor(stepsOpen ? null : id)}
          usage={usage.data ? <UsageFigures usage={usage.data} /> : null}
        />
        <SessionContextMeter turns={turns.data?.items} />
        {usage.data && counted ? (
          <CostPerOutcome usage={usage.data} outcomes={counted} />
        ) : null}
        <SessionInputNeeded requests={mine} onShow={showRequests} />
        {steps && steps.steps.length > 0 ? (
          <SessionStepList
            // Each session opens on its own focused step.
            key={detail.id}
            id={stepListId}
            open={stepsOpen}
            session={detail}
            steps={steps}
            now={now}
            cutOffAction={(step) =>
              continueTurn(step.turn.turn_id, t("session.steps.continue"))
            }
          />
        ) : null}
        {usage.error
          ? renderError(usage.error, () => void usage.refetch())
          : null}
        {notice?.(detail)}
      </header>
      <Tabs
        value={current}
        onValueChange={(next) => changeTab(next as SessionDetailTab)}
        className="mt-[var(--werft-space-page-head)] min-h-0 min-w-0 flex-1 gap-[var(--werft-space-block)]"
      >
        {/* overflow-y-hidden: the active underline overhangs the row by 1px. */}
        <div className="overflow-x-auto overflow-y-hidden border-b">
          <TabsList variant="line" aria-label={t("session.tabs.label")}>
            <TabsTrigger value="chat">{t("session.tabs.chat")}</TabsTrigger>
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
            {hasForkLinks(detail) ? (
              <TabsTrigger value="info">{t("session.tabs.info")}</TabsTrigger>
            ) : null}
          </TabsList>
        </div>
        <TabsContent
          {...tabPanel("chat")}
          className={`flex min-h-0 min-w-0 flex-col ${inactiveHidden}`}
        >
          {chat}
        </TabsContent>
        <TabsContent
          {...tabPanel("outputs")}
          className={`flex min-w-0 flex-col gap-[var(--werft-space-section)] ${inactiveHidden}`}
        >
          {/* Mounted anew for another session, so it reports for that one. */}
          <Fragment key={detail.id}>{panelSections?.(detail, report)}</Fragment>
        </TabsContent>
        {hasForkLinks(detail) ? (
          <TabsContent
            {...tabPanel("info")}
            className={`flex min-w-0 flex-col ${inactiveHidden}`}
          >
            <SessionForkGroup session={detail} />
          </TabsContent>
        ) : null}
      </Tabs>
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
              request.closed_reason === "agent_emergency_stopped"
                ? "session.pending.closedEmergencyStop"
                : request.closed_reason === "workspace_emergency_stopped"
                  ? "session.pending.closedWorkspaceEmergencyStop"
                  : "session.pending.closed",
            )}
          </Text>
        </li>
      ))}
    </ul>
  );
}

/** Each surface's mark, by the words that name it. */
const CHANNEL_ICON: Record<
  NonNullable<SessionDetailData["channel"]>,
  (props: { readonly className?: string }) => ReactNode
> = {
  slack: ({ className }) => <SlackMark className={className} />,
  web: ({ className }) => (
    <Globe className={className} strokeWidth={1.5} aria-hidden="true" />
  ),
  api: ({ className }) => (
    <KeyRound className={className} strokeWidth={1.5} aria-hidden="true" />
  ),
};

/** Where the session was started from, with that surface's mark. */
/**
 * The head's one line under the title: the short id to copy, the agent,
 * where the session was started and by whom (the start time on hover), and
 * who sees it. Grey and small; it wraps on a narrow screen.
 */
function SessionMeta({
  session,
  share,
  shareFailure,
  retryShare,
  shareAction,
  viewerUserId,
}: {
  readonly session: SessionDetailData;
  readonly share: SessionShareView | undefined;
  readonly shareFailure: unknown;
  readonly retryShare: () => void;
  readonly shareAction: SessionDetailProps["shareAction"];
  readonly viewerUserId: string | undefined;
}) {
  const { t, locale } = useBlockText();
  const [copied, setCopied] = useState(false);
  const copy = t("session.id.copy");
  const person = session.created_by?.display_name;
  const channel = session.channel;
  const ChannelIcon = channel ? CHANNEL_ICON[channel] : null;
  const started = `${t("session.info.started")} ${formatClockTime(session.created_at, locale, true)}`;
  return (
    <p
      data-slot="session-meta"
      className="m-0 flex min-w-0 flex-wrap items-center gap-x-5 gap-y-1 text-caption text-muted-foreground"
    >
      <span className="inline-flex items-center gap-1">
        <span className="sr-only">{t("session.info.id")}: </span>
        <span className="font-mono">{shortSessionId(session.id)}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-6"
          aria-label={copy}
          title={copy}
          onClick={() => {
            void navigator.clipboard?.writeText(session.id).then(
              () => setCopied(true),
              () => setCopied(false),
            );
          }}
        >
          <Copy className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
        </Button>
        <output className="sr-only">
          {copied ? t("session.id.copied") : null}
        </output>
      </span>
      <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5">
        <Bot
          className="size-3.5 shrink-0"
          strokeWidth={1.5}
          aria-hidden="true"
        />
        <span className="sr-only">{t("session.info.agent")}: </span>
        <AgentName session={session} />
        <AgentRelease agent={session.agent} />
      </span>
      <span
        className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5"
        title={started}
      >
        {ChannelIcon === null ? (
          <UserRound
            className="size-3.5 shrink-0"
            strokeWidth={1.5}
            aria-hidden="true"
          />
        ) : (
          <ChannelIcon className="size-3.5 shrink-0" />
        )}
        <span className="sr-only">{t("session.info.channel")}: </span>
        <span className="[overflow-wrap:anywhere]">
          {[person || null, channel ? t(`session.channel.${channel}`) : null]
            .filter((part) => part !== null)
            .join(" · ") || t("sessions.none")}
        </span>
        {session.slack_permalink ? (
          <SlackMessageLink href={session.slack_permalink} />
        ) : null}
        <span className="sr-only">
          {" · "}
          {started}
        </span>
      </span>
      <SessionShare
        key={session.id}
        share={share}
        failure={shareFailure}
        onRetry={retryShare}
        mine={
          viewerUserId !== undefined &&
          session.created_by?.user_id === viewerUserId
        }
      />
      {share && !shareFailure && shareAction
        ? shareAction(session, share)
        : null}
    </p>
  );
}

/** Null for a scope this build does not know, which may reach fewer people than the workspace. */
function shareText(
  t: BlockText,
  share: SessionShareView,
  mine: boolean,
): string | null {
  if (share.scope === "people")
    return t("session.share.people", { count: share.user_ids.length });
  if (share.scope === "team")
    return t("session.share.team", { count: share.team_ids.length });
  if (share.scope === "private")
    return t(mine ? "session.share.private" : "session.share.privateCreator");
  if (share.scope === "private_channel")
    return t("session.share.privateChannel");
  if (share.scope !== "workspace") return null;
  // Only those inside the agent see it when its managing team is not the
  // holding team.
  return t(
    share.audience_limited
      ? "session.share.workspaceLimited"
      : "session.share.workspace",
  );
}

/**
 * Who sees the session, read only. Nothing on its first read or for a viewer
 * who may no longer read it. A failed read says so in its place, even over
 * an earlier answer, which may no longer be true, and keeps saying so while
 * it reads again, unless another session has failed since.
 */
function SessionShare({
  share,
  failure,
  onRetry,
  mine,
}: {
  readonly share: SessionShareView | undefined;
  readonly failure: unknown;
  readonly onRetry: () => void;
  /** The viewer started the session. */
  readonly mine: boolean;
}) {
  const { t } = useBlockText();
  const failedId = useId();
  const pressed = useRef(false);
  const shown = useRef<HTMLElement | null>(null);
  const text = share ? shareText(t, share, mine) : null;
  // A pressed retry takes its button away; focus lands on what it brought.
  useLayoutEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    if (!failure && text !== null && focusLost(shown.current))
      shown.current?.focus();
  }, [failure, text]);
  if (isApiError(failure, "NOT_FOUND") || isApiError(failure, "FORBIDDEN"))
    return null;
  if (failure) {
    return (
      <Text
        as="span"
        variant="meta"
        className="inline-flex flex-wrap items-center gap-x-1.5 text-muted-foreground"
      >
        <Text
          as="span"
          variant="meta"
          id={failedId}
          role="alert"
          className="text-muted-foreground"
        >
          {t("session.share.failed")}
        </Text>
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto px-0 text-caption"
          aria-describedby={failedId}
          onClick={() => {
            pressed.current = true;
            onRetry();
          }}
        >
          {t("session.share.retry")}
        </Button>
      </Text>
    );
  }
  if (text === null) return null;
  return (
    <Text
      // Text types its ref as a paragraph whatever `as` says; this is a span.
      ref={(node: HTMLElement | null) => {
        shown.current = node;
      }}
      tabIndex={-1}
      as="span"
      variant="meta"
      className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground"
    >
      <UsersRound
        className="size-3.5 shrink-0"
        strokeWidth={1.5}
        aria-hidden="true"
      />
      <Text as="span" className="sr-only">
        {t("session.share.title")}:{" "}
      </Text>
      {text}
    </Text>
  );
}

/**
 * The agent's name, opening its page when the viewer can read that agent;
 * plain text for a deleted one or one the viewer may not read, marked when
 * the agent is archived. Without a name, a session the server hid the agent
 * of says so rather than "none".
 */
function AgentName({ session }: { readonly session: SessionDetailData }) {
  const { t } = useBlockText();
  const { renderLink } = useWerft();
  const agent = session.agent;
  const openable = useAgentOpenable(agent?.id);
  if (!agent) {
    return t(
      session.agent_hidden ? "session.agent.hidden" : "session.agent.none",
    );
  }
  const name = openable
    ? renderLink({
        to: "agent",
        id: agent.id,
        className:
          "text-(color:--werft-color-link) underline underline-offset-2",
        children: agent.name,
      })
    : agent.name;
  if (!agent.archived) return name;
  return (
    <>
      {name}
      <Badge variant="gray" className="text-muted-foreground">
        {t("session.agent.archived")}
      </Badge>
    </>
  );
}

const MUTED = "text-muted-foreground";

const RELEASE_UNAPPLIED: Record<ReleaseUnappliedReason, ModuleMessageKey> = {
  engine_changed: "session.release.unapplied.engineChanged",
  connection_missing: "session.release.unapplied.connectionMissing",
  model_removed: "session.release.unapplied.modelRemoved",
  runtime_unshipped: "session.release.unapplied.runtimeUnshipped",
  credential_unbound: "session.release.unapplied.credentialUnbound",
  caller_limited: "session.release.unapplied.callerLimited",
  spec_unverified: "session.release.unapplied.specUnverified",
  skills_unresolved: "session.release.unapplied.skillsUnresolved",
};

/**
 * The release the session is pinned to, outside the agent's link. Not the
 * agent's active release only when the server says so; an older server's
 * null claims nothing, and an active one needs no word. Why the active one
 * could not be applied says as much, so it stands in that word's place.
 */
function AgentRelease({
  agent,
}: {
  readonly agent: SessionDetailData["agent"];
}) {
  const { t } = useBlockText();
  // Named by when it was saved; an older server without the label names it
  // by nothing a person reads.
  if (!agent || agent.release_label == null) return null;
  const name = agent.release_label;
  const reason = agent.release_unapplied_reason;
  // A reason a newer server sends that this build does not know reads as
  // the plain "not active". A known one shows on the active release too:
  // there it is the release's skills the session could not take.
  const known =
    reason != null && Object.hasOwn(RELEASE_UNAPPLIED, reason)
      ? RELEASE_UNAPPLIED[reason]
      : null;
  const notActive =
    known ??
    (agent.release_is_active === false ? "session.release.notActive" : null);
  return (
    <Text
      as="span"
      variant="meta"
      className={`min-w-0 ${MUTED} [overflow-wrap:anywhere]`}
    >
      {/* Every part on the meta line's own size, line and grey. Only the
          dots are hidden; the spaces still part the words when read. */}
      <Text as="span" variant="meta" className={MUTED} aria-hidden="true">
        ·
      </Text>{" "}
      <Text as="span" variant="meta" className="sr-only">
        {t("session.release.title")}:{" "}
      </Text>
      <Text as="span" variant="meta" className={MUTED} mono>
        {name}
      </Text>
      {notActive !== null ? (
        <>
          {" "}
          <Text as="span" variant="meta" className={MUTED} aria-hidden="true">
            {"· "}
          </Text>
          {t(notActive)}
        </>
      ) : null}
    </Text>
  );
}

/** The progress line's last part: what the session cost and its tokens. */
function UsageFigures({ usage }: { readonly usage: SessionUsageResponse }) {
  const { t, locale } = useBlockText();
  return (
    <span className="inline-flex items-center gap-[var(--werft-space-1)] tabular-nums">
      <Gauge
        className="size-[var(--werft-leading-caption)] shrink-0"
        strokeWidth={1.5}
        aria-hidden="true"
      />
      <span className="sr-only">{t("session.usage")}: </span>
      <Cost usage={usage} />
      {" · "}
      {t("session.info.tokens")}{" "}
      {new Intl.NumberFormat(locale).format(usage.token_count)}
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

/** The cost so far, and why it may still grow when it is not final. */
function Cost({ usage }: { readonly usage: SessionUsageResponse }) {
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
  return (
    <span className="flex min-w-0 flex-col">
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
}: {
  readonly usage: SessionUsageResponse | undefined;
  readonly attention: SessionDetailData["attention"];
}) {
  const { t, locale } = useBlockText();
  const refused = attention?.code === "BUDGET_EXCEEDED" ? attention : undefined;
  const owner = refused?.budget_owner;
  const reserve = refused?.budget_reserve_cost_usd;
  // UTC, or none as an older API answers, keeps the UTC words.
  const zone =
    refused?.budget_time_zone === "UTC" ? undefined : refused?.budget_time_zone;
  const date = refused?.budget_lifts_on;
  const text = usage?.budget_exceeded
    ? t("session.usage.budgetExceeded")
    : owner !== undefined && reserve !== undefined
      ? t("session.event.error.budgetReserve", {
          cost: OPERATIONS_MESSAGES[locale].format.usd(reserve),
        })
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
    </output>
  );
}
