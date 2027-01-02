import { describe, expect, test } from "bun:test";
import type { WorkspaceRole } from "@werft-ai/contracts";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import type {
  ApprovalPlace,
  RequestPlace,
} from "../sessions/ports/session-share-store.ts";
import type {
  AnswerMembership,
  ChannelMemberCheckable,
  ChannelMembership,
} from "../surface/ports/channel-member-checkable.ts";
import * as approvers from "./approvers.ts";
import {
  type ApproverCandidate,
  approverRule,
  turnNoApprover,
} from "./approvers.ts";

// Of people who go on with the session, unless a test says otherwise.
const goesOn: approvers.ViewsOnly = async () => false;
const anyApprover = (
  at: RequestPlace,
  people: readonly ApproverCandidate[],
  check: approvers.AnswerMembershipCheck | undefined,
) => approvers.anyApprover(at, people, check, goesOn);
type Judged = Parameters<typeof approvers.approval>;
const approval = (at: Judged[0], person: Judged[1], check: Judged[2]) =>
  approvers.approval(at, person, check, goesOn);
const approves = async (...asked: Parameters<typeof approval>) =>
  (await approval(...asked)) === "ok";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const AGENT = "019a0000-0000-7000-8000-00000000a0a1";
const PEOPLE = {
  requester: "019a0000-0000-7000-8000-0000000000c1",
  manager: "019a0000-0000-7000-8000-0000000000c2",
  agentAdmin: "019a0000-0000-7000-8000-0000000000c3",
  other: "019a0000-0000-7000-8000-0000000000c4",
} as const;
type Who = keyof typeof PEOPLE;
const ROLES: Record<Who, WorkspaceRole> = {
  requester: "member",
  manager: "owner",
  agentAdmin: "member",
  other: "member",
};

const placeAt = (place: ApprovalPlace): RequestPlace => ({
  workspaceId: WORKSPACE,
  agentId: AGENT,
  place,
  requesterUserId: PEOPLE.requester,
  ...(place === "private_session" && { holderUserId: PEOPLE.requester }),
  channels:
    place === "private_channel"
      ? [{ conversationId: "conv-1", agentId: AGENT, channelId: "C0PRIV" }]
      : [],
});

const members = (
  answer: (userId: string) => ChannelMembership,
): ChannelMemberCheckable => ({
  async isMember(input) {
    return answer(input.userId) === "member";
  },
  async membership(input) {
    return answer(input.userId);
  },
  async cachedMembership(input) {
    return answer(input.userId);
  },
  // One that cannot tell what waiting will not change: unconfirmed for both.
  async answerMembership(input) {
    return answer(input.userId);
  },
});
const everyoneIn = members(() => "member");
const nobodyIn = members(() => "not_member");
// A member check that tells what waiting will not change, as Slack's does.
const answering = (
  answer: (userId: string) => AnswerMembership,
): ChannelMemberCheckable => ({
  ...members((userId) => {
    const got = answer(userId);
    return got === "unknowable" ? "unconfirmed" : got;
  }),
  async answerMembership(input) {
    return answer(input.userId);
  },
});

const answers = (
  place: ApprovalPlace,
  who: Who,
  channelMembers: ChannelMemberCheckable | undefined = everyoneIn,
  at: RequestPlace = placeAt(place),
) =>
  approves(
    at,
    {
      userId: PEOPLE[who],
      role: ROLES[who],
      relationToAgent: async () => (who === "agentAdmin" ? "manager" : null),
    },
    channelMembers,
  );

const candidate = (who: Who): ApproverCandidate => ({
  userId: PEOPLE[who],
  role: ROLES[who],
  agentRelation: who === "agentAdmin" ? "manager" : null,
});

