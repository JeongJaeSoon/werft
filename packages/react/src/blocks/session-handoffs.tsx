import {
  type HandoffMessageView,
  type HandoffView,
  type SessionDetail as SessionDetailData,
  splitTitle,
  type TurnSummary,
} from "@werft-ai/contracts";
import {
  Button,
  ChatMessage,
  ConfirmDialog,
  cn,
  formatClockTime,
  formatDuration,
  type KeyValueItem,
  StatusDot,
  type StatusDotStatus,
  Text,
} from "@werft-ai/ui";
import { Check, ChevronRight, Clock } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import {
  AgentFace,
  Markdown,
  OPERATIONS_MESSAGES,
  shortSessionId,
} from "../components/index.ts";
import { CutWords } from "../components/session/cut-words.tsx";
import { useWerft } from "../provider.tsx";
import { useStopHandoffs } from "../sessions.ts";
import { type Outcome, OutcomeLine } from "./outcome-line.tsx";
import type { SessionActionProps } from "./session-actions.tsx";
import { HEAD_LINK } from "./session-forks.tsx";
import {
  asks,
  type HandoffStanding,
  isByAgent,
  lineStanding,
  splitCounts,
  standingOf,
} from "./session-handoff-lines.ts";
import { useRefusal } from "./session-refusal.ts";
import { type BlockText, useBlockText } from "./text.ts";

type AgentOf = { readonly name: string | null };

const nameOf = (t: BlockText, agent: AgentOf): string =>
  agent.name || t("session.handoff.someAgent");

/** The message with a node where its `{link}` stands. */
function withLink(text: string, link: ReactNode): ReactNode {
  const [before, after] = text.split("{link}");
  return (
    <>
      {before}
      {link}
      {after}
    </>
  );
}

/** The agent that handed the work over, its session one press away. */
function GiverLink({ giver }: { readonly giver: HandoffView["giver"] }) {
  const { t } = useBlockText();
  const { renderLink } = useWerft();
  const name = nameOf(t, giver);
  return giver.session_id === null
    ? name
    : renderLink({
        to: "session",
        id: giver.session_id,
        className: HEAD_LINK,
        children: name,
      });
}

/** The session a piece was split off, by its title; nothing to who may not see it. */
function OriginalLink({ giver }: { readonly giver: HandoffView["giver"] }) {
  const { t } = useBlockText();
  const { renderLink } = useWerft();
  return giver.session_id === null
    ? null
    : renderLink({
        to: "session",
        id: giver.session_id,
        className: `${HEAD_LINK} [overflow-wrap:anywhere]`,
        children:
          giver.session_title ??
          t("session.handoff.fromSession", { agent: nameOf(t, giver) }),
      });
}

/** One thing an agent wrote the other: neither is the reader, so on the left. */
export function HandoffMessage({
  handoff,
  message,
  many = false,
  open,
  named = true,
}: {
  readonly handoff: HandoffView;
  readonly message: HandoffMessageView;
  /** The first of a run, with the agent's face and name over it. */
  readonly named?: boolean;
  /** Among those with other agents: what is asked names whom it asks. */
  readonly many?: boolean;
  /** Drawn after a request, the way to the session that does it. */
  readonly open?: boolean;
}) {
  const { t, locale } = useBlockText();
  const { renderLink } = useWerft();
  const asked = asks(message);
  const giver = nameOf(t, handoff.giver);
  const agent = nameOf(t, handoff.receiver);
  const { session } = handoff.receiver;
  const words =
    message.text === null ? (
      <span className="italic">{t("session.sourceDeleted")}</span>
    ) : asked ? (
      message.text
    ) : (
      <Markdown
        text={message.text}
        tableLabel={t("session.events.table")}
        newTabLabel={t("session.events.newTab")}
      />
    );
  return (
    <ChatMessage
      side="other"
      named={named}
      face={
        <AgentFace
          agent={{
            id: asked ? handoff.giver.agent_id : handoff.receiver.agent_id,
            name: asked ? giver : agent,
          }}
          size="lg"
        />
      }
      author={
        asked
          ? many
            ? t("session.handoff.to", { giver, agent })
            : giver
          : agent
      }
      time={
        <time dateTime={message.created_at}>
          {formatClockTime(message.created_at, locale)}
        </time>
      }
      place={
        <span className="inline-flex items-center gap-2">
          {t(`session.handoff.${message.kind}`)}
          {open && handoff.piece && handoff.title ? (
            <span className="[overflow-wrap:anywhere]">{handoff.title}</span>
          ) : null}
          {open && message.kind === "request" && session
            ? renderLink({
                to: "session",
                id: session.id,
                className:
                  "relative text-(color:--werft-color-link) max-lg:after:-inset-x-2 max-lg:after:-inset-y-3.5 max-lg:after:absolute max-lg:after:content-['']",
                "aria-label": t("session.handoff.seeLabel", { agent }),
                children: t("session.handoff.see"),
              })
            : null}
        </span>
      }
    >
      {open ? (
        <CutWords
          more={t("session.events.more")}
          less={t("session.events.less")}
        >
          {words}
        </CutWords>
      ) : (
        words
      )}
    </ChatMessage>
  );
}

