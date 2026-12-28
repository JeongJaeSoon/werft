import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import { type ApiClient, isApiError, unwrap } from "@werft-ai/client";
import type {
  ChannelReadRefusal,
  ConversationProposalEffect,
  ConversationTurnBodyState,
  ConversationTurnChannelReads,
  ReadConversationTurnResponse,
  StartTaskProposalResponse,
  TaskProposalStartResult,
  TaskProposalState,
  TaskProposalView,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { Markdown, OPERATIONS_MESSAGES } from "@werft-ai/react/components";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Heading,
  Link,
  Skeleton,
  StatusText,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useState } from "react";
import { scopedKey } from "../../api/queries.ts";
import { channelText } from "../../components/channel-text.ts";
import { inboxProposalsKey } from "../../components/inbox-proposals.ts";
import { LoadFailure } from "../../components/load-failure.tsx";
import { reasonKey } from "../../components/refusal.ts";
import {
  errorKey,
  type MessageKey,
  type Translate,
  useI18n,
} from "../../i18n/i18n.tsx";

// A running turn whose mention is tried again, or waits long: by key, as a
// later server may name another.
export const WAITING_LABEL = {
  retrying: "agent.conversations.waiting.retrying",
  late: "agent.conversations.waiting.late",
} as const;

const BODY_STATE_LABEL = {
  loading: "agent.conversations.detail.body.loading",
  not_loaded: "agent.conversations.detail.body.not_loaded",
  unavailable: "agent.conversations.detail.body.unavailable",
  deleted: "agent.conversations.detail.body.deleted",
} as const satisfies Record<
  Exclude<ConversationTurnBodyState, "withheld">,
  MessageKey
>;

/**
 * Why a turn's words are withheld. The server names no channel for a channel's
 * turn when it could not confirm the reader may see it, which is all that is
 * known then.
 */
export const withheldLabel = (
  turn: Pick<ReadConversationTurnResponse["turn"], "place" | "slack_channel">,
): MessageKey =>
  turn.place === "channel" && turn.slack_channel === null
    ? "agent.conversations.withheldUnconfirmed"
    : "agent.conversations.withheld";

// The server's own words for why a message went unanswered; an engine's word
// has no line.
const END_DETAIL_LABEL: Record<string, MessageKey> = {
  provider_refused: "agent.conversations.detail.providerRefused",
  requester_not_allowed: "agent.conversations.detail.requesterNotAllowed",
  requester_unconfirmed: "agent.conversations.detail.requesterUnconfirmed",
};

const TOOL_LABEL: Record<string, MessageKey> = {
  read_thread: "agent.conversations.tool.read_thread",
  read_channel_summary: "agent.conversations.tool.read_channel_summary",
  read_turns: "agent.conversations.tool.read_turns",
  find_work: "agent.conversations.tool.find_work",
  // The two it took the place of, which earlier turns still name.
  list_open_tasks: "agent.conversations.tool.list_open_tasks",
  read_task_progress: "agent.conversations.tool.read_task_progress",
  scheduled_work: "agent.conversations.tool.scheduled_work",
  list_repositories: "agent.conversations.tool.list_repositories",
  read_repository_tree: "agent.conversations.tool.read_repository_tree",
  read_repository_file: "agent.conversations.tool.read_repository_file",
  read_pull_request: "agent.conversations.tool.read_pull_request",
  read_ci_status: "agent.conversations.tool.read_ci_status",
  read_ci_log: "agent.conversations.tool.read_ci_log",
};

const REPOSITORY_READ_KIND_LABEL: Record<string, MessageKey> = {
  tree: "agent.conversations.detail.repositoryRead.tree",
  file: "agent.conversations.detail.repositoryRead.file",
  pull_request: "agent.conversations.detail.repositoryRead.pull_request",
  ci_status: "agent.conversations.detail.repositoryRead.ci_status",
  ci_log: "agent.conversations.detail.repositoryRead.ci_log",
};

type RepositoryReadPlace = NonNullable<
  ReadConversationTurnResponse["repository_reads"]
>[number];

/**
 * One place a turn read, as one line: the repository, what kind of place,
 * and where in it. A kind a later release added is shown as named.
 */
export function repositoryReadLine(
  t: Translate,
  place: RepositoryReadPlace,
): string {
  const key = labelKey(REPOSITORY_READ_KIND_LABEL, place.kind);
  const at = [
    place.number === null ? null : `#${place.number}`,
    place.path === null ? null : place.path === "" ? "/" : place.path,
    place.commit === null ? null : `@${place.commit.slice(0, 7)}`,
  ].filter((part) => part !== null);
  return [place.repository, key ? t(key) : place.kind, ...at].join(" · ");
}

