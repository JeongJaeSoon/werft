import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { PushRoot } from "@werft-ai/contracts";
import {
  type AuthorStanding,
  attemptRequesterRefusal,
  type PostWriter,
  SOURCE_SET_LIMIT,
  type StoredSourceSet,
  type WrittenPost,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationReadToolStore } from "../conversations/conversation-read-tools.ts";
import { createPostgresSessionUnitOfWork } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agents,
  installationConfig,
  linkedAccounts,
  sessions,
  turns,
} from "../schema.ts";
import * as requesters from "../sessions/attempt-requesters.ts";
import { memoryAccessSince } from "../sessions/memory-turns.ts";
import { markPostAuthorsSince } from "../sessions/post-authors-since.ts";
import { idOf, person, teamPerson } from "../testing/people.ts";
import {
  SECOND_TS,
  SLACK_CHANNEL,
  SLACK_TEAM,
  type SlackAcceptanceStage,
  slackAcceptanceStage,
  slackOriginAt,
  slackPlaceAt,
  slackReply,
  slackStart,
  slackTask,
  slackTaskOrigin,
  THIRD_TS,
} from "../testing/slack-acceptance.ts";
import { slackSessionPlaceParticipation } from "./session-slack-place.ts";

// Every way a post of the channel reaches a turn beside the requester's own,
// by everyone who may have written it, and what the turn's two judgments say:
// whether its tools are lent credentials (`outside`), and how the agent's
// memory reaches it. `tests/turn-post-ways.test.ts` names the way of each
// place in the code that hands posts on.

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(() => client.close());

const WRITER = "U0WRITER";
const TEAMLESS = "U0TEAMLESS";
const ELSEWHERE = "U0ELSEWHERE";
const AGENT_BOT = "U0AGENT";

/**
 * The stage with memory on, in a channel only members read, its requester a
 * member as Slack said. Beside them a second person of the agent's team, a
 * member of the workspace on no team of the agent's, and the agent's own bot.
 */
async function stage(): Promise<SlackAcceptanceStage> {
  const s = await slackAcceptanceStage(db);
  const { workspaceId, agentId, installationId, bindingId } = s;
  await db
    .update(agents)
    .set({ memoryAccess: "read_write" })
    .where(eq(agents.id, agentId));
  await db.execute(sql`
    UPDATE slack_installations SET status = 'verified', verified_at = now(),
      bot_user_id = ${AGENT_BOT}
    WHERE id = ${installationId}`);
  await db.execute(sql`
    UPDATE surface_bindings SET external_shared = false, external_shared_at = now()
    WHERE id = ${bindingId}`);
  await db.execute(sql`
    INSERT INTO slack_channel_member_cache (installation_id, channel_id, member_ids, fetched_at)
    VALUES (${installationId}, ${SLACK_CHANNEL}, ARRAY[${WRITER}], now())`);
  await db.execute(sql`
    INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind, seen_at)
    VALUES (${installationId}, ${WRITER}, 'member', now())`);
  await db.execute(sql`
    INSERT INTO slack_people_reads (installation_id, read_at)
    VALUES (${installationId}, now())`);
  await db.execute(sql`
    INSERT INTO agent_identities (id, workspace_id, agent_id, provider,
      external_principal_id, installation_id, credential_ref)
    VALUES (${randomUUID()}::uuid, ${workspaceId}::uuid, ${agentId}::uuid,
      'slack_bot', ${AGENT_BOT}, ${installationId}::uuid, 'slack-bot')`);
  // A Slack account is one workspace's: the scene before gives them up.
  await db
    .delete(linkedAccounts)
    .where(
      inArray(linkedAccounts.externalUserId, [WRITER, TEAMLESS, ELSEWHERE]),
    );
  for (const [externalUserId, externalTenant, userId] of [
    [WRITER, SLACK_TEAM, await teamPerson(db, workspaceId)],
    [TEAMLESS, SLACK_TEAM, idOf(await person(db, workspaceId, "member"))],
    [ELSEWHERE, "T0OTHER", await teamPerson(db, workspaceId)],
  ] as const) {
    await db.insert(linkedAccounts).values({
      id: randomUUID(),
      workspaceId,
      userId,
      provider: "slack",
      externalTenant,
      externalUserId,
      verifiedVia: "slack_oidc",
      verifiedAt: new Date(),
    });
  }
  if (!s.caller.actor) throw new Error("no actor");
  return {
    ...s,
    caller: {
      ...s.caller,
      actor: { ...s.caller.actor, slackUserKind: "member" },
      subject: {
        ...s.caller.subject,
        surface: {
          kind: "slack",
          channel_id: SLACK_CHANNEL,
          slack_user_kind: "member",
        },
      },
    },
  };
}