/**
 * The agents of the work, each once. Of two the reader is not told of, nothing
 * says whether they are one, so they count as two.
 */
const receiversOf = (handoffs: readonly HandoffView[]) =>
  new Map(
    handoffs.map(({ id, receiver }) => [receiver.agent_id ?? id, receiver]),
  );

/** Whose work it is, in a line: the one agent's name, or how many. */
function agentsText(t: BlockText, handoffs: readonly HandoffView[]): string {
  const agents = receiversOf(handoffs);
  const [first] = agents.values();
  if (agents.size === 2) return t("session.handoff.agents2");
  if (agents.size === 3) return t("session.handoff.agents3");
  return agents.size === 1 && first
    ? nameOf(t, first)
    : t("session.handoff.agents", { count: agents.size });
}

/** What the messages do not say: why it did not start, or stopped. */
function whyOf(t: BlockText, handoff: HandoffView): string | null {
  const agent = nameOf(t, handoff.receiver);
  if (handoff.state === "held") return t("session.handoff.heldWhy", { agent });
  const reason = handoff.end_reason;
  return reason === null || reason === "done" || reason === "declined"
    ? null
    : t(`session.handoff.end.${reason}`, { agent });
}

/**
 * What a turn handed to other agents, as one line that stays where it was
 * handed on: who is awaited and how much was said, opening to the messages.
 */
export function HandedOn({
  handoffs,
}: {
  readonly handoffs: readonly HandoffView[];
}) {
  const { t, locale } = useBlockText();
  const [open, setOpen] = useState(false);
  const standing = lineStanding(handoffs);
  const pieces = splitCounts(handoffs);
  const waits =
    standing === "approval" || standing === "waiting" || standing === "held";
  // While some still work, the line names those alone.
  const named =
    standing === "approval"
      ? handoffs.filter((one) => one.waits_for_person)
      : waits
        ? handoffs.filter(({ state }) => state !== "ended")
        : handoffs;
  const notDone = handoffs.filter((one) => standingOf(one) !== "done").length;
  const count = handoffs.reduce((sum, one) => sum + one.message_count, 0);
  const many = receiversOf(handoffs).size > 1;
  const messages = handoffs
    .flatMap((handoff) =>
      (handoff.messages ?? []).map((message) => ({ handoff, message })),
    )
    .sort((a, b) => a.message.created_at.localeCompare(b.message.created_at));
  const notes = handoffs.flatMap((handoff) => {
    const agent = nameOf(t, handoff.receiver);
    const why = whyOf(t, handoff);
    return [
      ...(handoff.readable ? [] : [t("session.handoff.hidden", { agent })]),
      ...(why === null ? [] : [why]),
    ].map((text) => ({ id: `${handoff.id}:${text}`, text }));
  });
  const Icon = waits ? Clock : Check;
  return (
    <details
      data-slot="session-handed"
      data-standing={standing}
      className="group/handed min-w-0"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="ml-11 flex min-h-8 cursor-pointer list-none items-center gap-2 rounded-control text-control text-muted-foreground hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2 max-lg:min-h-11 [&::-webkit-details-marker]:hidden">
        <Icon
          className="size-4 shrink-0"
          strokeWidth={1.5}
          aria-hidden="true"
        />
        <span
          className="min-w-0 [overflow-wrap:anywhere] lg:truncate"
          role={waits ? "status" : undefined}
        >
          {pieces
            ? splitTitle(locale, pieces)
            : [
                t(`session.handoff.${standing}`, {
                  agents: agentsText(t, named),
                  count: notDone,
                }),
                count === 1
                  ? t("session.handoff.oneMessage")
                  : t("session.handoff.messages", { count }),
              ].join(" · ")}
        </span>
        <ChevronRight
          className="-me-1 ms-auto size-4 shrink-0 transition-transform group-open/handed:rotate-90 motion-reduce:transition-none"
          strokeWidth={1.5}
          aria-hidden="true"
        />
      </summary>
      {/* Drawn once open, so what is cut is measured as it shows. */}
      {open ? (
        <div className="mt-1 flex min-w-0 flex-col gap-4 border-y py-4">
          {messages.map(({ handoff, message }) => (
            <HandoffMessage
              key={message.id}
              handoff={handoff}
              message={message}
              many={many}
              open
            />
          ))}
          {notes.map(({ id, text }) => (
            <Text key={id} variant="meta" className="text-center">
              {text}
            </Text>
          ))}
        </div>
      ) : null}
    </details>
  );
}

