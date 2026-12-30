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
import { agentError } from "@werft-ai/contracts/agent-error";
import type { ConversationToolTurn } from "./ports/conversation-read-tool-store.ts";
import {
  createScheduledWorkTool,
  type LookBack,
  type RoutineLastRun,
  type ScheduledWork,
  type ScheduledWorkAsker,
} from "./scheduled-work-tool.ts";

const id = () => crypto.randomUUID();
const HERE = "C0HERE";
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
    stop?: Awaited<ReturnType<ScheduledWorkAsker["stop"]>>;
    sharing?: SlackChannelSharing | null | "unbound";
    outsiders?: "absent" | "present" | "unknown";
    inChannel?: boolean;
    marked?: boolean;
    kept?: boolean;
    zone?: string | null;
  } = {},
) {
  const seen = {
    /** The routines the turn was kept as told of. */
    kept: [] as string[],
    stopped: [] as string[],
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
      keepUpdatesTold: async (_turnId, { routineIds = [] }) => {
        seen.kept.push(...routineIds);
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
    askerOf: async () => ({
      standing: options.standing ?? "confirmed",
      shown: async (channels) => {
        seen.read.push(...channels);
        return {
          ids: new Set(options.shown ?? []),
          unread: options.unread ?? false,
        };
      },
      asked: ({ askedBy }) => askedBy.id === ASKER,
      manages: async () => options.manages ?? false,
      stop: async (one) => {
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
      may_be_missing?: boolean;
      work: Record<string, unknown>[];
    };
  };
  return { call, list, seen };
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
  test("a routine and a look back are told with their name, time, channel and maker", async () => {
    const back = lookBack("See how the release went");
    const { covers, time_zone, work } = await rig([here, back]).list();
    expect(covers).toBe("public_channels");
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
    ["refused", "confirmed", "no_right"],
    ["refused", "unlinked", "account_not_linked"],
    ["unavailable", "confirmed", "unavailable"],
    ["already_stopped", "confirmed", "already_stopped"],
  ] as const)(
    "a rule that answers %s to a person %s leaves no line and says %s",
    async (stop, standing, reason) => {
      const { call, seen } = rig(ALL, { stop, standing });
      expect(await call({ action: "stop", id: here.id })).toEqual({
        outcome: "refused",
        reason,
      });
      expect(seen.said).toEqual([]);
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

describe("turning back on in words", () => {
  const paused = routine("Paused", HERE, { paused: true });

  test("turns nothing on: it leaves the button a person presses", async () => {
    const { call, seen } = rig([paused]);
    expect(await call({ action: "resume", id: paused.id })).toEqual({
      outcome: "asked",
    });
    expect(seen).toMatchObject({ stopped: [], said: [[paused.id, "asked"]] });
  });

  test("one that is on already, and a stop of one that is paused, say so", async () => {
    const { call, seen } = rig([paused, here]);
    expect(await call({ action: "resume", id: here.id })).toEqual({
      outcome: "refused",
      reason: "already_on",
    });
    expect(await call({ action: "stop", id: paused.id })).toEqual({
      outcome: "refused",
      reason: "already_stopped",
    });
    expect(seen).toMatchObject({ stopped: [], said: [] });
  });
});