describe("who answers a tool permission or question, by where it was asked", () => {
  // The owner's table: a public channel's other people only look; a private
  // channel's approvers must be in it; a DM is its requester's alone; a
  // scheduled run has no requester, so its agent's managers answer.
  const TABLE: Record<ApprovalPlace, Record<Who, boolean>> = {
    private_session: {
      requester: true,
      manager: false,
      agentAdmin: false,
      other: false,
    },
    public_channel: {
      requester: true,
      manager: true,
      agentAdmin: true,
      other: false,
    },
    private_channel: {
      requester: true,
      manager: true,
      agentAdmin: true,
      other: false,
    },
    dm: { requester: true, manager: false, agentAdmin: false, other: false },
    console: { requester: true, manager: true, agentAdmin: true, other: false },
    scheduled: {
      requester: false,
      manager: false,
      agentAdmin: true,
      other: false,
    },
    api: { requester: true, manager: true, agentAdmin: true, other: false },
  };

  test("each place names its approvers", async () => {
    const got = {} as typeof TABLE;
    for (const place of Object.keys(TABLE) as ApprovalPlace[]) {
      got[place] = {} as Record<Who, boolean>;
      for (const who of Object.keys(PEOPLE) as Who[]) {
        got[place][who] = await answers(place, who);
      }
    }
    expect(got).toEqual(TABLE);
  });

  test("a session kept private is answered by whoever it is, not by who asked for the turn", async () => {
    const at: RequestPlace = {
      ...placeAt("private_session"),
      requesterUserId: PEOPLE.other,
    };
    const may = (one: RequestPlace) =>
      Promise.all(
        (["requester", "other", "manager", "agentAdmin"] as const).map((who) =>
          answers("private_session", who, everyoneIn, one),
        ),
      );
    expect(await may(at)).toEqual([true, false, false, false]);
    // Where it is nobody's, no one.
    const { holderUserId: _, ...unknown } = at;
    expect(await may(unknown)).toEqual([false, false, false, false]);
  });

  test("a private channel's approvers answer only while in the channel, and not on a guess", async () => {
    for (const who of ["requester", "manager", "agentAdmin"] as const) {
      expect(await answers("private_channel", who, nobodyIn)).toBe(false);
      expect(
        await answers(
          "private_channel",
          who,
          members(() => "unconfirmed"),
        ),
      ).toBe(false);
      // No way to ask Slack at all.
      expect(
        await approves(
          placeAt("private_channel"),
          {
            userId: PEOPLE[who],
            role: ROLES[who],
            relationToAgent: async () =>
              who === "agentAdmin" ? "manager" : null,
          },
          undefined,
        ),
      ).toBe(false);
      // Elsewhere no channel is asked.
      expect(await answers("public_channel", who, nobodyIn)).toBe(true);
    }
  });

  test("the console tells the requester and a scheduled run its agent's managers", () => {
    expect(approverRule("console").notify).toBe("requester");
    expect(approverRule("scheduled").notify).toBe("agent_admins");
    expect(approverRule("public_channel").notify).toBeNull();
  });

  test("an agent's manager is asked about only where the table names them", async () => {
    let asked = 0;
    const person = {
      userId: PEOPLE.other,
      role: "member" as const,
      relationToAgent: async () => {
        asked += 1;
        return "manager" as const;
      },
    };
    expect(await approves(placeAt("dm"), person, everyoneIn)).toBe(false);
    expect(asked).toBe(0);
    expect(await approves(placeAt("console"), person, everyoneIn)).toBe(true);
    expect(asked).toBe(1);
  });
});