/** The head line's part of a session another agent handed its work. */
export function HandedOverBy({ received }: { readonly received: HandoffView }) {
  const { t } = useBlockText();
  const { giver, piece } = received;
  if (piece) {
    return giver.session_id === null ? null : (
      <span>
        {t("session.handoff.original")} <OriginalLink giver={giver} />
      </span>
    );
  }
  return (
    <span>
      {withLink(t("session.handoff.by"), <GiverLink giver={received.giver} />)}
    </span>
  );
}

/** The details rows of such a session: where from, and who sees it. */
export function handedRows(
  t: BlockText,
  renderLink: ReturnType<typeof useWerft>["renderLink"],
  { giver, piece }: HandoffView,
): KeyValueItem[] {
  const agent = nameOf(t, giver);
  const share = {
    id: "share",
    label: t("session.info.share"),
    value: t(
      giver.session_id === null && !piece
        ? "session.handoff.shareConversation"
        : "session.handoff.shareSession",
    ),
  };
  if (piece && giver.session_id === null) return [share];
  return [
    {
      id: "handed-from",
      label: t(piece ? "session.handoff.original" : "session.handoff.from"),
      value:
        giver.session_id === null
          ? t("session.handoff.fromConversation", { agent })
          : renderLink({
              to: "session",
              id: giver.session_id,
              className: `${HEAD_LINK} [overflow-wrap:anywhere]`,
              children:
                giver.session_title ??
                t("session.handoff.fromSession", { agent }),
            }),
    },
    share,
  ];
}

/**
 * What each turn an agent wrote went on from, by the turn's id: the other
 * agent's message, or what came back of the work this session handed on.
 */
export function wentOnFrom(
  t: BlockText,
  turns: readonly TurnSummary[],
  received: HandoffView | null | undefined,
): (readonly [string, string])[] {
  const words = received
    ? t("session.handoff.wrote", { agent: nameOf(t, received.giver) })
    : t("session.handoff.cameBack");
  return turns.filter(isByAgent).map(({ turn_id }) => [turn_id, words]);
}

/** In the composer's place: people talk to the agent that handed it over. */
export function HandedComposer({
  received,
}: {
  /** Undefined until the handoff is read. */
  readonly received: HandoffView | undefined;
}) {
  const { t } = useBlockText();
  return (
    <Text
      variant="meta"
      data-slot="session-handed-over"
      className="min-h-12.5 content-center rounded-card border bg-card px-3 py-2 text-control"
    >
      {received
        ? received.piece
          ? received.giver.session_id === null
            ? t("session.handoff.pieceAlone")
            : withLink(
                t("session.handoff.pieceClosed"),
                <OriginalLink giver={received.giver} />,
              )
          : withLink(
              t("session.handoff.closed"),
              <GiverLink giver={received.giver} />,
            )
        : null}
    </Text>
  );
}

const DOT: Record<HandoffStanding, StatusDotStatus> = {
  opening: "run",
  working: "run",
  asking: "wait",
  held: "wait",
  done: "done",
  declined: "failed",
  failed: "failed",
  stopped: "idle",
};

/** What the work cost, of what the viewer is told; null for none of it. */
export function handedCost(given: readonly HandoffView[]): number | null {
  const costs = given.flatMap(({ receiver }) =>
    receiver.session?.cost_usd == null ? [] : [receiver.session.cost_usd],
  );
  return costs.length === 0
    ? null
    : costs.reduce((sum, cost) => sum + Number(cost), 0);
}

/** Whether any of it goes on, so a stop of the session stops it too. */
export const goesOn = (given: readonly HandoffView[]): boolean =>
  given.some(({ state }) => state !== "ended");

