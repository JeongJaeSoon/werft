import { isApiError } from "@werft-ai/client";
import type {
  HandoffView,
  ReleaseUnappliedReason,
  SessionDetail as SessionDetailData,
  SessionShareView,
} from "@werft-ai/contracts";
import {
  Avatar,
  Badge,
  Button,
  cn,
  formatSettingLabel,
  formatTableDateTime,
  Heading,
  type KeyValueItem,
  KeyValueList,
  personInitials,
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
import { focusLost } from "./focus-lost.ts";
import { LEVEL_NAME } from "./launch-records.tsx";
import { carriedRows } from "./session-carry.tsx";
import { HEAD_LINK, SessionRename, useForkParts } from "./session-forks.tsx";
import { HandedOverBy, handedRows } from "./session-handoffs.tsx";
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
export function startedBy(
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
 * What a session a routine opened says of who asked and where it began: the
 * routine, and its schedule. Null for one no routine opened.
 */
function routineWords(
  t: BlockText,
  session: SessionDetailData,
  routineSchedule: RoutineScheduleText | undefined,
): { readonly by: string; readonly from: string } | null {
  const routine = session.routine_source;
  if (!routine) return null;
  return {
    by: t(
      session.routine_deleted
        ? "session.head.routineDeletedBy"
        : "session.head.routine",
    ),
    from:
      "schedule_text" in routine
        ? t("session.head.routineFrom", {
            schedule:
              (session.routine_schedule &&
                routineSchedule?.(session.routine_schedule)) ??
              routine.schedule_text,
          })
        : t("session.head.routine"),
  };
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
  received,
}: ShareProps & {
  readonly received: HandoffView | undefined;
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
    { key: "agent", node: <AgentName session={session} /> },
  ];
  const routine = routineWords(t, session, routineSchedule);
  if (routine) {
    parts.push(
      { key: "by", node: t("session.head.by", { person: routine.by }) },
      { key: "from", node: t("session.head.from", { channel: routine.from }) },
    );
  } else if (person) {
    const [before, after] = t("session.head.by", { person: "\u0000" }).split(
      "\u0000",
    );
    parts.push({
      key: "by",
      node: (
        <>
          {before}
          <Avatar
            initials={personInitials(person)}
            photo={session.created_by?.photo_url ?? undefined}
            className="size-4.5"
          />
          {person}
          {after}
        </>
      ),
    });
  }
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
  // Whoever sees the place it came from sees it: its own share says less.
  if (received) {
    parts.push({ key: "handed", node: <HandedOverBy received={received} /> });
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
      className="m-0 flex min-w-0 flex-wrap items-center gap-x-2 text-description text-muted-foreground"
    >
      {parts.map((part, at) => (
        <Fragment key={part.key}>
          {at > 0 ? (
            <span
              aria-hidden="true"
              className={at === 1 ? "max-md:hidden" : undefined}
            >
              ·
            </span>
          ) : null}
          {/* On a phone whose session it is takes the first line alone. */}
          <span
            className={cn(
              "inline-flex min-w-0 flex-wrap items-center gap-x-1 wrap-anywhere",
              at === 0 && "max-md:basis-full",
            )}
          >
            {part.node}
          </span>
        </Fragment>
      ))}
    </p>
  );
}

/** The session's short id, with a button that copies the whole one. */
function SessionIdCopy({ id }: { readonly id: string }) {
  const { t } = useBlockText();
  const [copied, setCopied] = useState(false);
  const copy = t("session.id.copy");
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <span className="font-mono" title={id}>
        {shortSessionId(id)}
      </span>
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
 * The details tab's values: the title with its rename, who sees it with the
 * owner's way to change that, when it started and what it cost. The rest is
 * folded under them, with what the caller adds there.
 */
export function SessionInfo({
  session,
  title,
  firstMessage,
  share,
  shareFailure,
  retryShare,
  shareAction,
  dockerGuide,
  viewerUserId,
  tokens,
  cost,
  received,
  routineSchedule,
  more,
}: ShareProps & {
  readonly session: SessionDetailData;
  readonly routineSchedule: RoutineScheduleText | undefined;
  /** What the fold holds after its values, given whether it is open. */
  readonly more: (open: boolean) => ReactNode;
  /** The work it was opened to do, when another agent handed it over. */
  readonly received: HandoffView | undefined;
  readonly title: ReactNode;
  /** Undefined until the turns are read, or with none. */
  readonly firstMessage: string | undefined;
  readonly shareAction:
    | ((session: SessionDetailData, share: SessionShareView) => ReactNode)
    | undefined;
  readonly dockerGuide: ReactNode;
  /** Undefined until the usage is read. */
  readonly tokens: number | undefined;
  readonly cost: ReactNode;
}) {
  const { t, locale } = useBlockText();
  const { renderLink } = useWerft();
  const [open, setOpen] = useState(false);
  const person = session.created_by?.display_name;
  const channel = session.channel;
  const routine = routineWords(t, session, routineSchedule);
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
    ...(received
      ? handedRows(t, renderLink, received)
      : [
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
        ]),
    {
      id: "started",
      label: t("session.info.started"),
      value: <TableTime value={session.created_at} locale={locale} />,
    },
    { id: "cost", label: t("session.info.cost"), value: cost ?? none },
  ];
  const folded: KeyValueItem[] = [
    {
      id: "id",
      label: t("session.info.id"),
      value: <SessionIdCopy id={session.id} />,
    },
    {
      id: "agent",
      label: t("session.info.agent"),
      value: (
        <span className="flex min-w-0 flex-col">
          <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1 [overflow-wrap:anywhere]">
            <AgentName session={session} />
          </span>
          <SessionSettings agent={session.agent} />
        </span>
      ),
    },
    {
      id: "by",
      label: t("session.info.requester"),
      value: routine?.by ?? (person || none),
    },
    {
      id: "from",
      label: t("session.info.source"),
      value: routine ? (
        routine.from
      ) : channel ? (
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
    ...carriedRows(t, renderLink, session.carried_from),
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
    ...(session.isolation_level
      ? [
          {
            id: "isolation",
            label: t("session.isolation.title"),
            value: t(LEVEL_NAME[session.isolation_level]),
          },
        ]
      : []),
    ...(session.docker
      ? [
          {
            id: "docker",
            label: t("session.docker.title"),
            value: (
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {session.docker === "on" ? (
                  <>
                    {t("session.docker.note")}
                    {dockerGuide ? <> {dockerGuide}</> : null}
                  </>
                ) : (
                  t("session.docker.unavailable")
                )}
              </span>
            ),
          },
        ]
      : []),
    ...(tokens === undefined
      ? []
      : [
          {
            id: "tokens",
            label: t("session.info.tokens"),
            value: (
              <span className="tabular-nums">
                {new Intl.NumberFormat(locale).format(tokens)}
              </span>
            ),
          },
        ]),
    ...retention(session, t, locale),
  ];
  return (
    <div data-slot="session-info" className="flex min-w-0 flex-col gap-6">
      <KeyValueList variant="grid" items={items} className={INFO_GRID} />
      <details
        data-slot="session-info-more"
        className="group/more min-w-0"
        onToggle={(event) => {
          // A fold inside it opening says so here too.
          if (event.target === event.currentTarget)
            setOpen(event.currentTarget.open);
        }}
      >
        <summary className="flex w-fit cursor-pointer max-lg:min-h-11 list-none items-center gap-1 rounded-control font-medium text-control focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
          <ChevronRight
            className="size-4 text-muted-foreground transition-transform group-open/more:rotate-90 motion-reduce:transition-none"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          {t("session.info.more")}
        </summary>
        <div className="mt-3 flex min-w-0 flex-col gap-6">
          <KeyValueList variant="grid" items={folded} className={INFO_GRID} />
          {more(open)}
        </div>
      </details>
    </div>
  );
}

const INFO_GRID = "grid-cols-[max-content_minmax(0,1fr)] gap-x-6";

/** The details of a session that is to carry this one on, before it is made. */
export function CarryingSessionInfo({
  from,
  visibility,
}: {
  readonly from: SessionDetailData;
  readonly visibility: ReactNode;
}) {
  const { t } = useBlockText();
  const { renderLink } = useWerft();
  return (
    <section className="flex flex-col gap-3 pt-3">
      <Heading level={2} className="text-control">
        {t("session.tabs.info")}
      </Heading>
      <KeyValueList
        variant="grid"
        items={[
          {
            id: "agent",
            label: t("session.info.agent"),
            value: <AgentName session={from} />,
          },
          ...carriedRows(t, renderLink, {
            session_id: from.id,
            title: from.title,
            readable: true,
          }),
          {
            id: "share",
            label: t("session.info.share"),
            value: visibility,
          },
        ]}
        className={INFO_GRID}
      />
    </section>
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
  // Of those chosen, a private channel's session reaches its members alone.
  const inChannel = share.audience === "channel_members";
  if (share.scope === "people")
    return t(
      inChannel ? "session.share.peopleInChannel" : "session.share.people",
      { count: share.user_ids.length },
    );
  if (share.scope === "team")
    return t(inChannel ? "session.share.teamInChannel" : "session.share.team", {
      count: share.team_ids.length,
    });
  if (share.scope === "private")
    return t(mine ? "session.share.private" : "session.share.privateCreator");
  if (share.scope === "private_channel")
    return t("session.share.privateChannel");
  if (share.scope !== "workspace") return null;
  if (share.audience === "agent_users") return t("session.share.publicChannel");
  // Only those inside the agent see it; a session without one is everyone's.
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
export function SessionShare({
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
      variant={labelled ? "body" : "meta"}
      // Named by its row it is one of the row's values, and looks like them.
      className={
        labelled
          ? undefined
          : "inline-flex min-w-0 items-center gap-1.5 text-muted-foreground"
      }
    >
      {labelled ? null : (
        <>
          <UsersRound
            className="size-3.5 shrink-0"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <Text as="span" className="sr-only">
            {t("session.share.title")}:{" "}
          </Text>
        </>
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

const SETTINGS_UNAPPLIED: Record<ReleaseUnappliedReason, ModuleMessageKey> = {
  engine_changed: "session.settings.unapplied.engineChanged",
  connection_missing: "session.settings.unapplied.connectionMissing",
  model_removed: "session.settings.unapplied.modelRemoved",
  runtime_unshipped: "session.settings.unapplied.runtimeUnshipped",
  credential_unbound: "session.settings.unapplied.credentialUnbound",
  caller_limited: "session.settings.unapplied.callerLimited",
  spec_unverified: "session.settings.unapplied.specUnverified",
  skills_unresolved: "session.settings.unapplied.skillsUnresolved",
};

/**
 * The settings the session is pinned to, outside the agent's link. Not the
 * agent's active settings only when the server says so; an older server's
 * null claims nothing, and an active one needs no word. Why the active one
 * could not be applied says as much, so it stands in that word's place.
 */
function SessionSettings({
  agent,
}: {
  readonly agent: SessionDetailData["agent"];
}) {
  const { t, locale } = useBlockText();
  // Named by when it was saved; an older server without the label names it
  // by nothing a person reads.
  if (!agent || agent.settings_label == null) return null;
  const name = formatSettingLabel(agent.settings_label, locale);
  const reason = agent.settings_unapplied_reason;
  // A reason a newer server sends that this build does not know reads as
  // the plain "not active". A known one shows on active settings too:
  // there it is the settings' skills the session could not take.
  const known =
    reason != null && Object.hasOwn(SETTINGS_UNAPPLIED, reason)
      ? SETTINGS_UNAPPLIED[reason]
      : null;
  const notActive =
    known ??
    (agent.settings_is_active === false ? "session.settings.notActive" : null);
  return (
    <Text
      as="span"
      variant="meta"
      data-slot="session-settings"
      className={`min-w-0 ${MUTED} [overflow-wrap:anywhere]`}
    >
      {/* Every part on the meta line's own size, line and grey. Only the
          dot is hidden; the space still parts the words when read. */}
      {t("session.settings.title")}:{" "}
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
