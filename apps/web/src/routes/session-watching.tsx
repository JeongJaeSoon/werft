import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { sessionRestartsQuery } from "@werft-ai/core";
import { useSession, useWerft } from "@werft-ai/react";
import type { SessionWatching } from "@werft-ai/react/blocks";
import {
  formatTableDateTime,
  LINK_TOUCH_CLASS,
  StatusText,
  Text,
} from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { agentQuery } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";
import { useAgentAdmin } from "../components/agent-access.tsx";
import {
  dayOf,
  followedPull,
  onPullRequest,
  onTime,
  RecentEvents,
  type Watch,
  waitWhen,
  wentOnFrom,
} from "../components/watched-wait.tsx";
import {
  allWatchesQuery,
  askerText,
  canTurnOn,
  comesDue,
  endedAsClosed,
  followUpSince,
  lineOf,
  useAskedByMe,
  useAskerNames,
  useTurnOff,
  WatchThread,
  watchesKey,
  watchState,
  watchTitle,
} from "../components/watches.tsx";
import { type Locale, type Translate, useI18n } from "../i18n/i18n.tsx";

const NONE: readonly Watch[] = [];

/** When a line goes on, or since when it stopped or ended, and why. */
function whenOf(t: Translate, locale: Locale, watch: Watch): readonly string[] {
  if (watch.type === "follow_up") {
    return comesDue(watch.follow_up)
      ? [
          t("agent.followUps.nextCheck", {
            time: formatTableDateTime(watch.follow_up.due_at, locale),
          }),
        ]
      : followUpSince(t, locale, watch.follow_up);
  }
  const { wait } = watch;
  return [
    ...(wait.state === "held" && wait.held_at
      ? [t("agent.followUps.since", { date: dayOf(wait.held_at, locale) })]
      : []),
    waitWhen(t, locale, wait),
  ];
}

/**
 * What the session watches, for its chat and its log: the lines the server
 * lists to this reader and no others. Nothing where it refuses the read.
 */
export function useSessionWatching(id: string): SessionWatching {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const scope = { session_id: id };
  const open = useQuery(allWatchesQuery(client, scope, "open")).data?.items;
  const ended = useQuery(allWatchesQuery(client, scope, "ended")).data?.items;
  // A turn sets, wakes and ends these, so a change of state reads them again.
  const status = useSession(id).data?.status;
  // A restart ends them and its line sets them again, with no turn between.
  // The conversation reads the lines; this only sees them change.
  const restarts = useQuery({
    ...sessionRestartsQuery(client, id),
    enabled: false,
  }).data;
  const read = useRef({ id, status, restarts });
  useEffect(() => {
    const last = read.current;
    read.current = { id, status, restarts };
    if (
      last.id === id &&
      ((last.status !== undefined && last.status !== status) ||
        (last.restarts !== undefined && last.restarts !== restarts))
    )
      void queryClient.invalidateQueries({ queryKey: watchesKey(client) });
  }, [id, status, restarts, client, queryClient]);

  const all = useMemo(
    () => [...(open ?? NONE), ...(ended ?? NONE)],
    [open, ended],
  );
  const names = useAskerNames(all);
  // A new map each render; what it holds decides.
  const named = [...names].map(([key, name]) => `${key}:${name}`).join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `named` is what `names` holds.
  const lines = useMemo(
    () => ({
      rows: all.map((watch) => {
        const line = lineOf(watch);
        const title = watchTitle(t, watch);
        return {
          id: line.id,
          at: line.created_at,
          what:
            watch.type === "wait" && watch.wait.note
              ? `${title} · ${watch.wait.note}`
              : title,
          status: watchState(t, watch),
          meta: [
            ...whenOf(t, locale, watch),
            t("agent.followUps.setAt", {
              time: formatTableDateTime(line.created_at, locale),
            }),
          ],
          by:
            line.asked_by.kind === "user"
              ? names.get(line.asked_by.user_id)
              : undefined,
        };
      }),
      reminders: all.flatMap((watch) =>
        watch.type === "follow_up" && watch.follow_up.state === "woken"
          ? [
              {
                id: watch.follow_up.id,
                at: watch.follow_up.ended_at ?? watch.follow_up.due_at,
                text: watchTitle(t, watch),
              },
            ]
          : [],
      ),
      continued: new Map(
        all.flatMap((watch) =>
          watch.type === "wait" &&
          (onPullRequest(watch.wait) || onTime(watch.wait))
            ? watch.wait.events.flatMap((event) =>
                event.turn_id === null
                  ? []
                  : [
                      [
                        event.turn_id,
                        wentOnFrom(t, watch.wait, event),
                      ] as const,
                    ],
              )
            : [],
        ),
      ),
    }),
    [all, named, t, locale],
  );
  const card = useWatchCard(id, open ?? NONE, ended ?? NONE, names);
  const waits = (open ?? NONE).some(({ type }) => type === "wait");
  return { ...lines, waits, card };
}

