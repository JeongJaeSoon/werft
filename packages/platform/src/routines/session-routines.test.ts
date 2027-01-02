import { describe, expect, test } from "bun:test";
import type { MemoryAudience } from "../access-control/index.ts";
import type { RoutineRequest, RoutineRequestRefusal } from "./routine-cards.ts";
import { sessionRoutinesPart } from "./session-routines.ts";
import type { ToldRoutine } from "./told-routines.ts";

const id = () => crypto.randomUUID();
const [ada, ben] = [id(), id()];
const HERE = "C0HERE";
const person = (userId: string): MemoryAudience => ({
  kind: "person",
  userId,
  teamId: null,
});
const inChannel = (kind: "channel" | "workspace" | "shared_channel") =>
  ({ kind, teamId: "T1", channelId: HERE }) as MemoryAudience;

const routine = (
  name: string,
  channelId: string,
  open = false,
): ToldRoutine => ({
  kind: "routine",
  id: id(),
  name,
  closedToGuests: false,
  channelId,
  public: open,
  inTeamTalk: false,
  madeBy: "Dana",
  schedule: { kind: "daily", time: "09:00" },
  timeZone: "Asia/Seoul",
  nextRunAt: new Date("2026-12-27T00:00:00.000Z"),
  paused: false,
  running: false,
  last: null,
});
const here = routine("Here", HERE);
const open = routine("Public", "C0OPEN", true);
const hidden = routine("Hidden", "C0HIDDEN");

const inTalk: ToldRoutine = {
  ...routine("In talk", HERE),
  channelId: null,
  inTeamTalk: true,
};
const TEAM = id();

const DRAFT = {
  name: "Weekly check",
  instructions: "Check the open pull requests and say which wait.",
  schedule: { kind: "weekly", days: [1], time: "09:00" },
};

function rig(
  options: {
    audiences?: MemoryAudience[];
    askers?: string[];
    spoken?: boolean;
    handed?: boolean;
    over?: boolean;
    shown?: string[];
    unread?: boolean;
    kept?: boolean;
    thread?: boolean;
    /** The session is a thread of the agent's talk with its team. */
    teamTalk?: boolean;
    slackApp?: boolean;
    /** Whom the console lets make one in the team's talk. */
    makesInTalk?: string[];
    zone?: string | null;
    routines?: ToldRoutine[];
    /** Why the console refuses each of them; may do it when absent. */
    refusals?: Record<string, RoutineRequestRefusal>;
  } = {},
) {
  const offered: { by: string; request: RoutineRequest }[] = [];
  const told: (readonly string[] | null)[] = [];
  /** The routines no guest is to know of that it was kept as told of. */
  const keptClosed: string[] = [];
  const lookedUpFor: (string | null)[] = [];
  const call = { sessionId: id(), attemptId: "att_1", requestId: "r1" };
  const { tools = [] } = sessionRoutinesPart({
    cards: {
      makesInTalk: async ({ actor }, _agentId, team) =>
        team === TEAM &&
        (options.makesInTalk ?? []).includes(actor?.userId ?? ""),
      offer: async (caller, request) => {
        const by = caller.actor?.userId ?? "";
        const reason = options.refusals?.[by];
        if (reason !== undefined) return { outcome: "refused", reason };
        offered.push({ by, request });
        return {
          outcome: "shown",
          edited: false,
          card: { act: request.act } as never,
        };
      },
    },
    reads: {
      callingTurn: async () =>
        options.over
          ? null
          : {
              workspaceId: id(),
              agentId: id(),
              sequence: 3,
              audiences: options.audiences ?? [person(ada)],
              elsewhere: [],
              askers: options.askers ?? [ada],
              spoken: options.spoken ?? true,
              handed: options.handed ?? false,
            },
      tellOfRoutines: async (_call, { channels, closed }) => {
        told.push(channels);
        keptClosed.push(...closed);
        return options.kept ?? true;
      },
    },
    readers: { settle: async () => {} },
    routinesOf: async () => options.routines ?? [here, open, hidden],
    shownTo: async () => ({
      ids: new Set(options.shown ?? []),
      unread: options.unread ?? false,
    }),
    threadOf: async () =>
      (options.thread ?? true)
        ? { bindingId: "b1", channelId: HERE, threadTs: "1.2" }
        : null,
    talkTeamOf: async () => TEAM,
    inTeamTalk: async () => options.teamTalk ?? false,
    channelName: async (_person, channelId) =>
      channelId === HERE ? "deploys" : null,
    timeZoneOf: async () =>
      options.zone === undefined ? "Asia/Seoul" : options.zone,
    channelNamed: async ({ userId }, name) => {
      lookedUpFor.push(userId);
      if (name === "#unanswered") return "unavailable";
      return name === "#releases"
        ? { bindingId: "b2", channelId: "C0OPEN" }
        : name === "#deploys"
          ? { bindingId: "b1", channelId: HERE }
          : null;
    },
    hasAssistant: async () => true,
    hasSlackApp: async () => options.slackApp ?? true,
    callerOf: (workspaceId, userId) =>
      ({ ownerId: workspaceId, actor: { userId } }) as never,
    consoleOrigin: "https://werft.example",
    now: () => new Date("2026-12-26T00:00:00.000Z"),
  });
  const use = async (name: string, args: object) => {
    const answer = await tools
      .find((tool) => tool.name === name)
      ?.call(args, call);
    const [text = "{}"] = answer?.content.map((one) => one.text) ?? [];
    const said = JSON.parse(text) as Record<string, unknown>;
    return answer?.isError
      ? { refused: (said.error as { code: string }).code }
      : said;
  };
  const list = async () => {
    const answer = await use("scheduled_work", { action: "list" });
    return {
      ...answer,
      names: ((answer.routines ?? []) as { name: string }[]).map(
        ({ name }) => name,
      ),
    } as Record<string, unknown> & { names: string[] };
  };
  return {
    use,
    list,
    offered,
    told,
    keptClosed,
    lookedUpFor,
    sessionId: call.sessionId,
  };
}

