import { useQuery } from "@tanstack/react-query";
import type {
  CarriedTurnView,
  SessionCarriedFrom,
  SessionDetail as SessionDetailData,
} from "@werft-ai/contracts";
import { sessionCarriedTurnsQuery } from "@werft-ai/core";
import {
  ChatList,
  ChatMessage,
  chatLooks,
  formatTableDateTime,
  type KeyValueItem,
  Text,
} from "@werft-ai/ui";
import { ChevronRight, MessageSquare } from "lucide-react";
import { type ReactNode, useState } from "react";
import { AgentFace, Markdown, shortSessionId } from "../components/index.ts";
import { type RenderLink, useWerft } from "../provider.tsx";
import { useSessionRestarts } from "../sessions.ts";
import { HEAD_LINK } from "./session-forks.tsx";
import { type BlockText, useBlockText } from "./text.ts";

interface Said {
  readonly id: string;
  /** Null for the agent's. */
  readonly by: string | null;
  /** Null where the Slack message it came from was deleted, or `lost`. */
  readonly text: string | null;
  /** Stands where all or part of an answer may have been lost. */
  readonly lost?: true;
  readonly at: string;
}

function saidIn(
  items: readonly CarriedTurnView[],
  person: string,
): readonly Said[] {
  return items.flatMap((turn, index): Said[] => {
    const at = turn.said_at;
    const by = turn.asked_by ?? person;
    if (turn.withheld) return [{ id: `${index}`, by, text: null, at }];
    return [
      ...(turn.asked === null
        ? []
        : [{ id: `${index}:asked`, by, text: turn.asked, at }]),
      ...(turn.answered === null
        ? []
        : [{ id: `${index}:answered`, by: null, text: turn.answered, at }]),
      ...(turn.answer_lost
        ? [
            {
              id: `${index}:lost`,
              by: null,
              text: null,
              lost: true as const,
              at,
            },
          ]
        : []),
    ];
  });
}

/**
 * The words themselves, every person's across from the agent's. Who wrote one
 * is known by name alone, so the name stands over it, the reader's own too.
 */
function CarriedWords({
  said,
  label,
  agent,
}: {
  readonly said: readonly Said[];
  readonly label: string;
  readonly agent: { readonly id: string; readonly name: string } | null;
}) {
  const { t, locale } = useBlockText();
  const agentName = agent?.name ?? t("session.chat.agent");
  const looks = chatLooks(
    said.map(({ id, by, at }) => ({
      id,
      speaker: by === null ? "agent" : `person:${by}`,
      words: true,
      at,
    })),
  );
  return (
    <ChatList aria-label={label}>
      {said.map(({ id, by, text, lost, at }) => {
        const look = looks.get(id);
        return (
          <li key={id} data-gap={look?.gap}>
            {by !== null && look?.named ? (
              <Text
                as="p"
                aria-hidden="true"
                className="m-0 mb-1 text-end font-semibold text-control wrap-anywhere"
              >
                {by}
              </Text>
            ) : null}
            <ChatMessage
              side={by === null ? "other" : "self"}
              author={by ?? agentName}
              named={look?.named === true}
              face={
                <AgentFace agent={agent ?? { name: agentName }} size="lg" />
              }
              time={
                <time dateTime={at}>
                  {formatTableDateTime(at, locale, { now: Date.now() })}
                </time>
              }
            >
              {text === null ? (
                <span className="text-muted-foreground">
                  {t(
                    lost ? "session.carry.answerLost" : "session.sourceDeleted",
                  )}
                </span>
              ) : by === null ? (
                <Markdown
                  text={text}
                  fold={{
                    more: t("session.events.more"),
                    less: t("session.events.less"),
                  }}
                  tableLabel={t("session.events.table")}
                  newTabLabel={t("session.events.newTab")}
                />
              ) : (
                <span className="whitespace-pre-wrap">{text}</span>
              )}
            </ChatMessage>
          </li>
        );
      })}
    </ChatList>
  );
}

const sourceName = (from: SessionCarriedFrom): string | null =>
  from.readable && from.session_id !== null
    ? (from.title ?? shortSessionId(from.session_id))
    : null;

export interface CarriedConversationProps {
  readonly from: SessionCarriedFrom;
  /** Undefined until read. */
  readonly items: readonly CarriedTurnView[] | undefined;
  readonly agent: { readonly id: string; readonly name: string } | null;
  readonly defaultOpen?: boolean;
  /** Its line was pressed, before it opens or closes. */
  readonly onPress?: () => void;
  /** Only what came after a restart of that session came along. */
  readonly sinceRestart?: boolean;
  /** Under the line, seen whether it is open or not. */
  readonly note?: ReactNode;
}