/** What the session still watches, or gave up as it closed, at the end of its chat. */
function useWatchCard(
  id: string,
  open: readonly Watch[],
  ended: readonly Watch[],
  names: ReadonlyMap<string, string>,
): ReactNode {
  const { t, locale } = useI18n();
  const askedByMe = useAskedByMe();
  const manages = useManagesSessionAgent(
    id,
    [...open, ...ended.filter(canTurnOn)].some((watch) => !askedByMe(watch)),
  );
  // One turned off here stays, as ended, until the session is left: its
  // note is gone from the server by then.
  const [off, setOff] = useState<readonly Watch[]>([]);
  const box = useRef<HTMLElement>(null);
  const turnOff = useTurnOff(
    () => box.current,
    (watch) => {
      // A pull request's stays by what the server says of it.
      if (followedPull(watch) === null) setOff((was) => [...was, watch]);
    },
  );
  const cards = [
    ...open.map((watch) => ({ watch, title: watchTitle(t, watch) })),
    ...off.flatMap((was) => {
      const watch = ended.find((one) => lineOf(one).id === lineOf(was).id);
      return watch ? [{ watch, title: watchTitle(t, was) }] : [];
    }),
    // Nothing else says of these that they come no more, or can again.
    ...ended
      .filter(
        (watch) =>
          canTurnOn(watch) ||
          (watch.type === "follow_up" && endedAsClosed(watch.follow_up)),
      )
      .map((watch) => ({ watch, title: watchTitle(t, watch) })),
  ];
  if (cards.length === 0 && turnOff.dialog === null && !turnOff.says)
    return null;
  return (
    <section
      ref={box}
      tabIndex={-1}
      aria-label={t("agent.followUps.title")}
      data-slot="session-watching"
      className="flex w-[min(--spacing(170),100%)] min-w-0 flex-col gap-3 outline-none"
    >
      {cards.map(({ watch, title }) => {
        const { dot, label } = watchState(t, watch);
        const { slack_thread } = lineOf(watch);
        const next =
          watch.type === "follow_up" && comesDue(watch.follow_up)
            ? `${t("agent.followUps.nextReminder")} ${formatTableDateTime(watch.follow_up.due_at, locale)}`
            : whenOf(t, locale, watch).join(" · ");
        const button = turnOff.button(watch, manages);
        const mine = askedByMe(watch);
        return (
          <article
            key={lineOf(watch).id}
            aria-label={title}
            className="flex min-w-0 flex-col rounded-card border p-4"
          >
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <StatusText status={dot} className="whitespace-normal">
                {label}
              </StatusText>
              <Text as="span" variant="meta" className="tabular-nums">
                {next}
              </Text>
            </div>
            <p className="m-0 mt-2 text-control [overflow-wrap:anywhere]">
              {title}
            </p>
            <Text as="div" variant="meta" className="mt-1">
              {t("agent.followUps.askedBy", {
                name: askerText(t, names, watch),
              })}
              {slack_thread ? (
                <>
                  {" · "}
                  <WatchThread watch={watch} />
                </>
              ) : null}
            </Text>
            {watch.type === "wait" && watch.wait.follows ? (
              <RecentEvents wait={watch.wait} />
            ) : null}
            {button || mine ? (
              <div className="mt-3 flex flex-wrap items-center gap-4">
                {button}
                {mine ? (
                  <Link
                    to="/my-sessions"
                    search={{ tab: "watching" }}
                    className={`${LINK_TOUCH_CLASS} inline-flex items-center gap-1 text-control text-link no-underline hover:underline`}
                  >
                    {t("agent.followUps.title")}
                    <ChevronRight
                      aria-hidden="true"
                      className="size-4"
                      strokeWidth={1.5}
                    />
                  </Link>
                ) : null}
              </div>
            ) : null}
          </article>
        );
      })}
      {turnOff.notice}
      {turnOff.dialog}
    </section>
  );
}

/**
 * Whether the reader manages the session's agent. The agent is the read the
 * session's head makes for its link; it is read here only where a line is
 * another person's.
 */
function useManagesSessionAgent(id: string, asked: boolean): boolean {
  const { client } = useWerft();
  const everywhere = useHasPermission("agent.manage");
  const agentId = useSession(id).data?.agent?.id;
  const agent = useQuery({
    ...agentQuery(client, agentId ?? ""),
    enabled: false,
  }).data?.agent;
  const own = useAgentAdmin(
    { id: agentId ?? "" },
    asked && !everywhere && agent !== undefined,
  );
  return everywhere || own === "admin";
}