const CHANGES: [string, object][] = [
  [
    "scheduled_work",
    { action: "change", id: open.id, changes: { name: "Else" } },
  ],
  ["scheduled_work", { action: "stop", id: open.id }],
  ["scheduled_work", { action: "resume", id: open.id }],
  ["scheduled_work", { action: "run_now", id: open.id }],
  ["propose_routine", DRAFT],
];

describe("the routines a session is told of", () => {
  test("[보안] a private channel's session: its own and public ones, whatever its person sees elsewhere", async () => {
    const { list, told } = rig({
      audiences: [inChannel("channel")],
      shown: [hidden.id],
    });
    const answer = await list();
    expect([answer.covers, answer.names]).toEqual([
      "public_channels",
      ["Here", "Public"],
    ]);
    expect(told).toEqual([[HERE, "C0OPEN"]]);
    expect(JSON.stringify(answer)).not.toContain("C0OPEN");
    // Where its channel is changed, which is not done in words.
    expect(answer.page_of_a_routine).toMatch(
      /^https:\/\/werft\.example\/agents\/[0-9a-f-]+\/routines\/\{id\}$/,
    );
  });

  test("[보안] a session read by more than one channel's people: public ones alone", async () => {
    for (const audiences of [
      [inChannel("channel"), person(ben)],
      [inChannel("workspace")],
      [person(ada), person(ben)],
    ]) {
      expect((await rig({ audiences }).list()).names).toEqual(["Public"]);
    }
  });

  test("one only its person reads: what the console shows them, and that some may be missing", async () => {
    const answer = await rig({ shown: [hidden.id], unread: true }).list();
    expect(answer).toMatchObject({
      covers: "all_the_asker_may_see",
      may_be_missing: true,
      names: ["Public", "Hidden"],
    });
  });

  test("[보안] one no guest is to know of: told, and kept as told, only where its person alone reads and the console shows it", async () => {
    const closed = [
      { ...here, closedToGuests: true },
      { ...open, closedToGuests: true },
    ];
    for (const audiences of [[inChannel("channel")], [person(ada)]]) {
      const { list, keptClosed } = rig({ routines: closed, audiences });
      expect((await list()).names).toEqual([]);
      expect(keptClosed).toEqual([]);
    }
    const alone = rig({ routines: closed, shown: [open.id] });
    expect((await alone.list()).names).toEqual(["Public"]);
    expect(alone.keptClosed).toEqual([open.id]);
  });

  test("a run nobody asked for is told them, and one that is over is not", async () => {
    expect((await rig({ askers: [] }).list()).names).toEqual(["Public"]);
    for (const over of [{ over: true }, { kept: false }]) {
      expect(await rig(over).use("scheduled_work", { action: "list" })).toEqual(
        { refused: "turn_over" },
      );
    }
  });
});

