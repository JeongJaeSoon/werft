import type { AnswerRequestInput } from "@werft-ai/platform";
import type { SQL } from "drizzle-orm";
import type { Database } from "../queries.ts";
import type { TurnSources } from "./input-participation.ts";
import type { TitleReader } from "./routine-titles.ts";
import type { SessionRowName } from "./session-projections.ts";

/** A message a surface deleted, as its delete mark names it. */
export type SourceMessage = { teamId: string; channelId: string; ts: string };

/** A message an answer was written in, with who wrote it and its files. */
export type AnswerPost = NonNullable<AnswerRequestInput["posts"]>[number];

/** A reminder that was stopped with the session's work, as a turn is told it. */
export type ToldReminder = { at: Date; text: string; sources: TurnSources };

/**
 * The part a surface has in what the session runtime keeps and serves of
 * where a turn's input came from: when a source was deleted, the title a
 * reader is served, what a turn the platform carries on is stored with, and
 * whether a turn's input can still be read where it is kept. The SQL parts
 * read in the session runtime's own statements, over the row they name.
 */
export type SessionSourceParticipation = {
  /**
   * When a direct source of `sources` (a turns.sources value) was deleted,
   * the earliest; null when none was.
   */
  directSourceDeletedAt(sources: SQL, workspaceId: SQL): SQL;
  /**
   * Whether a direct source of `sources` is of a conversation that is hidden
   * now (boolean).
   */
  directSourceHidden(sources: SQL, workspaceId: SQL): SQL;
  /** The same for the session's first turn that has sources. */
  firstTurnDeletedAt(session: SessionRowName): SQL;
  /** firstTurnDeletedAt for a derived or generated title; null otherwise. */
  titleDeletedAt(session: SessionRowName): SQL;
  /** The session's title as `reader` is served it: none once withheld. */
  servedTitle(session: SessionRowName, reader: TitleReader): SQL;
  /** Whether a turn of the session (`session` its id column) holds `place` (boolean). */
  sessionHoldsSource(session: "s.id", place: SourceMessage): SQL;
  /** What a turn the platform carries on, with no input of its own, is stored with. */
  continuedSources(tx: Database, sessionId: string): Promise<TurnSources>;
  /**
   * A deleted source of `sources`, its mark locked to the end of the
   * transaction so a delete under way is waited for; null when none is.
   */
  lockedDeletedSource(
    tx: Database,
    input: {
      workspaceId: string;
      sessionId: string | null;
      sources: unknown;
      /** The set's own turn (public id); null when every turn is before it. */
      throughTurn: number | null;
    },
  ): Promise<object | null>;
  /**
   * Whether a message `sources` names directly was edited at `since` (a
   * database time, as text) or after it, its mark locked as a deleted one's.
   */
  directSourceEditedSince(
    tx: Database,
    input: { workspaceId: string; sources: unknown; since: string },
  ): Promise<boolean>;
  /** Whether a post an answer was written in was deleted, its mark locked. */
  answerPostDeleted(
    tx: Database,
    workspaceId: string | null,
    posts: readonly AnswerPost[],
  ): Promise<boolean>;
  /** Names an answer's posts among the sources of its turn and those after. */
  nameAnswerPosts(
    tx: Database,
    asked: { workspaceId: string; sessionId: string; turnRowId: number },
    posts: readonly AnswerPost[],
  ): Promise<void>;
  /** `sources` with what the turns of `others` came from inherited too. */
  alsoInheriting(
    sources: TurnSources,
    others: readonly TurnSources[],
  ): TurnSources;
  /** Whether every input `sources` names directly can still be read where it is kept. */
  inputReadable(tx: Database, sources: TurnSources): Promise<boolean>;
  /**
   * The reminders of the session's thread that came due while a person had
   * stopped its work, told with the queued turn that ends that, which has them
   * from here on. A redelivery reads the same.
   */
  remindersToldWith(
    tx: Database,
    turn: { id: number; sessionId: string },
  ): Promise<ToldReminder[]>;
};

/**
 * Refuses a session factory without its surface's part in sources, before
 * any statement: masking a deleted source must not fall away unseen.
 */
export function refuseWithoutSources(
  sources: Partial<SessionSourceParticipation> | undefined,
  needed: readonly (keyof SessionSourceParticipation)[],
): void {
  if (needed.some((name) => typeof sources?.[name] !== "function")) {
    throw new Error("the session runtime needs its surface's part in sources");
  }
}