const CHANNEL_READ_REFUSED_LABEL = {
  not_found: "agent.conversations.detail.channelRead.not_found",
  private_elsewhere: "agent.conversations.detail.channelRead.private_elsewhere",
  not_in_channel: "agent.conversations.detail.channelRead.not_in_channel",
  outsiders_here: "agent.conversations.detail.channelRead.outsiders_here",
  channel_off: "agent.conversations.detail.channelRead.channel_off",
  external_shared: "agent.conversations.detail.channelRead.external_shared",
  sharing_unconfirmed:
    "agent.conversations.detail.channelRead.sharing_unconfirmed",
  unavailable: "agent.conversations.detail.channelRead.unavailable",
  search_off: "agent.conversations.detail.channelRead.search_off",
  search_call_again: "agent.conversations.detail.channelRead.search_call_again",
  search_rate_limited:
    "agent.conversations.detail.channelRead.search_rate_limited",
  withheld: "agent.conversations.detail.channelRead.withheld",
  answer_late: "agent.conversations.detail.channelRead.answer_late",
} as const satisfies Record<ChannelReadRefusal, MessageKey>;

/** The turn's reads of other channels; nothing for a turn that read none. */
function ChannelReads({
  reads,
}: {
  readonly reads: ConversationTurnChannelReads;
}) {
  const { t, locale } = useI18n();
  if (reads.items.length === 0 && reads.hidden === 0) return null;
  return (
    <Part title={t("agent.conversations.detail.channelReads")}>
      {reads.items.length === 0 ? null : (
        <ul className="m-0 flex min-w-0 flex-col gap-1 p-0">
          {reads.items.map((read) => (
            <li
              key={`${read.channel?.id} ${read.method} ${read.refused}`}
              className="wrap-anywhere"
            >
              <Text variant="sub">
                {read.channel === null
                  ? t("agent.conversations.detail.channelRead.unnamed")
                  : channelText(t, read.channel)}
                {read.method === "search"
                  ? ` · ${t("agent.conversations.detail.channelRead.search")}`
                  : null}
                {read.since !== null && read.until !== null ? (
                  <>
                    {" · "}
                    <TableTime value={read.since} locale={locale} />
                    {" – "}
                    <TableTime value={read.until} locale={locale} />
                  </>
                ) : null}
                {" · "}
                {read.refused === null
                  ? t("agent.conversations.detail.channelRead.posts", {
                      count: read.posts,
                    })
                  : t(
                      labelKey(CHANNEL_READ_REFUSED_LABEL, read.refused) ??
                        CHANNEL_READ_REFUSED_LABEL.unavailable,
                    )}
              </Text>
            </li>
          ))}
        </ul>
      )}
      {reads.hidden === 0 ? null : (
        <Text variant="sub">
          {t("agent.conversations.detail.channelRead.hidden", {
            count: reads.hidden,
          })}
        </Text>
      )}
    </Part>
  );
}

const PROPOSAL_RESULT_LABEL = {
  started: "agent.conversations.proposal.result.started",
  ignored: "agent.conversations.proposal.result.ignored",
  expired: "agent.conversations.proposal.result.expired",
  completed: "agent.conversations.proposal.result.completed",
  failed: "agent.conversations.proposal.result.failed",
} as const satisfies Record<
  NonNullable<TaskProposalView["result"]>,
  MessageKey
>;

const PROPOSAL_STATE_LABEL = {
  open: "agent.conversations.proposal.state.open",
  started: "agent.conversations.proposal.result.started",
  expired: "agent.conversations.proposal.result.expired",
  withdrawn: "agent.conversations.proposal.state.withdrawn",
} as const satisfies Record<TaskProposalState, MessageKey>;

const PROPOSAL_EFFECT_LABEL = {
  proposed: "agent.conversations.proposal.effect.proposed",
  open_proposal: "agent.conversations.proposal.effect.open_proposal",
  open_work: "agent.conversations.proposal.effect.open_work",
  expired_without_new_signal:
    "agent.conversations.proposal.effect.expired_without_new_signal",
  rollout_not_on: "agent.conversations.proposal.effect.rollout_not_on",
  no_thread: "agent.conversations.proposal.effect.no_thread",
  channel_mention_only:
    "agent.conversations.proposal.effect.channel_mention_only",
  muted: "agent.conversations.proposal.effect.muted",
} as const satisfies Record<ConversationProposalEffect, MessageKey>;