/** Who wrote the other post, and what Slack says of them as a turn takes it. */
type Author = { writer: PostWriter; standing?: AuthorStanding["standing"] };

const slackUser = (
  id: string,
  standing?: AuthorStanding["standing"],
): Author => ({
  writer: { kind: "slack_user", id },
  ...(standing === undefined ? {} : { standing }),
});
const bot = (standing: AuthorStanding["standing"]): Author => ({
  writer: { kind: "bot", id: "B0OTHER" },
  standing,
});

const AUTHORS: Record<
  string,
  Author & { outside: boolean; memory: "read_write" | "off" }
> = {
  "a member of the agent's team": {
    ...slackUser(WRITER, "member"),
    outside: false,
    memory: "read_write",
  },
  "a member on another team": {
    ...slackUser(TEAMLESS, "member"),
    outside: false,
    memory: "off",
  },
  "a member whose id is linked for another Slack team alone": {
    ...slackUser(ELSEWHERE, "member"),
    outside: false,
    memory: "off",
  },
  // An account linked as a member's, and a guest in Slack since.
  "one Slack now says is a guest": {
    ...slackUser(WRITER, "guest"),
    outside: true,
    memory: "off",
  },
  "another organization's person": {
    ...slackUser(WRITER, "external"),
    outside: true,
    memory: "off",
  },
  "one Slack did not answer about": {
    ...slackUser(WRITER),
    outside: true,
    memory: "off",
  },
  "nobody that could be told": {
    writer: { kind: "unknown" },
    outside: true,
    memory: "off",
  },
  "a bot of the workspace": {
    ...bot("member"),
    outside: false,
    memory: "off",
  },
  "another organization's bot": {
    ...bot("external"),
    outside: true,
    memory: "off",
  },
  "the agent itself": {
    writer: { kind: "bot", id: "B0AGENT", userId: AGENT_BOT },
    outside: false,
    memory: "read_write",
  },
};

const place = {
  teamId: SLACK_TEAM,
  channelId: SLACK_CHANNEL,
  ts: THIRD_TS,
};
const other = slackPlaceAt(THIRD_TS);

const standingsOf = ({ writer, standing }: Author): AuthorStanding[] =>
  standing === undefined || writer.kind === "unknown"
    ? []
    : [{ kind: writer.kind, teamId: SLACK_TEAM, id: writer.id, standing }];

type Turn = { sessionId: string; sequence: number };

async function started(input: ReturnType<typeof slackStart>): Promise<Turn> {
  const made =
    await createPostgresSessionUnitOfWork(db).acceptInputAtomic(input);
  if (made.outcome !== "accepted") throw new Error(made.outcome);
  return { sessionId: made.response.session_id, sequence: 1 };
}

async function appended(
  s: SlackAcceptanceStage,
  sessionId: string,
  origin: Parameters<typeof slackOriginAt>[1],
  ts = SECOND_TS,
): Promise<Turn> {
  const added = await createPostgresSessionUnitOfWork(db).appendInputAtomic(
    slackReply(s, sessionId, {
      idempotencyKey: `${SLACK_TEAM}:${SLACK_CHANNEL}:${ts}`,
      origin: slackOriginAt(ts, origin),
    }),
  );
  if (added.outcome !== "accepted") throw new Error(added.outcome);
  return { sessionId, sequence: Number(added.response.turn_id) };
}