describe("[보안] a session people may only view", () => {
  const AT = { conversationId: "conv-2", agentId: AGENT, channelId: "C0CODE" };
  const CAST = {
    requester: { role: "member", agentRelation: "team_member" },
    owner: { role: "owner", agentRelation: null },
    "agent's manager": { role: "member", agentRelation: "manager" },
    "team member": { role: "member", agentRelation: "team_member" },
  } as const satisfies Record<string, Omit<ApproverCandidate, "userId">>;
  const who = (name: string) =>
    name === "requester" ? PEOPLE.requester : PEOPLE.other;
  const PLACES: ApprovalPlace[] = [
    "private_session",
    "public_channel",
    "private_channel",
    "dm",
    "console",
    "api",
    "scheduled",
  ];
  const judged = async (at: RequestPlace, viewsOnly: approvers.ViewsOnly) =>
    Object.fromEntries(
      await Promise.all(
        Object.entries(CAST).map(async ([name, { role, agentRelation }]) => [
          name,
          await approvers.approval(
            at,
            {
              userId: who(name),
              role,
              relationToAgent: async () => agentRelation,
            },
            everyoneIn,
            viewsOnly,
          ),
        ]),
      ),
    );

  test("is not answered by a team member of its agent, and is by everyone else who was", async () => {
    for (const place of PLACES) {
      const before = await judged(placeAt(place), goesOn);
      const after = await judged(placeAt(place), async () => true);
      const { agent, requester } = approverRule(place);
      const teamMember = agent === undefined ? "role" : "share_view_only";
      expect([place, before["team member"], after]).toEqual([
        place,
        agent === undefined ? "role" : "ok",
        {
          ...before,
          // Named as a team member alone where nobody asked.
          requester: requester ? "ok" : teamMember,
          "team member": teamMember,
        },
      ]);
    }
  });

  test("always has someone left to answer: where a team member did, a manager does, and anywhere a person asks, the one who asked", async () => {
    for (const place of PLACES) {
      const at = placeAt(place);
      const left = (people: ApproverCandidate[]) =>
        approvers.anyApprover(at, people, everyoneIn, async () => true);
      const all = Object.entries(CAST).map(([name, person]) => ({
        userId: who(name),
        ...person,
      }));
      expect([place, await left(all)]).toEqual([place, true]);
      // With nobody who asked, as for a key or a routine.
      if (approverRule(place).agent !== undefined) {
        expect([place, await left(all.slice(1))]).toEqual([place, true]);
      }
    }
  });

  test("sends nobody it keeps from answering to the code channel of its work", async () => {
    const moved: RequestPlace = {
      ...placeAt("console"),
      channels: [{ ...AT, openedFromChannelId: "C0PRIV" }],
    };
    expect((await judged(moved, async () => true))["team member"]).toBe(
      "share_view_only",
    );
  });

  test("is asked about only for whom it decides", async () => {
    const asked: string[] = [];
    await judged(placeAt("console"), async (userId) => {
      asked.push(userId);
      return false;
    });
    expect(asked).toEqual([PEOPLE.other]);
  });

  test("calls no one to a request they may not answer", async () => {
    const people = Object.values(CAST).map((person, i) => ({
      userId: `person-${i}`,
      ...person,
    }));
    const called = await approvers.approversOf(
      placeAt("console"),
      people,
      everyoneIn,
      async (userId) => userId !== "person-0",
    );
    // The first goes on with it, as a team member; the last only views it.
    expect(called.map(({ userId }) => userId)).toEqual([
      "person-0",
      "person-1",
      "person-2",
    ]);
  });
});

describe("work moved to a code channel", () => {
  const CODE = {
    conversationId: "conv-2",
    agentId: AGENT,
    channelId: "C0CODE",
    openedFromChannelId: "C0PRIV",
  };
  const says = (of: Record<string, AnswerMembership>) => ({
    ...everyoneIn,
    answerMembership: async (input: { channelId: string }) =>
      of[input.channelId] ?? "not_member",
  });
  const judged = (
    place: ApprovalPlace,
    who: Who,
    of: Record<string, AnswerMembership>,
  ) =>
    approval(
      { ...placeAt(place), channels: [...placeAt(place).channels, CODE] },
      {
        userId: PEOPLE[who],
        role: ROLES[who],
        relationToAgent: async () => (who === "agentAdmin" ? "manager" : null),
      },
      says(of),
    );

  test("is answered by whom the table names, in both channels as they press, wherever it was asked", async () => {
    for (const [place, who] of [
      ["private_channel", "requester"],
      ["private_channel", "manager"],
      ["public_channel", "requester"],
      ["console", "manager"],
      ["scheduled", "agentAdmin"],
    ] as const) {
      const of = (origin: AnswerMembership, code: AnswerMembership) =>
        judged(place, who, { C0PRIV: origin, C0CODE: code });
      expect(await of("member", "member")).toBe("ok");
      for (const code of ["not_member", "unconfirmed", "unknowable"] as const) {
        expect(await of("member", code)).toBe("code_channel_only");
        expect(await of(code, "member")).toBe("role");
        expect(await of(code, code)).toBe("role");
      }
    }
  });

  test("whoever the table does not name is not sent to the code channel for it", async () => {
    for (const code of ["member", "not_member"] as const) {
      expect(
        await judged("private_channel", "other", {
          C0PRIV: "member",
          C0CODE: code,
        }),
      ).toBe("role");
    }
  });
});

