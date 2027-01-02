import { Link as RouterLink } from "@tanstack/react-router";
import type { components } from "@werft-ai/client";
import type {
  InboundDropReason,
  WaitEndReason,
  WaitHeldCause,
  WaitHeldReason,
} from "@werft-ai/contracts";
import {
  Button,
  Code,
  cn,
  Fold,
  formatTableDateTime,
  KeyValueList,
  Link,
  type StatusDotStatus,
  StatusText,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { ChevronRight, ExternalLink } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  type Locale,
  type MessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";
import { BudgetStopHelp } from "../routes/agent-detail/budget.tsx";
import { withNodes } from "./with-nodes.tsx";

// The pieces of one wait in a list of what agents watch. They know nothing of
// the table around them, so any list of waits draws the same row.

export type Watch =
  components["schemas"]["ListWatchesResponse"]["items"][number];
export type Wait = Extract<Watch, { type: "wait" }>["wait"];
type WaitEvent = Wait["events"][number];

// Each table is keyed by the server's words. A value a later server adds
// still lists, as unknown.
const TARGET_LABEL = {
  pr_checks: "waits.on.pr_checks",
  pr_review: "waits.on.pr_review",
  pr_merged: "waits.on.pr_merged",
  slack_reply: "waits.on.slack_reply",
  time: "waits.on.time",
} as const satisfies Record<string, MessageKey>;

const STATE_LABEL = {
  waiting: "waits.state.waiting",
  waking: "waits.state.waking",
  held: "waits.state.held",
  ended: "waits.state.ended",
} as const satisfies Record<Wait["state"], MessageKey>;

const HELD_LABEL = {
  same_failure: "waits.held.same_failure",
  budget: "waits.held.budget",
  session_limit: "waits.held.session_limit",
  work_stopped: "waits.held.work_stopped",
  emergency_stopped: "waits.held.emergency_stopped",
} as const satisfies Record<WaitHeldReason, MessageKey>;

/** Instead of `same_failure`, where its turns were refused the model. */
const HELD_CAUSE_LABEL = {
  budget: "waits.cause.budget",
  session_limit: "waits.cause.session_limit",
  unknown_price: "waits.cause.unknown_price",
  limits: "waits.cause.limits",
  mixed: "waits.cause.mixed",
} as const satisfies Record<WaitHeldCause, MessageKey>;

const END_LABEL = {
  done: "waits.end.done",
  expired: "waits.end.expired",
  cancelled_by_person: "waits.end.cancelled_by_person",
  cancelled_by_agent: "waits.end.cancelled_by_agent",
  push_cancelled: "waits.end.push_cancelled",
  place_gone: "waits.end.place_gone",
  channel_shared: "waits.end.channel_shared",
  repository_gone: "waits.end.repository_gone",
  asker_gone: "waits.end.asker_gone",
  needs_person: "waits.end.needs_person",
  restarted: "waits.end.restarted",
} as const satisfies Record<WaitEndReason, MessageKey>;

const RESULT_LABEL = {
  received: "waits.result.received",
  delivered: "waits.result.delivered",
  dropped: "waits.result.dropped",
  failed: "waits.result.failed",
} as const satisfies Record<WaitEvent["state"], MessageKey>;

const DROP_LABEL = {
  not_repository_writer: "waits.drop.not_repository_writer",
  not_a_person: "waits.drop.not_a_person",
  already_a_turn: "waits.drop.already_a_turn",
  target_ended: "waits.drop.target_ended",
  expired: "waits.drop.expired",
  superseded: "waits.drop.superseded",
  asker_gone: "waits.drop.asker_gone",
  needs_person: "waits.drop.needs_person",
  nothing_to_do: "waits.drop.nothing_to_do",
  not_own_commit: "waits.drop.not_own_commit",
  fix_limit: "waits.drop.fix_limit",
  commit_limit: "waits.drop.commit_limit",
} as const satisfies Record<InboundDropReason, MessageKey>;

const REVIEW_LABEL = {
  APPROVED: "waits.event.review.APPROVED",
  CHANGES_REQUESTED: "waits.event.review.CHANGES_REQUESTED",
  COMMENTED: "waits.event.review.COMMENTED",
} as const satisfies Record<string, MessageKey>;

/** What happens next, or why nothing will; a cancelled one needs no more. */
const NEXT_LABEL = {
  waiting: "waits.next.waiting",
  waking: "waits.next.waking",
  connection: "waits.next.connection",
  same_failure: "waits.next.same_failure",
  budget: "waits.next.budget",
  session_limit: "waits.next.session_limit",
  work_stopped: "waits.next.work_stopped",
  emergency_stopped: "waits.next.emergency_stopped",
  done: "waits.next.done",
  push_cancelled: "waits.next.push_cancelled",
  place_gone: "waits.next.place_gone",
  channel_shared: "waits.next.channel_shared",
  repository_gone: "waits.next.repository_gone",
  asker_gone: "waits.next.asker_gone",
  needs_person: "waits.next.needs_person",
  restarted: "waits.next.restarted",
  refused_budget: "waits.next.refused.budget",
  refused_session_limit: "waits.next.refused.session_limit",
  refused_unknown_price: "waits.next.refused.unknown_price",
  refused_limits: "waits.next.refused.limits",
  refused_mixed: "waits.next.refused.mixed",
} as const satisfies Record<string, MessageKey>;

/** Instead of those that speak of news, for a wait for a time. */
const TIME_NEXT_LABEL = {
  waiting: "waits.next.time.waiting",
  waking: "waits.next.time.waking",
  connection: "waits.next.time.connection",
  work_stopped: "waits.next.time.work_stopped",
  done: "waits.next.time.done",
  needs_person: "waits.next.time.needs_person",
} as const satisfies Record<string, MessageKey>;

export function labelOf(
  table: Readonly<Record<string, MessageKey>>,
  value: string,
): MessageKey | null {
  return Object.hasOwn(table, value) ? (table[value] as MessageKey) : null;
}

/** "12월 22일": a day named without its clock, for a date days away. */
export function dayOf(value: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, {
    month: "long",
    day: "numeric",
  }).format(new Date(value));
}