/** A label table's key for a value a later server release may have added. */
function labelKey(
  table: Readonly<Record<string, MessageKey>>,
  value: string | null | undefined,
): MessageKey | undefined {
  return value && Object.hasOwn(table, value) ? table[value] : undefined;
}

/** A proposal result as people say it; one a later release added, as named. */
export function proposalResultLabel(t: Translate, result: string): string {
  const key = labelKey(PROPOSAL_RESULT_LABEL, result);
  return key ? t(key) : result;
}

/**
 * Where a proposal stands: its result, else its state, else what its effect
 * did. A value this screen does not know falls to the next one down, and the
 * last unknown one shows as named.
 */
export function proposalStatus(
  t: Translate,
  proposal: TaskProposalView,
): string {
  const key =
    labelKey(PROPOSAL_RESULT_LABEL, proposal.result) ??
    labelKey(PROPOSAL_STATE_LABEL, proposal.state) ??
    labelKey(PROPOSAL_EFFECT_LABEL, proposal.effect);
  if (key) return t(key);
  const named = proposal.effect ?? proposal.state ?? proposal.result;
  return named ?? t("agent.conversations.proposal.pending");
}

/** A read tool's name as people say it; one a later release added, as named. */
function toolLabel(t: Translate, tool: string): string {
  const key = Object.hasOwn(TOOL_LABEL, tool) ? TOOL_LABEL[tool] : undefined;
  return key ? t(key) : tool;
}

function turnQuery(client: ApiClient, agentId: string, turnId: string) {
  return queryOptions({
    queryKey: scopedKey(client, "agent-conversation-turn", agentId, turnId),
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/conversation-turns/{turn_id}", {
          params: { path: { id: agentId, turn_id: turnId } },
        }),
      ) as Promise<ReadConversationTurnResponse>,
    retry: false,
  });
}

/**
 * One turn opened from the list: the message it answered, its reason and
 * reads, its answer, and what it cost. A person's text is shown as text; the answer as
 * the session screen shows a reply, raw HTML as written.
 */
