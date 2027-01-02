import { describe, expect, test } from "bun:test";
import type {
  ConversationId,
  ConversationRuntimeId,
  ConversationTopicId,
  ConversationTurnId,
  ConversationTurnLeaseId,
  ScheduledWorkToolArgs,
  SlackChannelSharing,
} from "@werft-ai/contracts";
import { agentError, readAgentError } from "@werft-ai/contracts/agent-error";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { callerFor } from "../access-control/index.ts";
import type {
  RoutineRequest,
  RoutineRequestRefusal,
} from "../routines/routine-cards.ts";
import type { RoutineLastRun } from "../routines/told-routines.ts";
import type {
  ConversationToolTurn,
  ConversationTurnAskers,
} from "./ports/conversation-read-tool-store.ts";
import {
  createScheduledWorkTool,
  type LookBack,
  type ScheduledWork,
  type ScheduledWorkAsker,
} from "./scheduled-work-tool.ts";

const id = () => crypto.randomUUID();
const HERE = "C0HERE";
const TEAM = id();
const ASKER = id();

const channel = (isPrivate = false): ConversationToolTurn["place"] => ({
  kind: "channel",
  teamId: "T1",
  channelId: HERE,
  private: isPrivate,
});
const DM: ConversationToolTurn["place"] = { kind: "dm", personUserId: ASKER };

const routine = (
  name: string,
  channelId: string,
  more: {
    public?: boolean;
    paused?: boolean;
    timeZone?: string;
    running?: boolean;
    last?: RoutineLastRun;
    closedToGuests?: boolean;
  } = {},
): ScheduledWork => ({
  kind: "routine",
  id: id(),
  name,
  closedToGuests: more.closedToGuests ?? false,
  channelId,
  public: more.public ?? false,
  inTeamTalk: false,
  madeBy: "Dana",
  schedule: { kind: "daily", time: "09:00" },
  timeZone: more.timeZone ?? "UTC",
  nextRunAt: more.paused ? null : new Date("2026-12-27T09:00:00.000Z"),
  paused: more.paused ?? false,
  running: more.running ?? false,
  last: more.last ?? null,
});
const lookBack = (note: string, askedBy = ASKER): LookBack => ({
  kind: "follow_up",
  id: id(),
  note,
  armedTurnId: id(),
  channelId: HERE,
  public: false,
  madeBy: "Dana",
  dueAt: new Date("2026-12-27T10:00:00.000Z"),
  askedBy: { kind: "user", id: askedBy },
});

