import { type TurnSummary, withoutFileNames } from "@werft-ai/contracts";
import { Avatar, Badge, ChatMessage, personInitials } from "@werft-ai/ui";
import { Bot, ChevronRight, KeyRound, UserRound } from "lucide-react";
import type { ReactNode } from "react";
import { MessageFileCards } from "../components/index.ts";
import { isByAgent } from "./session-handoff-lines.ts";
import { SlackMessageLink, SlackSource } from "./slack-message-link.tsx";
import { useBlockText } from "./text.ts";
import {
  BriefText,
  instructionOf,
  isProposed,
  UnreadFiles,
} from "./turn-words.tsx";

type Asker =
  | "person"
  | "api_key"
  | "slack_bot"
  | "routine"
  | "platform"
  | "unrecorded";

/** The routine that opened the session, its name null when withheld. */
export interface OpeningRoutine {
  readonly name: string | null;
  readonly deleted?: boolean;
}

/**
 * Who put an instruction in the session, by what is recorded and never by
 * its words. A turn that carries another on keeps that turn's sender, so
 * `carried` is read before the person: they did not write this one.
 */
export function askerOf(
  turn: Pick<TurnSummary, "created_by" | "requester" | "routine">,
  opensForRoutine = false,
): Asker {
  const kind = turn.requester?.kind;
  if (turn.requester?.carried) return "platform";
  // The assistant's own turn, on a routine its person set.
  if (turn.routine && kind === "agent") return "routine";
  if (kind === "agent" || isByAgent(turn)) return "platform";
  if (turn.routine || kind === "routine") return "routine";
  if (turn.created_by || kind === "user") return "person";
  // A server from before a turn's own routine: the session's opened it.
  if (opensForRoutine) return "routine";
  return kind === "api_key" || kind === "slack_bot" ? kind : "unrecorded";
}

/** Whether it is a centred line of the record, and nobody's message. */
export function isInserted(turn: TurnSummary, opensForRoutine: boolean) {
  const asker = askerOf(turn, opensForRoutine);
  return (
    asker === "routine" ||
    asker === "platform" ||
    (!turn.source_deleted_at && isProposed(turn))
  );
}

/** Whether the reader wrote it, with a key of theirs too. */
export const isOwn = (turn: TurnSummary, reader: string | undefined): boolean =>
  reader !== undefined && turn.created_by?.user_id === reader;

/** Who speaks in it, so that one's messages in a row read as one run. */
export function speakerOf(turn: TurnSummary): string {
  const asker = askerOf(turn);
  return asker === "person"
    ? `person:${turn.created_by?.user_id ?? ""}`
    : asker === "slack_bot"
      ? `slack_bot:${turn.requester?.name ?? ""}`
      : asker;
}

const ROUTINE_STARTED = {
  named: "session.chat.routineStarted",
  withheld: "session.chat.routineStartedWithheld",
  deleted: "session.chat.routineStartedDeleted",
} as const;
const ROUTINE_SENT = {
  named: "session.chat.routineSent",
  withheld: "session.chat.routineSentWithheld",
  deleted: "session.chat.routineSentDeleted",
} as const;

/** Whether two instructions came from one place, as far as the reader is told. */
const samePlace = (one: TurnSummary, other: TurnSummary | undefined) =>
  other !== undefined &&
  one.channel === other.channel &&
  one.slack_channel?.name === other.slack_channel?.name &&
  one.slack_channel?.is_private === other.slack_channel?.is_private;

/** A person by their photo or letters, any other sender by what it is. */
function SenderFace({
  asker,
  person,
}: {
  readonly asker: Asker;
  readonly person: TurnSummary["created_by"];
}) {
  if (person?.display_name) {
    return (
      <Avatar
        size="lg"
        initials={personInitials(person.display_name)}
        photo={person.photo_url ?? undefined}
      />
    );
  }
  const Icon =
    asker === "api_key" ? KeyRound : asker === "slack_bot" ? Bot : UserRound;
  return (
    <span
      aria-hidden="true"
      className="grid size-8 place-items-center rounded-full bg-person text-person-foreground"
    >
      <Icon className="size-4" strokeWidth={1.5} />
    </span>
  );
}

/**
 * One instruction. The reader's own is on the right in a grey bubble; anybody
 * else's is on the left with their face and name. What a routine or the
 * platform put in, or a proposal a person only started, is a centred line that
 * opens to its words.
 */