test("[보안] a routine of the team's talk is told where that team alone reads, and nowhere others do", async () => {
  const team = { kind: "managing_team" } as MemoryAudience;
  const told = async (audiences: MemoryAudience[]) => {
    const { use } = rig({ audiences, routines: [inTalk, hidden] });
    const { routines } = (await use("scheduled_work", { action: "list" })) as {
      routines: { name: string; in_team_talk?: boolean }[];
    };
    return routines.map(({ name, in_team_talk }) => [name, in_team_talk]);
  };
  expect(await told([team])).toEqual([["In talk", true]]);
  expect(await told([team, person(ben)])).toEqual([]);
  expect(await told([inChannel("channel")])).toEqual([]);
});

describe("[보안] a change asked for in a session", () => {
  test.each(CHANGES)(
    "%s %p is a card, and nothing else",
    async (name, args) => {
      const { use, offered, sessionId } = rig();
      expect(await use(name, args)).toMatchObject({ state: "card_shown" });
      expect(offered).toMatchObject([
        { by: ada, request: { place: { sessionId, turnSequence: 3 } } },
      ]);
    },
  );

  test.each([
    ["a run nobody asked for", { askers: [] }, "no_person_asked"],
    ["a turn no new message started", { spoken: false }, "no_person_asked"],
    ["work it was handed", { handed: true }, "routine_handed"],
    [
      "a place outsiders read",
      { audiences: [inChannel("shared_channel")] },
      "schedule_not_told_here",
    ],
    ["a turn that is over", { over: true }, "turn_over"],
  ])("%s has none", async (_name, options, refused) => {
    for (const [name, args] of CHANGES) {
      const { use, offered } = rig(options);
      expect(await use(name, args)).toEqual({ refused });
      expect(offered).toEqual([]);
    }
  });

  test("goes up for whichever of those who asked may do it, else says why not", async () => {
    const refusals = { [ada]: "no_right" as const };
    const one = rig({ askers: [ada, ben], refusals });
    await one.use("scheduled_work", { action: "stop", id: open.id });
    expect(one.offered.map(({ by }) => by)).toEqual([ben]);
    const none = rig({ refusals });
    expect(
      await none.use("scheduled_work", { action: "stop", id: open.id }),
    ).toEqual({ refused: "schedule_not_theirs" });
  });

  test("a routine it is not told of is answered as one there is not", async () => {
    const { use, offered } = rig();
    const answers = await Promise.all(
      [hidden.id, id()].map((one) =>
        use("scheduled_work", { action: "stop", id: one }),
      ),
    );
    expect(answers[0]).toEqual(answers[1] as never);
    expect(offered).toEqual([]);
  });
});