function rig(
  work: ScheduledWork[],
  options: {
    place?: ConversationToolTurn["place"];
    requester?: { kind: string; id: string };
    standing?: ScheduledWorkAsker["standing"];
    shown?: string[];
    unread?: boolean;
    manages?: boolean;
    /** What stopping a look back answers. */
    stop?: Awaited<ReturnType<ScheduledWorkAsker["stopLookBack"]>>;
    /** What the console refuses the person with. */
    refusal?: RoutineRequestRefusal;
    /** Whose words the turn answers beside its requester's. */
    askers?: ConversationTurnAskers["kind"] | "unread";
    sharing?: SlackChannelSharing | null | "unbound";
    outsiders?: "absent" | "present" | "unknown";
    inChannel?: boolean;
    marked?: boolean;
    kept?: boolean;
    zone?: string | null;
    /** The turn is the assistant's. */
    assistant?: boolean;
    /** The person may ask the assistant. */
    hasAssistant?: boolean;
    hasSlackApp?: boolean;
    /** The console lets the person make a routine in the team's talk. */
    makesInTalk?: boolean;
  } = {},
) {
  const seen = {
    /** The routines the turn was kept as told of. */
    kept: [] as string[],
    /** The turns whose notes it was kept as told. */
    heard: [] as string[],
    stopped: [] as string[],
    ran: [] as string[],
    /** The cards that went up. */
    offered: [] as RoutineRequest[],
    said: [] as [string, string][],
    /** The private channels whose people were read first. */
    read: [] as string[],
    /** The turns taken to have held the agent's notes of a DM. */
    notes: [] as string[],
  };
  const turn: ConversationToolTurn = {
    turnId: id() as ConversationTurnId,
    workspaceId: id(),
    agentId: id(),
    conversationId: id() as ConversationId,
    topicId: id() as ConversationTopicId,
    requester: options.requester ?? { kind: "user", id: ASKER },
    installationId: id(),
    place: options.place ?? channel(),
    thread: { teamId: "T1", channelId: HERE, ts: "1765875600.000100" },
  };
  const tool = createScheduledWorkTool({
    store: {
      admit: async () => ({ outcome: "admitted", turn }),
      askersOf: async () => {
        const kind = options.askers ?? "none";
        if (kind === "unread") throw new Error("not read");
        return kind === "members" ? { kind, userIds: [id()] } : { kind };
      },
      keepUpdatesTold: async (_turnId, { routineIds = [], turnIds = [] }) => {
        seen.kept.push(...routineIds);
        seen.heard.push(...turnIds);
        return options.kept ?? true;
      },
      markInternalRead: async () => options.marked ?? true,
      markNotesRead: async (turnId) => {
        seen.notes.push(turnId);
      },
    },
    door: {
      membership: async () =>
        (options.inChannel ?? true) ? "member" : "not_member",
    } as never,
    // The agent may be called in a shared channel, and tells nothing there.
    sharingOf: async (_turn, use) =>
      options.sharing === undefined || use === "call"
        ? "internal"
        : options.sharing,
    outsidersIn: async () => (options.outsiders ?? "absent") as never,
    workOf: async () => work,
    channelName: async (_turn, channelId) =>
      channelId === HERE ? "deploys" : null,
    timeZoneOf: async () =>
      options.zone === undefined ? "Asia/Seoul" : options.zone,
    now: () => new Date("2026-12-26T00:00:00.000Z"),
    consoleOrigin: "https://werft.example/",
    talkTeamOf: async () => TEAM,
    ofAssistant: async () => options.assistant ?? false,
    channelNamed: async (_turn, _caller, name) =>
      name === "#deploys" ? { bindingId: "b1", channelId: HERE } : null,
    hasAssistant: async () => options.hasAssistant ?? true,
    hasSlackApp: async () => options.hasSlackApp ?? true,
    routineCards: {
      makesInTalk: async (_caller, _agentId, team) =>
        team === TEAM && (options.makesInTalk ?? false),
      offer: async (_caller, request) => {
        if (options.refusal !== undefined) {
          return { outcome: "refused", reason: options.refusal };
        }
        seen.offered.push(request);
        return {
          outcome: "shown",
          edited: false,
          card: { act: request.act } as never,
        };
      },
      doNow: async (_caller, act, routineId) => {
        if (options.refusal !== undefined) {
          return { outcome: "refused", reason: options.refusal };
        }
        (act === "stop" ? seen.stopped : seen.ran).push(routineId);
        return { outcome: "done" };
      },
    },
    askerOf: async () => ({
      standing: options.standing ?? "confirmed",
      caller:
        (options.standing ?? "confirmed") === "confirmed"
          ? callerFor(
              userPrincipal(ASKER, turn.workspaceId, "member"),
              { kind: "web" },
              "r1",
            )
          : null,
      shown: async (channels) => {
        seen.read.push(...channels);
        return {
          ids: new Set(options.shown ?? []),
          unread: options.unread ?? false,
        };
      },
      asked: ({ askedBy }) => askedBy.id === ASKER,
      manages: async () => options.manages ?? false,
      stopLookBack: async (one) => {
        seen.stopped.push(one.id);
        return options.stop ?? "stopped";
      },
      say: async (one, what) => {
        seen.said.push([one.id, what]);
      },
    }),
  });
  const call = (args: ScheduledWorkToolArgs) =>
    tool.call({
      runtimeId: id() as ConversationRuntimeId,
      turnId: turn.turnId,
      leaseId: id() as ConversationTurnLeaseId,
      args,
    });
  const list = async () => {
    const answer = await call({ action: "list" });
    if (answer.outcome !== "listed") throw new Error(answer.outcome);
    return JSON.parse(answer.text) as {
      covers: string;
      time_zone: string;
      page_of_a_routine?: string;
      may_be_missing?: boolean;
      work: Record<string, unknown>[];
    };
  };
  /** As the turn's engine calls it now. */
  const use = async (args: Record<string, unknown>) => {
    const { content, isError } = await tool.tool.call(args, { turn });
    const [text = ""] = content.map((one) => one.text);
    const answer = JSON.parse(text) as Record<string, unknown>;
    return isError
      ? { refused: readAgentError(answer.error ?? answer)?.code }
      : answer;
  };
  return { call, list, seen, use };
}

