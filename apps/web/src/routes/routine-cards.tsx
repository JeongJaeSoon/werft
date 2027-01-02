import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import { type ApiError, type components, unwrap } from "@werft-ai/client";
import { sessionTurnsQuery } from "@werft-ai/core";
import { CONSOLE_COVER_MS, useWerft } from "@werft-ai/react";
import {
  Button,
  Card,
  KeyValueList,
  Link,
  RefusalNote,
  StatusText,
  Text,
  VisibleText,
} from "@werft-ai/ui";
import { type ReactNode, useMemo } from "react";
import { scopedKey } from "../api/queries.ts";
import { useRole } from "../auth/guard.tsx";
import { reasonCode } from "../components/refusal.ts";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import { runBlocked } from "./agent-detail/routine-run-reasons.ts";
import {
  routineRefusal,
  routinesKey,
  scheduleText,
} from "./agent-detail/routines.tsx";

type RoutineCard =
  components["schemas"]["ListRoutineCardsResponse"]["items"][number];
type Act = RoutineCard["act"];
type Place =
  | { readonly sessionId: string }
  | { readonly agentId: string; readonly topicId: string };

const TITLE = {
  make: "routineCard.title.make",
  change: "routineCard.title.change",
  stop: "routineCard.title.stop",
  run_now: "routineCard.title.run_now",
  resume: "routineCard.title.resume",
} as const satisfies Record<Act, MessageKey>;
const PRESS = {
  make: "routineCard.press.make",
  change: "routineCard.press.change",
  stop: "routineCard.press.stop",
  run_now: "routineCard.press.run_now",
  resume: "routineCard.press.resume",
} as const satisfies Record<Act, MessageKey>;
const DONE = {
  make: "routineCard.done.make",
  change: "routineCard.done.change",
  stop: "routineCard.done.stop",
  run_now: "routineCard.done.run_now",
  resume: "routineCard.done.resume",
} as const satisfies Record<Act, MessageKey>;

/**
 * The cards of a session or a conversation. The key sits under the read that
 * is made again as one of its turns ends, which is when a card may be new.
 */
function useCards(of: Place | null) {
  const { client } = useWerft();
  return useQuery({
    enabled: of !== null,
    queryKey: [
      ...(of !== null && "topicId" in of
        ? scopedKey(client, "dm-topic", of.agentId, of.topicId)
        : sessionTurnsQuery(client, of?.sessionId ?? "").queryKey),
      "routine-cards",
    ],
    queryFn: () =>
      unwrap(
        client.GET("/v1/routine-cards", {
          params: {
            query:
              of !== null && "topicId" in of
                ? { topic_id: of.topicId }
                : { session_id: of?.sessionId ?? "" },
          },
        }),
      ),
    // Pressed in Slack, or put up where word of the turn was missed.
    refetchInterval: CONSOLE_COVER_MS,
  });
}

/** What goes under each answer of a session that put up a card, by turn id. */
export function useCardsUnderAnswers(
  sessionId: string | undefined,
): ReadonlyMap<string, ReactNode> {
  const { data } = useCards(sessionId === undefined ? null : { sessionId });
  return useMemo(() => {
    const cards = data?.items ?? [];
    return new Map(
      cards.map(({ turn_id }) => [
        turn_id,
        <Cards
          key={turn_id}
          cards={cards.filter((card) => card.turn_id === turn_id)}
        />,
      ]),
    );
  }, [data]);
}

/** The cards a turn of the reader's own conversation put up. */
export function TurnRoutineCards({
  agentId,
  topicId,
  turnId,
}: {
  readonly agentId: string;
  readonly topicId: string;
  readonly turnId: string | undefined;
}) {
  const { data } = useCards({ agentId, topicId });
  const cards = data?.items.filter(({ turn_id }) => turn_id === turnId) ?? [];
  return cards.length === 0 ? null : <Cards cards={cards} />;
}

