import { describe, expect, test } from "bun:test";
import type { WorkspaceRole } from "@werft-ai/contracts";
import type {
  ApprovalPlace,
  ApproverCandidate,
  RequestPlace,
} from "../sessions/ports/session-share-store.ts";
import type {
  ChannelMemberCheckable,
  ChannelMembership,
} from "../surface/ports/channel-member-checkable.ts";
import {
  anyApprover,
  approverRule,
  approves,
  turnHasApprover,
} from "./approvers.ts";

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
  manager: "admin",
  agentAdmin: "member",
  other: "member",
};

const placeAt = (place: ApprovalPlace): RequestPlace => ({
  workspaceId: WORKSPACE,
  agentId: AGENT,
  place,
  requesterUserId: PEOPLE.requester,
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
});
const everyoneIn = members(() => "member");
const nobodyIn = members(() => "not_member");

const answers = (
  place: ApprovalPlace,
  who: Who,
  channelMembers: ChannelMemberCheckable | undefined = everyoneIn,
) =>
  approves(
    placeAt(place),
    {
      userId: PEOPLE[who],
      role: ROLES[who],
      isAgentAdmin: async () => who === "agentAdmin",
    },
    channelMembers,
  );

const candidate = (who: Who): ApproverCandidate => ({
  userId: PEOPLE[who],
  role: ROLES[who],
  agentAdmin: who === "agentAdmin",
});

describe("who answers a tool permission or question, by where it was asked", () => {
  // The owner's table: a public channel's other people only look; a private
  // channel's approvers must be in it; a DM is its requester's alone; a
  // scheduled run has no requester, so its agent's admins answer.
  const TABLE: Record<ApprovalPlace, Record<Who, boolean>> = {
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
            isAgentAdmin: async () => who === "agentAdmin",
          },
          undefined,
        ),
      ).toBe(false);
      // Elsewhere no channel is asked.
      expect(await answers("public_channel", who, nobodyIn)).toBe(true);
    }
  });

  test("the console tells the requester and a scheduled run its agent's admins", () => {
    expect(approverRule("console").notify).toBe("requester");
    expect(approverRule("scheduled").notify).toBe("agent_admins");
    expect(approverRule("public_channel").notify).toBeNull();
  });

  test("an agent's admin is asked about only where the table names them", async () => {
    let asked = 0;
    const person = {
      userId: PEOPLE.other,
      role: "member" as const,
      isAgentAdmin: async () => {
        asked += 1;
        return true;
      },
    };
    expect(await approves(placeAt("dm"), person, everyoneIn)).toBe(false);
    expect(asked).toBe(0);
    expect(await approves(placeAt("console"), person, everyoneIn)).toBe(true);
    expect(asked).toBe(1);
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

  test("a membership no one can confirm counts, so a Slack outage refuses no tool; the answer is judged again", async () => {
    expect(
      await anyApprover(
        placeAt("private_channel"),
        [candidate("requester")],
        members(() => "unconfirmed"),
      ),
    ).toBe(true);
    expect(
      await anyApprover(
        placeAt("private_channel"),
        [candidate("requester")],
        undefined,
      ),
    ).toBe(true);
    expect(
      await answers(
        "private_channel",
        "requester",
        members(() => "unconfirmed"),
      ),
    ).toBe(false);
  });

  test("a turn the store cannot place, or one from before workspaces, is left to the registration", async () => {
    const turn = { sessionId: "s", attemptId: "a", turnId: "1" };
    const store = (at: RequestPlace | null, people: ApproverCandidate[]) => ({
      turnPlace: async () => at,
      approverCandidates: async () => people,
    });
    expect(await turnHasApprover({ sessions: store(null, []) }, turn)).toBe(
      true,
    );
    expect(
      await turnHasApprover(
        { sessions: store({ ...placeAt("console"), workspaceId: null }, []) },
        turn,
      ),
    ).toBe(true);
    expect(
      await turnHasApprover({ sessions: store(placeAt("console"), []) }, turn),
    ).toBe(false);
    expect(
      await turnHasApprover(
        { sessions: store(placeAt("console"), [candidate("requester")]) },
        turn,
      ),
    ).toBe(true);
  });
});