describe("a session in more than one private channel", () => {
  // One private channel per answer, in the order given, asked of `who`.
  const acrossAs = (
    who: Who,
    got: readonly (AnswerMembership | Promise<AnswerMembership>)[],
  ) => {
    const ids = got.map((_, i) => `C0PRIV${i}`);
    const place: RequestPlace = {
      ...placeAt("private_channel"),
      channels: ids.map((channelId) => ({
        conversationId: channelId,
        agentId: AGENT,
        channelId,
      })),
    };
    const check: ChannelMemberCheckable = {
      ...everyoneIn,
      async answerMembership(input) {
        const answer = got[ids.indexOf(input.channelId)];
        if (answer === undefined) throw new Error(input.channelId);
        return answer;
      },
    };
    return {
      mayAnswerNow: () => answers("private_channel", who, check, place),
      waits: () => anyApprover(place, [candidate(who)], check),
    };
  };
  const across = (...got: (AnswerMembership | Promise<AnswerMembership>)[]) =>
    acrossAs("requester", got);

  // answers: may answer now. waits: the registration has someone to wait on.
  test.each<[AnswerMembership[], boolean, boolean]>([
    [["member", "unconfirmed"], false, true],
  ])(
    "%j, in either order: answers %p, waits %p",
    async (got, answered, waited) => {
      for (const session of [across(...got), across(...[...got].reverse())]) {
        expect(await session.mayAnswerNow()).toBe(answered);
        expect(await session.waits()).toBe(waited);
      }
    },
  );

  test("in any order, an approver the table names answers only as a member of every channel, and the request waits on them only while no channel says not_member or unknowable", async () => {
    const MEMBERSHIPS: AnswerMembership[] = [
      "member",
      "not_member",
      "unconfirmed",
      "unknowable",
    ];
    type Input = [
      who: Who,
      got: AnswerMembership[],
      order: number[],
      // [answers, waits], written out for an example.
      expected: [boolean, boolean] | undefined,
    ];
    const example = (
      got: AnswerMembership[],
      answered: boolean,
      waited: boolean,
    ): Input => ["requester", got, [4, 3, 2, 1, 0], [answered, waited]];
    await assertProperty(
      fc.asyncProperty(
        fc.constantFrom<Who>("requester", "manager", "agentAdmin", "other"),
        fc.array(fc.constantFrom(...MEMBERSHIPS), {
          minLength: 0,
          maxLength: 5,
        }),
        fc.array(fc.nat({ max: 99 }), { minLength: 5, maxLength: 5 }),
        fc.constant<[boolean, boolean] | undefined>(undefined),
        async (who, got, order, expected) => {
          // The table names all but `other` in a private channel; with no
          // channel to be in, nobody passes.
          const named = who !== "other" && got.length > 0;
          const answered = named && got.every((m) => m === "member");
          const waited =
            named && got.every((m) => m === "member" || m === "unconfirmed");
          if (expected !== undefined) {
            expect([answered, waited]).toEqual(expected);
          }
          const shuffled = got
            .map((m, i) => ({ m, key: order[i] ?? 0 }))
            .sort((a, b) => a.key - b.key)
            .map(({ m }) => m);
          for (const asked of [got, [...got].reverse(), shuffled]) {
            const session = acrossAs(who, asked);
            expect(await session.mayAnswerNow()).toBe(answered);
            expect(await session.waits()).toBe(waited);
          }
        },
      ),
      {
        examples: [
          example([], false, false),
          example(["member", "member"], true, true),
          example(["member", "not_member"], false, false),
          example(["member", "unknowable"], false, false),
          example(["not_member", "not_member"], false, false),
          example(["not_member", "unconfirmed"], false, false),
          example(["not_member", "unknowable"], false, false),
          example(["unconfirmed", "unconfirmed"], false, true),
          example(["unconfirmed", "unknowable"], false, false),
          example(["unknowable", "unknowable"], false, false),
          example(["member", "member", "not_member"], false, false),
        ],
      },
    );
  });

  test("the verdict comes after every channel has answered, even once one has refused", async () => {
    for (const refusal of ["not_member", "unknowable"] as const) {
      const held = Promise.withResolvers<AnswerMembership>();
      let settled = false;
      const verdict = across(refusal, held.promise)
        .mayAnswerNow()
        .finally(() => {
          settled = true;
        });
      await Bun.sleep(0);
      expect(settled).toBe(false);
      held.resolve("member");
      expect(await verdict).toBe(false);
    }
  });
});

