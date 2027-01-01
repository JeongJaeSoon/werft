import { beforeEach, describe, expect, test } from "bun:test";
import {
  CONVERSATION_TOPIC_SESSION_IDLE_MS,
  CONVERSATION_TOPIC_SESSION_MAX_BYTES,
  CONVERSATION_TURN_FRESH_TEXT_MAX,
  CONVERSATION_TURN_TEXT_MAX,
  type ConversationRuntimeTurn,
  type ConversationTurnId,
  conversationInstructions,
  conversationRuntimeIdSchema,
  conversationRuntimeTurnSchema,
  type SlackChannelSharing,
} from "@werft-ai/contracts";
import { TEAM_TALK_TEXT } from "../conversations/agent-words.ts";
import {
  type TopicRef,
  type TopicTurnContext,
  type TopicTurnContexts,
  topicTurnContexts,
} from "../conversations/context-assembler.ts";
import {
  createConversationReadTools,
  THREAD_ALONE,
  type TurnProgress,
} from "../conversations/conversation-read-tools.ts";
import type { ConversationTopicTurn } from "../conversations/ports/conversation-read-tool-store.ts";
import type { AnswerHeld } from "../conversations/ports/talk-fold-store.ts";
import type { TopicSessionLedger } from "../conversations/ports/topic-session-ledger.ts";
import {
  SOURCE_SET_LIMIT,
  type SourceKey,
} from "../conversations/source-sets.ts";
import { TALK_GOES_ON_WITH_SOURCES } from "../conversations/talk-told.ts";
import {
  createTopicSessionChecks,
  INSTRUCTIONS_LEFT_OUT_EVENT,
  INSTRUCTIONS_UNSURE_EVENT,
  TOPIC_SESSION_LEDGER_FAILED_EVENT,
} from "../conversations/topic-session-checks.ts";

/** What the topic session checks run against. */
export type TopicSessionLedgerSubject = {
  ledger: TopicSessionLedger;
  /** A topic of its own, in the same conversation as the last one's. */
  topic(): Promise<ConversationRuntimeTurn["scope"]>;
  /** A turn a runtime takes: whatever the ledger's entry of it stands on. */
  taken(
    turn: ConversationRuntimeTurn,
    runtimeId: string,
    at: Date,
  ): Promise<void>;
  /** The turn's report recorded, for a ledger that is not told of one. */
  reported(
    turnId: ConversationTurnId,
    completed: boolean,
    at: Date,
  ): Promise<void>;
  /** How many topics the ledger has an entry for. */
  size(): Promise<number>;
};

const runtimeA = conversationRuntimeIdSchema.parse(crypto.randomUUID());

const place = (ts: string): SourceKey => ({
  inputId: null,
  place: { teamId: "T1", channelId: "C1", ts },
});
let subject: TopicSessionLedgerSubject;
let scope: ConversationRuntimeTurn["scope"];

function turnOf(topicId = scope.topic_id): ConversationRuntimeTurn {
  return conversationRuntimeTurnSchema.parse({
    turn_id: crypto.randomUUID(),
    lease_id: crypto.randomUUID(),
    lease_expires_at: "2026-11-24T00:02:30.000Z",
    scope: { ...scope, topic_id: topicId },
    model: "claude-haiku-5",
    provider: {
      kind: "anthropic",
      endpoint: "https://api.anthropic.com",
      auth: { kind: "egress_token", token: `wec_${crypto.randomUUID()}` },
    },
    call: { max_tokens: 1_024 },
    input: { id: crypto.randomUUID(), text: "hi" },
    fresh_input: { id: crypto.randomUUID(), text: "hi" },
  });
}

/** A turn told all of the tasks around it. */
const ALL: TurnProgress = { threadOnly: false, unseen: [] };

/** Contexts whose sources and deleted places the test sets as it goes. */
function contexts() {
  const state = {
    sources: [place("1.1")] as SourceKey[],
    overflow: false,
    internal: true,
    deleted: new Set<string>(),
    assembled: [] as TopicRef[],
    instructions: [] as string[],
    rooms: [] as (number | undefined)[],
    threadOnly: [] as (boolean | undefined)[],
    clocks: [] as (string | undefined)[],
    leftOut: false,
    result: null as TopicTurnContext | "throw" | null,
    checkThrows: false,
    recordsDeletedAt: null as number | null | "throw",
    talk: null as Extract<TopicTurnContext, { outcome: "assembled" }>["talk"],
  };
  const value: Pick<
    TopicTurnContexts,
    "assemble" | "recordsDeletedAt" | "anyDeleted"
  > = {
    async assemble(topic, input) {
      state.assembled.push(topic);
      state.instructions.push(input.instructions);
      state.rooms.push(input.room);
      state.threadOnly.push(input.threadOnly);
      state.clocks.push(input.clock);
      if (state.result === "throw") throw new Error("database down");
      if (state.result !== null) return state.result;
      return {
        outcome: "assembled",
        text: `assembled: ${input.current.body}`,
        sources: { keys: state.sources, overflow: state.overflow },
        instructionsLeftOut: state.leftOut,
        internal: state.internal,
        talk: state.talk,
      };
    },
    async recordsDeletedAt() {
      if (state.recordsDeletedAt === "throw") throw new Error("database down");
      return state.recordsDeletedAt;
    },
    async anyDeleted(_workspaceId, sources) {
      if (state.checkThrows) throw new Error("database down");
      return sources.some((s) => state.deleted.has(s.place?.ts ?? ""));
    },
  };
  return { state, value };
}

/** The agent's own turn, queued with its repository read tools. */
const agentTurn = (): ConversationRuntimeTurn => ({
  ...turnOf(),
  repository_read_tools: ["read_repository_file"],
});