const here = routine("Here", HERE);
const open = routine("In a public channel", "C0OPEN", { public: true });
const hidden = routine("In a private channel", "C0HIDDEN");
const ALL = [here, open, hidden];
const names = ({ work }: { work: Record<string, unknown>[] }) =>
  work.map(({ name }) => name);

describe("a routine no guest is to know of", () => {
  const closed = routine("Members", HERE, {
    public: true,
    closedToGuests: true,
  });
  const work = [here, closed];

  test("is told in a channel whose readers are known to be members alone, and the turn kept as told of it", async () => {
    const members = rig(work);
    expect(names(await members.list())).toEqual(["Here", "Members"]);
    expect(members.seen.kept).toEqual([closed.id]);
  });

  test("is not told once the turn is over", async () => {
    const over = await rig(work, { kept: false }).call({ action: "list" });
    expect(over).toEqual({ outcome: "not_holder" });
  });

  test.each(["present", "unknown"] as const)(
    "is neither told nor stopped in a channel where guests are %s",
    async (outsiders) => {
      const mixed = rig(work, { outsiders });
      expect(names(await mixed.list())).toEqual(["Here"]);
      expect(mixed.seen.kept).toEqual([]);
      expect(await mixed.call({ action: "stop", id: closed.id })).toEqual({
        outcome: "refused",
        reason: "not_found",
      });
      expect(mixed.seen.stopped).toEqual([]);
    },
  );

  test("is told in a direct message to whoever is known to be a member, whether or not the console lists it for them", async () => {
    for (const asker of [
      { shown: [here.id] },
      { shown: [here.id, closed.id] },
      { standing: "unlinked" as const },
    ]) {
      const told = rig([{ ...here, public: true }, closed], {
        place: DM,
        ...asker,
      });
      expect(names(await told.list())).toEqual(["Here", "Members"]);
      expect(told.seen.kept).toEqual([closed.id]);
    }
    const unknown = rig([closed], { place: DM, standing: "unconfirmed" });
    expect(await unknown.call({ action: "list" })).toEqual({
      outcome: "refused",
      reason: "person_unconfirmed",
    });
  });
});

