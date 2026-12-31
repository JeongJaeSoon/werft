import type {
  ConversationKind,
  ModelCallEnd,
  ModelCallKind,
  ModelCallResult,
  ModelCallStreamError,
} from "@werft-ai/contracts";
import type { SessionViewer } from "../../sessions/ports/session-share-store.ts";
import type { AgentUsageSpan } from "./usage-reader.ts";

/** Whose calls a read may answer for, whatever else it asks. */
export type ModelCallReader = {
  workspaceId: string;
  /** Decides each session and conversation a call was asked for in. */
  viewer: SessionViewer;
  /** The agents whose usage the viewer reads; null for every agent. */
  agentIds: readonly string[] | null;
  /** Those they read only a part of, beside `agentIds`. */
  spans?: readonly AgentUsageSpan[];
  /**
   * Beside those agents' calls, the viewer's own of any agent: of a session
   * they started, or a conversation's made for them.
   */
  own?: boolean;
  /**
   * `ModelCallStore.agentsHiddenFrom` the viewer. Their calls count like any
   * other, and no filter, text or number finds one by such an agent.
   */
  hiddenAgentIds: readonly string[];
};

/** By when a call ended, from `since` up to `until`. */
export type ModelCallPeriod = {
  since: Date;
  until: Date;
  /**
   * Of whole UTC days: its waits are told to a tenth of a second, as the days
   * added up keep them, whether or not they are what it is read from.
   */
  daily?: boolean;
};

export type ModelCallFilter = {
  results?: readonly ModelCallResult[];
  models?: readonly string[];
  agentIds?: readonly string[];
  connectionIds?: readonly string[];
  kinds?: readonly ModelCallKind[];
  /** The calls that took ten seconds or more, alone. */
  slow?: boolean;
  sessionId?: string;
  conversationId?: string;
  /** In the name of its model, connection, agent or session. */
  text?: string;
  /** Beside `text`, the conversations whose channel's name has it. */
  channelsNamed?: readonly string[];
};

export type ModelCallRow = {
  exchangeId: string;
  kind: ModelCallKind;
  agentId: string | null;
  connectionId: string | null;
  sessionId: string | null;
  conversationId: string | null;
  attemptId: string | null;
  turnSequence: number | null;
  /**
   * Which of its turn's calls it was, by when each ended; from 1. Null for one
   * of a turn when the file storage lost calls that may be of that turn.
   */
  turnCall: number | null;
  model: string;
  endedAs: ModelCallEnd;
  httpStatus: number | null;
  streamError: ModelCallStreamError | null;
  providerRequestId: string | null;
  providerMessageId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheCreationInputTokens: number | null;
  cacheReadInputTokens: number | null;
  /** The four added up. */
  tokens: number | null;
  firstHeaderMs: number | null;
  durationMs: number | null;
  /** As the database writes it, to the microsecond a page goes on from. */
  endedAt: string;
};

export type ModelCallSort =
  | "recent"
  | "longest"
  | "slowest_first_response"
  | "most_tokens";

export type ModelCallEndCount = {
  endedAs: ModelCallEnd;
  /** Told for an `error` alone, whose reason it decides. */
  httpStatus: number | null;
  calls: number;
};
/** To ten milliseconds, or a tenth of a second for a daily period. */
export type ModelCallLatency = { p50Ms: number | null; p95Ms: number | null };
/** Of the calls whose answer began. */
export type ModelCallTokens = {
  input: number;
  output: number;
  cacheCreation: number;
  cacheRead: number;
};

/**
 * A value of a filter that some call of the period has. `ends` is what it
 * would keep under the other filters, empty when they keep none of its calls.
 */
export type ModelCallChoice<Key> = { key: Key; ends: ModelCallEndCount[] };

