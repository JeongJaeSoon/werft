import {
  infiniteQueryOptions,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import { memberSummariesQuery, readOnceMore } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  formatTableDateTime,
  Link,
  RefusalNote,
  type StatusDotStatus,
} from "@werft-ai/ui";
import { type ReactNode, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { useMe, useRole } from "../auth/guard.tsx";
import {
  type Locale,
  type MessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";
import { agentRefusal } from "./agent-refusal.ts";
import {
  CursorListFailure,
  LIST_READ,
  ListPagination,
  useCursorPage,
  useLocalFrom,
} from "./list-pages.tsx";
import { LoadFailure } from "./load-failure.tsx";
import { TurnOffWatchDialog } from "./turn-off-watch.tsx";
import {
  dayOf,
  followedPull,
  labelOf,
  type Watch,
  waitState,
  waitTitle,
} from "./watched-wait.tsx";

// What agents watch, as every list of it reads and words it: an agent's own,
// a session's, and the reader's across their sessions.

export type FollowUp = Extract<Watch, { type: "follow_up" }>["follow_up"];
export type WatchShow = "open" | "ended";

/** Whose lines: one agent's, one session's, or what the reader asked for. */
export type WatchScope =
  | { readonly agent_id: string }
  | { readonly session_id: string }
  | Record<string, never>;

const WATCH_READ_LIMIT = 100;

// A value a later server adds still lists, as unknown.
const STATE_LABEL = {
  pending: "agent.followUps.state.pending",
  held: "agent.followUps.state.held",
  woken: "agent.followUps.state.woken",
  cancelled: "agent.followUps.state.cancelled",
  replaced: "agent.followUps.state.replaced",
  dropped: "agent.followUps.state.dropped",
} as const satisfies Record<FollowUp["state"], MessageKey>;

const REASON_LABEL = {
  cancelled_by_person: "agent.followUps.reason.cancelled_by_person",
  cancelled_by_agent: "agent.followUps.reason.cancelled_by_agent",
  arming_turn_unfinished: "agent.followUps.reason.arming_turn_unfinished",
  source_deleted: "agent.followUps.reason.source_deleted",
  agent_stopped: "agent.followUps.reason.agent_stopped",
  no_manager: "agent.followUps.reason.no_manager",
  channel_unreachable: "agent.followUps.reason.channel_unreachable",
  channel_shared: "agent.followUps.reason.channel_shared",
  sharing_unconfirmed: "agent.followUps.reason.sharing_unconfirmed",
  conversation_off: "agent.followUps.reason.conversation_off",
  budget_refused: "agent.followUps.reason.budget_refused",
  provider_refused: "agent.followUps.reason.provider_refused",
  waits_for_person: "agent.followUps.reason.waits_for_person",
  asker_gone: "agent.followUps.reason.asker_gone",
  thread_left: "agent.followUps.reason.thread_left",
  server_down: "agent.followUps.reason.server_down",
  thread_quiet: "agent.followUps.reason.thread_quiet",
  restarted: "agent.followUps.reason.restarted",
  work_stopped: "agent.followUps.reason.work_stopped",
  work_closed: "agent.followUps.reason.work_closed",
} as const satisfies Record<NonNullable<FollowUp["end_reason"]>, MessageKey>;

// The states the server turns off.
const OPEN_STATES: readonly string[] = ["pending", "held", "waiting", "waking"];

/** Every read of what is watched, so one turned off goes from them all. */
export const watchesKey = (client: ApiClient) => scopedKey(client, "watches");

const readWatches = (
  client: ApiClient,
  scope: WatchScope,
  state: WatchShow,
  limit: number,
  cursor: string | null,
) =>
  unwrap(
    client.GET("/v1/watches", {
      params: {
        query: { ...scope, state, limit, ...(cursor ? { cursor } : {}) },
      },
    }),
  );

function watchPagesQuery(
  client: ApiClient,
  scope: WatchScope,
  show: WatchShow,
  enabled: boolean,
) {
  return infiniteQueryOptions({
    queryKey: [...watchesKey(client), "pages", scope, show],
    queryFn: ({ pageParam }) =>
      readWatches(client, scope, show, LIST_READ, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    refetchInterval: readOnceMore(),
    enabled,
  });
}

export function useWatchPages(
  scope: WatchScope,
  show: WatchShow,
  enabled: boolean,
) {
  const { client } = useWerft();
  return useInfiniteQuery(watchPagesQuery(client, scope, show, enabled));
}

/** Every line at once, for a screen that places them among its own rows. */
export function allWatchesQuery(
  client: ApiClient,
  scope: WatchScope,
  show: WatchShow,
) {
  return queryOptions({
    queryKey: [...watchesKey(client), "all", scope, show],
    queryFn: async () => {
      const items: Watch[] = [];
      let cursor: string | null = null;
      let counts = { open_count: 0, ended_count: 0 };
      do {
        const page: Awaited<ReturnType<typeof readWatches>> = await readWatches(
          client,
          scope,
          show,
          WATCH_READ_LIMIT,
          cursor,
        );
        if (cursor === null) counts = page;
        items.push(...page.items);
        cursor = page.next_cursor;
      } while (cursor !== null);
      return {
        items,
        open_count: counts.open_count,
        ended_count: counts.ended_count,
      };
    },
    refetchInterval: readOnceMore(),
  });
}

export const lineOf = (watch: Watch) =>
  watch.type === "wait" ? watch.wait : watch.follow_up;

/** What a line is called: the pull request's news, or the agent's own note. */
export const watchTitle = (t: Translate, watch: Watch): string =>
  watch.type === "wait"
    ? waitTitle(t, watch.wait)
    : (watch.follow_up.note ?? t("agent.followUps.look"));

/** Whether it is looked at again at its time, with nothing in between. */
export const comesDue = ({ state, work_stopped }: FollowUp): boolean =>
  state === "pending" && !work_stopped;

export function followUpState(
  t: Translate,
  followUp: FollowUp,
): { readonly dot: StatusDotStatus; readonly label: string } {
  const state = followUp.work_stopped ? "held" : followUp.state;
  return {
    dot: comesDue(followUp) ? "run" : "idle",
    label: t(labelOf(STATE_LABEL, state) ?? "agent.followUps.state.unknown"),
  };
}

export const watchState = (t: Translate, watch: Watch) =>
  watch.type === "wait"
    ? waitState(t, watch.wait)
    : followUpState(t, watch.follow_up);

/** Whether it ended as the stopped work it waited with closed. */
export const endedAsClosed = ({ end_reason }: FollowUp): boolean =>
  end_reason === "work_closed";

/**
 * Since when a held or an ended one is so, and why; when it was to be looked
 * at too, where its note stays for whoever asks for it anew.
 */
export function followUpSince(
  t: Translate,
  locale: Locale,
  followUp: FollowUp,
): readonly string[] {
  // `held_at` is when it came due, not when the work was stopped.
  if (followUp.work_stopped) return [t(REASON_LABEL.work_stopped)];
  const reason =
    followUp.end_reason && labelOf(REASON_LABEL, followUp.end_reason);
  const since = followUp.ended_at
    ? dayOf(followUp.ended_at, locale)
    : followUp.held_at &&
      t("agent.followUps.since", { date: dayOf(followUp.held_at, locale) });
  return [
    ...(since ? [since] : []),
    ...(reason ? [t(reason)] : []),
    ...(endedAsClosed(followUp)
      ? [
          t("agent.followUps.wasDue", {
            time: formatTableDateTime(followUp.due_at, locale),
          }),
        ]
      : []),
  ];
}

/** Werft people by name where the reader may read them; the rest by id. */
export function useAskerNames(rows: readonly Watch[]) {
  const { client } = useWerft();
  const userIds = [
    ...new Set(
      rows.flatMap((row) => {
        const { asked_by } = lineOf(row);
        return asked_by.kind === "user" ? [asked_by.user_id] : [];
      }),
    ),
  ].sort();
  const people = useQuery({
    ...memberSummariesQuery(client, userIds),
    enabled: userIds.length > 0,
  });
  const nameOf = new Map(
    (people.data?.items ?? []).map((member) => [
      member.user_id,
      member.display_name,
    ]),
  );
  const self = useMe()?.user;
  if (self && !nameOf.has(self.id)) nameOf.set(self.id, self.display_name);
  return nameOf;
}

export function askerText(
  t: Translate,
  names: ReadonlyMap<string, string>,
  watch: Watch,
): string {
  const { asked_by } = lineOf(watch);
  if (asked_by.kind !== "user")
    return t("agent.conversations.requester.slack_user");
  return (
    names.get(asked_by.user_id) ??
    t("agent.conversations.requester.user", {
      id: asked_by.user_id.slice(0, 8),
    })
  );
}

/** Whether the reader is the person who asked for a line. */
export function useAskedByMe(): (watch: Watch) => boolean {
  const me = useMe()?.user?.id;
  return (watch) => {
    const { asked_by } = lineOf(watch);
    return (
      me !== undefined &&
      asked_by.kind === "user" &&
      asked_by.user_id.toLowerCase() === me.toLowerCase()
    );
  };
}

/** Whether the replies on its pull request are off and can be turned on again. */
export const canTurnOn = (watch: Watch): boolean =>
  watch.type === "wait" && watch.wait.can_turn_on === true;

/**
 * Turning a line of a list off, and the replies on a pull request on again:
 * its button, the question before turning off and what the list says after.
 * The button shows only where the server would take it: from the agent's
 * managers (`routine.manage`) and the person who asked.
 */
export function useTurnOff(
  fallbackFocus: () => HTMLElement | null,
  onOff?: (watch: Watch) => void,
): {
  readonly notice: ReactNode;
  /** Whether the notice says anything, so it is shown with no line left. */
  readonly says: boolean;
  readonly button: (watch: Watch, manages: boolean) => ReactNode;
  readonly dialog: ReactNode;
} {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const askedByMe = useAskedByMe();
  const [notice, setNotice] = useState("");
  const [turningOff, setTurningOff] = useState<Watch | null>(null);
  const readAgain = () =>
    queryClient.invalidateQueries({ queryKey: watchesKey(client) });
  const turnOn = useMutation<
    {
      receipt_id: string | null;
      wait: Extract<Watch, { type: "wait" }>["wait"];
    },
    ApiError,
    string
  >({
    mutationFn: (waitId) =>
      unwrap(
        client.POST("/v1/waits/{wait_id}/turn-on", {
          params: { path: { wait_id: waitId } },
        }),
      ),
    onMutate: () => setNotice(""),
    onSuccess: async ({ receipt_id, wait }) => {
      await readAgain();
      if (receipt_id === null && wait.can_turn_on) {
        setNotice(t("waits.turnOn.notNow"));
        return;
      }
      setNotice(
        t(receipt_id === null ? "waits.turnOn.notOff" : "waits.turnOn.done"),
      );
      // The button pressed is gone.
      fallbackFocus()?.focus();
    },
  });
  return {
    says: notice !== "",
    notice: (
      <>
        <output
          aria-live="polite"
          className={notice ? "text-control" : "sr-only"}
        >
          {notice}
        </output>
        {turnOn.error ? (
          <RefusalNote>{agentRefusal(t, turnOn.error, role)}</RefusalNote>
        ) : null}
      </>
    ),
    // A follow-up is turned off under its agent, so not by one not told of it.
    button: (watch, manages) => {
      if (!manages && !askedByMe(watch)) return null;
      if (canTurnOn(watch)) {
        const { id } = lineOf(watch);
        return (
          <Button
            variant="outline"
            size="sm"
            aria-label={t("waits.turnOn.repliesOf", {
              pr: followedPull(watch) ?? "",
            })}
            once={true}
            busy={turnOn.isPending && turnOn.variables === id}
            onClick={() => turnOn.mutate(id)}
          >
            {t("waits.turnOn.replies")}
          </Button>
        );
      }
      return OPEN_STATES.includes(lineOf(watch).state) &&
        !(watch.type === "follow_up" && watch.agent_id === null) ? (
        <TurnOffButton
          watch={watch}
          onClick={() => {
            setNotice("");
            turnOn.reset();
            setTurningOff(watch);
          }}
        />
      ) : null;
    },
    dialog: turningOff ? (
      <TurnOffWatchDialog
        watch={turningOff}
        onDone={async (said) => {
          setNotice(said);
          onOff?.(turningOff);
          await readAgain();
        }}
        onClose={() => setTurningOff(null)}
        fallbackFocus={fallbackFocus}
      />
    ) : null,
  };
}

function TurnOffButton({
  watch,
  onClick,
}: {
  readonly watch: Watch;
  readonly onClick: () => void;
}) {
  const { t, locale } = useI18n();
  const pr = followedPull(watch);
  return (
    <Button
      variant="outline"
      size="sm"
      aria-label={
        pr
          ? t("waits.off.repliesOf", { pr })
          : t("agent.followUps.cancelOf", {
              name: watchTitle(t, watch),
              time: new Date(lineOf(watch).created_at).toLocaleString(locale),
            })
      }
      once={true}
      onClick={onClick}
    >
      {t(pr ? "waits.off.replies" : "waits.off")}
    </Button>
  );
}

/** The Slack thread it was set in; nothing for one set on the console. */
export function WatchThread({ watch }: { readonly watch: Watch }) {
  const { t } = useI18n();
  const { slack_thread } = lineOf(watch);
  return slack_thread ? (
    <Link
      href={slack_thread.url}
      target="_blank"
      rel="noreferrer"
      variant="table"
    >
      {t("agent.conversations.slackThread")}
    </Link>
  ) : null;
}

/** One list, the open or the ended, a page at a time. */
export function WatchPages({
  pages,
  loading,
  empty,
  children,
}: {
  readonly pages: ReturnType<typeof useWatchPages>;
  readonly loading: ReactNode;
  readonly empty: ReactNode;
  readonly children: (rows: readonly Watch[]) => ReactNode;
}) {
  // The open and the ended stand on one screen, so neither has the address.
  const [from, goTo] = useLocalFrom();
  const listed = useCursorPage({ list: pages, from, goTo });
  if (pages.isPending) return loading;
  if (pages.error && !pages.data?.pages.some((one) => one.items.length > 0)) {
    return (
      <LoadFailure error={pages.error} onRetry={() => void pages.refetch()} />
    );
  }
  if (listed.items.length === 0) return empty;
  return (
    <div
      aria-busy={listed.busy}
      data-busy={listed.busy}
      className="flex min-w-0 flex-col gap-4 transition-opacity data-[busy=true]:opacity-60 data-[busy=true]:delay-150"
    >
      {children(listed.items)}
      <CursorListFailure list={pages} />
      <ListPagination list={listed} />
    </div>
  );
}
