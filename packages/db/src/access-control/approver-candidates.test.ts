import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ApproverCandidate,
  approves,
  type Caller,
  type ChannelMemberCheckable,
  type RequestPlace,
  turnNoApprover,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  memberships,
  memberTeamMembers,
  users,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { idOf, person } from "../testing/people.ts";
import { approverCandidatePages } from "./approver-candidates.ts";
import { createPostgresOutsiderReads } from "./linked-slack-accounts.ts";
import { lockApprover, lockRequester } from "./requester-locks.ts";
import { createPostgresSessionShareStore } from "./session-shares.ts";

/**
 * Everyone the approver table could name is read, a page at a time, however
 * big the agent's managing team: none is left out for coming late in order.
 */

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});
afterAll(async () => {
  await client.close();
});

async function members(workspaceId: string, count: number, role = "member") {
  const ids = Array.from({ length: count }, () => randomUUID());
  await db.insert(users).values(
    ids.map((id) => ({
      id,
      email: `${id}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: role,
    })),
  );
  await db.insert(memberships).values(
    ids.map((userId) => ({
      workspaceId,
      userId,
      role: role as "member" | "owner",
    })),
  );
  return ids;
}

/**
 * A workspace with an owner and an agent its managing team of `size`
 * members administers, with no manager row of its own; the team in user id
 * order.
 */
async function world(size: number) {
  const workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  const [owner = ""] = await members(workspaceId, 1, "owner");
  const team = (await members(workspaceId, size)).sort();
  const teamId = await fixtureTeam(db, workspaceId);
  await db.insert(memberTeamMembers).values(
    team.map((userId) => ({
      id: randomUUID(),
      workspaceId,
      role: "manager",
      teamId,
      userId,
    })),
  );
  const id = randomUUID();
  const agentId = await fixtureAgent(db, {
    id,
    workspaceId,
    managingTeamId: teamId,
    slug: `a-${id.slice(0, 8)}`,
    name: "agent",
  });
  return { workspaceId, agentId, owner, team, teamId };
}

test("[보안] the candidates are those the answer and its write let answer, and no one else", async () => {
  const w = await world(1);
  const cast: Record<string, Caller> = {};
  for (const [name, role] of [
    ["owner", "owner"],
    ["team manager", "member"],
    ["team member", "member"],
    ["requester", "member"],
    ["member", "member"],
    ["owner off the workspace", "owner"],
    ["owner whose account is off", "owner"],
    ["team manager off the workspace", "member"],
  ] as const) {
    cast[name] = await person(db, w.workspaceId, role);
  }
  const id = (name: string) => idOf(cast[name] as Caller);
  for (const [name, role] of [
    ["team manager", "manager"],
    ["team member", "member"],
    ["team manager off the workspace", "manager"],
  ] as const) {
    await db.insert(memberTeamMembers).values({
      id: randomUUID(),
      workspaceId: w.workspaceId,
      role,
      teamId: w.teamId,
      userId: id(name),
    });
  }
  const off = { disabledAt: new Date() };
  for (const name of [
    "owner off the workspace",
    "team manager off the workspace",
  ]) {
    await db
      .update(memberships)
      .set(off)
      .where(eq(memberships.userId, id(name)));
  }
  await db
    .update(users)
    .set(off)
    .where(eq(users.id, id("owner whose account is off")));

  const at: RequestPlace = {
    workspaceId: w.workspaceId,
    agentId: w.agentId,
    place: "console",
    requesterUserId: id("requester"),
    channels: [],
  };
  const found = new Map<string, ApproverCandidate>();
  for await (const page of approverCandidatePages(
    db,
    w.workspaceId,
    w.agentId,
    at.requesterUserId,
  )) {
    for (const candidate of page) found.set(candidate.userId, candidate);
  }
  const judged = {
    found: [] as string[],
    answers: [] as string[],
    writes: [] as string[],
  };
  for (const [name, who] of Object.entries(cast)) {
    const candidate = found.get(idOf(who));
    if (candidate !== undefined) {
      judged.found.push(name);
      const { userId, role, agentRelation } = candidate;
      const relationToAgent = async () => agentRelation;
      const who = { userId, role, relationToAgent };
      if (await approves(at, who, undefined, async () => false)) {
        judged.answers.push(name);
      }
    }
    const locked = await db.transaction(async (tx) => {
      const requester = await lockRequester(
        tx as unknown as Database,
        who,
        "sessions:approve",
      );
      return requester === null
        ? "gone"
        : lockApprover(
            tx as unknown as Database,
            who,
            requester,
            randomUUID(),
            at,
          );
    });
    if (locked === "ok") judged.writes.push(name);
  }
  const may = ["owner", "team manager", "team member", "requester"];
  expect(judged).toEqual({ found: may, answers: may, writes: may });
});

describe("the candidates' pages", () => {
  test("the requester heads the first page, the rest follow by user id: each candidate once, none left out", async () => {
    const w = await world(6);
    const everyone = [w.owner, ...w.team].sort();
    // The last by user id asks, so heading the first page is the order's.
    const requester = everyone.at(-1) ?? "";
    const expected = [requester, ...everyone.slice(0, -1)];
    for (const pageSize of [1, 2, 4]) {
      const pages: string[][] = [];
      for await (const page of approverCandidatePages(
        db,
        w.workspaceId,
        w.agentId,
        requester,
        pageSize,
      )) {
        pages.push(page.map((candidate) => candidate.userId));
      }
      expect(pages[0]?.[0]).toBe(requester);
      expect(pages.flat()).toEqual(expected);
      expect(pages.map((page) => page.length)).toEqual(
        Array.from({ length: Math.ceil(7 / pageSize) }, (_, index) =>
          Math.min(pageSize, 7 - index * pageSize),
        ),
      );
    }
  });

  test("with no requester, by user id alone across pages", async () => {
    const w = await world(4);
    const pages: string[][] = [];
    for await (const page of approverCandidatePages(
      db,
      w.workspaceId,
      w.agentId,
      null,
      2,
    )) {
      pages.push(page.map((candidate) => candidate.userId));
    }
    expect(pages.flat()).toEqual([w.owner, ...w.team].sort());
    expect(pages.map((page) => page.length)).toEqual([2, 2, 1]);
  });
});

test("a request in a session kept private waits for whoever took it over, not for who asked for the turn", async () => {
  const w = await world(1);
  // Members the pages name for no other reason.
  const [holder = "", asker = ""] = await members(w.workspaceId, 2);
  const waits = async (holderUserId: string | null) => {
    const verdict = await turnNoApprover(
      {
        sessions: {
          ...createPostgresSessionShareStore(db),
          turnPlace: async () => ({
            workspaceId: w.workspaceId,
            agentId: w.agentId,
            place: "private_session",
            requesterUserId: asker,
            holderUserId,
            channels: [],
          }),
        },
        outsiders: createPostgresOutsiderReads(db),
      },
      {
        sessionId: randomUUID(),
        attemptId: "attempt-1",
        turnId: "1",
        kind: "permission",
      },
    );
    return verdict === null;
  };
  expect(await waits(holder)).toBe(true);
  expect(await waits(null)).toBe(false);
});

describe("a request in a private channel, with no requester", () => {
  test("a managing team of 501 where only the last by user id is in the channel: someone may answer, so it is not refused", async () => {
    const w = await world(501);
    const inChannel = w.team.at(-1) ?? "";
    const at: RequestPlace = {
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      place: "private_channel",
      requesterUserId: null,
      channels: [
        {
          conversationId: randomUUID(),
          agentId: w.agentId,
          channelId: "C0CHAN",
        },
      ],
    };
    const asked: string[] = [];
    const channel = (userId: string) => {
      asked.push(userId);
      return userId === inChannel ? "member" : "not_member";
    };
    const channelMembers: ChannelMemberCheckable = {
      isMember: async (input) => channel(input.userId) === "member",
      membership: async (input) => channel(input.userId),
      cachedMembership: async (input) => channel(input.userId),
      answerMembership: async (input) => channel(input.userId),
    };
    const verdict = await turnNoApprover(
      {
        sessions: {
          ...createPostgresSessionShareStore(db),
          turnPlace: async () => at,
        },
        channelMembers,
        outsiders: createPostgresOutsiderReads(db),
      },
      {
        sessionId: randomUUID(),
        attemptId: "attempt-1",
        turnId: "1",
        kind: "permission",
      },
    );
    expect(verdict).toBeNull();
    expect(asked).toContain(inChannel);
  });
});