export type ModelCallSummary = {
  /** Every bucket of the period in order, one with no call too. */
  buckets: ({
    since: Date;
    ends: ModelCallEndCount[];
    tokens: ModelCallTokens;
  } & ModelCallLatency)[];
  firstResponse: ModelCallLatency;
  counts: {
    /** Of the period, whatever the filters keep. */
    all: number;
    /** What each filter would keep, under the others. */
    ends: ModelCallEndCount[];
    slow: number;
    models: ModelCallChoice<string>[];
    agents: ModelCallChoice<string | null>[];
    connections: ModelCallChoice<string | null>[];
    kinds: ModelCallChoice<ModelCallKind>[];
  };
};

/** `calls` are those whose end is known: what a share of them is of. */
export type ModelCallFailures = { calls: number; busy: number; failed: number };

/** Its times are as the database writes them. */
export type ModelCallHealth = {
  connections: ({
    connectionId: string;
    /** With those of an unknown end. */
    every: number;
    p50Ms: number | null;
  } & ModelCallFailures)[];
  models: ({
    connectionId: string;
    model: string;
    /** Of the whole period, as are the calls that succeeded since. */
    lastFailedAt: string | null;
    succeededSince: number;
  } & ModelCallFailures)[];
  /** The hours, each from the hour sharp, a connection's model was busy in. */
  busyHours: ({
    connectionId: string;
    model: string;
    hour: string;
  } & ModelCallFailures)[];
};

/** A model busy in the hours from `since` to `until`, on each connection. */
export type ModelCallBusySpell = {
  model: string;
  connectionIds: readonly string[];
  since: Date;
  until: Date;
};
export type ModelCallBusyCount = {
  /** The model's calls of a known end, on those connections, meanwhile. */
  calls: number;
  failed: number;
  /** The other models' on them. */
  otherCalls: number;
  otherFailed: number;
  /** The model's, from then to the end of the period. */
  lastFailedAt: Date | null;
  succeededSince: number;
};

/** A number a person holds of a call or of what it was part of. */
export type ModelCallNumber =
  | { exchangeId: string }
  /** The eight characters a list shows of a call's id. */
  | { exchangeIdStart: string }
  | { attemptId: string }
  | { executionId: string }
  | { sessionId: string }
  | { conversationTurnId: string }
  | { agentId: string }
  | { providerRequestId: string };

export type ModelCallUsual = {
  calls: number;
  firstResponseMs: number | null;
  /** From the first response to the answer's end. */
  answerMs: number | null;
  /** Of a call's input tokens, those read from the cache: 0 to 1. */
  cacheRead: number | null;
};

/** A tool a call asked for. */
export type ModelCallTool = {
  name: string;
  occurredAt: Date;
  durationMs: number | null;
  outcome: "ok" | "failed" | "unknown";
};

/** What a call's own row does not hold, as its names are now. */
export type ModelCallNames = {
  agentName: string | null;
  sessionTitle: string | null;
  /** Where a channel's call was made; the store does not know its name. */
  channel: { agentId: string; channelId: string } | null;
  conversationKind: ConversationKind | null;
  executionId: string | null;
  conversationTurnId: string | null;
  /** Null while the call is not settled, or when nothing prices its model. */
  costUsd: string | null;
  costEstimated: boolean;
};

export type ModelCallPage = {
  sort: ModelCallSort;
  /** Where the page before it ended. */
  after?: string;
  limit: number;
};
export type ModelCallRows = {
  rows: ModelCallRow[];
  /** Null when no row is left. */
  next: string | null;
};

/**
 * The recorded model calls. Every read is kept to the calls whose session or
 * conversation the reader's viewer may see, as the rules are at that moment.
 *
 * Calls older than 30 days may be in file storage. A read of a period with
 * any answers as if they never moved, or refuses: with BACKEND_UNAVAILABLE
 * when a file cannot be read, and with BAD_REQUEST when the period is over 24
 * hours and what is asked is told by every call of it.
 */