/** What came along from another session: one quiet line, opening to the words. */
export function CarriedConversation({
  from,
  items,
  agent,
  defaultOpen = false,
  onPress,
  sinceRestart = false,
  note,
}: CarriedConversationProps) {
  const { t } = useBlockText();
  const { renderLink } = useWerft();
  const [open, setOpen] = useState(defaultOpen);
  const name = sourceName(from);
  const title =
    name === null
      ? t("session.carry.fromHidden")
      : t("session.carry.from", { title: name });
  // Apart, so that a long name is cut and the words around it are not.
  const [before, after] = t("session.carry.from", { title: "\n" }).split("\n");
  const said = items && saidIn(items, t("session.carry.person"));
  const original =
    name !== null && from.session_id !== null
      ? renderLink({
          to: "session",
          id: from.session_id,
          className: HEAD_LINK,
          children: t("session.carry.original"),
        })
      : null;
  return (
    <section
      aria-label={title}
      data-slot="session-carried"
      className="mb-6 flex min-w-0 flex-col gap-2"
    >
      <details
        className="group/carried min-w-0"
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: a summary is a control of its own, and Enter on it clicks it */}
        <summary
          onClick={onPress}
          className="flex min-h-8 cursor-pointer list-none items-center gap-2 rounded-control text-control text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2 max-lg:min-h-11 [&::-webkit-details-marker]:hidden"
        >
          <MessageSquare
            className="size-4 shrink-0"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <span className="flex min-w-0 gap-1">
            <span title={title} className="flex min-w-0 whitespace-pre">
              {name === null ? (
                <span className="truncate">{title}</span>
              ) : (
                <>
                  <span className="shrink-0">{before}</span>
                  <span className="truncate">{name}</span>
                  <span className="shrink-0">{after}</span>
                </>
              )}
            </span>{" "}
            {said ? (
              <span className="shrink-0">
                {`· ${t("session.carry.count", { count: said.filter(({ lost }) => !lost).length })}`}
              </span>
            ) : null}
          </span>
          <ChevronRight
            className="ms-auto size-4 shrink-0 transition-transform group-open/carried:rotate-90 motion-reduce:transition-none"
            strokeWidth={1.5}
            aria-hidden="true"
          />
        </summary>
        <div className="mt-1 flex min-w-0 flex-col gap-4 border-y py-4">
          {said ? (
            <CarriedWords said={said} label={title} agent={agent} />
          ) : (
            <Text variant="meta" role="status">
              {t("session.carry.loading")}
            </Text>
          )}
          {sinceRestart || original ? (
            <Text as="p" variant="sub" className="m-0">
              {sinceRestart ? <>{t("session.carry.sinceRestart")} </> : null}
              {original}
            </Text>
          ) : null}
        </div>
      </details>
      {note}
    </section>
  );
}

/** At the top of the conversation of a session that carries another on. */
export function SessionCarried({
  session,
  renderError,
  leaveEnd,
}: {
  readonly session: SessionDetailData;
  readonly renderError: (error: unknown, retry: () => void) => ReactNode;
  /** The list stops following its end, so what opens here stays in view. */
  readonly leaveEnd: () => void;
}) {
  const from = session.carried_from ?? null;
  const { client } = useWerft();
  const [opened, setOpened] = useState(false);
  const carried = useQuery({
    ...sessionCarriedTurnsQuery(client, session.id),
    enabled: from !== null,
  });
  // Its lines are the other session's own, read once the words are looked at.
  const restarts = useSessionRestarts(
    from?.session_id ?? "",
    opened && from?.readable === true && from.session_id !== null,
  );
  if (from === null) return null;
  if (carried.error && carried.data === undefined) {
    return renderError(carried.error, () => void carried.refetch());
  }
  return (
    <CarriedConversation
      from={from}
      items={carried.data?.items}
      agent={session.agent ?? null}
      onPress={() => {
        leaveEnd();
        setOpened(true);
      }}
      sinceRestart={
        restarts.data?.items.some(
          ({ at }) => Date.parse(at) <= Date.parse(session.created_at),
        ) === true
      }
    />
  );
}

/** The details tab's row naming the session this one carries on. */
export function carriedRows(
  t: BlockText,
  renderLink: RenderLink,
  from: SessionCarriedFrom | null | undefined,
): KeyValueItem[] {
  if (!from) return [];
  const name = sourceName(from);
  return [
    {
      id: "carried",
      label: t("session.info.carriedFrom"),
      value:
        name !== null && from.session_id !== null ? (
          renderLink({
            to: "session",
            id: from.session_id,
            className: `${HEAD_LINK} [overflow-wrap:anywhere]`,
            children: name,
          })
        ) : (
          <span className="text-muted-foreground">
            {t("session.info.carriedFromHidden")}
          </span>
        ),
    },
  ];
}