describe("what is told", () => {
  test("[보안] the note of a look back is told once the turn is kept as having heard the turn that wrote it, and else nothing is", async () => {
    const back = lookBack("See how the release went");
    const told = rig([here, back]);
    expect(names(await told.list())).toContain("See how the release went");
    expect(told.seen.heard).toEqual([back.armedTurnId]);
    const late = await rig([here, back], { kept: false }).call({
      action: "list",
    });
    expect(late).toEqual({ outcome: "not_holder" });
    // Where none is told, nobody was heard.
    const bare = rig([here, { ...back, note: null }], { kept: false });
    expect(names(await bare.list())).toHaveLength(2);
    expect(bare.seen.heard).toEqual([]);
  });

  test("a routine and a look back are told with their name, time, channel and maker", async () => {
    const back = lookBack("See how the release went");
    const { covers, time_zone, work, page_of_a_routine } = await rig([
      here,
      back,
    ]).list();
    expect(covers).toBe("public_channels");
    // Where its channel is changed, which is not done in words.
    expect(page_of_a_routine).toMatch(
      /^https:\/\/werft\.example\/agents\/[0-9a-f-]+\/routines\/\{id\}$/,
    );
    expect(time_zone).toBe("Asia/Seoul");
    expect(work).toEqual([
      {
        id: here.id,
        channel: "#deploys",
        asked_by: "Dana",
        kind: "routine",
        name: "Here",
        schedule: { kind: "daily", time: "09:00" },
        time_zone: "UTC",
        next_run_at: "2026-12-27 09:00",
        stopped: false,
        last_run: null,
      },
      {
        id: back.id,
        channel: "#deploys",
        asked_by: "Dana",
        kind: "reminder",
        name: "See how the release went",
        due_at: "2026-12-27 19:00",
        asked_by_this_person: true,
      },
    ]);
  });

  test("a routine is told with how its last run went, and why one that did not finish did not", async () => {
    const at = new Date("2026-12-26T09:00:00.000Z");
    const runs: [Omit<RoutineLastRun, "at">, Record<string, unknown>][] = [
      [{ outcome: "ended", reason: null, error: null }, { result: "finished" }],
      [
        {
          outcome: "failed",
          reason: null,
          error: agentError("TURN_TIMED_OUT"),
        },
        { result: "failed", why: agentError("TURN_TIMED_OUT").message },
      ],
      [
        { outcome: "failed", reason: null, error: null },
        { result: "failed", why: "the cause is not known" },
      ],
      [
        { outcome: "stopped", reason: null, error: null },
        { result: "stopped", why: "a person stopped it" },
      ],
      [
        { outcome: "skipped", reason: "budget_zero", error: null },
        { result: "skipped", why: "the agent had no budget" },
      ],
    ];
    const { work } = await rig([
      ...runs.map(([last]) => routine("Ran", HERE, { last: { at, ...last } })),
      routine("Runs now", HERE, { running: true }),
    ]).list();
    expect(work.map(({ last_run }) => last_run)).toEqual([
      ...runs.map(([, told]) => ({ at: "2026-12-26 09:00", ...told })),
      null,
    ]);
    expect(work.map(({ running_now }) => running_now)).toEqual([
      ...runs.map(() => undefined),
      true,
    ]);
  });

  test("a channel is told by its name, and one with no name to tell by none, never by its id", async () => {
    const answer = await rig([here, open]).call({ action: "list" });
    if (answer.outcome !== "listed") throw new Error(answer.outcome);
    expect(answer.text).not.toContain(HERE);
    expect(answer.text).not.toContain("C0OPEN");
    expect(
      JSON.parse(answer.text).work.map(
        (one: { channel: unknown }) => one.channel,
      ),
    ).toEqual(["#deploys", null]);
  });

  test.each([
    // The asker's, whose clock Tokyo's reads the same as all year round.
    ["Asia/Seoul", "Asia/Seoul", [undefined, undefined, "Europe/London"]],
    // London's clock is UTC's in winter alone.
    ["UTC", "UTC", ["Asia/Seoul", "Asia/Tokyo", "Europe/London"]],
    // Not known: the first routine's.
    [null, "Asia/Seoul", [undefined, undefined, "Europe/London"]],
    ["Not/A_Zone", "Asia/Seoul", [undefined, undefined, "Europe/London"]],
  ])(
    "with the asker in %s, a list names %s, and an item its own only where its clock differs",
    async (zone, listed, own) => {
      const told = await rig(
        ["Asia/Seoul", "Asia/Tokyo", "Europe/London"].map((timeZone) =>
          routine(timeZone, HERE, { timeZone }),
        ),
        { zone },
      ).list();
      expect(told.time_zone).toBe(listed);
      expect(told.work.map(({ time_zone }) => time_zone as never)).toEqual(
        own as never,
      );
    },
  );

  test("with no zone known and no routine, times are told in UTC", async () => {
    const told = await rig([lookBack("Later")], { zone: null }).list();
    expect([told.time_zone, told.work[0]?.due_at]).toEqual([
      "UTC",
      "2026-12-27 10:00",
    ]);
  });

  test("a channel is told of its own and of public channels', never of what only the asker may see", async () => {
    const told = await rig(ALL, { shown: ALL.map((one) => one.id) }).list();
    expect(names(told)).toEqual(["Here", "In a public channel"]);
  });

  test.each([["external" as const], [null]])(
    "a channel shared with another organization (%p) is told nothing, and nothing is stopped there",
    async (sharing) => {
      const { call, seen } = rig(ALL, { sharing });
      for (const args of [
        { action: "list" },
        { action: "stop", id: here.id },
        { action: "resume", id: here.id },
      ] as const) {
        expect(await call(args)).toEqual({
          outcome: "refused",
          reason: "shared_channel",
        });
      }
      expect([seen.stopped, seen.said]).toEqual([[], []]);
    },
  );

  test.each([
    ["with a guest in it", { outsiders: "present" as const }],
    ["whose people are not known", { outsiders: "unknown" as const }],
  ])("a channel %s is told of its own alone", async (_name, options) => {
    const told = await rig(ALL, options).list();
    expect([told.covers, names(told)]).toEqual(["this_channel", ["Here"]]);
  });

  test("[보안] a turn of a direct message told the list is taken to know the agent's notes of it, a channel's is not", async () => {
    const [direct, channel] = [rig(ALL, { place: DM }), rig(ALL)];
    await Promise.all([direct.list(), channel.list()]);
    expect([direct.seen.notes.length, channel.seen.notes.length]).toEqual([
      1, 0,
    ]);
  });

  test("how far it goes is said whether or not something was left out", async () => {
    expect((await rig([here]).list()).covers).toBe("public_channels");
    expect((await rig(ALL).list()).covers).toBe("public_channels");
  });

  test("a direct message is told of all the console shows the person", async () => {
    const told = await rig(ALL, { place: DM, shown: [hidden.id] }).list();
    expect(told.covers).toBe("all_the_asker_may_see");
    expect(names(told)).toEqual([
      "In a public channel",
      "In a private channel",
    ]);
  });

  test("the assistant is told that its person's own routines are not in the list, and given no page of an agent's", async () => {
    const own = await rig([], { place: DM, assistant: true }).list();
    expect(own).toHaveProperty(
      "own_routines",
      expect.stringContaining("Start a task to read or change them"),
    );
    expect(own).not.toHaveProperty("page_of_a_routine");
    expect(await rig([], { place: DM }).list()).not.toHaveProperty(
      "own_routines",
    );
  });

  test("who is in each private channel is read before the list, and one that could not be is said", async () => {
    const read = rig(ALL, { place: DM });
    expect(await read.list()).not.toHaveProperty("may_be_missing");
    expect(read.seen.read).toEqual([HERE, "C0HIDDEN"]);
    const unread = await rig(ALL, { place: DM, unread: true }).list();
    expect(unread.may_be_missing).toBe(true);
    expect(names(unread)).toEqual(["In a public channel"]);
  });

  test("a direct message with a member who has not linked is told of public channels alone", async () => {
    const told = await rig(ALL, {
      place: DM,
      standing: "unlinked",
      shown: [hidden.id],
    }).list();
    expect([told.covers, names(told)]).toEqual([
      "public_channels",
      ["In a public channel"],
    ]);
  });

  test("a turn no longer held is told nothing", async () => {
    expect(await rig(ALL, { marked: false }).call({ action: "list" })).toEqual({
      outcome: "not_holder",
    });
  });
});