export type ModelCallStore = {
  /**
   * The hour in which the first call of the workspace ended, whoever may see
   * it; null for none yet.
   */
  recordedSince(workspaceId: string): Promise<Date | null>;
  /**
   * The newest UTC day (YYYY-MM-DD) with calls moved to file storage, whoever
   * may see them; null for none.
   */
  movedThrough(workspaceId: string): Promise<string | null>;
  /** The workspace's agents a session list would not name to the viewer. */
  agentsHiddenFrom(
    workspaceId: string,
    viewer: SessionViewer,
  ): Promise<readonly string[]>;
  /**
   * The channel conversations the viewer may see with a call in the period:
   * what each is named to them is not the store's to say.
   */
  channelsCalling(
    reader: ModelCallReader,
    period: ModelCallPeriod,
  ): Promise<{ id: string; agentId: string; channelId: string }[]>;
  /** `UsageReader.agentSpans`. */
  agentSpans(workspaceId: string, userId: string): Promise<AgentUsageSpan[]>;
  /** The names of those of `ids` the workspace has. */
  agentNames(
    workspaceId: string,
    ids: readonly string[],
  ): Promise<Map<string, string>>;
  summary(
    reader: ModelCallReader,
    period: ModelCallPeriod,
    filter: ModelCallFilter,
    buckets: number,
  ): Promise<ModelCallSummary>;
  /** The median time the calls took, to a tenth of a second. */
  took(
    reader: ModelCallReader,
    period: ModelCallPeriod,
    filter: ModelCallFilter,
  ): Promise<number | null>;
  /**
   * How each connection did in `picked`, a part of the period; what came
   * after a failure and the busy hours are of all of it.
   */
  health(
    reader: ModelCallReader,
    period: ModelCallPeriod,
    picked: ModelCallPeriod,
  ): Promise<ModelCallHealth>;
  /** What the filters keep of each spell, in the order of `spells`. */
  busy(
    reader: ModelCallReader,
    spells: readonly ModelCallBusySpell[],
    filter: ModelCallFilter,
    until: Date,
  ): Promise<ModelCallBusyCount[]>;
  page(
    reader: ModelCallReader,
    period: ModelCallPeriod,
    filter: ModelCallFilter,
    page: ModelCallPage,
  ): Promise<ModelCallRows>;
  /**
   * The next calls of a file of the whole period, oldest first. It may have
   * fewer rows than `limit`, or none, and still not be the last.
   */
  chunk(
    reader: ModelCallReader,
    period: ModelCallPeriod,
    filter: ModelCallFilter,
    chunk: { after?: string; limit: number },
  ): Promise<ModelCallRows>;
  /**
   * The calls a number names, of any time or of `period`, newest first. Of
   * the calls moved to file storage, one that cost nothing and one named by
   * the provider's number are found in a `period` alone.
   */
  numbered(
    reader: ModelCallReader,
    number: ModelCallNumber,
    page: {
      after?: string;
      limit: number;
      period?: ModelCallPeriod | undefined;
    },
  ): Promise<ModelCallRows>;
  usual(
    reader: ModelCallReader,
    of: { connectionId: string; model: string },
    until: Date,
  ): Promise<ModelCallUsual>;
  /**
   * The calls about `row` in its session, or in its conversation on the same
   * UTC day, oldest first, at most `limit`, and which of all of them it is,
   * from 1; null for what cannot be told since the file storage lost some.
   */
  near(
    reader: ModelCallReader,
    row: ModelCallRow,
    limit: number,
  ): Promise<{
    calls: number | null;
    position: number | null;
    rows: ModelCallRow[];
  }>;
  /** The tools the call asked for, in order; `row` is one of a read above. */
  tools(reader: ModelCallReader, row: ModelCallRow): Promise<ModelCallTool[]>;
  /** The calls that asked for these uses of a tool, by the event of each. */
  ofTools(
    reader: ModelCallReader,
    useEventIds: readonly number[],
  ): Promise<ReadonlyMap<number, string>>;
  /** By the call's own number, a session's title as the viewer is served it. */
  names(
    reader: Pick<ModelCallReader, "viewer">,
    rows: readonly ModelCallRow[],
  ): Promise<Map<string, ModelCallNames>>;
};