const task = (
  s: SlackAcceptanceStage,
  sources: StoredSourceSet,
  author: Author,
) =>
  started(
    slackStart(s, {
      task: slackTask(),
      origin: slackTaskOrigin(s, sources, standingsOf(author)),
    }),
  );

/** The other post as a read tool of a conversation turn kept it. */
async function readByConversation(s: SlackAcceptanceStage, author: Author) {
  const turnId = randomUUID();
  await db.insert(schema.conversationTurns).values({
    id: turnId as never,
    workspaceId: s.workspaceId,
    agentId: s.agentId,
    conversationId: s.conversationId,
    topicId: s.topicId,
    origin: "m2",
    state: "running",
    requesterKind: "slack_user",
    requesterId: "U0ASKER",
  });
  const written: WrittenPost[] = [{ place, writer: author.writer }];
  expect(
    await createPostgresConversationReadToolStore(db).addDirectSources(
      turnId as never,
      [{ inputId: null, place }],
      written,
    ),
  ).toBe(true);
}

/** The post as one a turn takes beside its own: a reply M1 judges as context. */
const together = (s: SlackAcceptanceStage, { writer }: Author) => ({
  topic: {
    topicId: s.topicId,
    engagement: "bound" as const,
    carried:
      writer.kind === "slack_user"
        ? [
            {
              ts: THIRD_TS,
              requester: { kind: "slack_user" as const, id: writer.id },
              inboundEventId: null,
            },
          ]
        : [],
  },
});

const taken = (s: SlackAcceptanceStage, author: Author) => ({
  ...together(s, author),
  written: [{ place, writer: author.writer }],
  sources: { direct: [other], inherited: [] },
  standings: standingsOf(author),
});

/** A turn that takes up again the one that was cut off with the post. */
const again =
  (reason: "retry" | "continuation") =>
  async (s: SlackAcceptanceStage, author: Author): Promise<Turn> => {
    const { sessionId } = await started(slackStart(s));
    const cut = await appended(s, sessionId, taken(s, author));
    const [row] = await db
      .select()
      .from(turns)
      .where(
        and(eq(turns.sessionId, sessionId), eq(turns.sequence, cut.sequence)),
      );
    if (row === undefined) throw new Error("no cut-off turn");
    const { id: _, ...rest } = row;
    await db.insert(turns).values({
      ...rest,
      sequence: cut.sequence + 1,
      textAuthors: [],
      prependedTurn: cut.sequence,
      prependSkipReason: reason,
    });
    return { sessionId, sequence: cut.sequence + 1 };
  };

const WAYS: Record<
  string,
  (s: SlackAcceptanceStage, author: Author) => Promise<Turn>
> = {
  "a reply taken together with the turn's own": async (s, author) => {
    const { sessionId } = await started(slackStart(s));
    return appended(s, sessionId, taken(s, author));
  },
  "a post the conversation read before it opened the task": async (
    s,
    author,
  ) => {
    await readByConversation(s, author);
    return task(s, { direct: [other], inherited: [] }, author);
  },
  "a post under what the conversation read before it opened the task": async (
    s,
    author,
  ) => {
    await readByConversation(s, author);
    return task(s, { direct: [], inherited: [other] }, author);
  },
  "a post the conversation read before it handed the request on": async (
    s,
    author,
  ) => {
    await readByConversation(s, author);
    const { sessionId } = await started(slackStart(s));
    return appended(s, sessionId, {
      topic: { topicId: s.topicId, engagement: "bound" },
      sources: { direct: [other], inherited: [] },
      standings: standingsOf(author),
    });
  },
  "a post given to a cut-off turn the platform runs again": again("retry"),
  "a post given to a cut-off turn a person continues": again("continuation"),
};