function HandedRow({
  handoff,
  now,
}: {
  readonly handoff: HandoffView;
  readonly now: number;
}) {
  const { t, locale } = useBlockText();
  const { renderLink } = useWerft();
  const { usd } = OPERATIONS_MESSAGES[locale].format;
  const { session } = handoff.receiver;
  const agent = nameOf(t, handoff.receiver);
  // One that waits on a person's approval says that before anything.
  const awaits = handoff.waits_for_person || session?.status === "needs_input";
  const standing = standingOf(handoff);
  const took = formatDuration(
    (handoff.ended_at === null ? now : Date.parse(handoff.ended_at)) -
      Date.parse(handoff.created_at),
    locale,
  );
  const meta = [
    agent,
    took,
    session?.cost_usd == null ? null : usd(session.cost_usd),
  ].filter((part) => part);
  const title: ReactNode = handoff.readable
    ? (handoff.title ??
      (session ? (
        <span className="font-mono">{shortSessionId(session.id)}</span>
      ) : (
        t("session.handoff.noTitle")
      )))
    : t("session.handoff.withheld");
  const row = (
    <>
      <AgentFace agent={{ id: handoff.receiver.agent_id, name: agent }} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span
          className={cn(
            "[overflow-wrap:anywhere]",
            session && "group-hover/row:underline",
            !handoff.readable && "text-muted-foreground",
          )}
        >
          {title}
        </span>
        <Text as="span" variant="meta">
          {meta.join(" · ")}
        </Text>
      </span>
      <span
        data-slot="handoff-standing"
        className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap"
      >
        <StatusDot status={awaits ? "wait" : DOT[standing]} />
        {awaits
          ? t("sessions.status.needs_input")
          : t(`session.handoff.state.${standing}`)}
      </span>
    </>
  );
  const className =
    "group/row flex min-w-0 items-center gap-3 py-3 text-control text-foreground no-underline";
  return session ? (
    renderLink({ to: "session", id: session.id, className, children: row })
  ) : (
    <div className={className}>{row}</div>
  );
}

/** The side panel's tab of the work the session handed on, a row each. */
export function HandedTab({
  session,
  given,
  now,
  unavailable,
  refusal,
}: SessionActionProps & {
  readonly session: SessionDetailData;
  readonly given: readonly HandoffView[];
  readonly now: number;
}) {
  const { t, locale } = useBlockText();
  const stop = useStopHandoffs(session.id);
  const refused = useRefusal(refusal);
  const [confirming, setConfirming] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const outcomeRef = useRef<HTMLOutputElement>(null);
  const going = goesOn(given);
  const receivers = given.flatMap(({ state, receiver }) =>
    state !== "ended" && receiver.session ? [receiver.session.id] : [],
  );
  // Whoever may stop this session may stop what it handed on.
  const offered =
    receivers.length > 0 &&
    unavailable?.control === undefined &&
    session.available_actions?.includes("terminate") === true;
  const settle = (next: Outcome) => {
    setConfirming(false);
    setOutcome(next);
    outcomeRef.current?.focus();
  };
  return (
    <div data-slot="session-handoffs" className="flex min-w-0 flex-col">
      <ul className="m-0 flex list-none flex-col divide-y p-0">
        {given.map((handoff) => (
          <li key={handoff.id}>
            <HandedRow handoff={handoff} now={now} />
          </li>
        ))}
      </ul>
      <Text variant="meta" className="border-t pt-3">
        {[
          t("session.handoff.cost"),
          ...(going ? [t("session.handoff.stopsToo")] : []),
        ].join(locale === "ja" ? "" : " ")}
      </Text>
      {offered ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-3 self-start"
          onClick={() => {
            setOutcome(null);
            setConfirming(true);
          }}
        >
          {t("session.handoff.stopOnly")}
        </Button>
      ) : null}
      <OutcomeLine ref={outcomeRef} outcome={outcome} className="mt-1" />
      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!stop.isPending && !open) setConfirming(false);
        }}
        title={t("session.handoff.stopOnly")}
        consequence={t("session.handoff.stopOnlyConsequence")}
        confirmLabel={t("session.handoff.stopOnly")}
        cancelLabel={t("session.control.cancel")}
        tone="danger"
        role="alertdialog"
        busy={stop.isPending}
        onConfirm={() =>
          stop.mutate(receivers, {
            onSuccess: () =>
              settle({ kind: "notice", text: t("session.handoff.stopAsked") }),
            onError: (error) => settle({ kind: "error", text: refused(error) }),
          })
        }
      />
    </div>
  );
}

/** The cost beside the session's own on the progress line. */
export function HandedCost({
  given,
}: {
  readonly given: readonly HandoffView[];
}) {
  const { t, locale } = useBlockText();
  const cost = handedCost(given);
  return cost === null ? null : (
    <span className="whitespace-pre tabular-nums">
      {" · "}
      {t("session.handoff.sum", {
        amount: OPERATIONS_MESSAGES[locale].format.usd(cost),
      })}
    </span>
  );
}
