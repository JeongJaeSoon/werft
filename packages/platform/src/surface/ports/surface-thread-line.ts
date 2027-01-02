import type { ProgressNoteText } from "@werft-ai/contracts";
import type { StoredSourceSet } from "../../conversations/index.ts";
import type { SurfaceLinkedTurnTarget } from "../../ports/surface-outbox-store.ts";

/**
 * What a progress link's progress message should show now, when that is not
 * what its last update showed, or Slack never confirmed it. `state` is one of
 * `capacity_wait:<execution>:<generation>`, or a mark with its turn:
 * `needs_input:<turn>:<question|permission>[:<Slack user>]` while the session
 * waits on a person (its public status; the lowest turn with a request still
 * answerable, parked or not, its kind, and the one person who answers it), `queued`, `start_late`, `history_fetch`, `running`, `provider_wait`,
 * `reconnecting` or `fresh` for the first unfinished turn, `stopped:<turn>:<at>`
 * for work a person stopped, `denied:<turn>:<at>` for work that stopped at a
 * call they denied, `source_deleted`, `recovery`, `paused` or
 * `halted` for a session held, and once a message is up and no turn is
 * unfinished `waiting:<last turn>:<what>[:<Slack user>]` or `idle:<last turn>`.
 * `^<count>` follows when the agent could not read that many of the work's
 * files that its app may read, then `~<revision>` when it wrote a note.
 */
export type SurfaceProgressDue = SurfaceLinkedTurnTarget & {
  state: string;
  /** Updates the message has had so far. */
  updates: number;
  /** When the session's first turn was asked, in epoch seconds. */
  startedAt: number | null;
  /** What the agent last said of the work; null for nothing it may show. */
  note: ProgressNoteText | null;
  /** The sources of the turn that wrote the note, and its public id. */
  sources: StoredSourceSet | null;
  sourcesTurn: number | null;
  /**
   * The person `state` names, by their name: whom the work waits on, or who
   * stopped it or denied its call. Null where the thread may not be told a name, whoever reads it.
   */
  personName: string | null;
  /** When a stop or a denial was made, in epoch seconds; null for any other. */
  since: number | null;
  /** Whether a person may move the work to a code channel from here. */
  movable: boolean;
};

/** What may follow the mark in a `state`, to its end, in the words of a regular expression. */
export const PROGRESS_STATE_TAIL = "(?:\\^([0-9]+))?(?:~[0-9]+)?$";

/** A `state` as its mark, and how many files went unread. */
export function readProgressState(state: string): {
  mark: string;
  unreadFiles: number;
} {
  const tail = new RegExp(PROGRESS_STATE_TAIL).exec(state);
  return {
    mark: state.slice(0, tail?.index),
    unreadFiles: Number(tail?.[1] ?? 0),
  };
}

type LineLink = { url: string; label: string };

/** What the one Werft line under a post says of the work, as escaped mrkdwn. */
export type SurfaceFootLine = {
  text: string;
  /** In place of `text` where only members read the channel. */
  for_members?: string;
  /** After the words, a way to another post of this channel's. */
  link?: LineLink;
  /** Last, the same work on the web. */
  web?: LineLink;
  /** Above the post's words, those it answers, on one line. */
  quote?: string;
};

/** What the line under an agent's post says of the work, read as it is drawn. */
export type SurfacePostFoot = {
  /** The mark of this reading, as `SurfaceCardClaim.rendered` keeps it. */
  rendered: `foot:${string}`;
  /** Whom the work waits for, under the thread's newest post alone. */
  waits: { for: "question" | "review"; personName: string | null } | null;
  /**
   * Whom the turn's work needs an account of, said in place of `waits`:
   * `waiting` until they decided and their answer is up, `stopped` when none
   * will be. `alone`: the line stands in place of the post's own words, which
   * answered nothing, and once `done` the post goes away.
   */
  asked: {
    slackUserId: string;
    state: "waiting" | "stopped" | "done";
    alone: boolean;
  } | null;
  /** The post that asks the question waited on. */
  questionTs: string | null;
  /** The thread's progress message, once it is up. */
  progressTs: string | null;
  /** How many files of the work its agent could not read, though its app may read files. */
  unreadFiles: number;
  /** The post is the thread's first answer: the session it links to on the web. */
  opensSession: string | null;
  /** The person's words of the talk the post answers, where it stands apart from them. */
  answers: string | null;
};