export function Instruction({
  turn,
  opening,
  routine,
  continued,
  own,
  named,
  time,
  sessionId,
}: {
  /** The session its files are downloaded from. */
  readonly sessionId?: string | undefined;
  readonly turn: TurnSummary;
  /** The one that opened the session, once read. */
  readonly opening: TurnSummary | undefined;
  /** The routine that opened the session. */
  readonly routine: OpeningRoutine | undefined;
  /** What the platform's own turn went on from, when the host knows. */
  readonly continued?: string | undefined;
  /** The reader wrote it. */
  readonly own: boolean;
  readonly named: boolean;
  readonly time: ReactNode;
}) {
  const { t } = useBlockText();
  const opens = turn.turn_id === opening?.turn_id;
  const opensFor = opens ? routine : undefined;
  const asker = askerOf(turn, opensFor !== undefined);
  const words = turn.source_deleted_at ? (
    <span className="italic">{t("session.sourceDeleted")}</span>
  ) : turn.files ? (
    // The cards name them.
    withoutFileNames(instructionOf(turn, t))
  ) : (
    instructionOf(turn, t)
  );
  const proposed = !turn.source_deleted_at && isProposed(turn);
  if (isInserted(turn, opensFor !== undefined)) {
    const name =
      turn.routine && "name" in turn.routine
        ? turn.routine.name
        : opensFor?.name;
    const deleted =
      (turn.routine && "deleted" in turn.routine) || opensFor?.deleted;
    const said = opens ? ROUTINE_STARTED : ROUTINE_SENT;
    return (
      <>
        <details
          data-slot="session-inserted"
          className="group/inserted min-w-0 text-caption text-muted-foreground"
        >
          <summary className="mx-auto w-fit max-w-full max-md:py-3 cursor-pointer list-none rounded-control text-center [overflow-wrap:anywhere] hover:text-foreground focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
            {proposed
              ? turn.created_by
                ? t("session.chat.proposalStarted", {
                    person: turn.created_by.display_name,
                  })
                : t("session.chat.proposalStartedUnnamed")
              : asker === "platform"
                ? (continued ?? t("session.chat.platformSent"))
                : deleted
                  ? t(said.deleted)
                  : name
                    ? t(said.named, { name })
                    : t(said.withheld)}{" "}
            · {time}
            <ChevronRight
              className="ms-1 inline-block size-4 align-middle transition-transform group-open/inserted:rotate-90 motion-reduce:transition-none"
              strokeWidth={1.5}
              aria-hidden="true"
            />
          </summary>
          <div className="mx-auto mt-2 w-fit max-w-full whitespace-pre-wrap rounded-card border px-3 py-2 text-control text-foreground [overflow-wrap:anywhere]">
            {proposed && turn.brief ? <BriefText brief={turn.brief} /> : words}
          </div>
        </details>
        <div className="mx-auto w-fit max-w-full">
          <UnreadFiles files={turn.unread_files} />
        </div>
      </>
    );
  }
  const bot = asker === "slack_bot" ? turn.requester?.name : undefined;
  const person = asker === "person" ? turn.created_by : null;
  // The head says where the session began; a message from another place does.
  const elsewhere = !opens && !samePlace(turn, opening);
  return (
    <ChatMessage
      side={own ? "self" : "other"}
      named={named}
      face={<SenderFace asker={asker} person={person} />}
      author={
        asker === "api_key" ? (
          t("session.chat.apiKey")
        ) : bot ? (
          // A bot may carry a person's name, so the mark is words, read too.
          <span className="inline-flex flex-wrap items-center gap-x-1.5">
            {bot} <Badge variant="gray">{t("session.chat.bot")}</Badge>
          </span>
        ) : asker === "slack_bot" ? (
          t("session.chat.slackBot")
        ) : (
          turn.created_by?.display_name || t("session.events.prompt")
        )
      }
      time={time}
      place={
        !elsewhere ? null : turn.channel === "slack" ? (
          <SlackSource
            channel={turn.slack_channel}
            permalink={turn.slack_permalink}
          />
        ) : turn.channel ? (
          t(`session.channel.${turn.channel}`)
        ) : null
      }
      source={
        !elsewhere && turn.channel === "slack" && turn.slack_permalink ? (
          <SlackMessageLink href={turn.slack_permalink} />
        ) : null
      }
      files={
        turn.files && !turn.source_deleted_at ? (
          <MessageFileCards
            files={turn.files}
            sessionId={sessionId}
            own={own}
          />
        ) : null
      }
      footer={<UnreadFiles files={turn.unread_files} />}
    >
      {words}
    </ChatMessage>
  );
}
