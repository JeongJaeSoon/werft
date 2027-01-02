import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { isApiError, unwrap } from "@werft-ai/client";
import type {
  AccountNoticeItem,
  AgentListItem,
  AgentSlackAction,
  AnswerAccountAskRequest,
  AnswerablePendingRequest,
  EndingNoticeItem,
  StoppedWaitItem,
  SystemNoticeItem,
} from "@werft-ai/contracts";
import {
  answerablePendingRequestsQuery,
  linkedAccountsQuery,
} from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  drawEndedSession,
  InboxContext,
  InboxRequest,
  InboxRowAnswer,
  RequestTitle,
} from "@werft-ai/react/blocks";
import {
  AgentFace,
  shortSessionId,
  useMinute,
} from "@werft-ai/react/components";
import {
  Badge,
  Button,
  cn,
  DetailLayout,
  DetailPanel,
  DetailPanelRoot,
  formatTableDateTime,
  KeyValueList,
  Page,
  PhoneMenuTile,
  RefusalNote,
  Skeleton,
  SlackMark,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@werft-ai/ui";
import {
  ArrowRight,
  Bell,
  CircleHelp,
  CirclePause,
  Lightbulb,
  type LucideIcon,
  Plug,
  ShieldCheck,
  Wrench,
} from "lucide-react";
import {
  type JSX,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { HiddenAgentTile } from "../components/agent-avatar.tsx";
import { useMyAssistant } from "../components/assistant.tsx";
import { useHeldRequests } from "../components/held-requests.ts";
import { useInboxProposals } from "../components/inbox-proposals.ts";
import {
  SLACK_APPROVALS_PATH,
  slackApprovalsTodo,
  useSlackApprovals,
} from "../components/slack-approvals.tsx";
import {
  OpenSession,
  StoppedWait,
  useSeen,
} from "../components/stopped-wait.tsx";
import {
  NoticeIcon,
  UnreadDot,
  useNoticeText,
  useSystemNotices,
} from "../components/system-notices.tsx";
import { TABS_ALONE } from "../components/tab-row.ts";
import { ToastProvider, useNotify } from "../components/toast.tsx";
import { isLate, LATE, useWaitText } from "../components/wait-time.ts";
import { useOpened } from "../components/window-steps.tsx";
import {
  useInboxDockerNotices,
  useInboxSetups,
} from "../components/work-nav.tsx";
import {
  errorKey,
  knownCodeLabel,
  type MessageKey,
  useI18n,
} from "../i18n/i18n.tsx";
import {
  arranged,
  NoticeBody,
  NoticeDetail,
  NoticeList,
  NoticeMeta,
  NoticeRef,
} from "./inbox-notices.tsx";
import { type InboxProposal, ProposalInboxDetail } from "./inbox-proposal.tsx";
import { loadError, useUnavailable } from "./sessions.tsx";

const TABS = [
  "all",
  "approval",
  "question",
  "account",
  "stopped",
  "suggestion",
  "setup",
  "notice",
] as const;
/** These have a tab with nothing in them too. */
const ALWAYS: readonly InboxTab[] = ["all", "notice"];
type InboxTab = (typeof TABS)[number];

const TAB_LABEL = {
  all: "inbox.tab.all",
  approval: "inbox.tab.approval",
  question: "inbox.tab.question",
  account: "inbox.tab.account",
  stopped: "inbox.tab.stopped",
  suggestion: "inbox.tab.suggestion",
  setup: "inbox.tab.setup",
  notice: "inbox.tab.notice",
} as const satisfies Record<InboxTab, MessageKey>;

type Kind = Exclude<InboxTab, "all">;

/**
 * One line of the list: a request to answer, an account work of the reader's
 * waits for, work of theirs that stopped waiting, a proposal, setup an agent
 * waits on, or a notice: with all the others only while it leaves something
 * to do.
 */
interface Row {
  readonly id: string;
  readonly kind: Kind;
  readonly title: string;
  readonly agent: string;
  /** `agent` says that there is one and not which. */
  readonly agentHidden?: boolean;
  /** When it began waiting; a proposal waits on no one, and setup has no start the API tells. */
  readonly since: string | null;
  readonly request?: AnswerablePendingRequest;
  readonly account?: AccountNoticeItem;
  readonly stopped?: StoppedWaitItem;
  readonly ending?: EndingNoticeItem;
  readonly proposal?: InboxProposal;
  readonly setup?: {
    readonly agent: AgentListItem;
    readonly action: AgentSlackAction;
  };
  readonly docker?: { readonly agentId: string; readonly repository: string };
  /** What the apps waiting for approval in Slack hold back, in words. */
  readonly approvals?: string;
  readonly notice?: SystemNoticeItem;
}

const KIND_ICON = {
  approval: ShieldCheck,
  question: CircleHelp,
  account: Plug,
  stopped: CirclePause,
  suggestion: Lightbulb,
  setup: Wrench,
  notice: Bell,
} as const satisfies Record<Kind, LucideIcon>;

/** The kind as a neutral tag with its icon, as the design draws it. */
function KindTag({
  kind,
  children,
  className,
}: {
  readonly kind: Kind;
  readonly children: string;
  readonly className?: string;
}) {
  const Icon = KIND_ICON[kind];
  return (
    <Badge variant="gray" className={className}>
      <Icon aria-hidden="true" className="size-3" strokeWidth={1.5} />
      {children}
    </Badge>
  );
}

/** The kind `?tab=` names, if it names one. */
function askedTab(search: unknown): InboxTab | undefined {
  const raw =
    typeof search === "object" && search !== null && "tab" in search
      ? search.tab
      : undefined;
  return TABS.find((tab) => tab === raw);
}

/**
 * Where everyone lands after signing in: every open request the viewer may
 * answer, sessions not shared with them included, as a list with the picked
 * one's detail and answer beside it.
 */
export function InboxScreen() {
  const { t } = useI18n();
  return (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      <Inbox />
    </ToastProvider>
  );
}

function Inbox() {
  const { t, locale } = useI18n();
  const notify = useNotify();
  const { client } = useWerft();
  const unavailable = useUnavailable();
  const navigate = useNavigate();
  const search = useSearch({ strict: false });
  const read = useQuery(answerablePendingRequestsQuery(client));
  const setups = useInboxSetups();
  const proposals = useInboxProposals();
  // Read with the list, so that a proposal opens knowing what holds its start.
  useQuery({
    ...linkedAccountsQuery(client),
    enabled: proposals.items.length > 0,
  });
  const now = useMinute(true);
  const waitText = useWaitText();

  const { asked, isHeld, hold, release } = useHeldRequests(
    read.data?.items ?? [],
  );
  const requestRows: Row[] = asked.map((item) => ({
    id: `${item.session_id}:${item.request.request_id}`,
    kind: item.request.kind === "permission" ? "approval" : "question",
    title: item.session_title ?? shortSessionId(item.session_id),
    agent:
      item.agent_name ??
      t(item.agent_hidden ? "session.agent.hidden" : "session.agent.none"),
    agentHidden: item.agent_name === null && item.agent_hidden === true,
    since: item.request.created_at,
    request: item,
  }));
  const accountRows: Row[] = (read.data?.account_notices ?? []).map(
    (notice) => ({
      id: `account:${notice.id}`,
      kind: "account",
      title: knownCodeLabel(t, "inbox.account", notice.need, {
        server: notice.server_name,
      }),
      agent: notice.agent_name ?? t("session.agent.hidden"),
      agentHidden: notice.agent_name === null,
      since: notice.asked_at,
      account: notice,
    }),
  );
  const setupRows: Row[] = setups.map((setup) => ({
    id: `setup:${setup.agent.id}`,
    kind: "setup",
    title: t(
      setup.action === "managing_channel_invite_needed"
        ? "inbox.setup.inviteTitle"
        : "inbox.setup.title",
      { agent: setup.agent.name },
    ),
    agent: setup.agent.name,
    since: null,
    setup,
  }));
  const stoppedRows: Row[] = (read.data?.stopped_waits ?? []).map((wait) => ({
    id: `stopped:${wait.wait_id}`,
    kind: "stopped",
    title: wait.session_title ?? shortSessionId(wait.session_id),
    agent: wait.agent_name ?? t("session.agent.hidden"),
    agentHidden: wait.agent_name === null,
    since: wait.stopped_at,
    stopped: wait,
  }));
  const endingRows: Row[] = (read.data?.session_endings ?? []).map(
    (ending) => ({
      id: `ending:${ending.id}`,
      kind: "stopped",
      title:
        ending.session_id === null
          ? t(
              ending.cause === "closed"
                ? "inbox.ending.unseen"
                : ending.cause === "saves_failing"
                  ? "inbox.ending.unseenUnsaved"
                  : ending.cause === "handed_unconfirmed"
                    ? "inbox.ending.unseenUnconfirmed"
                    : "inbox.ending.unseenCut",
            )
          : (ending.session?.title ?? shortSessionId(ending.session_id)),
      agent: ending.agent_name ?? t("session.agent.hidden"),
      agentHidden: ending.agent_name === null,
      since: ending.told_at,
      ending,
    }),
  );
  const dockerRows: Row[] = useInboxDockerNotices().map((notice) => ({
    id: `docker:${notice.agent_id}:${notice.repository_id}`,
    kind: "setup",
    title: t("inbox.docker.title", {
      agent: notice.agent_name,
      repository: notice.repository_id,
    }),
    agent: notice.agent_name,
    since: null,
    docker: { agentId: notice.agent_id, repository: notice.repository_id },
  }));
  const { approvals, left } = useSlackApprovals();
  const approvalRows: Row[] = [];
  if (approvals?.next) {
    const { title, note } = slackApprovalsTodo(t, approvals);
    const first = approvals.next.agent.name;
    approvalRows.push({
      id: "slack-approvals",
      kind: "setup",
      title,
      agent:
        left > 1
          ? t("slackApprovals.andMore", { names: first, count: left - 1 })
          : first,
      since: null,
      approvals: note,
    });
  }
  const proposalRows: Row[] = proposals.items.map((proposal) => ({
    id: `proposal:${proposal.id}`,
    kind: "suggestion",
    title: proposal.title ?? "",
    agent: proposal.agent_name,
    since: null,
    proposal,
  }));
  const textOf = useNoticeText();
  const notices = useSystemNotices();
  const noticeRows: Row[] = notices.items.map((notice) => ({
    id: `notice:${notice.id}`,
    kind: "notice",
    title: textOf(notice.title, now),
    agent: textOf(notice.who, now),
    since: null,
    notice,
  }));
  // What waits on a person comes first, longest first; the rest waits on no one.
  const items = [
    ...requestRows,
    ...accountRows,
    ...stoppedRows,
    ...endingRows,
    ...proposalRows,
    ...approvalRows,
    ...setupRows,
    ...dockerRows,
    ...noticeRows.filter(({ notice }) => notice?.todo != null),
  ];
  // An answer counts at once, though its row stays until it is taken.
  const waiting = items.filter(
    ({ request }) => request === undefined || !isHeld(request),
  );
  const count = (kind: Kind) =>
    waiting.filter((item) => item.kind === kind).length;
  const counts = {
    all: waiting.length,
    approval: count("approval"),
    question: count("question"),
    account: count("account"),
    stopped: count("stopped"),
    suggestion: count("suggestion"),
    setup: count("setup"),
    // A dot says that some are unread; how many there are is no news.
    notice: undefined,
  };
  // A kind with no row has no tab, but for those that always stay.
  const present = new Set<InboxTab>(
    TABS.filter(
      (tab) => ALWAYS.includes(tab) || items.some((item) => item.kind === tab),
    ),
  );
  // A name that is no kind, or has none waiting, shows "all".
  const named = askedTab(search);
  const tab = named !== undefined && present.has(named) ? named : "all";
  const listed =
    tab === "notice"
      ? arranged(noticeRows, now).flatMap(({ rows }) => rows)
      : items.filter((item) => tab === "all" || item.kind === tab);

  const opened = useOpened("request");
  const [ownPick, setPickedId] = useState(opened.id);
  const pickedId = opened.open ? opened.id : ownPick;
  // The proposal an answer is on its way for: gone from the list, still here.
  const [going, setGoing] = useState<{
    readonly id: string;
    readonly item: Row;
  } | null>(null);
  // The row picked for the reader, as the one before it was answered.
  const [followed, setFollowed] = useState<string | undefined>();
  const [focusId, setFocusId] = useState<string | null | undefined>();
  const emptyRef = useRef<HTMLParagraphElement>(null);

  const holding = going !== null && going.id === pickedId;
  const effectiveId = holding
    ? going.id
    : listed.some((item) => item.id === pickedId)
      ? pickedId
      : listed[0]?.id;
  const picked = holding
    ? going.item
    : listed.find((item) => item.id === effectiveId);

  // What the panel shows now, for an answer that comes later: it moves the
  // pick or the screen only if the person still looks at what was answered,
  // so not once they have left the inbox.
  const viewingRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    viewingRef.current = effectiveId;
    return () => {
      viewingRef.current = undefined;
    };
  }, [effectiveId]);

  // After an answer, the keyboard goes to the request now picked.
  useEffect(() => {
    if (focusId === undefined) return;
    if (focusId === null) emptyRef.current?.focus();
    else
      document
        .querySelector<HTMLElement>(
          `[data-inbox-link="${CSS.escape(focusId)}"]`,
        )
        ?.focus();
    setFocusId(undefined);
  }, [focusId]);

  const goToTab = useCallback(
    (next: InboxTab) =>
      void navigate({
        to: ".",
        search: ((previous: Record<string, unknown>) => ({
          ...previous,
          tab: next === "all" ? undefined : next,
        })) as never,
        replace: true,
      }),
    [navigate],
  );

  // A tab that emptied is gone and "all" shows: the address stops naming it.
  const shownTab = useRef(tab);
  useEffect(() => {
    const was = shownTab.current;
    shownTab.current = tab;
    if (was !== "all" && tab === "all" && named === was) goToTab("all");
  }, [tab, named, goToTab]);

  // Someone else answered the row the keyboard stood on: the page would take
  // the focus, so it goes to the row that took its place.
  const stoodOn = document.activeElement?.getAttribute("data-inbox-link");
  const listedBefore = useRef<readonly string[]>([]);
  useEffect(() => {
    const before = listedBefore.current;
    const ids = listed.map((item) => item.id);
    listedBefore.current = ids;
    if (stoodOn == null || ids.includes(stoodOn)) return;
    if (document.activeElement !== document.body) return;
    const at = before.indexOf(stoodOn);
    const after = before.slice(at + 1).find((id) => ids.includes(id));
    const prior = before
      .slice(0, Math.max(at, 0))
      .reverse()
      .find((id) => ids.includes(id));
    setFocusId(after ?? prior ?? ids[0] ?? null);
  });

  const kindWord = (kind: Kind) => t(TAB_LABEL[kind]);
  const received = (proposal: InboxProposal) =>
    t("inbox.received", {
      time: formatTableDateTime(proposal.opened_at, locale, {
        now,
        inSentence: true,
      }),
    });
  // The row after, else before, of those still to answer. The last row of a
  // tab takes the tab with it: "all" shows, and the next is one of its rows.
  const nextAfter = (id: string) => {
    const open = (among: readonly Row[]) =>
      among.filter((item) => item.id === id || waiting.includes(item));
    const inTab = open(listed);
    const among = inTab.length > 1 ? inTab : open(items);
    const at = among.findIndex((item) => item.id === id);
    return (among[at + 1] ?? among[at - 1])?.id;
  };
  // As the lists are when an answer comes, not when it went.
  const nextNow = useRef(nextAfter);
  nextNow.current = nextAfter;
  const leave = (next: string | undefined) => {
    setGoing(null);
    setFollowed(next);
    setPickedId(next);
    opened.setOpen(false);
    setFocusId(next ?? null);
  };
  const waited = (item: Row) =>
    item.proposal ? (
      <span className="flex-none">{received(item.proposal)}</span>
    ) : item.since === null ? null : (
      <span
        className={cn("flex-none", isLate(item.since, now) && LATE)}
        data-late={isLate(item.since, now) || undefined}
      >
        {waitText(item.since, now)}
      </span>
    );
  /** An approval is named by what it asks, the rest by their own titles. */
  const titleOf = (item: Row) =>
    item.kind === "approval" && item.request ? (
      <RequestTitle request={item.request.request} />
    ) : (
      item.title
    );

  const pick = (id: string) => {
    setFollowed(undefined);
    setPickedId(id);
    opened.show(id);
  };
  const openRow = (id: string) => {
    pick(id);
    // The sheet hands the keyboard back to what held it: the row's title.
    document
      .querySelector<HTMLElement>(`[data-inbox-link="${CSS.escape(id)}"]`)
      ?.focus();
  };

  /** The end of a row that asks for an approval; the picked one leaves it to its detail. */
  const answers = (item: Row, at: number) => {
    const { request } = item;
    if (request?.request.kind !== "permission") return null;
    return (
      <span
        data-slot="row-answers"
        data-answers={item.id}
        className={cn(
          "flex flex-none gap-2 empty:hidden",
          item.id === effectiveId && "beside:hidden",
        )}
      >
        <InboxRowAnswer
          sessionId={request.session_id}
          request={request.request}
          unavailable={unavailable}
          refusal={(error) => t(errorKey(error.code))}
          at={at}
          onSend={() => hold(request)}
          onSettled={(taken) => {
            release(request);
            if (!taken) return;
            notify(t("inbox.answered"));
            // The row goes with its button: the keyboard goes on to the next,
            // unless it has moved on by itself.
            const on = document.activeElement;
            if (
              on === document.body ||
              on?.closest("[data-answers]")?.getAttribute("data-answers") ===
                item.id
            )
              setFocusId(nextNow.current(item.id) ?? null);
          }}
        />
      </span>
    );
  };
  const row = (item: Row, at: number) => {
    const { id, request } = item;
    const linkProps = {
      "data-inbox-link": id,
      "aria-current": id === effectiveId || undefined,
      className: cn(
        // On a phone the whole row is the link's to press.
        "font-medium text-foreground text-control leading-5 hover:underline focus-visible:underline max-md:before:absolute max-md:before:inset-0 max-md:before:content-['']",
        item.proposal
          ? "truncate"
          : "line-clamp-2 break-keep wrap-anywhere max-md:line-clamp-1",
      ),
      // The title picks the row; where it leads is the detail's link.
      onClick: (event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        pick(id);
      },
    };
    return (
      // biome-ignore lint/a11y/useKeyWithClickEvents: the title inside is the row's link, for the keyboard
      <li
        key={id}
        data-selected={id === effectiveId || undefined}
        className={cn(
          "relative -mx-3 flex cursor-pointer items-center gap-3 rounded-row px-3 py-2.5 after:absolute after:inset-x-3 after:bottom-0 after:h-px after:bg-border hover:bg-hover max-md:min-h-(--werft-phone-row-two) max-md:py-2",
          id === effectiveId && "beside:bg-picked beside:hover:bg-picked",
        )}
        onClick={(event) => {
          if (!(event.target as HTMLElement).closest("button")) openRow(id);
        }}
      >
        {item.notice ? (
          <NoticeIcon name={item.notice.icon} />
        ) : (
          <RowAgentTile row={item} size="lg" />
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {request ? (
            <Link
              to="/sessions/$id"
              params={{ id: request.session_id }}
              {...linkProps}
            >
              {titleOf(item)}
            </Link>
          ) : (item.account ?? item.stopped) ? (
            <Link
              to="/sessions/$id"
              params={{
                id: (item.account ?? item.stopped)?.session_id ?? "",
              }}
              {...linkProps}
            >
              {item.title}
            </Link>
          ) : item.ending ? (
            <Link
              {...(item.ending.session_id === null
                ? { to: "/inbox", search: { tab: "stopped" } as never }
                : {
                    to: "/sessions/$id",
                    params: { id: item.ending.session_id },
                  })}
              {...linkProps}
            >
              {item.title}
            </Link>
          ) : item.proposal ? (
            <Link
              to="/inbox"
              search={{ tab: "suggestion" } as never}
              {...linkProps}
            >
              {item.title}
            </Link>
          ) : item.setup ? (
            <Link {...setupTarget(item.setup)} {...linkProps}>
              {item.title}
            </Link>
          ) : item.docker ? (
            <Link {...dockerTarget(item.docker.agentId)} {...linkProps}>
              {item.title}
            </Link>
          ) : item.approvals ? (
            <Link to={SLACK_APPROVALS_PATH} {...linkProps}>
              {item.title}
            </Link>
          ) : item.notice ? (
            <Link
              to="/inbox"
              search={{ tab: "notice" } as never}
              {...linkProps}
            >
              {item.notice.short}
            </Link>
          ) : null}
          <Facts>
            {/* On a phone an approval's row has room for who asks and how long. */}
            <span
              className={cn(
                "flex-none",
                (item.kind === "approval" || item.notice) && "max-md:hidden",
              )}
            >
              {kindWord(item.kind)}
            </span>
            {item.notice ? (
              <span className="min-w-0 truncate">{item.notice.todo}</span>
            ) : null}
            {/* Whose it is stays whole beside a long session title. */}
            <span className="max-w-1/2 flex-none truncate">{item.agent}</span>
            {item.kind === "approval" ? (
              <span className="truncate max-md:hidden">{item.title}</span>
            ) : null}
            {waited(item)}
          </Facts>
        </div>
        {answers(item, at)}
      </li>
    );
  };

  let body: JSX.Element;
  if (read.data === undefined) {
    body = read.isPending ? (
      <Skeleton width="60%" label={t("status.loading.title")} />
    ) : (
      loadError(read.error, () => void read.refetch())
    );
  } else {
    body = (
      <>
        {listed.length === 0 && !notices.known ? (
          notices.error ? (
            loadError(notices.error, notices.retry)
          ) : (
            <Skeleton width="60%" label={t("status.loading.title")} />
          )
        ) : listed.length === 0 ? (
          <p ref={emptyRef} tabIndex={-1} className={EMPTY}>
            {t(tab === "notice" ? "inbox.notice.none" : "inbox.nothing")}
          </p>
        ) : tab === "notice" ? (
          <NoticeList
            rows={noticeRows}
            pickedId={effectiveId}
            now={now}
            pick={pick}
            open={openRow}
          />
        ) : (
          <ul
            data-slot="inbox-list"
            aria-label={t("inbox.list")}
            className="m-0 flex list-none flex-col p-0"
          >
            {listed.map(row)}
          </ul>
        )}
        {read.data.more ? (
          <p className="m-0 text-caption text-muted-foreground">
            {t("inbox.more", { count: read.data.items.length })}
          </p>
        ) : null}
        {proposals.more ? (
          <p className="m-0 text-caption text-muted-foreground">
            {t("inbox.proposal.more", { count: proposals.items.length })}
          </p>
        ) : null}
        {[
          { read: proposals, failed: "inbox.proposal.loadFailed" } as const,
          // With no row at all, the list's own place says it.
          ...(listed.length > 0
            ? [{ read: notices, failed: "inbox.notice.loadFailed" } as const]
            : []),
        ].map(({ read: { error, retry }, failed }) =>
          error ? (
            <div
              key={failed}
              role="alert"
              className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground"
            >
              {t(failed)}
              <Button type="button" variant="outline" size="sm" onClick={retry}>
                {t("inbox.proposal.retry")}
              </Button>
            </div>
          ) : null,
        )}
      </>
    );
  }

  return (
    <Page title={t("menu.inbox")}>
      <DetailPanelRoot
        open={opened.open && picked?.id === opened.id}
        onOpenChange={opened.setOpen}
      >
        <div className="flex min-w-0 flex-col gap-4 [--werft-stack-gap:var(--werft-space-4)]">
          {read.data === undefined ? null : (
            <Tabs
              className={TABS_ALONE}
              value={tab}
              onValueChange={(value) => goToTab(value as InboxTab)}
            >
              {/* The rule runs the page's width. */}
              <TabsList
                variant="line"
                aria-label={t("inbox.tabs")}
                className="w-auto justify-start border-b max-md:-mx-4 max-md:max-w-none max-md:px-4 md:w-full"
              >
                {TABS.filter((name) => present.has(name)).map((name) => (
                  <TabsTrigger key={name} value={name} count={counts[name]}>
                    {t(TAB_LABEL[name])}
                    {name === "notice" &&
                    notices.items.some(({ read }) => !read) ? (
                      <UnreadDot />
                    ) : null}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          )}
          <DetailLayout reading>
            <div className="flex min-w-0 flex-col gap-[var(--werft-space-block)]">
              {body}
            </div>
            <DetailPanel
              label={t("inbox.panel")}
              closeLabel={t("inbox.panelClose")}
              className="p-5"
              // The list's own place says that it loads or could not be read.
              hidden={
                picked === undefined && (tab === "notice" || !notices.known)
              }
            >
              {picked === undefined ? (
                read.data &&
                notices.known && <p className={EMPTY}>{t("inbox.nothing")}</p>
              ) : (
                <div data-window-body className="flex min-w-0 flex-col gap-3">
                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex min-w-0 items-baseline gap-2">
                      <KindTag kind={picked.kind}>
                        {kindWord(picked.kind)}
                      </KindTag>
                      <h2
                        className={cn(
                          "m-0 min-w-0 font-semibold text-part",
                          // Its task says in full below what is cut here.
                          picked.proposal
                            ? "truncate"
                            : "break-keep wrap-anywhere",
                        )}
                      >
                        {titleOf(picked)}
                      </h2>
                    </div>
                    <p className="m-0 flex flex-wrap items-center gap-x-1 text-caption text-subtle-foreground">
                      {picked.notice ? (
                        <NoticeMeta notice={picked.notice} now={now} />
                      ) : (
                        <>
                          <span className="inline-flex items-center gap-2">
                            <RowAgentTile row={picked} />
                            {picked.agent}
                          </span>
                          <span aria-hidden="true">·</span>
                        </>
                      )}
                      {/* The title says what is asked, so which session asks is
                        said here: a phone's row has no room for it. */}
                      {picked.kind === "approval" ? (
                        <>
                          <span className="wrap-anywhere">{picked.title}</span>
                          <span aria-hidden="true">·</span>
                        </>
                      ) : null}
                      {picked.proposal ? (
                        <>
                          <span>{received(picked.proposal)}</span>
                          {picked.proposal.routine ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>
                                {t("inbox.proposal.routine", {
                                  routine: picked.proposal.routine.name,
                                })}
                              </span>
                            </>
                          ) : null}
                        </>
                      ) : picked.notice ? null : picked.since === null ? (
                        <span>{t("inbox.setup.role")}</span>
                      ) : (
                        <span className={cn(isLate(picked.since, now) && LATE)}>
                          {t(
                            picked.ending?.cause === "handed_unconfirmed"
                              ? "inbox.ending.toldSince"
                              : picked.kind === "stopped"
                                ? "inbox.stopped.since"
                                : "inbox.waitedSuffix",
                            { wait: waitText(picked.since, now) },
                          )}
                        </span>
                      )}
                      {picked.request?.request.kind === "permission" ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            {t("inbox.answerUntil", {
                              time: formatTableDateTime(
                                picked.request.request.expires_at,
                                locale,
                                { now, inSentence: true },
                              ),
                            })}
                          </span>
                        </>
                      ) : null}
                    </p>
                  </div>
                  {picked.notice ? (
                    <NoticeDetail
                      key={picked.id}
                      notice={picked.notice}
                      chosen={picked.id === pickedId && picked.id !== followed}
                    />
                  ) : picked.request ? (
                    <>
                      <InboxRequest
                        key={picked.id}
                        sessionId={picked.request.session_id}
                        request={picked.request.request}
                        unavailable={unavailable}
                        refusal={(error) => t(errorKey(error.code))}
                        takesOver={picked.id === followed}
                        onSend={() => {
                          if (picked.request) hold(picked.request);
                          setPickedId(picked.id);
                        }}
                        onSettled={(taken) => {
                          if (picked.request) release(picked.request);
                          if (!taken) return;
                          notify(t("inbox.answered"));
                          // The person may have gone on to another meanwhile.
                          if (viewingRef.current === picked.id)
                            leave(nextNow.current(picked.id));
                        }}
                      />
                      <InboxContext
                        key={`${picked.id}:context`}
                        sessionId={picked.request.session_id}
                        before={picked.request.request.created_at}
                        heading={t("inbox.context")}
                        viewLabel={t("inbox.viewInSession")}
                        speakers={{
                          agent:
                            picked.request.agent_name ??
                            t("inbox.speakerAgent"),
                          you: t("inbox.speakerYou"),
                        }}
                        clock={(at) => formatTableDateTime(at, locale, { now })}
                      />
                    </>
                  ) : picked.account ? (
                    <AccountDetail
                      key={picked.id}
                      notice={picked.account}
                      onGone={(said) => {
                        notify(t(said));
                        if (viewingRef.current === picked.id)
                          leave(nextNow.current(picked.id));
                      }}
                    />
                  ) : picked.stopped ? (
                    <StoppedWait wait={picked.stopped} />
                  ) : picked.ending ? (
                    <EndingDetail ending={picked.ending} />
                  ) : picked.proposal ? (
                    <ProposalInboxDetail
                      key={picked.id}
                      proposal={picked.proposal}
                      onPressed={(sessionId) => {
                        if (viewingRef.current !== picked.id) return;
                        if (sessionId !== undefined) {
                          void navigate({
                            to: "/sessions/$id",
                            params: { id: sessionId },
                          });
                          return;
                        }
                        setPickedId(picked.id);
                        setGoing({ id: picked.id, item: picked });
                      }}
                      onSkipped={() => {
                        if (viewingRef.current === picked.id)
                          leave(nextAfter(picked.id));
                      }}
                    />
                  ) : picked.setup ? (
                    <SetupDetail setup={picked.setup} />
                  ) : picked.docker ? (
                    <>
                      <p className="m-0 [overflow-wrap:anywhere]">
                        {t("inbox.docker.detail", {
                          repository: picked.docker.repository,
                        })}
                      </p>
                      <div data-window-answers>
                        <Button asChild size="sm">
                          <Link {...dockerTarget(picked.docker.agentId)}>
                            {t("inbox.docker.open")}
                            <ArrowRight aria-hidden="true" />
                          </Link>
                        </Button>
                      </div>
                    </>
                  ) : picked.approvals ? (
                    <>
                      <p className="m-0 [overflow-wrap:anywhere]">
                        {picked.approvals} {t("slackApprovals.todoOnePerson")}
                      </p>
                      <div data-window-answers>
                        <Button asChild size="sm">
                          <Link to={SLACK_APPROVALS_PATH}>
                            {t("slackApprovals.go")}
                            <ArrowRight aria-hidden="true" />
                          </Link>
                        </Button>
                      </div>
                    </>
                  ) : null}
                </div>
              )}
            </DetailPanel>
          </DetailLayout>
        </div>
      </DetailPanelRoot>
    </Page>
  );
}

const EMPTY = "m-0 py-8 text-description text-muted-foreground";

const dockerTarget = (agentId: string) =>
  ({
    to: "/agents/$id",
    params: { id: agentId },
    search: { tab: "runtime" },
  }) as const;

/** A row's quiet second line: its parts with a dot between two that are shown. */
const Facts = ({ children }: { readonly children: ReactNode }) => (
  <span
    data-slot="row-facts"
    className="flex min-w-0 items-center text-description text-subtle-foreground [&>*+*]:before:mx-1 [&>*+*]:before:text-subtle-foreground [&>*+*]:before:content-['·'] [&>.max-md\:hidden:first-child+*]:max-md:before:content-none"
  >
    {children}
  </span>
);

function RowAgentTile({
  row,
  size,
}: {
  readonly row: Row;
  readonly size?: "lg";
}) {
  // No list of agents has the assistant, so its face is not found there.
  const assistant = useMyAssistant();
  if (row.agentHidden) return <HiddenAgentTile size={size} />;
  // It is about Slack apps, not one agent, so it has no face.
  if (row.approvals) return <PhoneMenuTile icon={<SlackMark />} />;
  const id = row.setup?.agent.id ?? row.docker?.agentId;
  return (
    <AgentFace
      size={size}
      agent={
        id === undefined && assistant?.name === row.agent
          ? assistant
          : { id, name: row.agent }
      }
    />
  );
}

/** Where a setup row leads: the agent's Slack tab, or the team that owns the managing channel. */
function setupTarget({
  agent,
  action,
}: {
  readonly agent: AgentListItem;
  readonly action: AgentSlackAction;
}) {
  return action === "managing_channel_unset"
    ? ({
        to: "/teams/$teamId",
        params: { teamId: agent.managing_team_id },
      } as const)
    : ({
        to: "/agents/$id",
        params: { id: agent.id },
        search: { tab: "slack" },
      } as const);
}

/** Where an account of an MCP server is connected. */
const connectTarget = (
  account: NonNullable<AccountNoticeItem["account"]>,
  { agent_id, server_name: server }: AccountNoticeItem,
) =>
  account === "agent" && agent_id !== null
    ? ({
        to: "/agents/$id",
        params: { id: agent_id },
        search: { tab: "mcp", server },
      } as const)
    : account === "workspace"
      ? ({ to: "/settings/workspace/mcp-servers", search: { server } } as const)
      : ({
          to: "/account",
          search: { server },
          hash: "linked-accounts",
        } as const);

const isOver = (error: unknown) =>
  isApiError(error) && error.code === "REQUEST_EXPIRED";

/**
 * What Slack asked the reader about an account their work stopped for: their
 * answer, or the way to connect it when they are one who can.
 */
function AccountDetail({
  notice,
  onGone,
}: {
  readonly notice: AccountNoticeItem;
  /** Its line goes: answered here, or before, which nothing else would say. */
  readonly onGone: (said: "inbox.answered" | "inbox.account.closed") => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const answer = useMutation({
    mutationFn: (choice: AnswerAccountAskRequest["choice"]) =>
      unwrap(
        client.POST("/v1/account-asks/{id}/answer", {
          params: { path: { id: notice.id } },
          body: { choice },
        }),
      ),
    onSuccess: () => onGone("inbox.answered"),
    onError: (error) => {
      if (isOver(error)) onGone("inbox.account.closed");
    },
    onSettled: () =>
      queryClient.invalidateQueries(answerablePendingRequestsQuery(client)),
  });
  const gone = isOver(answer.error);
  // Its line is there until the list is read again.
  const held = answer.isPending || answer.isSuccess || gone;
  const { need, account } = notice;
  const connect =
    need === "choose" || account === null ? null : (
      <Button asChild size="sm">
        <Link {...connectTarget(account, notice)}>
          {t(`inbox.account.open.${need}`)}
          <ArrowRight aria-hidden="true" />
        </Link>
      </Button>
    );
  return (
    <>
      <p className="m-0 [overflow-wrap:anywhere]">
        {t(`inbox.account.${need}.detail`, {
          server: notice.server_name,
          session: notice.session_title ?? shortSessionId(notice.session_id),
        })}
        {account === null ? ` ${t("inbox.account.others")}` : null}
      </p>
      {connect === null && notice.answers.length === 0 ? null : (
        <div data-window-answers className="flex flex-wrap gap-2">
          {connect}
          {notice.answers.map((choice) => (
            <Button
              key={choice}
              type="button"
              size="sm"
              variant={choice === "use" ? undefined : "outline"}
              busy={
                answer.isPending &&
                answer.variables === choice &&
                t("common.working")
              }
              aria-disabled={held || undefined}
              // The next line's button takes this one's place.
              once={true}
              onClick={() => {
                if (!held) answer.mutate(choice);
              }}
            >
              {t(`inbox.account.answer.${choice}`)}
            </Button>
          ))}
        </div>
      )}
      {answer.error && !gone ? (
        <RefusalNote>
          {t(errorKey(isApiError(answer.error) ? answer.error.code : ""))}
        </RefusalNote>
      ) : null}
    </>
  );
}

/**
 * That a session the reader asked for was closed, or cut off by an expired
 * request, on work outside nobody could confirm, or that it cannot be saved,
 * in the words its Slack notice has. Someone who cannot see the session now
 * has nothing to open.
 */
function EndingDetail({ ending }: { readonly ending: EndingNoticeItem }) {
  const { t, locale } = useI18n();
  const textOf = useNoticeText();
  const seen = useSeen((client) =>
    client.POST("/v1/session-endings/{id}/seen", {
      params: { path: { id: ending.id } },
    }),
  );
  const { ref, ...drawn } = drawEndedSession(
    {
      cause: ending.cause,
      as: ending.asked_as === "requester" ? "requester" : "agent_admin",
      agent: { agent: "", name: ending.agent_name },
      session: {
        session: ending.session_id ?? "",
        title: ending.session?.title ?? null,
        opens: ending.session !== null,
      },
      work: ending.work_kinds,
      urls: [],
      at: ending.ended_at,
      unpushable: ending.pushable === false,
      ...(ending.late_work && { late: ending.late_work }),
    },
    locale,
  );
  return (
    <>
      <p className="m-0 break-keep font-medium text-control wrap-anywhere">
        {textOf(drawn.title)}
      </p>
      <NoticeBody notice={drawn} />
      {ending.session === null && ref !== null ? (
        <p className="m-0 text-caption text-subtle-foreground">
          <NoticeRef id={ref} />
        </p>
      ) : null}
      {ending.session === null || ending.session_id === null ? (
        <div data-window-answers>
          <Button type="button" size="sm" onClick={() => seen.mutate()}>
            {t("inbox.ending.seen")}
          </Button>
        </div>
      ) : (
        <OpenSession
          sessionId={ending.session_id}
          onOpen={() => seen.mutate()}
        />
      )}
    </>
  );
}

function SetupDetail({
  setup,
}: {
  readonly setup: {
    readonly agent: AgentListItem;
    readonly action: AgentSlackAction;
  };
}) {
  const { t } = useI18n();
  const { agent, action } = setup;
  return (
    <>
      <p className="m-0 [overflow-wrap:anywhere]">
        {knownCodeLabel(t, "home.todo.effect", action, {
          agent: agent.name,
        })}
      </p>
      <div data-window-answers>
        <Button asChild size="sm">
          <Link {...setupTarget(setup)}>
            {t(
              action === "managing_channel_unset"
                ? "inbox.setup.openTeam"
                : "inbox.setup.open",
            )}
            <ArrowRight aria-hidden="true" />
          </Link>
        </Button>
      </div>
      <section
        aria-label={t("inbox.setup.about")}
        className="mt-1 flex min-w-0 flex-col gap-2 border-t pt-4"
      >
        <h3 className="m-0 font-medium text-caption text-subtle-foreground">
          {t("inbox.setup.about")}
        </h3>
        <KeyValueList
          variant="grid"
          items={[
            { label: t("inbox.setup.agent"), value: agent.name },
            {
              label: t("inbox.setup.role.label"),
              value: t("role.agentManager"),
            },
            { label: t("inbox.setup.team"), value: agent.managing_team_name },
            {
              label: t("inbox.setup.state"),
              value: knownCodeLabel(t, "agents.slackAction", action),
            },
          ]}
        />
      </section>
    </>
  );
}
