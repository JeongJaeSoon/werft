import { describe, expect, test } from "bun:test";
import {
  conversationIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
} from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import type { MemoryAudience } from "../access-control/index.ts";
import type { StatusAsk } from "../extensions/ports/status-store.ts";
import type { StoredWork, WorkPlace } from "../sessions/ports/work-store.ts";
import type { ChannelMembership } from "../surface/ports/channel-member-checkable.ts";
import type {
  ConversationThreadTask,
  ConversationToolTurn,
  ConversationTurnAskers,
} from "./ports/conversation-read-tool-store.ts";
import { placeSource, type SourceKey } from "./source-sets.ts";
import { createTurnPeople } from "./turn-people.ts";
import { conversationStatusTool, conversationWorkTool } from "./turn-work.ts";

const AT = new Date("2026-12-20T00:00:00.000Z");
const SAID = { teamId: "T1", channelId: "C2", ts: "90.0" };
const userId = crypto.randomUUID();
const other = crypto.randomUUID();

const turnOf = (
  over: Partial<ConversationToolTurn> = {},
): ConversationToolTurn => ({
  turnId: conversationTurnIdSchema.parse(crypto.randomUUID()),
  workspaceId: crypto.randomUUID(),
  agentId: crypto.randomUUID(),
  conversationId: conversationIdSchema.parse(crypto.randomUUID()),
  topicId: conversationTopicIdSchema.parse(crypto.randomUUID()),
  requester: { kind: "user", id: userId },
  installationId: "install-1",
  place: { kind: "channel", teamId: "T1", channelId: "C1", private: false },
  thread: { teamId: "T1", channelId: "C1", ts: "100.0" },
  ...over,
});
const inPrivate = () =>
  turnOf({
    place: { kind: "channel", teamId: "T1", channelId: "C1", private: true },
  });

const work: StoredWork = {
  id: crypto.randomUUID(),
  cursor: "c",
  kind: "task",
  agent: null,
  title: "deploy the docs",
  state: "finished",
  open: false,
  startedAt: AT,
  lastActiveAt: AT,
  askedBy: null,
  routine: false,
  reason: null,
  request: null,
  answer: null,
  firstAnswer: null,
  firstAnswerNotPosted: false,
  answerNotPosted: false,
  waitsFor: [],
  unverified: false,
  addressRequests: [],
  failedCalls: [],
  pullRequests: [],
  link: null,
  sources: [
    {
      direct: [{ team_id: "T1", channel_id: "C2", ts: "90.0" }],
      inherited: [],
    },
    null,
  ],
  channels: ["C2"],
  staysPrivate: false,
};

function world(
  turn: ConversationToolTurn,
  over: {
    audiences?: MemoryAudience[];
    askers?: ConversationTurnAskers | Error;
    member?: ChannelMembership;
    threadTask?: ConversationThreadTask;
    /** The person asked of manages the agent. */
    manages?: boolean;
    ended?: "mark" | "keep" | "sources";
    found?: StoredWork[];
  } = {},
) {
  const notesRead: string[] = [];
  const places: WorkPlace[] = [];
  const settled: unknown[] = [];
  const kept: { ids: string[]; sources: SourceKey[]; cut?: true } = {
    ids: [],
    sources: [],
  };
  const tool = conversationWorkTool({
    turns: {
      threadTask: async () => over.threadTask ?? null,
      markInternalRead: async () => over.ended !== "mark",
      async markNotesRead(turnId) {
        notesRead.push(turnId);
      },
      async addDirectSources(_turnId, keys, _written, cut) {
        kept.sources.push(...keys);
        if (cut) kept.cut = true;
        return over.ended !== "sources";
      },
    },
    people: createTurnPeople({
      store: {
        async askersOf() {
          if (over.askers instanceof Error) throw over.askers;
          return over.askers ?? { kind: "none" };
        },
      },
      door: {
        membership: async () => over.member ?? "member",
        slackMembership: async () => over.member ?? "member",
      },
    }),
    finder: {
      async search(place) {
        places.push(place);
        return { works: over.found ?? [work], more: false };
      },
      read: async () => null,
    },
    reads: {
      conversationAudiences: async () =>
        over.audiences ?? [{ kind: "workspace" }],
      async keepForTurn(_turnId, works) {
        kept.ids.push(...works.map(({ id }) => id));
        return over.ended !== "keep";
      },
    },
    readers: {
      settle: async (of) => {
        settled.push(of);
      },
    },
    authorization: {
      privateChannelsOf: async () => ({
        agentIds: ["agent"],
        conversationIds: ["private-1"],
      }),
      authorize: async ({ action }: { action: string }) => ({
        outcome:
          over.manages && action === "egress_request.create" ? "allow" : "deny",
      }),
    } as never,
  });
  return {
    notesRead,
    places,
    settled,
    kept,
    async told() {
      const answer = await tool.call({}, { turn, requestId: "r" });
      return { ...answer.structuredContent, isError: answer.isError };
    },
  };
}