describe("whether anyone may answer, before the turn waits", () => {
  test("no one named by the table: nobody to wait on", async () => {
    expect(await anyApprover(placeAt("console"), [], everyoneIn)).toBe(false);
    // A DM whose requester is gone has only managers left, who do not answer it.
    expect(
      await anyApprover(
        placeAt("dm"),
        [candidate("manager"), candidate("agentAdmin")],
        everyoneIn,
      ),
    ).toBe(false);
    expect(
      await anyApprover(
        placeAt("scheduled"),
        [candidate("manager"), candidate("requester")],
        everyoneIn,
      ),
    ).toBe(false);
    expect(
      await anyApprover(
        placeAt("private_channel"),
        [candidate("manager"), candidate("requester")],
        nobodyIn,
      ),
    ).toBe(false);
  });

  test("someone named, in the channel where it must be", async () => {
    expect(
      await anyApprover(placeAt("console"), [candidate("manager")], nobodyIn),
    ).toBe(true);
    expect(
      await anyApprover(
        placeAt("private_channel"),
        [candidate("other"), candidate("agentAdmin")],
        members((userId) =>
          userId === PEOPLE.agentAdmin ? "member" : "not_member",
        ),
      ),
    ).toBe(true);
  });

  test("a membership Slack cannot tell now counts, so a Slack outage refuses no tool; the answer is judged again", async () => {
    for (const check of [
      members(() => "unconfirmed"),
      answering(() => "unconfirmed"),
    ]) {
      expect(
        await anyApprover(
          placeAt("private_channel"),
          [candidate("requester")],
          check,
        ),
      ).toBe(true);
      expect(await answers("private_channel", "requester", check)).toBe(false);
    }
  });

  test("only approvers who cannot answer, and will not by waiting: nobody to wait on", async () => {
    const unlinked = answering(() => "unknowable");
    expect(
      await anyApprover(
        placeAt("private_channel"),
        [candidate("manager"), candidate("agentAdmin")],
        unlinked,
      ),
    ).toBe(false);
    // No member check at all: no one can ever be confirmed.
    expect(
      await anyApprover(
        placeAt("private_channel"),
        [candidate("requester")],
        undefined,
      ),
    ).toBe(false);
    // Unlinked people and people out of the channel together.
    expect(
      await anyApprover(
        placeAt("private_channel"),
        [candidate("manager"), candidate("requester")],
        answering((userId) =>
          userId === PEOPLE.manager ? "unknowable" : "not_member",
        ),
      ),
    ).toBe(false);
    for (const who of ["requester", "manager", "agentAdmin"] as const) {
      expect(await answers("private_channel", who, unlinked)).toBe(false);
    }
  });

  test("one approver in the channel, or one Slack cannot tell about now, beside unlinked ones: the request waits", async () => {
    const people = [candidate("manager"), candidate("agentAdmin")];
    expect(
      await anyApprover(
        placeAt("private_channel"),
        people,
        answering((userId) =>
          userId === PEOPLE.agentAdmin ? "member" : "unknowable",
        ),
      ),
    ).toBe(true);
    expect(
      await anyApprover(
        placeAt("private_channel"),
        people,
        answering((userId) =>
          userId === PEOPLE.agentAdmin ? "unconfirmed" : "unknowable",
        ),
      ),
    ).toBe(true);
  });

  test("in a public channel, someone of the agent's team answers and a member who only uses it does not", async () => {
    const as = (agentRelation: ApproverCandidate["agentRelation"]) =>
      anyApprover(
        placeAt("public_channel"),
        [{ userId: PEOPLE.other, role: "member", agentRelation }],
        everyoneIn,
      );
    expect(await as("manager")).toBe(true);
    expect(await as("team_member")).toBe(true);
    expect(await as("member")).toBe(false);
  });

  test("an unknown settles it: Slack is not asked about the batches after", async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({
      userId: `019a0000-0000-7000-8000-0000000002${String(i).padStart(2, "0")}`,
      role: "owner" as const,
      agentRelation: null,
    }));
    const asked: string[] = [];
    const slow: ChannelMemberCheckable = {
      ...answering(() => "unconfirmed"),
      async answerMembership(input) {
        asked.push(input.userId);
        return "unconfirmed";
      },
    };
    expect(await anyApprover(placeAt("private_channel"), many, slow)).toBe(
      true,
    );
    expect(asked).toHaveLength(8);
  });

  test("more than one batch: an unknown early and nothing after still waits; a yes late is found", async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({
      userId: `019a0000-0000-7000-8000-0000000001${String(i).padStart(2, "0")}`,
      role: "owner" as const,
      agentRelation: null,
    }));
    const first = many[0]?.userId;
    const last = many.at(-1)?.userId;
    expect(
      await anyApprover(
        placeAt("private_channel"),
        many,
        answering((userId) =>
          userId === first ? "unconfirmed" : "unknowable",
        ),
      ),
    ).toBe(true);
    expect(
      await anyApprover(
        placeAt("private_channel"),
        many,
        answering((userId) => (userId === last ? "member" : "unknowable")),
      ),
    ).toBe(true);
    expect(
      await anyApprover(
        placeAt("private_channel"),
        many,
        answering(() => "unknowable"),
      ),
    ).toBe(false);
  });

  test("elsewhere no channel is asked: a public channel, a DM, the console and the API judge as before", async () => {
    let asked = 0;
    const counted = (answer: AnswerMembership): ChannelMemberCheckable => {
      const inner = answering(() => answer);
      return {
        ...inner,
        async membership(input) {
          asked += 1;
          return inner.membership(input);
        },
        async answerMembership() {
          asked += 1;
          return answer;
        },
      };
    };
    for (const answer of ["unknowable", "unconfirmed", "not_member"] as const) {
      const check = counted(answer);
      for (const place of ["public_channel", "console", "api"] as const) {
        expect(
          await anyApprover(placeAt(place), [candidate("manager")], check),
        ).toBe(true);
        expect(await answers(place, "manager", check)).toBe(true);
        expect(
          await anyApprover(placeAt(place), [candidate("other")], check),
        ).toBe(false);
      }
      expect(
        await anyApprover(placeAt("dm"), [candidate("requester")], check),
      ).toBe(true);
      expect(
        await anyApprover(placeAt("dm"), [candidate("manager")], check),
      ).toBe(false);
      expect(await answers("dm", "requester", check)).toBe(true);
    }
    expect(asked).toBe(0);
  });

  test("a turn the store cannot place, or one from before workspaces, is left to the registration", async () => {
    const none = (at: RequestPlace | null, people: ApproverCandidate[]) =>
      turnNoApprover(
        {
          sessions: {
            turnPlace: async () => at,
            approverCandidatePages: async function* () {
              yield people;
            },
            guestsAlone: async () => false,
          },
          outsiders: {
            setting: { enabled: async () => false },
            linked: undefined,
          },
        },
        { sessionId: "s", attemptId: "a", turnId: "1", kind: "permission" },
      );
    const console = placeAt("console");
    expect(await none(null, [])).toBeNull();
    expect(await none({ ...console, workspaceId: null }, [])).toBeNull();
    expect(await none(console, [])).toEqual({ place: console.place });
    expect(await none(console, [candidate("requester")])).toBeNull();
  });
});