test("[보안] the routines of the team's talk are told in it, and in no channel", async () => {
  const work = { ...routine("In talk", HERE), channelId: null } as never;
  const inTalk = { ...(work as ScheduledWork), inTeamTalk: true } as never;
  const team = { kind: "team" as const, managingTeamId: TEAM };
  for (const [place, told] of [
    [team, ["In talk"]],
    [channel(), []],
  ] as const) {
    const { list } = rig([inTalk, routine("Hidden", "C0HIDDEN")], { place });
    expect(names(await list())).toEqual([...told]);
  }
});

describe("who may ask", () => {
  test.each([
    [
      "an agent's own turn",
      { requester: { kind: "agent", id: id() } },
      "tool_not_allowed",
    ],
    [
      "one not in the private channel",
      { place: channel(true), inChannel: false },
      "not_channel_member",
    ],
    [
      "one not known to be a member, in a direct message",
      { place: DM, standing: "unconfirmed" as const },
      "person_unconfirmed",
    ],
  ])("%s is refused, to list and to stop", async (_name, options, reason) => {
    const { call, seen } = rig(ALL, options);
    for (const args of [
      { action: "list" },
      { action: "stop", id: here.id },
    ] as const) {
      expect(await call(args)).toEqual({ outcome: "refused", reason } as never);
    }
    expect(seen).toMatchObject({ stopped: [], said: [] });
  });
});