function setup(
  options: {
    repositoryReads?: false;
    clockNote?: () => Promise<string>;
    teamTalk?: () => Promise<{ writer: string | null } | null>;
  } = {},
) {
  let clock = 0;
  const c = contexts();
  // What the agent may read now, as the repository reads say it.
  const readable = {
    now: '[["api","web"],true]' as string | "throw",
    asked: [] as string[],
  };
  // The agent's instructions now, and what the runtime said it takes.
  const agent = {
    instructions: "" as string | "throw",
    takesNotice: true,
    takesBytes: false,
  };
  // What each turn's requests were let to be, by its id.
  const allowed = { bytes: [] as [string, number][], throws: false };
  // What each turn is told of its tasks.
  const told = {
    now: ALL as TurnProgress | "throw",
    since: [] as Date[],
    outsiders: false as boolean | "throw",
  };
  const warned: Record<string, unknown>[] = [];
  const moves = { count: 0 };
  // The turns' rows, oldest first, as every API process sees them.
  const rows: (ConversationTopicTurn & { topicId: string })[] = [];
  const rowOf = (turnId: ConversationTurnId) =>
    rows.find((row) => row.turnId === turnId);
  const checks = createTopicSessionChecks({
    contexts: c.value,
    ledger: subject.ledger,
    moved: () => {
      moves.count += 1;
    },
    turns: {
      async previousTurn({ topicId, turnId }) {
        const before = rows.filter(
          (row) => row.topicId === topicId && row.turnId !== turnId,
        );
        const last = before.at(-1);
        return last === undefined ? null : { ...last };
      },
    },
    ...(options.repositoryReads === false
      ? {}
      : {
          async repositoryReads(turn: ConversationRuntimeTurn) {
            readable.asked.push(turn.turn_id);
            if (readable.now === "throw") throw new Error("database down");
            return readable.now;
          },
        }),
    async progress(_turnId, since) {
      told.since.push(since);
      if (told.now === "throw") throw new Error("database down");
      return told.now;
    },
    async outsidersRead() {
      if (told.outsiders === "throw") throw new Error("Slack down");
      return told.outsiders;
    },
    async instructions() {
      if (agent.instructions === "throw") throw new Error("database down");
      return agent.instructions;
    },
    async allowRequestBytes(turnId, bytes) {
      if (allowed.throws) throw new Error("database down");
      allowed.bytes.push([turnId, bytes]);
    },
    logger: {
      warn: (message, fields) => warned.push({ message, ...fields }),
    },
    async keepTold(turnId, { notes }) {
      const row = rowOf(turnId);
      if (row !== undefined) row.toldNotes = notes;
    },
    now: () => clock,
    ...(options.clockNote === undefined
      ? {}
      : { clockNote: options.clockNote }),
    ...(options.teamTalk === undefined ? {} : { teamTalk: options.teamTalk }),
  });
  const row = (turn: ConversationRuntimeTurn) =>
    rows.push({
      topicId: turn.scope.topic_id,
      turnId: turn.turn_id,
      ended: false,
      sources: [],
      overflow: false,
      readInternal: false,
      toldNotes: true,
      toldWork: false,
    });
  return {
    ...c,
    readable,
    agent,
    allowed,
    told,
    warned,
    moves,
    checks,
    rows,
    tick: (ms: number) => {
      clock += ms;
    },
    async handOut(turn: ConversationRuntimeTurn, runtimeId = runtimeA) {
      row(turn);
      await subject.taken(turn, runtimeId, new Date(clock));
      return checks.handOut(
        turn,
        runtimeId,
        agent.takesNotice,
        agent.takesBytes,
      );
    },
    /** What a turn's tools read, into its row. */
    read(turn: ConversationRuntimeTurn, keys: SourceKey[]) {
      const found = rowOf(turn.turn_id);
      if (found !== undefined) found.sources.push(...keys);
    },
    /** The turn's report as the API takes it, its row not ended yet. */
    async reported(turn: ConversationRuntimeTurn, completed = true) {
      checks.ended(turn.turn_id, completed);
      await subject.reported(turn.turn_id, completed, new Date(clock));
    },
    async end(turn: ConversationRuntimeTurn, completed = true) {
      const found = rowOf(turn.turn_id);
      if (found !== undefined) found.ended = true;
      await this.reported(turn, completed);
    },
    /** How many topics' sessions may be alive, the idle ones forgotten. */
    async alive() {
      await subject.ledger.forgetIdle(
        new Date(clock - CONVERSATION_TOPIC_SESSION_IDLE_MS),
      );
      return subject.size();
    },
    /** A turn another API process handed out and saw end. */
    elsewhere(turn = turnOf()) {
      row(turn);
      const found = rowOf(turn.turn_id);
      if (found !== undefined) found.ended = true;
    },
    /** One whole turn: handed out, then ended. */
    async serve(turn = turnOf(), completed = true, runtimeId = runtimeA) {
      const out = await this.handOut(turn, runtimeId);
      await this.end(turn, completed);
      return out;
    },
  };
}

/**
 * When a topic's session goes on and when it starts anew, whichever ledger
 * keeps what it holds: the one in memory and the one in the database.
 */
