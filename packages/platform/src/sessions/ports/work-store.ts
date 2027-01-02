import type { ConversationTurnId } from "@werft-ai/contracts";
import type { MemoryAudience } from "../../access-control/index.ts";
import type {
  AddressReader,
  FoundWork,
  WorkQuery,
} from "../../extensions/index.ts";
import type { SessionViewer } from "./session-share-store.ts";

/** Where an agent tells of its work, by who reads it there. */
export type WorkPlace = {
  workspaceId: string;
  agentId: string;
  /** Another agent's work is left out where an assistant asks too. */
  ownOnly?: true;
  /** Everyone who reads what is said there, place by place. */
  audiences: readonly MemoryAudience[];
  /** Whoever asked, each of whom sees what is told. */
  viewers: readonly SessionViewer[];
  /** The session that asks, which is none of its own past work. */
  except: string | null;
  /**
   * The conversation a message can be handed on from, to an open task of its
   * own, and in a DM also to its person's; null where none can be.
   */
  handsOnFrom: { conversationId: string; personUserId: string | null } | null;
  /** Who may be told the addresses it was refused; null for nobody there. */
  addressReader: AddressReader | null;
};

/** The most characters of a request or answer that are shown and looked in. */
export const WORK_TEXT_CHARS = 400;

/** A work as it is stored: its texts run on past what is shown of them. */
export type StoredWork = FoundWork & {
  /** The stored source sets of the texts shown of it. */
  sources: readonly unknown[];
  /** The Slack channels its words were said in; null when not known. */
  channels: readonly string[] | null;
  /**
   * What it says stays its person's, whoever they show the rest to: it may
   * come from the agent's notes of their talk, or from memory not known.
   */
  staysPrivate: boolean;
  /**
   * No words of the work are told, only that there is one and how it stands: a
   * title counts as words, unless it is Werft's own of a package update.
   */
  statusOnly?: true;
};

/** One work as it is read in detail. */
export type StoredWorkDetail = StoredWork & {
  /** What its newest events are read by; null of a proposal, which has none. */
  events: { ownerId: string; after: string | undefined } | null;
  /** Its readers may be told no words of it, only that it was. */
  wordless: boolean;
};

export interface WorkStore {
  search(
    place: WorkPlace,
    query: WorkQuery,
  ): Promise<{ works: StoredWork[]; more: boolean }>;
  /** Null for none, and for one the place may not be told of. */
  read(
    place: WorkPlace,
    id: string,
    events: number,
  ): Promise<StoredWorkDetail | null>;
  /**
   * The stored source sets of those of the session's turns whose words may be
   * told: Slack deleted none of their sources, nor their answer or word that
   * they failed.
   */
  turnSources(input: {
    workspaceId: string;
    sessionId: string;
    turnIds: readonly string[];
  }): Promise<ReadonlyMap<string, unknown>>;
}

/** A work as it is kept that someone was told of it. */
type ToldWork = Pick<
  StoredWork,
  "id" | "channels" | "sources" | "staysPrivate" | "statusOnly"
>;

/** Who reads where work is asked for, and what they were told of it. */
export interface WorkReadStore {
  /** Everyone who reads what the conversation's turns answer, as last heard. */
  conversationAudiences(conversation: {
    workspaceId: string;
    agentId: string;
    conversationId: string;
  }): Promise<MemoryAudience[]>;
  /**
   * The turn the attempt runs, by who reads its session and who asked for it;
   * of a session doing work it was handed, who reads the one that handed it
   * too. Null for none, and for one a person stops or started over.
   */
  callingTurn(call: { sessionId: string; attemptId: string }): Promise<{
    workspaceId: string;
    agentId: string;
    /** The turn's place among its session's. */
    sequence: number;
    audiences: MemoryAudience[];
    /** Those of them who read it anywhere but in the session itself. */
    elsewhere: MemoryAudience[];
    /** The people whose requests it runs; none of a run no person asked for. */
    askers: string[];
    /** A person's own new message started it. */
    spoken: boolean;
    /** Another agent handed the session its work. */
    handed: boolean;
  } | null>;
  /** All of `audiences` and `viewers` may open the session. */
  openTo(
    place: Pick<WorkPlace, "workspaceId" | "agentId" | "audiences" | "viewers">,
    sessionId: string,
  ): Promise<boolean>;
  /** False, and nothing kept, once the turn has ended. */
  keepForTurn(
    turnId: ConversationTurnId,
    works: readonly ToldWork[],
  ): Promise<boolean>;
  /** The same of the turn the attempt runs, whose session is told of them. */
  keepForSession(
    call: { sessionId: string; attemptId: string },
    works: readonly ToldWork[],
  ): Promise<boolean>;
  /**
   * Keeps that the same turn's session is told what is known in `channels`
   * alone, null when which is not known, and of `closed`: routines no guest is
   * to know of. False once the turn has ended.
   */
  tellOfRoutines(
    call: { sessionId: string; attemptId: string },
    told: { channels: readonly string[] | null; closed: readonly string[] },
  ): Promise<boolean>;
  /**
   * Keeps that the same turn's session is given words these turns of a
   * conversation or sessions wrote, before it is. False once the turn has
   * ended.
   */
  keepHeard(
    call: { sessionId: string; attemptId: string },
    from: { turnIds: readonly string[]; sessionIds: readonly string[] },
  ): Promise<boolean>;
  /**
   * What the turn the attempt runs would save is not, for what its session
   * holds of a package update alone.
   */
  updateNotSaved(call: {
    sessionId: string;
    attemptId: string;
  }): Promise<boolean>;
}