describe("a stop in words", () => {
  test("stops the routine and leaves Werft's line", async () => {
    const { call, seen } = rig(ALL);
    expect(await call({ action: "stop", id: here.id })).toEqual({
      outcome: "stopped",
    });
    expect(seen).toMatchObject({
      stopped: [here.id],
      said: [[here.id, "stopped"]],
    });
  });

  test("what may not be told here is not stopped, and answered as what is not there", async () => {
    const { call, seen } = rig(ALL, { shown: ALL.map((one) => one.id) });
    const answers = await Promise.all(
      [hidden.id, id()].flatMap((one) => [
        call({ action: "stop", id: one }),
        call({ action: "resume", id: one }),
      ]),
    );
    expect(answers).toEqual(
      answers.map(() => ({ outcome: "refused", reason: "not_found" })),
    );
    expect(seen).toMatchObject({ stopped: [], said: [] });
  });

  test.each([
    [{ refusal: "no_right" }, "no_right"],
    [{ refusal: "already_stopped" }, "already_stopped"],
    [{ standing: "unlinked" }, "account_not_linked"],
    [{ standing: "unconfirmed" }, "no_right"],
  ] as const)(
    "what the console refuses (%p) leaves no line and says %s",
    async (options, reason) => {
      const { call, seen } = rig(ALL, options);
      expect(await call({ action: "stop", id: here.id })).toEqual({
        outcome: "refused",
        reason,
      });
      expect(seen).toMatchObject({ stopped: [], said: [] });
    },
  );

  test("a look back stops at once for whoever asked for it", async () => {
    const mine = lookBack("Mine");
    const { call, seen } = rig([mine]);
    expect(await call({ action: "stop", id: mine.id })).toEqual({
      outcome: "stopped",
    });
    expect(seen.stopped).toEqual([mine.id]);
  });

  test("another person's look back gets a button from one who may stop it, and nothing from anyone else", async () => {
    const theirs = lookBack("Theirs", id());
    const manager = rig([theirs], { manages: true });
    expect(await manager.call({ action: "stop", id: theirs.id })).toEqual({
      outcome: "asked",
    });
    expect(manager.seen).toMatchObject({
      stopped: [],
      said: [[theirs.id, "asked"]],
    });
    const anyone = rig([theirs]);
    expect(await anyone.call({ action: "stop", id: theirs.id })).toEqual({
      outcome: "refused",
      reason: "no_right",
    });
    expect(anyone.seen).toMatchObject({ stopped: [], said: [] });
  });

  test("their own out of their sight is refused with that reason, and no line says it stopped", async () => {
    const mine = lookBack("Mine");
    const { call, seen } = rig([mine], { stop: "out_of_sight" });
    expect(await call({ action: "stop", id: mine.id })).toEqual({
      outcome: "refused",
      reason: "out_of_sight",
    });
    expect(seen.said).toEqual([]);
  });
});