const viewer = (id: string, turn: ConversationToolTurn, inside = false) => ({
  userId: id,
  apiKeyId: null,
  agentIds: [turn.agentId],
  privateChannels: inside ? [turn.conversationId] : [],
});

describe("conversationWorkTool", () => {
  test("in a channel it is found for everyone there, the turn's person and each other it answers", async () => {
    const turn = turnOf();
    const askers = { kind: "members", userIds: [other] } as const;
    const w = world(turn, { askers });
    expect(await w.told()).toMatchObject({ works: [{ id: work.id }] });
    expect(w.places).toEqual([
      {
        workspaceId: turn.workspaceId,
        agentId: turn.agentId,
        audiences: [{ kind: "workspace" }],
        viewers: [viewer(userId, turn), viewer(other, turn)],
        except: null,
        handsOnFrom: {
          conversationId: turn.conversationId,
          personUserId: null,
        },
        addressReader: null,
      },
    ]);
    // Who reads there is asked again before it is judged.
    expect(w.settled).toEqual([
      { agentId: turn.agentId, parentConversationId: turn.conversationId },
    ]);
  });

  test("in a private channel each person sees with the door open to them", async () => {
    const turn = inPrivate();
    const w = world(turn, { askers: { kind: "members", userIds: [other] } });
    await w.told();
    expect(w.places[0]?.viewers).toEqual([
      viewer(userId, turn, true),
      viewer(other, turn, true),
    ]);
  });

  test("in a DM it is found as the console lists it for the person", async () => {
    const turn = turnOf({ place: { kind: "dm", personUserId: userId } });
    const w = world(turn, { audiences: [{ kind: "members" }] });
    await w.told();
    expect(w.places[0]).toMatchObject({
      viewers: [
        {
          userId,
          apiKeyId: null,
          agentIds: ["agent"],
          privateChannels: ["private-1"],
        },
      ],
      handsOnFrom: {
        conversationId: turn.conversationId,
        personUserId: userId,
      },
    });
  });

  test("[보안] the addresses refused are for the one person who asked and alone reads, by whether they manage the agent", async () => {
    const dm = turnOf({ place: { kind: "dm", personUserId: userId } });
    const alone: MemoryAudience[] = [{ kind: "person", userId, teamId: null }];
    const assistant: MemoryAudience[] = [{ kind: "assistant", userId }];
    const readerOf = async (
      turn: ConversationToolTurn,
      over: Parameters<typeof world>[1],
    ) => {
      const w = world(turn, over);
      await w.told();
      return w.places[0]?.addressReader;
    };
    for (const manages of [true, false]) {
      for (const audiences of [alone, assistant]) {
        expect(await readerOf(dm, { audiences, manages })).toEqual({
          userId,
          manages,
        });
      }
      // Whoever asks, others read it in a channel too.
      expect(await readerOf(turnOf(), { manages })).toBeNull();
    }
    const askers = { kind: "members", userIds: [other] } as const;
    expect(
      await readerOf(turnOf(), { audiences: alone, askers, manages: true }),
    ).toBeNull();
  });

  test("[보안] nothing is looked for where someone may see none: a shut door, words of someone unknown, someone from outside", async () => {
    for (const [turn, over] of [
      [inPrivate(), { member: "not_member" }],
      [inPrivate(), { member: "unconfirmed" }],
      [turnOf(), { askers: { kind: "others" } }],
      [turnOf(), { askers: new Error("not told now") }],
      [
        turnOf(),
        {
          audiences: [
            { kind: "shared_channel", slackTeamId: "T1", channelId: "C1" },
          ],
        },
      ],
      [turnOf(), { audiences: [{ kind: "workspace" }, { kind: "unknown" }] }],
    ] as const) {
      const w = world(turn, over as never);
      const told = await w.told();
      expect(told).toMatchObject({
        not_here: expect.stringContaining("direct message"),
      });
      expect(told).not.toHaveProperty("this_thread");
      expect([w.places, w.kept.ids]).toEqual([[], []]);
    }
  });

  test("where someone from outside reads, the thread's own task alone, and what its title was made of is kept as read", async () => {
    const threadTask: ConversationThreadTask = {
      sessionId: crypto.randomUUID(),
      title: "fix the login",
      titleSources: [placeSource(SAID)],
      status: "running",
      ended: false,
    };
    const outside = {
      audiences: [{ kind: "unknown" }] satisfies MemoryAudience[],
      threadTask,
    };
    const w = world(turnOf(), outside);
    expect(await w.told()).toMatchObject({
      this_thread: {
        id: threadTask.sessionId,
        title: "fix the login",
        status: "running",
        takes_messages: true,
      },
    });
    expect(w.kept.sources).toEqual([placeSource(SAID)]);
    const ended = await world(turnOf(), {
      ...outside,
      ended: "sources",
    }).told();
    expect(ended.isError).toBe(true);
    expect(ended).not.toHaveProperty("this_thread");
  });

  test("[보안] what it is told is kept as read first, with every post it rests on, and else not told", async () => {
    const w = world(turnOf());
    await w.told();
    expect(w.kept).toEqual({ ids: [work.id], sources: [placeSource(SAID)] });
    for (const ended of ["mark", "keep", "sources"] as const) {
      const told = await world(turnOf(), { ended }).told();
      expect(told.isError).toBe(true);
      expect(told).not.toHaveProperty("works");
    }
  });

  test("[보안] told of work that came from more posts than it lists, the turn keeps that it did, with none listed too", async () => {
    for (const direct of [
      [],
      [{ team_id: "T1", channel_id: "C2", ts: "90.0" }],
    ]) {
      const cut = { direct, inherited: [], overflow: true };
      const w = world(turnOf(), { found: [{ ...work, sources: [cut] }] });
      await w.told();
      expect(w.kept).toEqual({
        ids: [work.id],
        sources: direct.map(() => placeSource(SAID)),
        cut: true,
      });
    }
  });

  test("[보안] a DM's turn told of work that stays its person's is taken to know the notes", async () => {
    const turn = turnOf({ place: { kind: "dm", personUserId: userId } });
    const audiences: MemoryAudience[] = [
      { kind: "person", userId, teamId: null },
    ];
    for (const [found, notesRead] of [
      [[work], []],
      [[work, { ...work, staysPrivate: true }], [turn.turnId]],
    ] as const) {
      const w = world(turn, { audiences, found: [...found] });
      await w.told();
      expect(w.notesRead).toEqual([...notesRead]);
    }
  });
});