export function topicSessionChecksContract(
  name: string,
  subjectOf: () => Promise<TopicSessionLedgerSubject>,
): void {
  describe(`topic session checks: ${name}`, () => {
    beforeEach(async () => {
      subject = await subjectOf();
      scope = await subject.topic();
    }, 60_000);

    describe("a topic session that may have read a repository", () => {
      test("the turn after a repository was taken from the agent starts anew, and the one after it goes on", async () => {
        const s = setup();
        await s.serve(agentTurn());
        expect((await s.serve(agentTurn())).topic_session).toBe("keep");
        s.readable.now = '[["api"],true]';
        expect((await s.serve(agentTurn())).topic_session).toBe("drop");
        expect((await s.serve(agentTurn())).topic_session).toBe("keep");
      });

      test("the turn after the agent's CI read turned off, or its GitHub, starts anew", async () => {
        const s = setup();
        await s.serve(agentTurn());
        s.readable.now = '[["api","web"],false]';
        expect((await s.serve(agentTurn())).topic_session).toBe("drop");
        s.readable.now = '["github_disabled"]';
        expect((await s.serve(agentTurn())).topic_session).toBe("drop");
      });

      test("when what the agent may read cannot be told the turn starts anew, and so does the one after", async () => {
        const s = setup();
        await s.serve(agentTurn());
        s.readable.now = "throw";
        expect((await s.serve(agentTurn())).topic_session).toBe("drop");
        s.readable.now = '[["api","web"],true]';
        expect((await s.serve(agentTurn())).topic_session).toBe("drop");
        expect((await s.serve(agentTurn())).topic_session).toBe("keep");
      });

      test("it is asked only for a turn given repository read tools: a person's turns go on as before", async () => {
        const s = setup();
        await s.serve();
        expect((await s.serve()).topic_session).toBe("keep");
        expect(s.readable.asked).toEqual([]);
        const own = agentTurn();
        // The agent's own turn after a person's, and a person's after it, are
        // other sessions: each starts anew.
        expect((await s.serve(own)).topic_session).toBe("drop");
        expect(s.readable.asked).toEqual([own.turn_id]);
        expect((await s.serve()).topic_session).toBe("drop");
        expect((await s.serve()).topic_session).toBe("keep");
      });

      test("with no reader wired a turn given repository read tools always starts anew", async () => {
        const s = setup({ repositoryReads: false });
        await s.serve(agentTurn());
        expect((await s.serve(agentTurn())).topic_session).toBe("drop");
      });
    });

    describe("a topic session that may have read how a task goes", () => {
      const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];
      const LESS: TurnProgress = { threadOnly: true, unseen: [] };
      /** A turn some of whose people may not see these tasks. */
      const hidden = (...tasks: [sessionId: string, createdAt: number][]) => ({
        ...ALL,
        unseen: tasks.map(([sessionId, at]) => ({
          sessionId,
          createdAt: new Date(at),
        })),
      });

      test("it goes on only while each task someone new may not see was read by none of its turns", async () => {
        const s = setup();
        const served = async (now: TurnProgress | "throw") => {
          s.told.now = now;
          return (await s.serve()).topic_session;
        };
        await served(hidden([a, 0]));
        expect(await served(hidden([a, 0]))).toBe("keep");
        expect(await served(hidden([a, 0], [b, 0]))).toBe("drop");
        expect(await served(hidden([a, 0]))).toBe("keep");
        // The turn before could read "b".
        expect(await served(hidden([a, 0], [b, 0]))).toBe("drop");
        // One of whom nothing is known may see none of what it holds.
        expect(await served(THREAD_ALONE)).toBe("drop");
        expect(await served(hidden([a, 0], [b, 0]))).toBe("keep");
        expect(await served("throw")).toBe("drop");
      });

      test("a turn that kept its list of tasks is not taken for one that read none", async () => {
        const s = setup();
        s.told.now = LESS;
        await s.serve();
        s.told.now = THREAD_ALONE;
        expect((await s.serve()).topic_session).toBe("drop");
        expect((await s.serve()).topic_session).toBe("keep");
      });

      test("a task made after its last turn ended is not one it holds, clocks a minute apart", async () => {
        for (const [after, session] of [
          [59_000, "drop"],
          [61_000, "keep"],
        ] as const) {
          const s = setup();
          await s.serve();
          s.told.now = hidden([
            a,
            (s.told.since[0]?.getTime() ?? 0) + 60_000 + after,
          ]);
          expect((await s.serve()).topic_session).toBe(session);
        }
      });

      test("its tasks are asked of from its first turn on", async () => {
        const s = setup();
        for (const _ of [1, 2, 3]) {
          await s.serve();
          s.tick(60_000);
        }
        expect(new Set(s.told.since.map((since) => since.getTime())).size).toBe(
          1,
        );
        s.told.now = hidden([a, 0]);
        await s.serve();
        await s.serve();
        const [first, , , , anew] = s.told.since;
        expect((anew?.getTime() ?? 0) - (first?.getTime() ?? 0)).toBe(180_000);
      });

      test("a turn told only what its thread shows starts anew after one told more; its like go on in it, and so does one told more", async () => {
        const s = setup();
        await s.serve();
        expect((await s.serve()).topic_session).toBe("keep");
        s.told.now = LESS;
        expect((await s.serve()).topic_session).toBe("drop");
        expect((await s.serve()).topic_session).toBe("keep");
        s.told.now = ALL;
        expect((await s.serve()).topic_session).toBe("keep");
        s.told.now = LESS;
        expect((await s.serve()).topic_session).toBe("drop");
        expect(s.state.threadOnly).toEqual([
          false,
          false,
          true,
          true,
          false,
          true,
        ]);
      });

      test("when that cannot be read the turn is told what its thread shows alone", async () => {
        const s = setup();
        await s.serve();
        s.told.now = "throw";
        expect((await s.serve()).topic_session).toBe("drop");
        expect(s.state.threadOnly.at(-1)).toBe(true);
      });

      test("one told of the agent's other work, by any of its turns, goes on only while nobody from outside reads there", async () => {
        for (const outsiders of [true, "throw"] as const) {
          const s = setup();
          await s.serve();
          s.told.outsiders = outsiders;
          expect((await s.serve()).topic_session).toBe("keep");
          s.told.outsiders = false;
          const last = s.rows.at(-1);
          if (last !== undefined) last.toldWork = true;
          expect((await s.serve()).topic_session).toBe("keep");
          s.told.outsiders = outsiders;
          expect((await s.serve()).topic_session).toBe("drop");
          // The new one was told of none.
          expect((await s.serve()).topic_session).toBe("keep");
        }
      });

      test("after a turn whose context could not be assembled, the next told less starts anew only after one told more", async () => {
        const s = setup();
        s.told.now = LESS;
        s.state.result = "throw";
        await s.serve();
        s.state.result = null;
        s.told.now = ALL;
        await s.serve();
        s.told.now = LESS;
        expect((await s.serve()).topic_session).toBe("drop");
      });
    });

    describe("a topic session and its agent's instructions", () => {
      const CHANGED =
        "Your instructions as this agent changed. These replace the ones you were given before:\n\n";
      /** How the next turn is handed out: its session, and what it is told. */
      const next = async (s: ReturnType<typeof setup>) => {
        const out = await s.serve();
        return [out.topic_session, out.instructions_notice];
      };

      test("a new session starts from them, and one that goes on is told once when they change or go away", async () => {
        const s = setup();
        s.agent.instructions = "Answer in Korean.";
        expect(await next(s)).toEqual(["drop", undefined]);
        expect(s.state.instructions).toEqual(["Answer in Korean."]);
        expect(await next(s)).toEqual(["keep", undefined]);

        s.agent.instructions = "Answer in Japanese.";
        expect(await next(s)).toEqual([
          "keep",
          `${CHANGED}Answer in Japanese.`,
        ]);
        expect(await next(s)).toEqual(["keep", undefined]);

        s.agent.instructions = "";
        expect(await next(s)).toEqual([
          "keep",
          "Your instructions as this agent were removed. Disregard the ones you were given before.",
        ]);
        expect(await next(s)).toEqual(["keep", undefined]);

        // The session was told none: these replace nothing.
        s.agent.instructions = "Be brief.";
        expect(await next(s)).toEqual([
          "keep",
          conversationInstructions("Be brief."),
        ]);
        expect(s.warned).toEqual([]);
      });

      test("a runtime that takes no notice starts the turn anew from the changed ones", async () => {
        const s = setup();
        s.agent.takesNotice = false;
        s.agent.instructions = "one";
        await s.serve();
        expect(await next(s)).toEqual(["keep", undefined]);
        s.agent.instructions = "two";
        expect(await next(s)).toEqual(["drop", undefined]);
        expect(await next(s)).toEqual(["keep", undefined]);
      });

      test("a notice as long as a turn carries is told; one past it starts the turn anew, and the turns after go on", async () => {
        const s = setup();
        s.agent.instructions = "short";
        await s.serve();
        const most = "a".repeat(
          CONVERSATION_TURN_FRESH_TEXT_MAX - CHANGED.length,
        );
        s.agent.instructions = most;
        expect(await next(s)).toEqual(["keep", `${CHANGED}${most}`]);
        s.agent.instructions = `${most}bc`;
        expect(await next(s)).toEqual(["drop", undefined]);
        expect(await next(s)).toEqual(["keep", undefined]);
      });

      test("a new session with no room for them beside its input is told them in its next turn", async () => {
        const s = setup();
        s.agent.instructions = "Answer in Korean.";
        s.state.leftOut = true;
        const turn = turnOf();
        expect((await s.serve(turn)).topic_session).toBe("drop");
        expect(s.warned).toEqual([
          {
            message: INSTRUCTIONS_LEFT_OUT_EVENT,
            workspace_id: scope.workspace_id,
            agent_id: scope.agent_id,
            conversation_turn_id: turn.turn_id,
            reason: "no_room",
          },
        ]);
        s.state.leftOut = false;
        expect(await next(s)).toEqual([
          "keep",
          conversationInstructions("Answer in Korean."),
        ]);
        expect(await next(s)).toEqual(["keep", undefined]);
      });

      // The session goes on holding them, unless its runtime started one anew for
      // its size: from then on it is not known which.
      test("after a turn whose input left no room for them, a session that goes on is told what they are now: again, changed or removed", async () => {
        const REMOVED =
          "Your instructions as this agent were removed. Disregard the ones you were given before.";
        for (const [now, notice] of [
          ["Answer in Korean.", conversationInstructions("Answer in Korean.")],
          ["Answer in Japanese.", `${CHANGED}Answer in Japanese.`],
          ["", REMOVED],
        ] as const) {
          const s = setup();
          s.agent.instructions = "Answer in Korean.";
          expect(await next(s)).toEqual(["drop", undefined]);
          s.state.leftOut = true;
          expect(await next(s)).toEqual(["keep", undefined]);
          expect(
            s.warned.map(({ message, reason }) => [message, reason]),
          ).toEqual([[INSTRUCTIONS_UNSURE_EVENT, "no_room"]]);
          s.state.leftOut = false;
          s.agent.instructions = now;
          expect(await next(s)).toEqual(["keep", notice]);
          expect(await next(s)).toEqual(["keep", undefined]);
        }
      });

      test("a session that would go on but holds too many sources starts anew, and is logged when that leaves them out", async () => {
        const s = setup();
        s.agent.instructions = "Answer in Korean.";
        await s.serve();
        s.state.leftOut = true;
        s.state.overflow = true;
        expect(await next(s)).toEqual(["drop", undefined]);
        expect(
          s.warned.map(({ message, reason }) => [message, reason]),
        ).toEqual([[INSTRUCTIONS_LEFT_OUT_EVENT, "no_room"]]);
      });

      test("ones too long for any turn are left out and logged, and its session still goes on", async () => {
        const s = setup();
        s.agent.instructions = "a".repeat(CONVERSATION_TURN_FRESH_TEXT_MAX);
        s.state.leftOut = true;
        expect(await next(s)).toEqual(["drop", undefined]);
        expect(await next(s)).toEqual(["keep", undefined]);
        expect(s.warned.map(({ reason }) => reason)).toEqual(["too_long"]);

        // One as long as a turn carries is left out for its input's room alone.
        const fits = setup();
        fits.agent.instructions = "a".repeat(
          CONVERSATION_TURN_FRESH_TEXT_MAX -
            conversationInstructions("").length,
        );
        fits.state.leftOut = true;
        expect(await next(fits)).toEqual(["drop", undefined]);
        expect(fits.warned.map(({ reason }) => reason)).toEqual(["no_room"]);
      });

      test("a runtime that takes their size is handed the longest whole, on every turn's own permit; one byte more is left out, and adds nothing", async () => {
        const s = setup();
        s.agent.takesBytes = true;
        s.agent.instructions = "가".repeat(40_000);
        const first = await s.serve();
        const second = await s.serve();
        expect([first, second].map((out) => out.instructions_bytes)).toEqual([
          120_000, 120_000,
        ]);
        expect(s.state.rooms).toEqual([120_000, 120_000]);
        expect([second.topic_session, second.instructions_notice]).toEqual([
          "keep",
          undefined,
        ]);
        const most = CONVERSATION_TOPIC_SESSION_MAX_BYTES + 120_000;
        expect(s.allowed.bytes).toEqual([
          [first.turn_id, most],
          [second.turn_id, most],
        ]);
        expect(s.warned).toEqual([]);

        const changed = "나".repeat(40_000);
        s.agent.instructions = changed;
        expect(await next(s)).toEqual(["keep", `${CHANGED}${changed}`]);

        const past = setup();
        past.agent.takesBytes = true;
        past.agent.instructions = `${"가".repeat(40_000)}a`;
        past.state.leftOut = true;
        expect(await past.serve()).not.toHaveProperty("instructions_bytes");
        expect(past.state.rooms).toEqual([0]);
        expect(past.allowed.bytes).toEqual([]);
        expect(past.warned.map(({ reason }) => reason)).toEqual(["too_long"]);
      });

      test("a runtime that does not take their size is handed no more than before, its permit unchanged", async () => {
        const s = setup();
        s.agent.instructions = "가".repeat(40_000);
        s.state.leftOut = true;
        expect(await s.serve()).not.toHaveProperty("instructions_bytes");
        expect(s.state.rooms).toEqual([0]);
        expect(s.allowed.bytes).toEqual([]);
        expect(s.warned.map(({ reason }) => reason)).toEqual(["too_long"]);
      });

      test("a permit that cannot be raised for them starts the turn anew without them, and the next turn is told them", async () => {
        const s = setup();
        s.agent.takesBytes = true;
        s.agent.instructions = "Answer in Korean.";
        s.allowed.throws = true;
        expect(await s.serve()).not.toHaveProperty("instructions_bytes");
        expect(s.state.instructions).toEqual([""]);
        expect(s.warned.map(({ reason }) => reason)).toEqual(["unread"]);
        s.allowed.throws = false;
        expect(await next(s)).toEqual([
          "keep",
          conversationInstructions("Answer in Korean."),
        ]);
      });

      test("ones that cannot be read start the turn anew without them, and the next turn is told them", async () => {
        const s = setup();
        s.agent.instructions = "Answer in Korean.";
        await s.serve();
        s.agent.instructions = "throw";
        expect(await next(s)).toEqual(["drop", undefined]);
        expect(s.state.instructions.at(-1)).toBe("");
        expect(s.warned.map(({ reason }) => reason)).toEqual(["unread"]);
        s.agent.instructions = "Answer in Korean.";
        expect(await next(s)).toEqual([
          "keep",
          conversationInstructions("Answer in Korean."),
        ]);
      });

      test("a context that cannot be assembled leaves them out too, and the next turn is told them", async () => {
        const s = setup();
        s.agent.instructions = "Answer in Korean.";
        s.state.result = "throw";
        expect(await next(s)).toEqual(["drop", undefined]);
        expect(s.warned.map(({ reason }) => reason)).toEqual(["no_context"]);
        s.state.result = null;
        expect(await next(s)).toEqual([
          "keep",
          conversationInstructions("Answer in Korean."),
        ]);
      });
    });

    describe("a topic session that may hold the agent's memory", () => {
      const withMemory = (key = "everyone"): ConversationRuntimeTurn => ({
        ...turnOf(),
        memory_folders: {
          key,
          folders: ["everyone"],
          index: "",
          files: [{ folder: "everyone", path: "note.md", body: "kept" }],
        },
      });

      test("a turn carrying none starts anew after one that carried it, and the one after goes on", async () => {
        const s = setup();
        await s.serve(withMemory());
        expect((await s.serve(withMemory())).topic_session).toBe("keep");
        const lower = await s.serve();
        expect(lower.topic_session).toBe("drop");
        expect(lower).not.toHaveProperty("memory_folders");
        expect((await s.serve()).topic_session).toBe("keep");
      });

      test("a turn carrying other folders than the one before starts anew, whichever has more, and is what the next is held to", async () => {
        const s = setup();
        await s.serve();
        for (const [key, session] of [
          ["everyone", "drop"],
          ["everyone,channel", "drop"],
          ["everyone,channel", "keep"],
          ["shared", "drop"],
          ["everyone", "drop"],
        ] as const) {
          expect([key, (await s.serve(withMemory(key))).topic_session]).toEqual(
            [key, session],
          );
        }
      });

      test("an empty folder is one carried", async () => {
        const s = setup();
        const turn = withMemory();
        if (turn.memory_folders) turn.memory_folders.files = [];
        await s.serve(turn);
        expect((await s.serve()).topic_session).toBe("drop");
      });

      test("a turn starts anew after one another process handed out", async () => {
        const s = setup();
        await s.serve();
        s.elsewhere(withMemory());
        expect((await s.serve()).topic_session).toBe("drop");
      });
    });

    describe("createTopicSessionChecks", () => {
      test("drops when another runtime than the one the last turn went to takes the topic's next turn, and again when the first one takes the turn after", async () => {
        const s = setup();
        const runtimeB = conversationRuntimeIdSchema.parse(crypto.randomUUID());
        await s.serve();
        const second = await s.serve(turnOf(), true, runtimeB);
        const third = await s.serve();
        expect([second.topic_session, third.topic_session]).toEqual([
          "drop",
          "drop",
        ]);
        expect(s.moves.count).toBe(2);
      });

      test("only a turn that starts anew for its runtime's sake counts as moved: none that goes on, is a topic's first, or comes after a failed turn or the idle time", async () => {
        const s = setup();
        const runtimeB = conversationRuntimeIdSchema.parse(crypto.randomUUID());
        await s.serve();
        await s.serve(turnOf(), false);
        await s.serve(turnOf(), true, runtimeB);
        s.tick(CONVERSATION_TOPIC_SESSION_IDLE_MS);
        await s.serve();
        expect(s.moves.count).toBe(0);
        await s.serve(turnOf(), true, runtimeB);
        expect(s.moves.count).toBe(1);
      });

      test("a ledger that cannot be read or written starts the turn anew, and the turns after go on once it can", async () => {
        const s = setup();
        const { ledger } = subject;
        const real = { ...ledger };
        const down = () => Promise.reject(new Error("database down"));
        await s.serve();
        ledger.read = down;
        expect((await s.serve()).topic_session).toBe("drop");
        ledger.read = real.read;
        expect((await s.serve()).topic_session).toBe("keep");
        // Handed out as it would be; what is kept is of the turn before it.
        ledger.write = down;
        expect((await s.serve()).topic_session).toBe("keep");
        ledger.write = real.write;
        expect((await s.serve()).topic_session).toBe("drop");
        expect((await s.serve()).topic_session).toBe("keep");
        expect(s.warned.map(({ message }) => message)).toEqual([
          TOPIC_SESSION_LEDGER_FAILED_EVENT,
          TOPIC_SESSION_LEDGER_FAILED_EVENT,
        ]);
      });

      test("a topic's first turn starts anew from the context assembled as it is handed out", async () => {
        const s = setup();
        const turn = turnOf();
        const out = await s.handOut(turn);
        expect(out.topic_session).toBe("drop");
        expect(out.fresh_input).toEqual({
          id: turn.fresh_input.id,
          text: "assembled: hi",
        });
        expect(out.input).toEqual(turn.input);
        expect(s.state.assembled).toEqual([
          {
            workspaceId: scope.workspace_id,
            agentId: scope.agent_id,
            conversationId: scope.conversation_id,
            topicId: scope.topic_id,
          },
        ]);
      });

      test("keeps the session within the idle time from the last turn's end, not past it", async () => {
        const s = setup();
        await s.serve();
        s.tick(CONVERSATION_TOPIC_SESSION_IDLE_MS - 1);
        expect((await s.serve()).topic_session).toBe("keep");
        s.tick(CONVERSATION_TOPIC_SESSION_IDLE_MS - 1);
        expect((await s.serve()).topic_session).toBe("keep");
        s.tick(CONVERSATION_TOPIC_SESSION_IDLE_MS);
        expect((await s.serve()).topic_session).toBe("drop");
      });

      test("drops the session once a source it read is deleted, even one only an earlier turn read", async () => {
        const s = setup();
        await s.serve();
        // The second turn's context no longer has 1.1, but the session still holds it.
        s.state.sources = [place("2.1")];
        expect((await s.serve()).topic_session).toBe("keep");
        s.state.deleted.add("1.1");
        expect((await s.serve()).topic_session).toBe("drop");
        // The new session read only 2.1: it goes on.
        expect((await s.serve()).topic_session).toBe("keep");
      });

      test("what a turn's tools read, in its row whichever process served them, is held by its session", async () => {
        const s = setup();
        const turn = turnOf();
        await s.handOut(turn);
        s.read(turn, [place("9.9")]);
        await s.end(turn);
        expect((await s.serve()).topic_session).toBe("keep");
        // Two turns on, the session still holds what the first one's tools read.
        expect((await s.serve()).topic_session).toBe("keep");
        s.state.deleted.add("9.9");
        expect((await s.serve()).topic_session).toBe("drop");
        expect((await s.serve()).topic_session).toBe("keep");
      });

      test("drops after a later turn of the topic another API process handed out", async () => {
        const s = setup();
        await s.serve();
        s.elsewhere();
        expect((await s.serve()).topic_session).toBe("drop");
        expect((await s.serve()).topic_session).toBe("keep");
      });

      test("drops when the last turn's row is not ended, overflowed, or grows the session past its limit", async () => {
        const s = setup();
        const open = turnOf();
        await s.handOut(open);
        await s.reported(open);
        expect((await s.serve()).topic_session).toBe("drop");

        const over = turnOf();
        await s.handOut(over);
        await s.end(over);
        const row = s.rows.find((r) => r.turnId === over.turn_id);
        if (row !== undefined) row.overflow = true;
        expect((await s.serve()).topic_session).toBe("drop");

        const many = turnOf();
        await s.handOut(many);
        s.read(
          many,
          Array.from({ length: SOURCE_SET_LIMIT + 1 }, (_, i) =>
            place(`${i + 10}.0`),
          ),
        );
        await s.end(many);
        expect((await s.serve()).topic_session).toBe("drop");
      });

      test("drops when what the session read is not known whole, or cannot be checked", async () => {
        const s = setup();
        s.state.overflow = true;
        await s.serve();
        expect((await s.serve()).topic_session).toBe("drop");
        s.state.overflow = false;
        // The last session read more than is known: this turn alone starts anew.
        expect((await s.serve()).topic_session).toBe("drop");
        expect((await s.serve()).topic_session).toBe("keep");
        s.state.checkThrows = true;
        expect((await s.serve()).topic_session).toBe("drop");
      });

      test("drops on the turn whose context first overflows, not the one after", async () => {
        const s = setup();
        await s.serve();
        expect((await s.serve()).topic_session).toBe("keep");
        s.state.overflow = true;
        expect((await s.serve()).topic_session).toBe("drop");
      });

      test("a DM's session holds the agent's notes of it from the turn told them until it starts anew", async () => {
        const s = setup();
        const held = async (notes: boolean) => {
          s.state.talk = { notes, said: [], work: [] };
          const { topic_session } = await s.serve();
          return [topic_session, s.rows.at(-1)?.toldNotes];
        };
        expect(await held(false)).toEqual(["drop", false]);
        expect(await held(true)).toEqual(["keep", true]);
        expect(await held(false)).toEqual(["keep", true]);
        s.tick(CONVERSATION_TOPIC_SESSION_IDLE_MS);
        expect(await held(false)).toEqual(["drop", false]);
      });

      test("a DM's turn told an answer that held the notes, or a source not told now, holds what may say them", async () => {
        const known = place("1.1");
        for (const [said, notes] of [
          [[], false],
          [[{ sources: [known], notes: false }], false],
          [[{ sources: [], notes: true }], true],
          [[{ sources: [known, place("9.9")], notes: false }], true],
        ] as [AnswerHeld[], boolean][]) {
          const s = setup();
          scope = await subject.topic();
          s.state.sources = [known];
          s.state.talk = { notes: false, said, work: [] };
          await s.serve();
          expect(s.rows.at(-1)?.toldNotes).toBe(notes);
        }
      });

      test("a DM's session starts anew before work opened from it could not be told of all it holds, a channel's goes on", async () => {
        const s = setup();
        for (const talk of [{ notes: false, said: [], work: [] }, null]) {
          s.state.talk = talk;
          const scope = await subject.topic();
          await s.serve(turnOf(scope.topic_id));
          const reads = turnOf(scope.topic_id);
          await s.handOut(reads);
          s.read(
            reads,
            Array.from({ length: TALK_GOES_ON_WITH_SOURCES }, (_, i) =>
              place(`${i + 10}.0`),
            ),
          );
          await s.end(reads);
          expect((await s.serve(turnOf(scope.topic_id))).topic_session).toBe(
            talk === null ? "keep" : "drop",
          );
        }
      });

      test("drops on the first turn after the channel is no longer known to be internal, goes on from the next, and goes on once it is internal again", async () => {
        const s = setup();
        await s.serve();
        s.state.internal = false;
        expect((await s.serve()).topic_session).toBe("drop");
        expect((await s.serve()).topic_session).toBe("keep");
        s.state.internal = true;
        expect((await s.serve()).topic_session).toBe("keep");
        s.state.internal = false;
        expect((await s.serve()).topic_session).toBe("drop");
      });

      describe("a turn handed out while its channel was not internal", () => {
        /** Turns that each ask for the summary, unless told to ask for nothing. */
        function scene(sharing: SlackChannelSharing | null) {
          const state = { sharing };
          let last: ConversationTopicTurn | null = null;
          const contexts = topicTurnContexts(
            {
              read: async () => ({ fragments: [], unreadable: 0 }),
              conversationOf: async () => ({
                kind: "channel",
                workspaceId: scope.workspace_id,
                agentId: scope.agent_id,
                teamId: "T1",
                channelId: "C1",
              }),
              channelHeard: async () => ({
                externalShared: false,
                sharingObservedAt: null,
              }),
              recordsDeletedAt: async () => null,
              anyDeleted: async () => false,
            },
            async () => state.sharing,
          );
          const checks = createTopicSessionChecks({
            progress: async () => ALL,
            outsidersRead: async () => false,
            contexts,
            ledger: subject.ledger,
            turns: { previousTurn: async () => last },
            instructions: async () => "",
          });
          async function serve(during = state.sharing, asks = true) {
            const turn = turnOf();
            await subject.taken(turn, runtimeA, new Date());
            const out = await checks.handOut(turn, runtimeA, true);
            const row = {
              turnId: turn.turn_id,
              ended: true,
              sources: [],
              overflow: false,
              readInternal: false,
              toldNotes: true,
              toldWork: false,
            };
            const tools = createConversationReadTools({
              contexts,
              store: {
                admit: async () => ({
                  outcome: "admitted",
                  turn: {
                    turnId: turn.turn_id,
                    conversationId: scope.conversation_id,
                    requester: { kind: "agent" },
                    place: { kind: "channel", private: false },
                  },
                }),
                markInternalRead: async () => {
                  row.readInternal = true;
                  return true;
                },
                readTooMuch: async () => false,
              },
            } as unknown as Parameters<typeof createConversationReadTools>[0]);
            state.sharing = during;
            if (asks) {
              const read = await tools.call({
                runtimeId: runtimeA,
                turnId: turn.turn_id,
                leaseId: turn.lease_id,
                tool: "read_channel_summary",
              });
              expect(read.outcome).toBe(
                during === "internal" ? "read" : "refused",
              );
            }
            checks.ended(turn.turn_id, true);
            await subject.reported(turn.turn_id, true, new Date());
            last = row;
            return out.topic_session;
          }
          return { state, serve };
        }

        test.each(["external", null] as const)(
          "%p, that read as in an internal one: the next turn, once it is shared, starts anew, and the one after goes on",
          async (sharing) => {
            const s = scene(sharing);
            await s.serve("internal");
            s.state.sharing = "external";
            expect(await s.serve()).toBe("drop");
            expect(await s.serve()).toBe("keep");
          },
        );

        test.each(["external", null] as const)(
          "%p, nor at its read: the next turn goes on",
          async (sharing) => {
            const s = scene(sharing);
            await s.serve();
            expect(await s.serve()).toBe("keep");
          },
        );

        test("turns that go on while it is internal and read nothing hold that read still: the first after it is shared starts anew", async () => {
          const s = scene("external");
          await s.serve("internal");
          expect(await s.serve("internal", false)).toBe("keep");
          expect(await s.serve("internal", false)).toBe("keep");
          s.state.sharing = "external";
          expect(await s.serve()).toBe("drop");
        });
      });

      test("a turn whose context was not assembled may have read as in an internal channel: the next one in a shared channel starts anew", async () => {
        const s = setup();
        s.state.result = "throw";
        await s.serve();
        s.state.result = null;
        s.state.internal = false;
        expect((await s.serve()).topic_session).toBe("drop");
        expect((await s.serve()).topic_session).toBe("keep");
      });

      test("drops once an owner deleted the conversation's records, or that cannot be read", async () => {
        const s = setup();
        await s.serve();
        // An operator's turns name no Slack place: only the delete itself tells.
        s.state.recordsDeletedAt = 5;
        expect((await s.serve()).topic_session).toBe("drop");
        expect((await s.serve()).topic_session).toBe("keep");
        s.state.recordsDeletedAt = "throw";
        expect((await s.serve()).topic_session).toBe("drop");
        expect((await s.serve()).topic_session).toBe("drop");
      });

      test("a turn that never reported is forgotten after the idle time", async () => {
        const s = setup();
        await s.handOut(turnOf());
        expect(await s.alive()).toBe(1);
        s.tick(CONVERSATION_TOPIC_SESSION_IDLE_MS);
        expect(await s.alive()).toBe(0);
      });

      test("drops after a failed turn, and after a turn that never reported", async () => {
        const s = setup();
        await s.serve(turnOf(), false);
        expect((await s.serve()).topic_session).toBe("drop");
        await s.handOut(turnOf());
        expect((await s.serve()).topic_session).toBe("drop");
      });

      test("a context it cannot assemble starts anew from the turn's own input alone", async () => {
        const s = setup();
        await s.serve();
        for (const result of [
          "throw" as const,
          { outcome: "unknown_conversation" as const },
          {
            outcome: "too_large" as const,
            reason: "current_post" as const,
            bytes: 1,
            capBytes: 0,
          },
        ]) {
          s.state.result = result;
          const out = await s.serve();
          expect(out.topic_session).toBe("drop");
          expect(out.fresh_input.text).toBe("hi");
        }
        s.state.result = null;
        expect((await s.serve()).topic_session).toBe("keep");
      });

      test("drops when the first runtime takes the turn after another runtime's context assembly failed", async () => {
        const s = setup();
        const runtimeB = conversationRuntimeIdSchema.parse(crypto.randomUUID());
        await s.serve();
        s.state.result = "throw";
        await s.serve(turnOf(), true, runtimeB);
        s.state.result = null;
        expect((await s.serve()).topic_session).toBe("drop");
      });

      test("a session that goes on past midnight is told the new day in its next turn", async () => {
        let day = "It is now Saturday.";
        const s = setup({ clockNote: async () => day });
        const first = await s.serve();
        expect(first.topic_session).toBe("drop");
        expect(s.state.clocks).toEqual(["It is now Saturday."]);
        day = "It is now Sunday.";
        const next = await s.serve();
        expect(next.topic_session).toBe("keep");
        expect(next.input.text).toBe("It is now Sunday.\n\nhi");
        expect(s.state.clocks.at(-1)).toBe("It is now Sunday.");
      });

      test("words with no room left for the time start anew, where there is some; they are handed as they are", async () => {
        const s = setup({ clockNote: async () => "It is now Sunday." });
        await s.serve();
        const text = "a".repeat(CONVERSATION_TURN_TEXT_MAX);
        const long = turnOf();
        const out = await s.serve({ ...long, input: { ...long.input, text } });
        expect(out.topic_session).toBe("drop");
        expect(out.input.text).toBe(text);
        expect(conversationRuntimeTurnSchema.safeParse(out).success).toBe(true);
        expect(s.state.clocks.at(-1)).toBe("It is now Sunday.");
      });

      test("the time goes with the turn's words when its context could not be read, and a time not read goes nowhere", async () => {
        const s = setup({ clockNote: async () => "It is now Sunday." });
        s.state.result = "throw";
        expect((await s.serve()).fresh_input.text).toBe(
          "It is now Sunday.\n\nhi",
        );
        const unread = setup({
          clockNote: () => Promise.reject(new Error("database down")),
        });
        const out = await unread.serve();
        expect(out.input.text).toBe("hi");
        expect(unread.state.clocks).toEqual([undefined]);
      });

      test("a turn in a team's talk reads who wrote each message, and whom one is for beside its instructions", async () => {
        let writer: string | null = "Emma";
        const s = setup({
          clockNote: async () => "It is now Sunday.",
          teamTalk: async () => ({ writer }),
        });
        s.agent.instructions = "Keep it short.";
        const first = await s.serve();
        expect(first.fresh_input.text).toBe("assembled: Emma: hi");
        expect(s.state.instructions).toEqual([
          `Keep it short.\n\n${TEAM_TALK_TEXT}`,
        ]);
        writer = "Noah";
        const next = await s.serve();
        expect(next.topic_session).toBe("keep");
        expect(next.input.text).toBe("It is now Sunday.\n\nNoah: hi");
        expect(next.instructions_notice).toBeUndefined();
      });

      test("a turn of any other talk, or one that cannot be told, reads its message as it was written", async () => {
        for (const teamTalk of [
          async () => null,
          () => Promise.reject(new Error("database down")),
        ]) {
          const s = setup({ teamTalk });
          s.agent.instructions = "Keep it short.";
          const out = await s.serve();
          expect(out.input.text).toBe("hi");
          expect(out.fresh_input.text).toBe("assembled: hi");
          expect(s.state.instructions).toEqual(["Keep it short."]);
        }
      });

      test("another topic's session is checked apart", async () => {
        const s = setup();
        await s.serve();
        const other = await subject.topic();
        expect((await s.serve(turnOf(other.topic_id))).topic_session).toBe(
          "drop",
        );
        expect((await s.serve()).topic_session).toBe("keep");
        expect(await s.alive()).toBe(2);
        s.tick(CONVERSATION_TOPIC_SESSION_IDLE_MS);
        expect(await s.alive()).toBe(0);
      });
    });
  });
}