const Cards = ({ cards }: { readonly cards: readonly RoutineCard[] }) => (
  // The talk clips what is drawn past its edge, a card's outline included.
  <div className="flex w-full flex-col gap-3 pr-px">
    {cards.map((card) => (
      <RoutineCardView key={card.id} card={card} />
    ))}
  </div>
);

const refusal = (t: Translate, error: ApiError, role: string | undefined) =>
  error.code === "FORBIDDEN" && reasonCode(error) === undefined
    ? t("routineCard.noRight")
    : (runBlocked(t, "task", error) ?? routineRefusal(t, error, role));

/**
 * What the agent asks to do to a routine, whole: nothing is done until someone
 * presses it, and the server then judges them as on the routine's own page.
 */
function RoutineCardView({ card }: { readonly card: RoutineCard }) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const { act, before, after } = card;
  const press = useMutation({
    mutationFn: () =>
      unwrap(
        client.POST("/v1/routine-cards/{id}/press", {
          params: { path: { id: card.id } },
          body: { version: card.version },
        }),
      ),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({
          predicate: ({ queryKey }) => queryKey.at(-1) === "routine-cards",
        }),
        queryClient.invalidateQueries({
          queryKey: routinesKey(client, card.agent_id ?? ""),
        }),
      ]),
  });
  const channel =
    card.channel_name === null
      ? t("slack.privateChannel")
      : `#${card.channel_name}`;
  /** One line of the routine; what it is now as well, where that changes. */
  const line = (
    label: MessageKey,
    of: (words: RoutineCard["after"]) => string,
  ) => {
    const now = of(after);
    const was = before === null ? now : of(before);
    return {
      label: t(label),
      value:
        was === now ? (
          <Words text={now} />
        ) : (
          <div className="flex flex-col gap-2">
            <div>
              <Text variant="meta">{t("routineCard.before")}</Text>
              <Words text={was} />
            </div>
            <div>
              <Text variant="meta">{t("routineCard.after")}</Text>
              <Words text={now} />
            </div>
          </div>
        ),
    };
  };
  const outcome = press.data?.outcome;
  return (
    <Card
      variant="framed"
      data-slot="routine-card"
      className="w-full max-w-170 gap-3 p-4"
    >
      <Text weight="medium">{t(TITLE[act])}</Text>
      <KeyValueList
        variant="grid"
        stack="sm"
        items={[
          line("routineCard.name", ({ name }) => name),
          line("routineCard.schedule", ({ schedule, time_zone }) =>
            scheduleText(t, locale, schedule, time_zone),
          ),
          {
            label: t("routineCard.place"),
            value: t(
              card.in_thread
                ? "agent.routines.place.thread"
                : "agent.routines.place.channel",
              { channel },
            ),
          },
          line("routineCard.instructions", ({ instructions }) => instructions),
        ]}
      />
      <RefusalNote>
        {press.error ? refusal(t, press.error as ApiError, role) : null}
      </RefusalNote>
      <Text as="p" variant="sub" role="status" className="empty:hidden">
        {outcome === "changed"
          ? t("routineCard.changed")
          : outcome === "over"
            ? t("routineCard.over")
            : press.data?.unposted
              ? t("agent.routines.resumedUnposted")
              : null}
      </Text>
      {card.state === "open" ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            size="sm"
            disabled={press.isPending}
            onClick={() => press.mutate()}
          >
            {t(PRESS[act])}
          </Button>
          <Text variant="meta">{t("routineCard.unpressed")}</Text>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <output className="text-control">
            <StatusText status="done">{t(DONE[act])}</StatusText>
          </output>
          {card.agent_id === null || card.routine_id === null ? null : (
            <Link asChild>
              <RouterLink
                to="/agents/$id/routines/$routineId"
                params={{ id: card.agent_id, routineId: card.routine_id }}
              >
                {t("routineCard.open")}
              </RouterLink>
            </Link>
          )}
        </div>
      )}
    </Card>
  );
}

const Words = ({ text }: { readonly text: string }) => (
  <span dir="auto" className="whitespace-pre-wrap wrap-anywhere">
    <VisibleText text={text} />
  </span>
);