describe("a routine drafted in a session", () => {
  test("has its results in the session's thread, or in its channel when they say so, on their clock", async () => {
    const { use, offered } = rig();
    const up = await use("propose_routine", DRAFT);
    expect(up.note).toContain("A routine has no end date");
    await use("propose_routine", {
      ...DRAFT,
      results_in: "channel",
      time_zone: "Asia/Tokyo",
    });
    expect(offered.map(({ request }) => request)).toMatchObject([
      {
        act: "make",
        target: { threadTs: "1.2" },
        words: { timeZone: "Asia/Seoul" },
      },
      {
        act: "make",
        target: { threadTs: null },
        words: { timeZone: "Asia/Tokyo" },
      },
    ]);
  });

  test("in a session of no channel it is none: its person is told how to make a task of their own in Slack", async () => {
    const alone = rig({ thread: false });
    const told = await alone.use("propose_routine", DRAFT);
    expect(told.state).toBe("nothing_made");
    expect(told.answer).toContain(DRAFT.instructions);
    expect(alone.offered).toEqual([]);
    const noSlack = rig({ thread: false, slackApp: false });
    const other = await noSlack.use("propose_routine", DRAFT);
    expect(other.answer).not.toContain("‘작업’");
    expect(other.answer).not.toBe(told.answer);
    const english = await alone.use("propose_routine", {
      ...DRAFT,
      language: "en",
    });
    expect(english.answer).toStartWith("To get this just for yourself");
  });

  test("[보안] the assistant is named only where its person alone reads the answer, and nothing says it was left out", async () => {
    const at = async (audiences: MemoryAudience[], slackApp: boolean) => {
      const { use } = rig({ thread: false, slackApp, audiences });
      const asked = { ...DRAFT, language: "ko" };
      return String((await use("propose_routine", asked)).answer);
    };
    for (const slackApp of [true, false]) {
      expect(await at([person(ada)], slackApp)).toContain("비서");
      for (const others of [
        [person(ada), person(ben)],
        [person(ben)],
        [inChannel("workspace")],
        [],
      ]) {
        const answer = await at(others, slackApp);
        expect(answer).not.toContain("비서");
        expect(answer).not.toContain("보이지 않으면");
      }
    }
  });

  test("[보안] with no Slack app, the team's talk is offered where one who asked may make a routine there", async () => {
    const answer = async (makesInTalk: string[], askers = [ada]) => {
      const { use } = rig({
        thread: false,
        slackApp: false,
        audiences: [person(ada), person(ben)],
        askers,
        makesInTalk,
      });
      const asked = { ...DRAFT, language: "ko" };
      return String((await use("propose_routine", asked)).answer);
    };
    const offer = "결과를 팀 대화에 올려도 되면 말해 주세요.";
    expect(await answer([ada])).toStartWith(offer);
    expect(await answer([ben], [ada, ben])).toStartWith(offer);
    expect(await answer([ben])).not.toContain("말해 주세요");
  });

  test("one time alone is set in the session itself, and is no routine", async () => {
    const schedule = { kind: "once", date: "2027-01-05", time: "09:00" };
    const { use, offered } = rig({ thread: false });
    const told = await use("propose_routine", { ...DRAFT, schedule });
    expect(told.state).toBe("nothing_made");
    expect(told.note).toContain("set_follow_up");
    expect(offered).toEqual([]);
  });

  test("goes to the channel the person names, in a new thread each run", async () => {
    for (const thread of [true, false]) {
      const { use, offered } = rig({ thread });
      await use("propose_routine", { ...DRAFT, channel: "#releases" });
      expect(offered.map(({ request }) => request)).toMatchObject([
        { target: { bindingId: "b2", channelId: "C0OPEN", threadTs: null } },
      ]);
    }
    const { use, offered } = rig();
    await use("propose_routine", { ...DRAFT, channel: "#deploys" });
    expect(offered[0]?.request).toMatchObject({
      target: { channelId: HERE, threadTs: "1.2" },
    });
    // Slack does not answer: not that there is no such channel.
    expect(
      await use("propose_routine", { ...DRAFT, channel: "#unanswered" }),
    ).toEqual({ refused: "schedule_not_changed" });
  });

  test("[보안] a channel is looked up for the one person who reads the session, and for nobody where others read it too", async () => {
    const asked = async (audiences?: MemoryAudience[]) => {
      const { use, lookedUpFor } = rig(audiences && { audiences });
      expect(
        await use("propose_routine", { ...DRAFT, channel: "#secret" }),
      ).toEqual({ refused: "not_found" });
      return lookedUpFor;
    };
    expect(await asked()).toEqual([ada]);
    expect(await asked([inChannel("channel")])).toEqual([null]);
  });

  test("goes to the agent's talk with its team when they say so, and unasked where that is where they said it", async () => {
    const target = { talkTeamId: TEAM, runTokenMax: null };
    const said = { ...DRAFT, results_in: "team_talk" };
    for (const [options, draft] of [
      [{}, said],
      [{ thread: false }, said],
      [{ thread: false, teamTalk: true, slackApp: false }, DRAFT],
    ] as const) {
      const { use, offered } = rig(options);
      await use("propose_routine", draft);
      expect(offered.map(({ request }) => request)).toMatchObject([
        { act: "make", target },
      ]);
    }
    // A channel they name goes before where they said it.
    const { use, offered } = rig({ thread: false, teamTalk: true });
    await use("propose_routine", { ...DRAFT, channel: "#releases" });
    expect(offered.map(({ request }) => request)).toMatchObject([
      { target: { channelId: "C0OPEN" } },
    ]);
  });

  test("is none where there is no zone to run it on", async () => {
    expect(await rig({ zone: null }).use("propose_routine", DRAFT)).toEqual({
      refused: "schedule_unclear",
    });
  });
});