export function TurnDetailDialog({
  agentId,
  turnId,
  onClose,
  onCloseAutoFocus,
}: {
  readonly agentId: string;
  readonly turnId: string;
  readonly onClose: () => void;
  readonly onCloseAutoFocus: (event: Event) => void;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const turn = useQuery(turnQuery(client, agentId, turnId));
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        phone="page"
        backLabel={t("agent.conversations.detail.close")}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-[40rem]"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>{t("agent.conversations.detail.title")}</DialogTitle>
          <DialogDescription>
            {turn.data ? (
              <>
                <TableTime value={turn.data.turn.started_at} locale={locale} />
                {turn.data.turn.ended_at ? (
                  <>
                    {" · "}
                    {t("agent.conversations.endedAt")}{" "}
                    <TableTime
                      value={turn.data.turn.ended_at}
                      locale={locale}
                    />
                  </>
                ) : null}
              </>
            ) : (
              t("agent.conversations.detail.description")
            )}
          </DialogDescription>
        </DialogHeader>
        {turn.isPending ? (
          <Skeleton lines={4} label={t("agent.conversations.detail.loading")} />
        ) : turn.error ? (
          <LoadFailure error={turn.error} onRetry={() => void turn.refetch()} />
        ) : (
          <TurnBody read={turn.data} agentId={agentId} />
        )}
        <DialogFooter closeOnly>
          <DialogClose asChild>
            <Button variant="outline">
              {t("agent.conversations.detail.close")}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Part({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-1">
      <Heading level={3}>{title}</Heading>
      {children}
    </section>
  );
}

function Missing({
  state,
  turn,
}: {
  readonly state: ConversationTurnBodyState;
  readonly turn: ReadConversationTurnResponse["turn"];
}) {
  const { t } = useI18n();
  return (
    <Text variant="sub" role="note">
      {t(state === "withheld" ? withheldLabel(turn) : BODY_STATE_LABEL[state])}
    </Text>
  );
}

const START_RESULT_LABEL = {
  started: "agent.conversations.proposal.start.started",
  already_started: "agent.conversations.proposal.start.already_started",
  expired: "agent.conversations.proposal.start.expired",
  refused: "agent.conversations.proposal.start.refused",
  unavailable: "agent.conversations.proposal.start.unavailable",
} as const satisfies Record<TaskProposalStartResult, MessageKey>;

/** A start result as people say it; one a later release added, as named. */
function startResultText(t: Translate, result: string): string {
  const key = labelKey(START_RESULT_LABEL, result);
  return key ? t(key) : result;
}

const START_REFUSAL = {
  conversation_withheld: "agent.conversations.proposal.start.withheld",
} as const satisfies Record<string, MessageKey>;

/** The agent's open proposals as its Proposals tab lists them. */
export const proposalsKey = (client: ApiClient, agentId: string) =>
  scopedKey(client, "agent-task-proposals", agentId);

/**
 * A proposal's [Start], pressed here as the person's linked Slack account
 * presses it in its thread; what it came to stays shown once the turn is read
 * again with the proposal started.
 */
export function ProposalStart({
  agentId,
  proposalId,
  open,
  onPressed,
}: {
  readonly agentId: string;
  readonly proposalId: string;
  readonly open: boolean;
  /** The press is answered, before anything is read again; null when it failed. */
  readonly onPressed?: (said: StartTaskProposalResponse | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<StartTaskProposalResponse | null>(null);
  const [failed, setFailed] = useState<MessageKey | null>(null);
  const start = async () => {
    setBusy(true);
    setSaid(null);
    setFailed(null);
    let answer: StartTaskProposalResponse | null = null;
    try {
      answer = await unwrap(
        client.POST("/v1/agents/{id}/task-proposals/{proposal_id}/start", {
          params: { path: { id: agentId, proposal_id: proposalId } },
        }),
      );
      setSaid(answer);
    } catch (error) {
      setFailed(
        isApiError(error)
          ? (reasonKey(error, START_REFUSAL) ?? errorKey(error.code))
          : "error.UNKNOWN",
      );
    } finally {
      setBusy(false);
    }
    onPressed?.(answer);
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: scopedKey(client, "agent-conversation-turn", agentId),
      }),
      queryClient.invalidateQueries({
        queryKey: proposalsKey(client, agentId),
      }),
      queryClient.invalidateQueries({ queryKey: inboxProposalsKey(client) }),
    ]);
  };
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      {open ? (
        <Button
          type="button"
          size="sm"
          disabled={busy}
          once={true}
          onClick={() => void start()}
        >
          {t("agent.conversations.proposal.start")}
        </Button>
      ) : null}
      {said?.reason === "unlinked" ? (
        <Text variant="sub" role="status">
          {t("agent.conversations.proposal.start.unlinked")}{" "}
          <Link asChild underline="always">
            <RouterLink to="/account" hash="linked-accounts">
              {t("dm.composer.slackLink")}
            </RouterLink>
          </Link>
        </Text>
      ) : said ? (
        <Text variant="sub" role="status">
          {startResultText(t, said.result)}
        </Text>
      ) : null}
      {failed ? (
        <Text variant="sub" role="alert">
          {t(failed)}
        </Text>
      ) : null}
    </div>
  );
}

