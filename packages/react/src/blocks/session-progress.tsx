import {
  type PendingRequest,
  type SessionDetail as SessionDetailData,
  TURN_WORKER_GONE_REASON,
} from "@werft-ai/contracts";
import {
  Button,
  cn,
  formatDuration,
  type StatusDotStatus,
  StatusText,
  Text,
} from "@werft-ai/ui";
import { Clock, ListChecks, Wrench } from "lucide-react";
import { type ReactNode, useId } from "react";
import type { ModuleMessageKey } from "../messages/index.ts";
import { useWerft } from "../provider.tsx";
import { useAgentOpenable } from "../sessions.ts";
import {
  cutOffReasonWords,
  type SessionStep,
  type SessionStepState,
  type SessionSteps,
  sessionTime,
} from "./session-steps.ts";
import { type BlockText, useBlockText } from "./text.ts";
import { TurnFigures } from "./turn-figures.tsx";

const STATE_LABEL: Record<SessionStepState, ModuleMessageKey> = {
  queued: "session.steps.state.queued",
  running: "session.steps.state.running",
  approval: "session.steps.state.approval",
  answer: "session.steps.state.answer",
  done: "session.steps.state.done",
  failed: "session.steps.state.failed",
  cut_off: "session.steps.state.cut_off",
  stopped: "session.steps.state.stopped",
  went_on: "session.steps.state.went_on",
  unknown: "session.steps.state.unknown",
};

/** A step's state as the dot beside its name. */
const STATE_DOT: Record<SessionStepState, StatusDotStatus> = {
  queued: "idle",
  running: "run",
  approval: "wait",
  answer: "wait",
  done: "done",
  failed: "failed",
  cut_off: "failed",
  stopped: "idle",
  went_on: "idle",
  unknown: "idle",
};

/** The step whose tool calls the line counts: the focused one, else the last. */
function headStep(steps: SessionSteps): SessionStep | undefined {
  return steps.steps[steps.focus ?? steps.steps.length - 1];
}

const FIGURE = "inline-flex items-center gap-1 whitespace-nowrap tabular-nums";
const FIGURE_ICON = "size-3.5 shrink-0";

export interface SessionProgressProps {
  readonly session: SessionDetailData;
  /** Undefined until the turns are read: the line then leaves steps out. */
  readonly steps: SessionSteps | undefined;
  readonly now: number;
  /** The session's cost and tokens, drawn after the line's own figures. */
  readonly usage?: ReactNode;
  /** Drawn last, such as the mark of a paused live stream. */
  readonly after?: ReactNode;
}

/**
 * The band over the conversation: which step of how many, the tool calls of
 * that step, the time the turns have run and what they cost, then why the
 * session is blocked. The steps themselves are in the activity tab.
 */
