import {
  CONVERSATION_TOPIC_SESSION_IDLE_MS,
  type ConversationTopicId,
} from "@werft-ai/contracts";
import type {
  AgentRun,
  RuntimeEvent,
  RuntimeProcessObserver,
  TelemetryExport,
} from "@werft-ai/runtime-core";
import { type EngineExitWatch, EngineProcesses } from "../engine-processes.ts";
import type { EngineTelemetryRelay } from "../telemetry/engine-relay.ts";
import { TURNS_WHEN_MEMORY_UNKNOWN } from "./memory-room.ts";
import type { PermitRelay } from "./permit-relay.ts";
import type { TopicDirectories, TopicDirectory } from "./topic-directories.ts";

/**
 * The engine processes one session's run started, as the spawn hook saw them.
 * `AgentRun.close()` may resolve as soon as the engine was told to end; only
 * its observed exit says it has.
 */
export type TopicEngines = RuntimeProcessObserver &
  Pick<EngineExitWatch, "exited" | "kill" | "running">;

// How long an engine's exit is waited for when it is killed; it is not waited
// for again. A stop can meet four such waits one after another (a leased
// turn's sweep, the one session its open drops, the cut turn's drop, the last
// drop of all): together they stay inside the shortest stop grace the runtime
// is run with, Docker's default 10 s.
const ENGINE_EXIT_WAIT_MS = 2_000;

/**
 * One topic's live engine: the process a turn of the topic goes on in while
 * the topic has not been idle for its lifetime. It serves this topic only.
 */
export type TopicSession = {
  topicId: ConversationTopicId;
  directory: TopicDirectory;
  /** The key its engine was started with, which the relay trades for a turn's permit. */
  permitKey: string;
  /** Where its engine sends what it writes about itself, when it does. */
  telemetry: TelemetryExport | undefined;
  /** What its engine was started with that a turn must share to go on in it. */
  startedFor: string;
  run: AgentRun;
  /** The processes `run` started. */
  engines: TopicEngines;
  /** The run's one event stream, read turn by turn. */
  events: AsyncIterator<RuntimeEvent>;
  /** Its last request and the answer to it, in bytes as a request body carries them: what the next request grows from. */
  bytes: number;
  /** What its engine was sent and read, of all its turns. */
  said: string[];
  lastUsedAt: number;
};

/**
 * The runtime's live topic sessions, in this process's memory only: a
 * restart starts with none. A session is dropped when its topic has been idle
 * for `idleMs`, when one more is opened past `room` (the one idle longest),
 * or when its turn asks; dropping kills its engine and, once it has exited,
 * removes its directory. An engine whose exit is not seen keeps its topic
 * closed. Nothing is resumed from disk. Turns of several topics run at once:
 * a topic held by its running turn is dropped by that turn alone.
 */
export class TopicSessions {
  private readonly live = new Map<ConversationTopicId, TopicSession>();
  // Engines dropped whose exit was not seen yet: their topic's directory is
  // neither removed nor opened again under them.
  private readonly ending = new Map<ConversationTopicId, TopicEngines>();
  // Topics with a turn running: neither swept nor dropped for room.
  private readonly held = new Set<ConversationTopicId>();
  // Each topic's drop under way: the next waits for it, so a directory is
  // never removed under a session opened since.
  private readonly dropping = new Map<ConversationTopicId, Promise<void>>();
  private readonly idleMs: number;
  /**
   * How many engines the runtime's memory holds: as many sessions are kept,
   * and as many turns run at once, each holding its topic's session.
   */
  readonly room: number;
  private readonly watch: () => TopicEngines;
  private readonly engineTelemetry:
    | Pick<EngineTelemetryRelay, "close">
    | undefined;
  readonly now: () => number;

  constructor(
    readonly topics: TopicDirectories,
    readonly relay: Pick<PermitRelay, "open" | "close" | "url">,
    options: {
      idleMs?: number;
      /** How many engines the runtime's memory holds. */
      room?: number;
      now?: () => number;
      /** What watches a new session's engine processes. */
      engines?: () => TopicEngines;
      /** What the engines' own data goes through. */
      engineTelemetry?: Pick<EngineTelemetryRelay, "close">;
    } = {},
  ) {
    this.idleMs = options.idleMs ?? CONVERSATION_TOPIC_SESSION_IDLE_MS;
    this.room = options.room ?? TURNS_WHEN_MEMORY_UNKNOWN;
    this.now = options.now ?? Date.now;
    this.watch = options.engines ?? (() => new EngineProcesses());
    this.engineTelemetry = options.engineTelemetry;
  }

  get size(): number {
    return this.live.size;
  }

  /** Removes what an earlier process left: no session outlives its process. */
  async reset(): Promise<void> {
    await this.dropAll();
    await this.topics.reset();
  }

  /**
   * The topic is its running turn's until `release`: a sweep and another
   * topic's need for room leave its session alone meanwhile. One turn of a
   * topic runs at a time.
   */
  hold(topicId: ConversationTopicId): void {
    this.held.add(topicId);
  }

  release(topicId: ConversationTopicId): void {
    this.held.delete(topicId);
  }

  /** The topic's session, when it is alive and its idle time is not up. */
  async get(topicId: ConversationTopicId): Promise<TopicSession | null> {
    // Another topic's engine that will not end is not this topic's failure;
    // its own, if it had one, is met again when the topic is opened.
    await this.sweep(topicId).catch(() => undefined);
    return this.live.get(topicId) ?? null;
  }