function TurnBody({
  read,
  agentId,
}: {
  readonly read: ReadConversationTurnResponse;
  readonly agentId: string;
}) {
  const { t, locale } = useI18n();
  const { format } = OPERATIONS_MESSAGES[locale];
  const { turn, messages, answer } = read;
  const slackOnly = read.slack_only ?? null;
  const proposal = read.proposal ?? null;
  const places = read.repository_reads;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {turn.withheld ? <Missing state="withheld" turn={turn} /> : null}
      {turn.waiting ? (
        <StatusText status="run">{t(WAITING_LABEL[turn.waiting])}</StatusText>
      ) : null}
      <Part title={t("agent.conversations.detail.message")}>
        {messages.length === 0 && slackOnly ? (
          <div className="flex min-w-0 flex-col gap-1">
            <Text variant="sub">
              {t("agent.conversations.detail.slackOnlyMessage")}
            </Text>
            {slackOnly.slack ? (
              <Link
                href={slackOnly.slack.url}
                target="_blank"
                rel="noreferrer"
                variant="table"
              >
                {t("agent.conversations.detail.openInSlack")}
              </Link>
            ) : null}
          </div>
        ) : messages.length === 0 ? (
          <Text variant="sub">{t("agent.conversations.detail.noMessage")}</Text>
        ) : (
          messages.map((message) => (
            <div key={message.id} className="flex min-w-0 flex-col gap-1">
              <Text variant="meta">
                {t(
                  message.source === "web"
                    ? "agent.conversations.detail.source.web"
                    : "agent.conversations.detail.source.slack",
                )}{" "}
                · <TableTime value={message.sent_at} locale={locale} />
              </Text>
              {message.body !== null ? (
                // A person's words: shown as text, never as markup.
                <p className="m-0 wrap-anywhere whitespace-pre-wrap">
                  {message.body}
                </p>
              ) : message.body_state && !turn.withheld ? (
                <Missing state={message.body_state} turn={turn} />
              ) : null}
              {message.slack ? (
                <Link
                  href={message.slack.url}
                  target="_blank"
                  rel="noreferrer"
                  variant="table"
                >
                  {t("agent.conversations.detail.openInSlack")}
                </Link>
              ) : null}
            </div>
          ))
        )}
      </Part>
      {turn.withheld ? null : (
        <Part title={t("agent.conversations.detail.reason")}>
          <p className="m-0 wrap-anywhere whitespace-pre-wrap">
            {turn.decision_reason ??
              t(
                labelKey(END_DETAIL_LABEL, turn.end_detail) ??
                  "agent.conversations.detail.noReason",
              )}
          </p>
        </Part>
      )}
      <Part title={t("agent.conversations.detail.tools")}>
        <Text variant="sub">
          {turn.read_tools === null
            ? t("agent.conversations.detail.toolsUnknown")
            : turn.read_tools.length === 0
              ? t("agent.conversations.detail.noTools")
              : turn.read_tools.map((tool) => toolLabel(t, tool)).join(", ")}
        </Text>
      </Part>
      {read.channel_reads ? <ChannelReads reads={read.channel_reads} /> : null}
      {places === undefined ? null : (
        <Part title={t("agent.conversations.detail.repositoryReads")}>
          {places === null ? (
            <Missing state="withheld" turn={turn} />
          ) : places.length === 0 ? (
            <Text variant="sub">
              {t("agent.conversations.detail.noRepositoryReads")}
            </Text>
          ) : (
            <ul className="m-0 flex min-w-0 flex-col gap-1 p-0">
              {places.map((place) => (
                <li
                  key={`${place.kind} ${place.repository} ${place.path} ${place.number} ${place.commit}`}
                  className="wrap-anywhere"
                >
                  <Text variant="sub">{repositoryReadLine(t, place)}</Text>
                </li>
              ))}
            </ul>
          )}
        </Part>
      )}
      {proposal ? (
        <Part title={t("agent.conversations.detail.proposal")}>
          <Text variant="sub">{proposalStatus(t, proposal)}</Text>
          {proposal.id && !turn.withheld ? (
            <ProposalStart
              agentId={agentId}
              proposalId={proposal.id}
              open={proposal.state === "open"}
            />
          ) : null}
        </Part>
      ) : null}
      {answer && !turn.withheld ? (
        <Part
          title={t(
            turn.decision === "propose_task" ||
              turn.decision === "propose_routine"
              ? "agent.conversations.detail.proposalText"
              : "agent.conversations.detail.answer",
          )}
        >
          {answer.body !== null ? (
            <Markdown text={answer.body} className="wrap-anywhere" />
          ) : answer.body_state ? (
            <Missing state={answer.body_state} turn={turn} />
          ) : null}
        </Part>
      ) : null}
      <Part title={t("agent.conversations.detail.usage")}>
        <Text variant="sub">
          {[
            turn.models.join(", ") || t("agent.conversations.noModel"),
            t("agent.conversations.tokensIn", {
              count: format.tokens(turn.input_tokens),
            }),
            t("agent.conversations.tokensOut", {
              count: format.tokens(turn.output_tokens),
            }),
            format.usd(turn.cost_usd),
          ].join(" · ")}
        </Text>
        {/* The sums can still grow while a call has no usage report. */}
        {turn.unpriced_calls > 0 ? (
          <Text variant="meta">
            {t("agent.conversations.unpriced", { count: turn.unpriced_calls })}
          </Text>
        ) : null}
      </Part>
      {turn.slack_thread || turn.thread_task_session_id ? (
        <div className="flex flex-wrap gap-3">
          {turn.slack_thread ? (
            <Link
              href={turn.slack_thread.url}
              target="_blank"
              rel="noreferrer"
              variant="table"
            >
              {t("agent.conversations.slackThread")}
            </Link>
          ) : null}
          {turn.thread_task_session_id ? (
            <Link asChild variant="table">
              <RouterLink
                to="/sessions/$id"
                params={{ id: turn.thread_task_session_id }}
              >
                {t("agent.conversations.taskSession")}
              </RouterLink>
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