/** Whether it waits for a reply in its thread. */
export const onReply = ({ target }: Wait): boolean =>
  target.kind === "slack_reply";

export const onTime = ({ target }: Wait): boolean => target.kind === "time";

/** "PR #491", or "commit 1a2b3c4" with no pull request; null for one not opened yet. */
export function waitSubject({
  pull_request_number: number,
  commit_sha: commit,
}: {
  readonly pull_request_number: number | null;
  readonly commit_sha?: string | null | undefined;
}): string | null {
  if (number !== null) return `PR #${number}`;
  return commit ? `commit ${commit.slice(0, 7)}` : null;
}

/** A later server's wait may be for something else than these. */
export const onPullRequest = (wait: Wait): boolean =>
  !onReply(wait) &&
  !onTime(wait) &&
  labelOf(TARGET_LABEL, wait.target.kind) !== null;

/** The pull request that is its session's work, "PR #491"; null for any other. */
export const followedPull = (watch: Watch): string | null =>
  watch.type === "wait" && watch.wait.follows
    ? waitSubject(watch.wait.target)
    : null;

/** How much of the agent's note a title holds, in characters as they are read. */
const NOTE_SHOWN = 80;
const characters = new Intl.Segmenter();

/** The note on one line, with nothing in it that turns the words around it. */
const noteLine = (note: string) =>
  note
    .replace(/\p{Bidi_Control}/gu, "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();

function shortNote(note: string): string {
  const line = noteLine(note);
  const shown = [...characters.segment(line)].slice(0, NOTE_SHOWN + 1);
  const end = shown[NOTE_SHOWN]?.index;
  return end === undefined ? line : `${line.slice(0, end).trimEnd()}…`;
}

/** The whole note of a time under one press, where its title cuts it. */
export function WaitNote({ wait }: { readonly wait: Wait }) {
  const { t } = useI18n();
  const { note } = wait;
  if (!onTime(wait) || !note || shortNote(note) === noteLine(note)) return null;
  return (
    <Fold label={t("agent.followUps.details")}>
      <p className="m-0 whitespace-pre-wrap wrap-anywhere">{note}</p>
    </Fold>
  );
}

/** What a wait is called; a time also by what the agent is to look at. */
export function waitTitle(t: Translate, wait: Wait): string {
  const name = waitName(t, wait);
  return onTime(wait) && wait.note ? `${name} · ${shortNote(wait.note)}` : name;
}

/**
 * "PR #491 · CI가 끝나면", or "PR을 여는 중 · CI가 끝나면" while it is not
 * opened; "스레드에 답글이 오면" for a reply, "한 번 다시 보기" for a time.
 */
export function waitName(t: Translate, wait: Wait): string {
  const { state, target } = wait;
  const what = t(
    wait.follows
      ? "waits.on.follows"
      : (labelOf(TARGET_LABEL, target.kind) ?? "waits.unknown"),
  );
  const pr = waitSubject(target);
  if (pr !== null) return t("waits.title", { pr, what });
  if (!onPullRequest(wait)) return what;
  return t(
    state === "waiting" ? "waits.title.opening" : "waits.title.notOpened",
    { what },
  );
}

/** The row's name, a button that opens the details below it. */
export function WaitTitle({
  wait,
  open,
  detailsId,
  onToggle,
}: {
  readonly wait: Wait;
  readonly open: boolean;
  readonly detailsId: string;
  readonly onToggle: () => void;
}) {
  const { t } = useI18n();
  return (
    <Button
      type="button"
      variant="link"
      className="h-auto w-fit max-w-full justify-start gap-1 whitespace-normal px-0 py-0 text-start text-foreground"
      aria-expanded={open}
      aria-controls={open ? detailsId : undefined}
      onClick={onToggle}
    >
      <ChevronRight
        aria-hidden="true"
        data-open={open}
        className="size-4 text-muted-foreground transition-transform data-[open=true]:rotate-90 motion-reduce:transition-none"
      />
      {waitTitle(t, wait)}
    </Button>
  );
}

/** Why what came in has not been carried on from; null when nothing holds it. */
function stuckOn(wait: Wait): MessageKey | null {
  if (wait.connection_refused) return "waits.stuck.connection";
  const cause = wait.held_cause && labelOf(HELD_CAUSE_LABEL, wait.held_cause);
  if (cause) return cause;
  return wait.held_reason === null
    ? null
    : labelOf(HELD_LABEL, wait.held_reason);
}

/** A stopped wait's reason in the inbox's read, in a few words. */
export function stoppedWhy(
  t: Translate,
  {
    reason,
    held_cause,
  }: { readonly reason: string; readonly held_cause?: string | undefined },
): string {
  return t(
    (held_cause && labelOf(HELD_CAUSE_LABEL, held_cause)) ||
      (labelOf(HELD_LABEL, reason) ??
        labelOf(END_LABEL, reason) ??
        "waits.unknown"),
  );
}

/** "멈춤 · 같은 실패 세 번", and the dot before it. */
export function waitState(
  t: Translate,
  wait: Wait,
): { readonly dot: StatusDotStatus; readonly label: string } {
  const held =
    wait.state === "held" || wait.connection_refused ? stuckOn(wait) : null;
  const state = t(labelOf(STATE_LABEL, wait.state) ?? "waits.unknown");
  const both = held === null ? state : `${state} · ${t(held)}`;
  return {
    dot: wait.state === "waiting" || wait.state === "waking" ? "run" : "idle",
    // The label of an emergency stop says that it is stopped as well.
    label: held === HELD_LABEL.emergency_stopped ? t(held) : both,
  };
}

export function WaitStatus({ wait }: { readonly wait: Wait }) {
  const { t } = useI18n();
  const { dot, label } = waitState(t, wait);
  return (
    <StatusText status={dot} className="whitespace-normal">
      {label}
    </StatusText>
  );
}

/**
 * What `place_gone` is called: in a thread, with no session, or on a pull
 * request, which another session may have taken over.
 */
function goneFrom(wait: Wait): "thread" | "pull" | null {
  if (wait.end_reason !== "place_gone") return null;
  if (wait.session_id === null) return "thread";
  return onPullRequest(wait) ? "pull" : null;
}

const GONE_END = {
  thread: "waits.end.place_gone.thread",
  pull: "waits.end.place_gone.pull",
} as const;
const GONE_NEXT = {
  thread: "waits.next.place_gone.thread",
  pull: "waits.next.place_gone.pull",
} as const;

/** Which limit of failed checks ended a wait for them; null for any other end. */
function checksLimitOf(wait: Wait): "fix_limit" | "commit_limit" | null {
  if (wait.end_reason !== "done" || wait.target.kind !== "pr_checks")
    return null;
  const last = wait.events.at(-1)?.drop_reason;
  return last === "fix_limit" || last === "commit_limit" ? last : null;
}

/** When the session looks again; null for a wait that is for no time. */
const dueOf = (wait: Wait, locale: Locale): string | null =>
  wait.target.due_at
    ? formatTableDateTime(wait.target.due_at, locale, { now: Date.now() })
    : null;

/**
 * "12월 22일까지" while open, or "다음 확인 오후 3:00" for a time; "12월 14일 ·
 * 기한이 지남" once ended.
 */
export function waitWhen(t: Translate, locale: Locale, wait: Wait): string {
  if (wait.ended_at === null) {
    const due = dueOf(wait, locale);
    if (due !== null) return t("agent.followUps.nextCheck", { time: due });
    return t("waits.until", { date: dayOf(wait.expires_at, locale) });
  }
  const gone = goneFrom(wait);
  const limit = checksLimitOf(wait);
  const reason = gone
    ? GONE_END[gone]
    : limit
      ? DROP_LABEL[limit]
      : wait.end_reason && labelOf(END_LABEL, wait.end_reason);
  return [dayOf(wait.ended_at, locale), ...(reason ? [t(reason)] : [])].join(
    " · ",
  );
}

export function WaitWhen({ wait }: { readonly wait: Wait }) {
  const { t, locale } = useI18n();
  return waitWhen(t, locale, wait);
}

/** A push an update ended: no one looked whether it got to GitHub. */
const pushUnknown = (event: WaitEvent) =>
  event.push_failure === "server_updated";

/** What a turn went on from: "PR #498의 CI가 끝나 이어서 함". */
export function wentOnFrom(
  t: Translate,
  { target }: Wait,
  event: WaitEvent,
): string {
  if (target.kind === "time") return t("waits.wentOn.time");
  const pr = waitSubject(target) ?? t("waits.wentOn.newPr");
  return t(
    pushUnknown(event)
      ? "waits.wentOn.pushUnknown"
      : event.push_failure !== null
        ? "waits.wentOn.pushFailed"
        : event.checks
          ? "waits.wentOn.checks"
          : event.review
            ? "waits.wentOn.review"
            : event.merged === null
              ? "waits.wentOn.news"
              : event.merged
                ? "waits.wentOn.merged"
                : "waits.wentOn.closed",
    { pr },
  );
}

function EventWhat({
  wait,
  event,
}: {
  readonly wait: Wait;
  readonly event: WaitEvent;
}) {
  const { t } = useI18n();
  if (onReply(wait)) return t("waits.event.reply");
  if (onTime(wait)) return t("waits.event.time");
  if (pushUnknown(event)) return t("waits.event.pushUnknown");
  if (event.push_failure !== null) {
    return withNodes((vars) => t("waits.event.pushFailed", vars), {
      code: <Code className="wrap-anywhere">{event.push_failure}</Code>,
    });
  }
  if (event.checks) {
    const { failed_count: count, failed } = event.checks;
    return count === 0
      ? t("waits.event.checksPassed")
      : withNodes((vars) => t("waits.event.checksFailed", { ...vars, count }), {
          names: <Code className="wrap-anywhere">{failed.join(", ")}</Code>,
        });
  }
  if (event.review) {
    return t(
      labelOf(REVIEW_LABEL, event.review.state) ?? "waits.event.review.other",
      { author: event.review.author ?? t("waits.unknown") },
    );
  }
  if (event.comment) {
    return t("waits.event.comment", {
      author: event.comment.author ?? t("waits.unknown"),
    });
  }
  if (event.merged !== null) {
    return t(event.merged ? "waits.event.merged" : "waits.event.closed");
  }
  return t("waits.unknown");
}

/** What became of an event, and why: "보류 · 같은 실패 세 번". */
function resultOf(t: Translate, wait: Wait, event: WaitEvent): string {
  // Kept for the next turn, whatever starts it: nothing holds it up.
  if (event.comment && event.state === "received" && wait.state === "waiting") {
    return t("waits.result.next");
  }
  const result = t(labelOf(RESULT_LABEL, event.state) ?? "waits.unknown");
  const reason =
    event.state === "received"
      ? stuckOn(wait)
      : event.drop_reason === "not_a_person" && onReply(wait)
        ? // A bot's post is never recorded: it is a guest's or an outsider's.
          "waits.drop.not_a_member"
        : event.drop_reason && labelOf(DROP_LABEL, event.drop_reason);
  // The server names no cause for one that broke on the way.
  const why =
    reason ?? (event.state === "failed" ? "waits.failed.unknown" : null);
  return why ? `${result} · ${t(why)}` : result;
}

/** How many of the things that came in a card shows before it is asked for more. */
const RECENT_EVENTS = 3;

/** What came in for a wait, a line each, the newest first. */
export function RecentEvents({ wait }: { readonly wait: Wait }) {
  const { t, locale } = useI18n();
  const [all, setAll] = useState(false);
  const newest = [...wait.events].reverse();
  const shown = all ? newest : newest.slice(0, RECENT_EVENTS);
  const more = newest.length - shown.length;
  if (newest.length === 0) return null;
  return (
    <div className="mt-3 flex min-w-0 flex-col items-start gap-1 border-t pt-3">
      <ol
        aria-label={t("waits.events.title")}
        className="m-0 flex w-full min-w-0 list-none flex-col gap-1 p-0 text-control"
      >
        {shown.map((event) => (
          <li
            key={event.id}
            className="flex min-w-0 flex-wrap items-baseline gap-x-2"
          >
            <TableTime
              value={event.received_at}
              locale={locale}
              className="text-subtle-foreground"
            />
            <span className="min-w-0 wrap-anywhere">
              <EventWhat wait={wait} event={event} />
            </span>
            <span className="text-subtle-foreground">
              {resultOf(t, wait, event)}
            </span>
          </li>
        ))}
      </ol>
      {more > 0 ? (
        <Button
          type="button"
          variant="link"
          size="sm"
          className="px-0"
          onClick={() => setAll(true)}
        >
          {t("waits.events.earlier", { count: more })}
        </Button>
      ) : null}
    </div>
  );
}

function expiredKey(wait: Wait): MessageKey {
  // One that waited again after the stop no longer names it.
  if (wait.held_reason === "emergency_stopped")
    return "waits.next.expiredStopped";
  if (onTime(wait)) return "waits.next.time.expired";
  // No one was told of one that no person had asked for.
  if (wait.follows) return "waits.next.expiredFollows";
  if (onReply(wait)) return "waits.next.expiredReply";
  if (waitSubject(wait.target) === null && onPullRequest(wait))
    return "waits.next.notOpened";
  return wait.target.kind === "pr_review"
    ? "waits.next.expiredReview"
    : "waits.next.expired";
}

function nextOf(t: Translate, locale: Locale, wait: Wait): string | null {
  const at =
    wait.state === "waiting" || wait.state === "waking"
      ? wait.state
      : (wait.end_reason ??
        (wait.held_cause ? `refused_${wait.held_cause}` : wait.held_reason));
  const step = wait.connection_refused ? "connection" : at;
  const gone = goneFrom(wait);
  const key =
    (step && onTime(wait) && labelOf(TIME_NEXT_LABEL, step)) ||
    (step === "waiting" && wait.follows
      ? "waits.next.follows"
      : step === "expired"
        ? expiredKey(wait)
        : gone
          ? GONE_NEXT[gone]
          : checksLimitOf(wait)
            ? "waits.next.checksStopped"
            : step && labelOf(NEXT_LABEL, step));
  return (
    key &&
    t(key, {
      date: dayOf(wait.expires_at, locale),
      due: dueOf(wait, locale) ?? "",
    })
  );
}

/** One width of labels for both lists, narrow enough to hold on a phone. */
const DETAIL_COLUMNS = "grid-cols-[--spacing(28)_minmax(0,1fr)]";

/**
 * What stands under an opened row: what it waits for and does next, what came
 * in, and one sentence on what happens now. `narrowOnly` holds what the row's
 * own columns say while it is wide, shown here from a little before the table
 * drops them.
 */
export function WaitDetails({
  wait,
  narrowOnly,
}: {
  readonly wait: Wait;
  readonly narrowOnly: readonly {
    readonly label: string;
    readonly value: ReactNode;
  }[];
}) {
  const { t, locale } = useI18n();
  const { target } = wait;
  const next = nextOf(t, locale, wait);
  const byCommit = target.pull_request_number === null && target.commit_sha;
  const name =
    target.pull_request_number === null
      ? [target.repository, waitSubject(target)].filter(Boolean).join(" · ")
      : `${target.repository} #${target.pull_request_number}`;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-3 ps-5 pb-2">
      <div className="flex min-w-0 flex-col gap-2">
        <KeyValueList
          variant="grid"
          className={DETAIL_COLUMNS}
          items={[
            ...(onPullRequest(wait)
              ? [
                  {
                    label: t(
                      byCommit
                        ? "waits.detail.commit"
                        : "waits.detail.pullRequest",
                    ),
                    value: target.url ? (
                      <Link href={target.url} target="_blank" rel="noreferrer">
                        {name}
                        <ExternalLink
                          aria-hidden="true"
                          className="ms-1 inline size-3"
                        />
                      </Link>
                    ) : (
                      name
                    ),
                  },
                ]
              : []),
            // The note goes when the wait ends.
            ...(wait.note === null
              ? []
              : [
                  {
                    label: t("waits.detail.note"),
                    value: (
                      <span className="whitespace-pre-wrap wrap-anywhere">
                        {wait.note}
                      </span>
                    ),
                  },
                ]),
            {
              label: t("waits.detail.setAt"),
              value: <TableTime value={wait.created_at} locale={locale} />,
            },
          ]}
        />
        <KeyValueList
          variant="grid"
          className={cn(DETAIL_COLUMNS, "@2xl:hidden")}
          items={[
            {
              label: t(
                onTime(wait) ? "waits.detail.due" : "waits.detail.until",
              ),
              value: dueOf(wait, locale) ?? dayOf(wait.expires_at, locale),
            },
            ...narrowOnly,
          ]}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <h3 className="m-0 font-medium text-control">
          {t("waits.events.title")}
          {wait.events.length > 0 ? (
            <span className="ms-2 text-subtle-foreground tabular-nums">
              {wait.events.length}
            </span>
          ) : null}
        </h3>
        {wait.events.length === 0 ? (
          <Text variant="sub">{t("waits.events.none")}</Text>
        ) : (
          <ol
            aria-label={t("waits.events.title")}
            className="m-0 grid list-none grid-cols-[max-content_max-content_minmax(0,max-content)_max-content_minmax(max-content,1fr)] gap-x-6 border-t p-0 text-control @max-2xl:block"
          >
            {wait.events.map((event) => (
              <li
                key={event.id}
                className="col-span-full grid grid-cols-subgrid items-baseline border-b py-2 @max-2xl:flex @max-2xl:flex-wrap @max-2xl:gap-x-2"
              >
                <TableTime
                  value={event.received_at}
                  locale={locale}
                  className="text-subtle-foreground"
                />
                <span className="text-subtle-foreground">
                  {onReply(wait)
                    ? "Slack"
                    : event.push_failure === null && !onTime(wait)
                      ? "GitHub"
                      : "Werft"}
                </span>
                <span className="min-w-0 wrap-anywhere @max-2xl:basis-full">
                  <EventWhat wait={wait} event={event} />
                </span>
                <span>{resultOf(t, wait, event)}</span>
                {event.state === "delivered" && wait.session_id ? (
                  <Link asChild className="justify-self-end">
                    <RouterLink
                      to="/sessions/$id"
                      params={{ id: wait.session_id }}
                    >
                      {t("waits.openConversation")}
                    </RouterLink>
                  </Link>
                ) : null}
              </li>
            ))}
          </ol>
        )}
      </div>
      {next === null ? null : (
        <Text variant="sub" className="whitespace-normal">
          {next}
        </Text>
      )}
      {wait.state === "held" &&
      wait.held_reason === "budget" &&
      wait.agent_id !== null ? (
        <BudgetStopHelp agentId={wait.agent_id} />
      ) : null}
    </div>
  );
}