async function rowOf({ sessionId, sequence }: Turn) {
  const [turn] = await db
    .select()
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)));
  if (turn === undefined) throw new Error("no turn");
  return turn;
}

async function judged(at: Turn) {
  const turn = await rowOf(at);
  return {
    outside: await requesters.turnAskedFromOutside(db, turn),
    memory: await memoryAccessSince(
      db,
      at.sessionId,
      at.sequence,
      slackSessionPlaceParticipation,
    ),
  };
}

test("a request alone is judged by who asked", async () => {
  const s = await stage();
  const at = await started(slackStart(s));
  expect((await rowOf(at)).textAuthors).toEqual([]);
  expect(await judged(at)).toEqual({ outside: false, memory: "read_write" });
});

for (const [who, { outside, memory, ...author }] of Object.entries(AUTHORS)) {
  describe(`a post by ${who}`, () => {
    for (const [way, open] of Object.entries(WAYS)) {
      test(way, async () => {
        const at = await open(await stage(), author);
        expect(await judged(at)).toEqual({ outside, memory });
      });
    }
  });
}

test("a run is refused for who took part while Slack has not said what a post's writer is, and the next one asks anew", async () => {
  const s = await stage();
  const { sessionId } = await started(slackStart(s));
  const refusalOf = async (at: Turn) => {
    const attemptId = randomUUID();
    await db
      .update(turns)
      .set({ status: "running", attemptId, startedAt: new Date() })
      .where(eq(turns.id, (await rowOf(at)).id));
    return attemptRequesterRefusal(
      await requesters.attemptRequestersOf(db, { sessionId, attemptId }),
      { connecting: false },
    );
  };
  const handedOn = (ts: string, author: Author) =>
    appended(
      s,
      sessionId,
      {
        topic: { topicId: s.topicId, engagement: "bound" },
        sources: { direct: [other], inherited: [] },
        standings: standingsOf(author),
      },
      ts,
    );
  await readByConversation(s, slackUser(WRITER));
  const unanswered = await handedOn(SECOND_TS, slackUser(WRITER));
  expect(await refusalOf(unanswered)).toBe("attempt_outside_requester");
  const answered = await handedOn(
    "1792800000.000400",
    slackUser(WRITER, "member"),
  );
  expect(await refusalOf(answered)).toBeNull();
});

test.each([
  ["guest", "session_outside"],
  ["member", "inside"],
] as const)(
  "a turn the agent goes on to by itself counts who wrote what the session's earlier turns were given: a %s",
  async (standing, attemptRequesters) => {
    const s = await stage();
    const { sessionId } = await started(slackStart(s));
    const given = await appended(
      s,
      sessionId,
      taken(s, slackUser(WRITER, standing)),
    );
    const ran = { attemptId: randomUUID(), startedAt: new Date() };
    await db
      .update(turns)
      .set({ ...ran, status: "completed" })
      .where(eq(turns.id, (await rowOf(given)).id));
    const { id: _, ...first } = await rowOf({ sessionId, sequence: 1 });
    const root = {
      requester_kind: first.requesterKind,
      requester_id: first.requesterId,
      requester_auth: first.requesterAuth,
    } as PushRoot;
    const attemptId = randomUUID();
    await db.insert(turns).values({
      ...first,
      sequence: 3,
      status: "running",
      attemptId,
      startedAt: new Date(),
      requesterKind: "agent",
      requesterId: s.agentId,
      requesterAuth: {
        method: "wait",
        wait_id: randomUUID(),
        root,
        carried_from: { turn: "1", reason: "wait" },
      },
    });
    expect(
      (await requesters.attemptRequestersOf(db, { sessionId, attemptId }))
        .attemptRequesters,
    ).toBe(attemptRequesters);
    expect(
      await requesters.carryingOnNeedsPerson(db, { sessionId, root }),
    ).toBe(standing === "guest");
  },
);