describe("new work at a set time, asked for in a one-to-one talk", () => {
  const MAKE = {
    action: "make",
    changes: {
      name: "Deploys",
      instructions: "어제 배포랑 실패한 CI를 정리해 줘",
      schedule: { kind: "daily", time: "09:00" },
    },
  };

  test("with no channel named, nothing is made: the person is told how to make it a task of their own", async () => {
    for (const standing of ["confirmed", "unlinked"] as const) {
      const { use, seen } = rig([], { place: DM, standing });
      const told = await use(MAKE);
      expect(told.state).toBe("nothing_made");
      expect(told.answer).toContain("‘작업’ 탭");
      expect(told.answer).toContain(MAKE.changes.instructions);
      expect(told.note).toContain("Never say that something is set");
      expect(seen.offered).toEqual([]);
    }
  });

  test("the assistant is named only to someone who may ask it", async () => {
    const answerOf = async (options: Parameters<typeof rig>[1]) =>
      (await rig([], { place: DM, ...options }).use(MAKE)).answer;
    expect(await answerOf({})).toContain("Werft 비서");
    expect(await answerOf({ hasSlackApp: false })).toContain("Werft 비서");
    for (const without of [
      { hasAssistant: false },
      { hasAssistant: false, hasSlackApp: false },
      { standing: "unlinked" as const },
    ]) {
      expect(await answerOf(without)).not.toContain("비서");
    }
  });

  test("an agent with no Slack app never names the Tasks tab", async () => {
    for (const hasAssistant of [true, false]) {
      const { use } = rig([], { place: DM, hasAssistant, hasSlackApp: false });
      expect((await use(MAKE)).answer).not.toContain("탭");
    }
  });

  test("[보안] with no Slack app, the team's talk is offered only to one the console lets make a routine there", async () => {
    const answerOf = async (options: Parameters<typeof rig>[1]) => {
      const { use, seen } = rig([], {
        place: DM,
        hasSlackApp: false,
        ...options,
      });
      const { answer } = await use(MAKE);
      expect(seen.offered).toEqual([]);
      return answer;
    };
    const offer = "결과를 팀 대화에 올리는 루틴으로 만들겠습니다";
    expect(await answerOf({ makesInTalk: true })).toContain(offer);
    expect(await answerOf({ makesInTalk: false })).not.toContain("팀 대화");
    expect(
      await answerOf({ makesInTalk: true, standing: "unlinked" }),
    ).not.toContain("말해 주세요");
  });

  test("one time alone is for a task, which sets it itself; in a channel it is a routine's card", async () => {
    const once = {
      ...MAKE,
      changes: {
        ...MAKE.changes,
        schedule: { kind: "once", date: "2027-01-05", time: "09:00" },
      },
    };
    const { use, seen } = rig([], { place: DM });
    const told = await use(once);
    expect(told.state).toBe("nothing_made");
    expect(told.note).toContain("spawn_task");
    expect(told).not.toHaveProperty("answer");
    expect(seen.offered).toEqual([]);
    expect(await use({ ...once, channel: "#deploys" })).toMatchObject({
      state: "card_shown",
    });
  });

  test("the answer is in the language of their message, whatever the task's words are in", async () => {
    const { use } = rig([], { place: DM });
    const told = await use({ ...MAKE, language: "en" });
    expect(told.answer).toStartWith("To get this just for yourself");
    expect((await use(MAKE)).answer).toStartWith("나만 받으려면");
  });

  test("with a channel named, a card for a routine there goes up in the talk", async () => {
    const { use, seen } = rig([], { place: DM });
    const told = await use({ ...MAKE, channel: "#deploys" });
    expect(told).toMatchObject({ state: "card_shown", action: "make" });
    expect(told.also).toContain("goes on as it is");
    expect(seen.offered).toMatchObject([
      {
        act: "make",
        target: { bindingId: "b1", channelId: HERE, threadTs: null },
        words: {
          instructions: MAKE.changes.instructions,
          timeZone: "Asia/Seoul",
        },
      },
    ]);
  });

  test("[보안] no card goes up for one the console refuses, one it does not know, or a channel they may not be told of", async () => {
    const refusals = await Promise.all(
      [
        rig([], { place: DM, refusal: "no_right" }),
        rig([], { place: DM, standing: "unlinked" }),
        rig([], { place: DM, standing: "unconfirmed" }),
      ].map(async ({ use, seen }) => [
        (await use({ ...MAKE, channel: "#deploys" })).refused,
        seen.offered.length,
      ]),
    );
    expect(refusals).toEqual([
      ["schedule_not_theirs", 0],
      ["account_not_linked", 0],
      ["requester_unconfirmed", 0],
    ]);
    const elsewhere = rig([], { place: DM });
    expect(await elsewhere.use({ ...MAKE, channel: "#secret" })).toEqual({
      refused: "not_found",
    });
    expect(elsewhere.seen.offered).toEqual([]);
  });

  test("in a channel, and of the assistant, it is refused", async () => {
    for (const options of [{}, { place: DM, assistant: true }]) {
      const { use, seen } = rig([], options);
      expect((await use(MAKE)).refused).toBeDefined();
      expect(
        (await use({ ...MAKE, channel: "#deploys" })).refused,
      ).toBeDefined();
      expect(seen.offered).toEqual([]);
    }
  });

  test("in the agent's talk with its team, and where they say that talk, its results go there", async () => {
    const team = { kind: "team" as const, managingTeamId: TEAM };
    const target = { talkTeamId: TEAM, runTokenMax: null };
    const said = {
      ...MAKE,
      changes: { ...MAKE.changes, results_in: "team_talk" },
    };
    for (const [place, asked] of [
      [team, MAKE],
      [DM, said],
    ] as const) {
      const { use, seen } = rig([], { place, hasSlackApp: false });
      expect(await use(asked)).toMatchObject({ state: "card_shown" });
      expect(seen.offered).toMatchObject([{ act: "make", target }]);
    }
    const refused = rig([], { place: team, refusal: "no_right" });
    expect((await refused.use(MAKE)).refused).toBe("schedule_not_theirs");
  });

  test("a time that never comes, and a call that says too little, make nothing", async () => {
    const { use } = rig([], { place: DM });
    const none = { ...MAKE.changes, time_zone: "Nowhere/Here" };
    expect(await use({ ...MAKE, changes: none })).toEqual({
      refused: "schedule_unclear",
    });
    // No zone given, and none known of the person's.
    expect(
      await rig([], { place: DM, zone: null }).use({
        ...MAKE,
        channel: "#deploys",
      }),
    ).toEqual({ refused: "schedule_unclear" });
    const { name: _name, ...unnamed } = MAKE.changes;
    for (const bad of [
      { action: "make" },
      { action: "make", changes: unnamed },
      { ...MAKE, id: id() },
      { action: "list", channel: "#deploys" },
    ]) {
      expect((await use(bad)).refused).toBeDefined();
    }
  });
});