export function SessionProgress({
  session,
  steps,
  now,
  usage,
  after,
}: SessionProgressProps) {
  const { t, locale } = useBlockText();
  const step = steps ? headStep(steps) : undefined;
  const blocked =
    steps && steps.steps.length > 0
      ? blockedReason(t, session.attention)
      : null;
  const duration = steps
    ? formatDuration(sessionTime(session, steps, now), locale)
    : null;
  return (
    <div
      data-slot="session-progress"
      className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 rounded-control bg-surface-sunken px-3 py-2 text-caption text-muted-foreground"
    >
      {steps && steps.steps.length > 0 ? (
        <span className={FIGURE}>
          <ListChecks
            className={FIGURE_ICON}
            strokeWidth={1.5}
            aria-hidden="true"
          />
          {t("session.steps.progress", {
            // The step under way; with none, how many have ended done.
            current:
              steps.focus === null
                ? steps.steps.filter((one) => one.state === "done").length
                : steps.focus + 1,
            total: steps.steps.length,
          })}
        </span>
      ) : null}
      {step && step.toolCalls > 0 ? (
        <span className={FIGURE}>
          <Wrench
            className={FIGURE_ICON}
            strokeWidth={1.5}
            aria-hidden="true"
          />
          {t(
            step.toolCallsPartial
              ? "session.progress.toolsAtLeast"
              : "session.progress.tools",
            { count: step.toolCalls },
          )}
        </span>
      ) : null}
      {duration ? (
        <span className={FIGURE}>
          <Clock className={FIGURE_ICON} strokeWidth={1.5} aria-hidden="true" />
          {t("session.progress.time", { duration })}
        </span>
      ) : null}
      {usage}
      {after}
      {blocked ? (
        <div className="w-full">
          <BlockedNote
            blocked={blocked}
            agent={session.agent}
            // With no step to sit in, the reason says what it holds up.
            {...(steps?.focus === null
              ? { lead: t("session.steps.blocked") }
              : {})}
          />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Says the session waits on the viewer, how many approvals and questions, and
 * takes them to the requests. Nothing while none is open.
 */
export function SessionInputNeeded({
  requests,
  onShow,
}: {
  readonly requests: readonly PendingRequest[];
  readonly onShow: () => void;
}) {
  const { t } = useBlockText();
  const titleId = useId();
  if (requests.length === 0) return null;
  const approvals = requests.filter((r) => r.kind === "permission").length;
  const questions = requests.length - approvals;
  const counts = [
    approvals > 0
      ? t("session.needsInput.approvals", { count: approvals })
      : null,
    questions > 0
      ? t("session.needsInput.questions", { count: questions })
      : null,
  ].filter((part) => part !== null);
  return (
    <section
      data-slot="session-input-needed"
      aria-labelledby={titleId}
      className="flex min-w-0 flex-wrap items-center justify-between gap-x-[var(--werft-space-4)] gap-y-[var(--werft-space-2)] rounded-control border border-[var(--werft-tone-attention-border)] bg-card px-[var(--werft-space-3)] py-[var(--werft-space-2)]"
    >
      <p className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-[var(--werft-space-2)] text-body">
        <span id={titleId} className="font-medium">
          {t("session.needsInput.title")}
        </span>
        <span className="text-muted-foreground tabular-nums">
          {counts.join(" · ")}
        </span>
      </p>
      <Button type="button" variant="outline" size="sm" onClick={onShow}>
        {t("session.needsInput.show")}
      </Button>
    </section>
  );
}

type Blocked = {
  readonly text: string;
  /** The fix is in the agent's settings. */
  readonly agent: boolean;
  /** The platform is getting the session going again: no fault to fix. */
  readonly pending?: true;
};

/**
 * Why the session takes no next step, from its attention. A limit has its own
 * line above the composer, and a pause or close refusal blocks no step.
 */
export function blockedReason(
  t: BlockText,
  attention: SessionDetailData["attention"],
): Blocked | null {
  if (!attention) return null;
  const decision = (retryAt: string | null) =>
    t(
      retryAt === null
        ? "session.blocked.needsDecision"
        : "session.blocked.retrying",
    );
  switch (attention.code) {
    case "CONTEXT_GAP":
      return { text: t("session.blocked.contextGap"), agent: false };
    case "CATALOG_MISMATCH":
      return { text: t("session.blocked.catalogMismatch"), agent: true };
    case "NO_WORKER_IMAGE":
      return { text: t("session.blocked.noWorkerImage"), agent: false };
    case "RESTORE_FAILED":
      return attention.retry_at === null
        ? {
            text: `${t(
              attention.reason === "remote_base_refused"
                ? "session.blocked.remoteBaseRefused"
                : "session.blocked.restoreFailed",
            )} ${decision(null)}`,
            agent: false,
          }
        : { text: t("session.blocked.reopening"), agent: false, pending: true };
    case "STARTUP_FAILED":
      return {
        text: `${t("session.blocked.startupFailed")} ${decision(attention.retry_at)}`,
        agent: false,
      };
    case "TRANSCRIPT_LIMIT":
      return attention.reason === "transcript_near_limit"
        ? null
        : { text: t("session.blocked.transcriptLimit"), agent: false };
    case "SOURCE_DELETED":
      return { text: t("session.blocked.sourceDeleted"), agent: false };
    default:
      return null;
  }
}

function AgentFix({ agent }: { readonly agent: SessionDetailData["agent"] }) {
  const { t } = useBlockText();
  const { renderLink } = useWerft();
  const openable = useAgentOpenable(agent?.id);
  if (!agent || !openable) return null;
  return renderLink({
    to: "agent",
    id: agent.id,
    className:
      "inline-flex w-fit items-center text-caption text-(color:--werft-color-link) underline",
    children: t("session.steps.openAgent"),
  });
}

function BlockedNote({
  blocked,
  agent,
  lead,
}: {
  readonly blocked: Blocked;
  readonly agent: SessionDetailData["agent"];
  readonly lead?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-[var(--werft-space-1)]">
      <Text
        variant="meta"
        className={cn(
          "m-0",
          blocked.pending ? "text-muted-foreground" : "text-destructive",
        )}
      >
        {lead && !blocked.pending ? `${lead} ` : null}
        {blocked.text}
      </Text>
      {blocked.agent ? <AgentFix agent={agent} /> : null}
    </div>
  );
}

export interface SessionStepListProps {
  readonly session: SessionDetailData;
  readonly steps: SessionSteps;
  readonly now: number;
  /** The fix for a step a lost worker cut off, drawn under its row. */
  readonly cutOffAction?: (step: SessionStep) => ReactNode;
}

/**
 * The session's turns as numbered steps, a row each, none folded: an ended
 * turn's context and where its time went, and what a step still needs from
 * someone (a cut-off turn to go on with, why the next one cannot start) stand
 * under its row. Tool calls unfold in the conversation only.
 */
export function SessionStepList({
  session,
  steps,
  now,
  cutOffAction,
}: SessionStepListProps) {
  const { t } = useBlockText();
  const titleId = useId();
  const blocked = blockedReason(t, session.attention);
  return (
    <section
      aria-labelledby={titleId}
      data-slot="session-steps"
      className="flex min-w-0 flex-col"
    >
      <h2 id={titleId} className="m-0 mt-1 mb-1 font-medium text-control">
        {t("session.steps.title")}
      </h2>
      {steps.steps.length === 0 ? (
        <Text variant="meta" className="m-0 py-2">
          {t("session.steps.empty")}
        </Text>
      ) : (
        <ol className="m-0 flex list-none flex-col p-0">
          {steps.steps.map((step, index) => {
            const focused = index === steps.focus;
            return (
              <StepRow
                key={step.turn.turn_id}
                step={step}
                now={now}
                current={focused && steps.current}
                blocked={focused ? blocked : null}
                agent={session.agent}
                cutOffAction={cutOffAction}
              />
            );
          })}
        </ol>
      )}
      {steps.focus === null && blocked ? (
        <div className="pt-2">
          <BlockedNote
            blocked={blocked}
            agent={session.agent}
            lead={t("session.steps.blocked")}
          />
        </div>
      ) : null}
    </section>
  );
}

function StepRow({
  step,
  now,
  current,
  blocked,
  agent,
  cutOffAction,
}: {
  readonly step: SessionStep;
  readonly now: number;
  readonly current: boolean;
  readonly blocked: Blocked | null;
  readonly agent: SessionDetailData["agent"];
  readonly cutOffAction: SessionStepListProps["cutOffAction"];
}) {
  const { t, locale } = useBlockText();
  const { turn, state } = step;
  const message =
    turn.source_deleted_at || turn.message === ""
      ? t("session.sourceDeleted")
      : turn.message;
  const started = turn.started_at ? Date.parse(turn.started_at) : null;
  const ended = turn.ended_at ? Date.parse(turn.ended_at) : null;
  // A turn the session no longer runs has an end the turns read lacks.
  const time =
    started === null || (ended === null && state === "unknown")
      ? null
      : formatDuration(Math.max(0, (ended ?? now) - started), locale);
  const workerGone = turn.terminal_reason === TURN_WORKER_GONE_REASON;
  // An ended turn's size and time stay in view, unfolded; one that recorded
  // neither adds no line.
  const figures =
    turn.ended_at !== null && (turn.context != null || turn.timing != null);
  const under = figures || state === "cut_off" || blocked !== null;
  return (
    <li
      aria-current={current ? "step" : undefined}
      data-state={state}
      className="flex min-h-[var(--werft-row-min-height)] min-w-0 flex-col justify-center border-b py-2.5 last:border-b-0"
    >
      <div className="flex min-h-6 min-w-0 items-center gap-3 text-control">
        <span className="sr-only">
          {t("session.steps.step", { number: step.number })}:{" "}
        </span>
        <span
          className={cn("min-w-0 flex-1 truncate", current && "font-medium")}
          title={message}
        >
          {message}
        </span>
        <StatusText status={STATE_DOT[state]} className="text-caption">
          {t(STATE_LABEL[state])}
        </StatusText>
        {time ? (
          <span className="whitespace-nowrap text-caption text-muted-foreground tabular-nums">
            {time}
          </span>
        ) : null}
      </div>
      {under ? (
        <div className="flex min-w-0 flex-col gap-1 pt-1">
          {figures ? <TurnFigures turn={turn} /> : null}
          {state === "cut_off" ? (
            <div className="flex min-w-0 flex-col items-start gap-1">
              <Text variant="meta" className="m-0 text-destructive">
                {t(
                  cutOffReasonWords(turn.terminal_reason) ??
                    "session.steps.cutOff",
                )}
              </Text>
              {cutOffAction?.(step)}
              {workerGone ? (
                <Text variant="meta" className="m-0">
                  {t("session.event.workerGoneNote")}
                </Text>
              ) : null}
            </div>
          ) : null}
          {blocked ? <BlockedNote blocked={blocked} agent={agent} /> : null}
        </div>
      ) : null}
    </li>
  );
}