describe("a post whose writer an older release did not keep", () => {
  const WRITTEN = slackUser(WRITER, "guest");
  /** Reads the post as that release did: its sources alone. */
  const handed = async (s: SlackAcceptanceStage) => {
    const { sessionId } = await started(slackStart(s));
    return appended(s, sessionId, {
      ...together(s, WRITTEN),
      sources: { direct: [other], inherited: [] },
      standings: [],
    });
  };
  const sinceIs = async (at: Date | null) => {
    await db.delete(installationConfig);
    if (at === null) return;
    await markPostAuthorsSince(db);
    await db.update(installationConfig).set({ value: at.toISOString() });
  };
  const posted = Number(THIRD_TS) * 1000;

  test("is judged as that release did, before the time every writer is kept from and after", async () => {
    for (const since of [null, new Date(posted + 60_000)]) {
      await sinceIs(since);
      const at = await handed(await stage());
      expect(await judged(at)).toEqual({
        outside: false,
        memory: "read_write",
      });
      // A turn it wrote whole names nobody at all.
      await db
        .update(turns)
        .set({ textAuthors: null, createdAt: new Date(posted) })
        .where(eq(turns.id, (await rowOf(at)).id));
      expect(await judged(at)).toEqual({
        outside: false,
        memory: "read_write",
      });
    }
    await sinceIs(null);
  });

  test("is by nobody known once every writer is kept", async () => {
    await sinceIs(new Date(posted - 60_000));
    const at = await handed(await stage());
    expect(await judged(at)).toEqual({ outside: true, memory: "off" });
    await db
      .update(turns)
      .set({ textAuthors: null })
      .where(eq(turns.id, (await rowOf(at)).id));
    expect(await judged(at)).toEqual({ outside: true, memory: "off" });
    await sinceIs(null);
  });

  test("read again now with a writer nobody can tell, is by nobody known however old it is", async () => {
    await sinceIs(new Date(posted + 60_000));
    const s = await stage();
    const author: Author = { writer: { kind: "unknown" } };
    await readByConversation(s, author);
    const at = await task(s, { direct: [other], inherited: [] }, author);
    expect(await judged(at)).toEqual({ outside: true, memory: "off" });
    await sinceIs(null);
  });
});

test("members' turns stay open though the session's earlier turns read past what a source set holds", async () => {
  const s = await stage();
  const { sessionId } = await started(slackStart(s));
  await db
    .update(turns)
    .set({
      sources: {
        direct: Array.from({ length: SOURCE_SET_LIMIT }, (_, n) =>
          slackPlaceAt(`1.${String(n).padStart(6, "0")}`),
        ),
        inherited: [],
        overflow: true,
      },
    })
    .where(eq(turns.sessionId, sessionId));
  const at = await appended(
    s,
    sessionId,
    taken(s, slackUser(WRITER, "member")),
  );
  expect((await rowOf(at)).sources?.overflow).toBe(true);
  expect(await judged(at)).toEqual({ outside: false, memory: "read_write" });
});

test("what an earlier turn was given counts for a later one's memory, and not for its tools", async () => {
  const s = await stage();
  const { sessionId } = await started(slackStart(s));
  const guests = await appended(
    s,
    sessionId,
    taken(s, slackUser(WRITER, "guest")),
  );
  await db
    .update(turns)
    .set({ startedAt: new Date(), memoryAccess: "off", status: "completed" })
    .where(eq(turns.id, (await rowOf(guests)).id));
  await db
    .update(sessions)
    .set({ status: "idle" })
    .where(eq(sessions.id, sessionId));
  const { id: _, ...rest } = await rowOf({ sessionId, sequence: 1 });
  await db.insert(turns).values({ ...rest, sequence: 3 });
  expect((await judged({ sessionId, sequence: 3 })).outside).toBe(false);
  expect((await judged({ sessionId, sequence: 3 })).memory).not.toBe(
    "read_write",
  );
});