  /**
   * A new session of the topic, any old one dropped first, and the one idle
   * longest when the runtime's memory is full. `start` is given the topic's
   * new, empty directory, the session's permit key, and the observer its
   * engine must be started under.
   */
  async open(
    topicId: ConversationTopicId,
    start: (
      directory: TopicDirectory,
      permitKey: string,
      engines: RuntimeProcessObserver,
    ) => AgentRun,
    startedFor = "",
    telemetry?: TelemetryExport,
  ): Promise<TopicSession> {
    await this.drop(topicId);
    // Room for this session beside one for every held topic, whose session
    // is alive or about to be: the others go, the one idle longest first.
    for (;;) {
      const idle = [...this.live.values()].filter(
        (session) => !this.held.has(session.topicId),
      );
      const wanted = this.held.size + (this.held.has(topicId) ? 0 : 1);
      if (idle.length === 0 || idle.length + wanted <= this.room) break;
      const oldest = idle.reduce((a, b) =>
        b.lastUsedAt < a.lastUsedAt ? b : a,
      );
      // One that will not end does not fail this topic's turn.
      await this.drop(oldest.topicId).catch(() => undefined);
    }
    const directory = await this.topics.open(topicId);
    const permitKey = this.relay.open();
    const engines = this.watch();
    let run: AgentRun;
    try {
      run = start(directory, permitKey, engines);
    } catch (error) {
      this.relay.close(permitKey);
      // What the start left running, if anything, ends before its directory
      // goes; the start's own failure is the one the caller is told.
      this.ending.set(topicId, engines);
      try {
        await this.gone(topicId, true);
        await this.topics.drop(topicId);
      } catch {}
      throw error;
    }
    const session: TopicSession = {
      topicId,
      directory,
      permitKey,
      startedFor,
      telemetry,
      run,
      engines,
      events: run.events()[Symbol.asyncIterator](),
      bytes: 0,
      said: [],
      lastUsedAt: this.now(),
    };
    this.live.set(topicId, session);
    return session;
  }

  /**
   * Ends the topic's engine, when it has a live one, and removes the topic's
   * directory once that engine has exited. A dropped session has nothing left
   * to save, so its engine is not given time to end: it is killed, and its
   * exit waited for. One still running writes into its directory, and so back
   * into a removed one. Throws, the directory left, when the exit is not
   * seen; a later drop of the topic looks again, without a wait.
   */
  async drop(topicId: ConversationTopicId): Promise<void> {
    const before = this.dropping.get(topicId);
    const drop =
      before === undefined
        ? this.dropNow(topicId)
        : before.catch(() => undefined).then(() => this.dropNow(topicId));
    this.dropping.set(topicId, drop);
    try {
      await drop;
    } finally {
      if (this.dropping.get(topicId) === drop) this.dropping.delete(topicId);
    }
  }

  private async dropNow(topicId: ConversationTopicId): Promise<void> {
    const session = this.live.get(topicId);
    this.live.delete(topicId);
    if (session !== undefined) {
      this.relay.close(session.permitKey);
      // Held from here: whatever fails next, its directory waits for its exit.
      this.ending.set(topicId, session.engines);
      try {
        session.run.finishInput();
      } catch {}
      try {
        await session.run.close();
      } catch {}
    }
    if (session?.telemetry) this.engineTelemetry?.close(session.telemetry);
    await this.gone(topicId, session !== undefined);
    await this.topics.drop(topicId);
  }

  /**
   * Returns once the exit of the topic's ending engines, if it has any, was
   * seen, and throws when it was not. `kill` when they have just been put
   * there: they are signalled once, since a later signal could reach a
   * process given their pid since, and waited for once.
   */
  private async gone(
    topicId: ConversationTopicId,
    kill: boolean,
  ): Promise<void> {
    const engines = this.ending.get(topicId);
    if (engines === undefined) return;
    if (kill) engines.kill();
    if (!(await engines.exited(kill ? ENGINE_EXIT_WAIT_MS : 0))) {
      throw new Error("A topic's engine did not exit after it was killed");
    }
    this.ending.delete(topicId);
  }

  /**
   * Drops every session whose topic has been idle for its lifetime, and looks
   * again at the engines still ending. A held topic is left to its turn:
   * `own` is the topic of the turn that sweeps, which it holds itself.
   */
  async sweep(own?: ConversationTopicId): Promise<void> {
    const now = this.now();
    await this.each(
      [
        ...this.ending.keys(),
        ...[...this.live.values()]
          .filter((session) => now - session.lastUsedAt >= this.idleMs)
          .map((session) => session.topicId),
      ]
        .filter((topicId) => topicId === own || !this.held.has(topicId))
        .map((topicId) => this.drop(topicId)),
    );
  }

  async dropAll(): Promise<void> {
    await this.each(
      [...this.ending.keys(), ...this.live.keys()].map((topicId) =>
        this.drop(topicId),
      ),
    );
  }

  /**
   * Waits for every drop, their engines' exits together and not one after
   * another, then throws the first failure.
   */
  private async each(drops: Promise<void>[]): Promise<void> {
    for (const drop of await Promise.allSettled(drops)) {
      if (drop.status === "rejected") throw drop.reason;
    }
  }
}
