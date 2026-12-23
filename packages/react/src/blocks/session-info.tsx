import { isApiError } from "@werft-ai/client";
import type {
  ReleaseUnappliedReason,
  SessionDetail as SessionDetailData,
  SessionShareView,
} from "@werft-ai/contracts";
import {
  Badge,
  Button,
  formatSettingLabel,
  formatTableDateTime,
  type KeyValueItem,
  KeyValueList,
  TableTime,
  Text,
  type TimestampLocale,
} from "@werft-ai/ui";
import { ChevronRight, Copy, Globe, KeyRound, UsersRound } from "lucide-react";
import {
  Fragment,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { shortSessionId } from "../components/index.ts";
import type { ModuleMessageKey } from "../messages/index.ts";
import { useWerft } from "../provider.tsx";
import { useAgentOpenable } from "../sessions.ts";
import { focusLost } from "./session-actions.tsx";
import { HEAD_LINK, SessionRename, useForkParts } from "./session-forks.tsx";
import { SlackMark } from "./slack-mark.tsx";
import { SlackMessageLink, slackChannelWords } from "./slack-message-link.tsx";
import { type BlockText, useBlockText } from "./text.ts";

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

interface ShareProps {
  readonly share: SessionShareView | undefined;
  readonly shareFailure: unknown;
  readonly retryShare: () => void;
  readonly viewerUserId: string | undefined;
}

export type RoutineScheduleText = (
  routine: NonNullable<SessionDetailData["routine_schedule"]>,
) => string;

/** The viewer started the session: a private one is theirs alone. */
function startedBy(
  session: SessionDetailData,
  viewerUserId: string | undefined,
): boolean {
  return (
    viewerUserId !== undefined && session.created_by?.user_id === viewerUserId
  );
}

/** Whether SessionShare draws anything, so the head line leaves its dot out. */
function shareShows(
  t: BlockText,
  share: SessionShareView | undefined,
  failure: unknown,
  mine: boolean,
): boolean {
  if (failure)
    return !(
      isApiError(failure, "NOT_FOUND") || isApiError(failure, "FORBIDDEN")
    );
  return share !== undefined && shareText(t, share, mine) !== null;
}

/**
 * The head's one line under the title: the agent, who asked, where it was
 * started, its forks, and who sees it. Grey; it wraps on a narrow screen.
 */
export function SessionHeadLine({
  session,
  share,
  shareFailure,
  retryShare,
  viewerUserId,
  onShowForks,
  routineSchedule,
}: ShareProps & {
  readonly routineSchedule: RoutineScheduleText | undefined;
  readonly session: SessionDetailData;
  readonly onShowForks: () => void;
}) {
  const { t } = useBlockText();
  const forkParts = useForkParts(session, onShowForks);
  const person = session.created_by?.display_name;
  const channel = session.channel;
  const mine = startedBy(session, viewerUserId);
  const parts: { readonly key: string; readonly node: ReactNode }[] = [
    {
      key: "agent",
      // With no agent its words already say "agent".
      node: session.agent ? (
        <>
          {t("session.head.agent")} <AgentName session={session} />
        </>
      ) : (
        <AgentName session={session} />
      ),
    },
  ];
  const routine = session.routine_source;
  if (routine) {
    // A routine asked, and its schedule is where it began.
    parts.push(
      {
        key: "by",
        node: t("session.head.by", {
          person: t(
            session.routine_deleted
              ? "session.head.routineDeletedBy"
              : "session.head.routine",
          ),
        }),
      },
      {
        key: "from",
        node: t("session.head.from", {
          channel:
            "schedule_text" in routine
              ? t("session.head.routineFrom", {
                  schedule:
                    (session.routine_schedule &&
                      routineSchedule?.(session.routine_schedule)) ??
                    routine.schedule_text,
                })
              : t("session.head.routine"),
        }),
      },
    );
  } else if (person)
    parts.push({ key: "by", node: t("session.head.by", { person }) });
  if (channel && !routine) {
    parts.push({
      key: "from",
      node: (
        <>
          {t("session.head.from", {
            channel:
              channel === "slack"
                ? slackChannelWords(t, session.slack_channel)
                : t(`session.channel.${channel}`),
          })}
        </>
      ),
    });
  }
  parts.push(...forkParts);
  const audience = session.audience_count;
  if (audience != null) {
    // How many read it; the details tab says by which share.
    parts.push({
      key: "audience",
      node:
        audience === 1
          ? t("session.head.audience.one")
          : t("session.head.audience", { count: audience }),
    });
  } else if (shareShows(t, share, shareFailure, mine)) {
    parts.push({
      key: "share",
      node: (
        <SessionShare
          key={session.id}
          share={share}
          failure={shareFailure}
          onRetry={retryShare}
          mine={mine}
        />
      ),
    });
  }
  return (
    <p
      data-slot="session-meta"
      className="m-0 mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-control text-muted-foreground"
    >
      {parts.map((part, at) => (
        <Fragment key={part.key}>
          {at > 0 ? <span aria-hidden="true">·</span> : null}
          <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1 [overflow-wrap:anywhere]">
            {part.node}
          </span>
        </Fragment>
      ))}
    </p>
  );
}

/** The session's whole id, with a button that copies it. */
function SessionIdCopy({ id }: { readonly id: string }) {
  const { t } = useBlockText();
  const [copied, setCopied] = useState(false);
  const copy = t("session.id.copy");
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <span className="min-w-0 font-mono [overflow-wrap:anywhere]">{id}</span>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="size-6"
        aria-label={copy}
        title={copy}
        onClick={() => {
          void navigator.clipboard?.writeText(id).then(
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
  );
}

/**
 * The details tab's values: the title with its rename, the id to copy, the
 * agent and its release, who asked and where, the first message, when it
 * started, who sees it with the owner's way to change that, and the cost.
 */
export function SessionInfo({
  session,
  title,
  firstMessage,
  share,
  shareFailure,
  retryShare,
  shareAction,
  viewerUserId,
  cost,
  adminView,
}: ShareProps & {
  readonly session: SessionDetailData;
  /** Wraps the link's words in the host's way to the admin side; none draws no link. */
  readonly adminView?: ((label: ReactNode) => ReactNode) | undefined;
  readonly title: ReactNode;
  /** Undefined until the turns are read, or with none. */
  readonly firstMessage: string | undefined;
  readonly shareAction:
    | ((session: SessionDetailData, share: SessionShareView) => ReactNode)
    | undefined;
  readonly cost: ReactNode;
}) {
  const { t, locale } = useBlockText();
  const person = session.created_by?.display_name;
  const channel = session.channel;
  const ChannelIcon = channel ? CHANNEL_ICON[channel] : null;
  const none = t("sessions.none");
  const items: KeyValueItem[] = [
    {
      id: "title",
      label: t("session.info.title"),
      value: (
        <>
          <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
          <SessionRename session={session} />
        </>
      ),
    },
    {
      id: "id",
      label: t("session.info.id"),
      value: (
        <span className="font-mono" title={session.id}>
          {shortSessionId(session.id)}
        </span>
      ),
    },
    {
      id: "agent",
      label: t("session.info.agent"),
      value: (
        <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1 [overflow-wrap:anywhere]">
          <AgentName session={session} />
        </span>
      ),
    },
    { id: "by", label: t("session.info.requester"), value: person || none },
    {
      id: "from",
      label: t("session.info.source"),
      value: channel ? (
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {ChannelIcon ? <ChannelIcon className="size-3.5 shrink-0" /> : null}
          {channel === "slack"
            ? slackChannelWords(t, session.slack_channel)
            : t(`session.channel.${channel}`)}
          {session.slack_permalink ? (
            <SlackMessageLink href={session.slack_permalink} />
          ) : null}
        </span>
      ) : (
        none
      ),
    },
    ...(firstMessage === undefined
      ? []
      : [
          {
            id: "first",
            label: t("session.info.firstMessage"),
            value: (
              <span className="line-clamp-3 min-w-0 [overflow-wrap:anywhere]">
                {firstMessage}
              </span>
            ),
          },
        ]),
    {
      id: "started",
      label: t("session.info.started"),
      value: <TableTime value={session.created_at} locale={locale} />,
    },
    {
      id: "share",
      label: t("session.info.share"),
      value: (
        <>
          <SessionShare
            share={share}
            failure={shareFailure}
            onRetry={retryShare}
            mine={startedBy(session, viewerUserId)}
            labelled
          />
          {share && !shareFailure && shareAction
            ? shareAction(session, share)
            : null}
        </>
      ),
    },
    { id: "cost", label: t("session.info.cost"), value: cost ?? none },
    ...retention(session, t, locale),
  ];
  const list = (
    <KeyValueList
      variant="grid"
      items={items}
      data-slot="session-info"
      className="grid-cols-[max-content_minmax(0,1fr)] gap-x-6"
    />
  );
  if (!adminView) return list;
  return (
    <>
      {list}
      <Text as="p" className="-mt-3" data-slot="session-admin-view">
        {adminView(
          <>
            {t("session.info.adminView")}
            <ChevronRight
              className="ml-0.5 inline size-3.5 align-text-bottom"
              strokeWidth={1.5}
              aria-hidden="true"
            />
          </>,
        )}
      </Text>
    </>
  );
}

/**
 * What few look for, folded at the details tab's foot: the whole id to
 * copy, the agent release the session uses, the tokens spent and how full
 * the context is.
 */
export function SessionInfoMore({
  session,
  tokens,
  context,
}: {
  readonly session: SessionDetailData;
  /** Undefined until the usage is read. */
  readonly tokens: number | undefined;
  readonly context: ReactNode;
}) {
  const { t, locale } = useBlockText();
  return (
    <details className="min-w-0" data-slot="session-info-more">
      <summary className="w-fit cursor-pointer rounded-control py-0.5 text-caption text-muted-foreground hover:text-foreground">
        {t("session.info.more")}
      </summary>
      <div className="mt-2 flex min-w-0 flex-col gap-2 text-caption text-muted-foreground">
        <span
          data-slot="session-info-id"
          className="flex min-w-0 items-center gap-2"
        >
          {/* The 36-character id gives way, never its label. */}
          <span className="shrink-0 whitespace-nowrap">
            {t("session.info.id")}
          </span>
          <SessionIdCopy id={session.id} />
        </span>
        <AgentRelease agent={session.agent} />
        {tokens === undefined ? null : (
          <span data-slot="session-info-tokens">
            {t("session.info.tokens")}{" "}
            <span className="tabular-nums">
              {new Intl.NumberFormat(locale).format(tokens)}
            </span>
          </span>
        )}
        {context}
      </div>
    </details>
  );
}

/**
 * Until when a closed session's workspace is kept: a details row, none once
 * it is not kept or the time has passed.
 */
function retention(
  session: SessionDetailData,
  t: BlockText,
  locale: TimestampLocale,
): KeyValueItem[] {
  const until = session.workspace_retained_until;
  if (
    session.admission_state !== "closed" ||
    !until ||
    Date.parse(until) <= Date.now()
  ) {
    return [];
  }
  return [
    {
      id: "retained",
      label: t("session.info.retained"),
      value: t("session.info.retainedUntil", {
        at: formatTableDateTime(until, locale),
      }),
    },
  ];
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
  labelled = false,
}: {
  readonly share: SessionShareView | undefined;
  readonly failure: unknown;
  readonly onRetry: () => void;
  /** The viewer started the session. */
  readonly mine: boolean;
  /** Its row already names it, so the words are not read twice. */
  readonly labelled?: boolean;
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
          // The head line already announces the failure; once is enough.
          role={labelled ? undefined : "alert"}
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
      {labelled ? null : (
        <Text as="span" className="sr-only">
          {t("session.share.title")}:{" "}
        </Text>
      )}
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
        className: HEAD_LINK,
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
  const { t, locale } = useBlockText();
  // Named by when it was saved; an older server without the label names it
  // by nothing a person reads.
  if (!agent || agent.release_label == null) return null;
  const name = formatSettingLabel(agent.release_label, locale);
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
      data-slot="session-release"
      className={`min-w-0 ${MUTED} [overflow-wrap:anywhere]`}
    >
      {/* Every part on the meta line's own size, line and grey. Only the
          dot is hidden; the space still parts the words when read. */}
      {t("session.release.title")}:{" "}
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
