import { type GitHubMcpTool, githubMcpToolNames } from "@werft-ai/contracts";

// The next two values are thresholds for telling that bot talk repeats or has
// stalled, not a cap on how much work is taken.

/**
 * How many times one shape of bot talk in a row (turn on turn, or every
 * other turn) makes the thread's next bot mention wait for a person.
 */
export const BOT_TALK_SAME_SHAPE_TIMES = 3;

/**
 * How long bot talk may go on with no person and no progress before the
 * thread's next bot mention waits for a person.
 */
export const BOT_TALK_QUIET_MS = 30 * 60_000;

/**
 * The bot-started turns read for their shapes, newest first. A shape that
 * repeats takes at most five of them to tell; the rest leave room for turns
 * that only waited.
 */
export const BOT_TALK_TURNS_READ = 12;

// Tools a session calls again and again while it waits on something outside
// (a CI run, a push, a fetch): neither progress nor a repeat.
const WAIT_TOOLS: readonly GitHubMcpTool[] = [
  "get_ci_status",
  "get_workflow_run",
  "get_push_request",
  "attach_repository",
];

/** The wait tools by their own names and by the engine's. */
export const BOT_TALK_WAIT_TOOLS: readonly string[] = [
  ...WAIT_TOOLS,
  ...githubMcpToolNames(WAIT_TOOLS),
];

/** One tool call of a turn and its result; a call with none has nulls. */
export type BotTalkToolUse = {
  name: string;
  input: unknown;
  isError: boolean | null;
  text: string | null;
};

/** A bot-started turn that ended: what the bot said and what came of it. */
export type BotTalkTurn = {
  sequence: number;
  /** The turn's input, the bot's post. */
  message: string;
  /** The agent's own text in the turn, its subagents' left out. */
  reply: string;
  tools: readonly BotTalkToolUse[];
};

/** What one session's bot talk looks like since a person last took part. */
export type BotTalkFacts = {
  /** The database's clock. */
  now: Date;
  /** The session's last turn, whatever started it; 0 for none. */
  lastSequence: number;
  /**
   * When the first bot-started turn after the last person and the last
   * progress ended; null when none did.
   */
  talkSince: Date | null;
  /** The last BOT_TALK_TURNS_READ of those turns since the person, oldest first. */
  turns: readonly BotTalkTurn[];
};

export interface BotTalkStore {
  /**
   * A person took part when they wrote in one of the session's open threads,
   * started a turn other than by a bot, or answered the session; a stretch
   * whose events were archived counts as one, as what was done then is not
   * read. Progress is a turn that called a tool outside `waitTools`.
   */
  facts(
    sessionId: string,
    waitTools: readonly string[],
    turnsRead: number,
  ): Promise<BotTalkFacts>;
}

export type BotTalkVerdict =
  | { outcome: "run" }
  | { outcome: "wait_for_person"; reason: "same_shape" | "no_progress" };

/** Text as compared: no mentions, links or runs of white space. */
export function plain(text: string): string {
  return text
    .replace(/<[@#!][^>]*>/g, " ")
    .replace(/<https?:[^>]*>/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/@\S+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The turn's shape: its tool calls and their results when it made any
 * outside the wait tools, or else what was said both ways. Null for a turn
 * that only waited.
 */
function shapeOf(turn: BotTalkTurn): string | null {
  const wait = new Set(BOT_TALK_WAIT_TOOLS);
  const work = turn.tools.filter((tool) => !wait.has(tool.name));
  if (work.length > 0) {
    return JSON.stringify([
      "tools",
      plain(turn.message),
      work.map((tool) => [tool.name, tool.input, tool.isError, tool.text]),
    ]);
  }
  if (turn.tools.length > 0) return null;
  return JSON.stringify(["talk", plain(turn.message), plain(turn.reply)]);
}

/**
 * How many times the last shape came in the run that ends with it: from the
 * run's third turn on, each is the shape of the turn before it or of the one
 * before that (A A A, or A B A B A). A turn that only waited is passed over.
 */
export function sameShapeTimes(turns: readonly BotTalkTurn[]): number {
  return repeatTimes(
    turns.map(shapeOf).filter((shape): shape is string => shape !== null),
  );
}

/**
 * `sameShapeTimes` of shapes already made, oldest first: how many times the
 * last came in the run that ends with it, the run going on while each shape
 * is the one before it or the one before that.
 */
export function repeatTimes(shapes: readonly string[]): number {
  let start = 0;
  for (let i = 2; i < shapes.length; i += 1) {
    if (shapes[i] !== shapes[i - 1] && shapes[i] !== shapes[i - 2]) {
      start = i - 1;
    }
  }
  const last = shapes.at(-1);
  return shapes.slice(start).filter((shape) => shape === last).length;
}

/**
 * Whether a bot's mention in a thread with a session becomes a turn, or
 * waits until a person writes there.
 */
export function botTalkVerdict(facts: BotTalkFacts): BotTalkVerdict {
  if (sameShapeTimes(facts.turns) >= BOT_TALK_SAME_SHAPE_TIMES) {
    return { outcome: "wait_for_person", reason: "same_shape" };
  }
  if (
    facts.talkSince !== null &&
    facts.now.getTime() - facts.talkSince.getTime() >= BOT_TALK_QUIET_MS
  ) {
    return { outcome: "wait_for_person", reason: "no_progress" };
  }
  return { outcome: "run" };
}