describe("what one person's words do at once, and what waits for a button", () => {
  const asked = (action: string) => ({
    action,
    id: here.id,
    ...(action === "change" ? { changes: { name: "Morning notes" } } : {}),
  });

  test("a stop and a run are done as they are said, and say so", async () => {
    const { use, seen } = rig(ALL);
    expect(await use(asked("stop"))).toMatchObject({ state: "stopped" });
    expect(await use(asked("run_now"))).toMatchObject({ state: "started" });
    expect(seen).toMatchObject({
      stopped: [here.id],
      ran: [here.id],
      offered: [],
      said: [[here.id, "stopped"]],
    });
  });

  test.each(["change", "resume"])(
    "[보안] %s is a card, and nothing is done",
    async (action) => {
      const { use, seen } = rig(ALL);
      const up = await use(asked(action));
      expect(up).toMatchObject({ state: "card_shown", action });
      // Only one whose times may be new has it said that none of them is a last.
      expect(String(up.note).includes("has no end date")).toBe(
        action === "change",
      );
      expect(seen).toMatchObject({
        stopped: [],
        ran: [],
        said: [],
        offered: [{ act: action, routineId: here.id }],
      });
    },
  );

  test.each(["members", "others", "unread"] as const)(
    "[보안] in a turn that may answer other people's words (%s), a stop and a run are cards too",
    async (askers) => {
      const { use, seen } = rig(ALL, { askers });
      for (const action of ["stop", "run_now"]) {
        expect(await use(asked(action))).toMatchObject({
          state: "card_shown",
          action,
        });
      }
      expect(seen).toMatchObject({ stopped: [], ran: [], said: [] });
    },
  );

  test("only what is to change is on the card", async () => {
    const { use, seen } = rig(ALL);
    await use({
      action: "change",
      id: here.id,
      changes: {
        schedule: { kind: "daily", time: "10:00" },
        time_zone: "Asia/Tokyo",
      },
    });
    expect(seen.offered).toMatchObject([
      {
        changes: {
          schedule: { kind: "daily", time: "10:00" },
          timeZone: "Asia/Tokyo",
        },
      },
    ]);
    expect(Object.keys((seen.offered[0] as never)["changes"])).toHaveLength(2);
  });

  test.each([
    { action: "change", id: here.id },
    { action: "change", id: here.id, changes: {} },
    { action: "stop" },
    { action: "stop", id: here.id, changes: { name: "Else" } },
    { action: "list", id: here.id },
  ])("%p is no call of it, and does nothing", async (args) => {
    const { use, seen } = rig(ALL);
    expect(await use(args)).toMatchObject({ refused: expect.any(String) });
    expect(seen).toMatchObject({ stopped: [], ran: [], offered: [] });
  });

  test("[보안] a card is not put up for one the console refuses, nor for one it does not know", async () => {
    const no = rig(ALL, { refusal: "no_right" });
    expect(await no.use(asked("change"))).toEqual({
      refused: "schedule_not_theirs",
    });
    const unlinked = rig(ALL, { standing: "unlinked" });
    expect(await unlinked.use(asked("change"))).toEqual({
      refused: "account_not_linked",
    });
    expect([no.seen.offered, unlinked.seen.offered]).toEqual([[], []]);
  });

  test("[보안] a routine out of sight is answered as one there is not, whatever is asked of it", async () => {
    const { use, seen } = rig(ALL, { shown: [hidden.id] });
    const answers = await Promise.all(
      ["change", "stop", "resume", "run_now"].flatMap((action) =>
        [hidden.id, id()].map((one) => use({ ...asked(action), id: one })),
      ),
    );
    expect(new Set(answers.map((one) => JSON.stringify(one))).size).toBe(1);
    expect(answers[0]).toHaveProperty("refused");
    expect(seen).toMatchObject({ stopped: [], ran: [], offered: [] });
  });

  test("a runtime from before the card is told that a button waits", async () => {
    const { call, seen } = rig(ALL);
    expect(await call({ action: "resume", id: here.id })).toEqual({
      outcome: "asked",
    });
    expect(seen.offered).toHaveLength(1);
  });
});