describe("conversationStatusTool", () => {
  /** What the thread's waits were asked with, and what was answered. */
  async function askedIn(
    turn: ConversationToolTurn,
    over: {
      audiences?: MemoryAudience[];
      askers?: ConversationTurnAskers;
      member?: ChannelMembership;
      ended?: boolean;
      task?: null;
      open?: boolean;
      /** The note of the one thing it waits for; absent, it waits for none. */
      note?: string | null;
      /** The turn of the thread that wrote the note; absent, its task did. */
      notedBy?: string;
      /** What its task asked of a person. */
      asks?: "question" | "permission";
      about?: string;
      /** False for a turn that can hear no more. */
      hears?: boolean;
      /** False for a turn that can read no more. */
      keeps?: boolean;
    } = {},
  ) {
    const kept: SourceKey[] = [];
    const heard: unknown[] = [];
    const notesRead: string[] = [];
    const asked: StatusAsk[] = [];
    const places: unknown[] = [];
    const door = async () => over.member ?? "member";
    const tool = conversationStatusTool({
      version: "test",
      consoleOrigin: null,
      authorization: {
        privateChannelsOf: async () => ({
          agentIds: [],
          conversationIds: [],
          pending: false,
        }),
      } as never,
      store: {
        waits: async (ask: StatusAsk) => {
          asked.push(ask);
          return over.note === undefined
            ? []
            : [
                {
                  for: "time",
                  note: over.note && {
                    text: over.note,
                    by:
                      over.notedBy === undefined
                        ? { sessionId: "task-1" }
                        : { turnId: over.notedBy },
                  },
                  since: AT,
                  until: AT,
                },
              ];
        },
        stopped: async () => [
          {
            error: agentError("ADDRESS_NOT_ALLOWED", {
              fill: { host: "told.example" },
            }),
            at: AT,
            still: true,
            names: { addresses: ["told.example:443"], text: "told.example" },
          },
        ],
        addressesTold: async () =>
          new Map([["told.example:443", work.sources[0]]]),
        approvals: async () =>
          over.asks === undefined
            ? []
            : [{ what: "Shall I go on?", kind: over.asks, since: AT, who: [] }],
        session: async () => ({
          status: "idle",
          admission: "active",
          pauseReason: null,
          startedAt: AT,
          lastActiveAt: AT,
        }),
      } as never,
      turns: {
        async addDirectSources(_turnId, keys) {
          kept.push(...keys);
          return over.keeps ?? true;
        },
        async keepUpdatesTold(_turnId, from) {
          heard.push(from);
          return over.hears ?? true;
        },
        threadTask: async () =>
          over.task === null ? null : ({ sessionId: "task-1" } as never),
        markInternalRead: async () => over.ended !== true,
        markNotesRead: async (turnId) => {
          notesRead.push(turnId);
        },
      },
      people: createTurnPeople({
        store: { askersOf: async () => over.askers ?? { kind: "none" } },
        door: { membership: door, slackMembership: door },
      }),
      reads: {
        conversationAudiences: async () =>
          over.audiences ?? [{ kind: "workspace" }],
        openTo: async ({ audiences, viewers }, sessionId) => {
          places.push({ audiences, viewers, sessionId });
          return over.open ?? true;
        },
      },
      readers: { settle: async () => {} },
    });
    const { structuredContent, isError } = await tool.call(
      { about: over.about ?? "waits" },
      { turn, requestId: "r" },
    );
    return {
      kept,
      heard,
      ask: asked[0],
      notesRead,
      places,
      told: structuredContent,
      isError,
    };
  }
  const alone: MemoryAudience[] = [{ kind: "person", userId, teamId: null }];
  const inDm = () => turnOf({ place: { kind: "dm", personUserId: userId } });

  test("it is of the thread and its task, and only a DM's person reads it alone", async () => {
    const turn = turnOf();
    expect((await askedIn(turn)).ask).toEqual({
      workspaceId: turn.workspaceId,
      agentId: turn.agentId,
      topicId: turn.topicId,
      sessionId: "task-1",
      alone: null,
      outsiders: false,
      opens: true,
    });
    expect((await askedIn(inDm(), { audiences: alone })).ask?.alone).toBe(
      userId,
    );
    const assistant: MemoryAudience[] = [{ kind: "assistant", userId }];
    expect((await askedIn(inDm(), { audiences: assistant })).ask).toMatchObject(
      { alone: userId, assistantOf: userId },
    );
  });

  test("[보안] its task is held up to all who read there and whom it answers, and with no task there is none to", async () => {
    const audiences: MemoryAudience[] = [
      { kind: "workspace", slackTeamId: "T1", channelId: "C1" },
    ];
    const askers = { kind: "members", userIds: [other] } as const;
    for (const open of [true, false]) {
      const { ask, places } = await askedIn(turnOf(), {
        audiences,
        askers,
        open,
      });
      expect(ask?.opens).toBe(open);
      expect(places).toEqual([
        {
          audiences,
          viewers: [
            expect.objectContaining({ userId }),
            expect.objectContaining({ userId: other }),
          ],
          sessionId: "task-1",
        },
      ]);
    }
    expect((await askedIn(inDm(), { audiences: alone })).places).toEqual([
      {
        audiences: alone,
        viewers: [expect.objectContaining({ userId })],
        sessionId: "task-1",
      },
    ]);
    const none = await askedIn(turnOf(), { task: null, open: false });
    expect([none.ask?.opens, none.places]).toEqual([true, []]);
  });

  test("[보안] nobody is alone in a turn that answers another too, or that no person asked for", async () => {
    const askers = { kind: "members", userIds: [other] } as const;
    const both = await askedIn(turnOf(), { audiences: alone, askers });
    expect(both.ask?.alone).toBeNull();
    const own = turnOf({ requester: { kind: "agent", id: "a" } } as never);
    const { ask } = await askedIn(own, { audiences: alone });
    expect(ask?.alone).toBeNull();
  });

  test("[보안] nothing of the thread is read where someone from outside may read it, or a door is shut", async () => {
    for (const over of [
      { audiences: [{ kind: "workspace" }, { kind: "unknown" }] },
      { askers: { kind: "others" } },
    ] as const) {
      const { ask, told } = await askedIn(turnOf(), over as never);
      expect(ask).toBeUndefined();
      expect(told).toMatchObject({ state: "not_told_here" });
    }
    const shut = await askedIn(inPrivate(), { member: "not_member" });
    expect(shut.ask).toBeUndefined();
  });

  test("[보안] a turn that can no longer keep what it read is told nothing", async () => {
    const { ask, isError } = await askedIn(turnOf(), { ended: true });
    expect([ask, isError]).toEqual([undefined, true]);
  });

  test("[보안] the posts an address it is told rests on are kept as read, and else it is told none", async () => {
    const about = "session";
    const { kept, told } = await askedIn(turnOf(), { about });
    expect(kept).toEqual([placeSource(SAID)]);
    expect(JSON.stringify(told)).toContain("told.example");
    const late = await askedIn(turnOf(), { about, keeps: false });
    expect([late.isError, late.told]).toEqual([true, undefined]);
    // Of one it is not told, there is nothing to keep.
    const shut = await askedIn(turnOf(), { about, open: false });
    expect(shut.kept).toEqual([]);
    expect(JSON.stringify(shut.told)).not.toContain("told.example");
  });

  const OF_TASK = { sessionIds: ["task-1"], turnIds: [] };

  test("[보안] what a wait was noted with is told once the turn is kept as having heard who wrote it, and else nothing is", async () => {
    const note = "ask about May again";
    for (const [by, from] of [
      [{}, OF_TASK],
      [{ notedBy: "turn-1" }, { sessionIds: [], turnIds: ["turn-1"] }],
    ] as const) {
      const { heard, told } = await askedIn(turnOf(), { note, ...by });
      expect(heard).toEqual([from]);
      expect(JSON.stringify(told)).toContain(note);
      const late = await askedIn(turnOf(), { note, ...by, hears: false });
      expect([late.isError, late.told]).toEqual([true, undefined]);
    }
    // How it stands alone has no words in it.
    for (const over of [{ note: null }, { note, open: false }]) {
      const bare = await askedIn(turnOf(), { ...over, hears: false });
      expect([bare.heard, bare.isError]).toEqual([[], undefined]);
      expect(JSON.stringify(bare.told)).not.toContain(note);
    }
  });

  test("[보안] a question its task asks is told once the turn is kept as having heard the task, and else nothing is", async () => {
    const asking = { about: "approvals", asks: "question" as const };
    const { heard, told } = await askedIn(turnOf(), asking);
    expect(heard).toEqual([OF_TASK]);
    expect(JSON.stringify(told)).toContain("Shall I go on?");
    const late = await askedIn(turnOf(), { ...asking, hears: false });
    expect([late.isError, late.told]).toEqual([true, undefined]);
    // A tool's name is no one's words, and that it waits is none.
    for (const over of [
      { about: "approvals", asks: "permission" as const },
      { about: "session", asks: "question" as const },
      { ...asking, open: false },
    ]) {
      const bare = await askedIn(turnOf(), { ...over, hears: false });
      expect([bare.heard, bare.isError]).toEqual([[], undefined]);
    }
  });

  test("[보안] a DM's turn told what a wait was noted with is taken to know the notes", async () => {
    const turn = inDm();
    const read = async (note?: string | null, of = turn) =>
      (
        await askedIn(of, {
          audiences: alone,
          ...(note !== undefined && { note }),
        })
      ).notesRead;
    expect(await read("ask about May again")).toEqual([turn.turnId]);
    expect(await read(null)).toEqual([]);
    expect(await read()).toEqual([]);
    expect(await read("ask about May again", turnOf())).toEqual([]);
  });
});
