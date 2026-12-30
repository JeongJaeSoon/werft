import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  conversationInputIdSchema,
  conversationTurnIdSchema,
  type PushRoot,
} from "@werft-ai/contracts";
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
import { createPostgresChannelReadStore } from "../conversations/turn-channel-reads.ts";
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
import { memorySince } from "../sessions/memory-turns.ts";
import {
  markPostAuthorsSince,
  textAuthorsAgain,
} from "../sessions/post-authors-since.ts";
import { idOf, person, teamPerson } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import {
  FIRST_TS,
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
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import { slackSessionPlaceParticipation } from "./session-slack-place.ts";
import { recordSlackPostAuthors } from "./slack-post-authors.ts";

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
    memory: "read_write",
  },
  "a member whose id is linked for another Slack team alone": {
    ...slackUser(ELSEWHERE, "member"),
    outside: false,
    memory: "read_write",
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
    memory: "read_write",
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

async function conversationTurn(s: SlackAcceptanceStage) {
  const turnId = conversationTurnIdSchema.parse(randomUUID());
  await db.insert(schema.conversationTurns).values({
    id: turnId,
    workspaceId: s.workspaceId,
    agentId: s.agentId,
    conversationId: s.conversationId,
    topicId: s.topicId,
    origin: "m2",
    state: "running",
    requesterKind: "slack_user",
    requesterId: "U0ASKER",
  });
  return turnId;
}

/** The other post as a read tool of a conversation turn kept it. */
async function readByConversation(s: SlackAcceptanceStage, author: Author) {
  const turnId = await conversationTurn(s);
  const written: WrittenPost[] = [{ place, writer: author.writer }];
  expect(
    await createPostgresConversationReadToolStore(db).addDirectSources(
      turnId,
      [{ inputId: null, place }],
      written,
    ),
  ).toBe(true);
}

/**
 * A look-around run's session: no message is behind it. `restsOn`: those of
 * the posts read that its words rest on.
 */
const lookAround = (
  s: SlackAcceptanceStage,
  sources: StoredSourceSet,
  author: Author,
  restsOn: StoredSourceSet = { direct: [], inherited: [] },
) => {
  const { origin: _, ...start } = slackStart(s);
  return started({
    ...start,
    readBefore: { sources, standings: standingsOf(author), restsOn },
  });
};

/** The task a look-around run's proposal is started as, on its own card. */
const lookAroundTask = (
  s: SlackAcceptanceStage,
  sources: StoredSourceSet,
  author: Author,
  restsOn: StoredSourceSet | null = null,
) =>
  started(
    slackStart(s, {
      task: slackTask(),
      origin: slackTaskOrigin(s, restsOn, standingsOf(author)),
      readBefore: { sources, standings: standingsOf(author) },
    }),
  );

/** The task a web message's draft is started as: no Slack message is behind it. */
const webDraftTask = (
  s: SlackAcceptanceStage,
  sources: StoredSourceSet,
  author: Author,
) => {
  const inputId = conversationInputIdSchema.parse(randomUUID());
  const { origin: _, ...start } = slackStart(s, { task: slackTask() });
  return started({
    ...start,
    readBefore: {
      sources,
      standings: standingsOf(author),
      restsOn: sources,
      asked: { inputId, topicId: s.topicId },
    },
  });
};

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
  "a post read in a channel a look-around run watches, before its session":
    async (s, author) => {
      await readByConversation(s, author);
      const read = { direct: [other], inherited: [] };
      return lookAround(s, read, author, read);
    },
  "a post read in a channel a look-around run watches, before its proposal is started":
    async (s, author) => {
      await readByConversation(s, author);
      const read = { direct: [other], inherited: [] };
      return lookAroundTask(s, read, author, read);
    },
  "a post the conversation read before it drafted a web message's task": async (
    s,
    author,
  ) => {
    await readByConversation(s, author);
    return webDraftTask(s, { direct: [], inherited: [other] }, author);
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
    memory: (
      await memorySince(
        db,
        at.sessionId,
        at.sequence,
        slackSessionPlaceParticipation,
      )
    ).access,
  };
}

test("a request alone is judged by who asked", async () => {
  const s = await stage();
  const at = await started(slackStart(s));
  expect((await rowOf(at)).textAuthors).toEqual([]);
  expect(await judged(at)).toEqual({ outside: false, memory: "read_write" });
});

// Keeps a turn's memory read-write in a session the whole workspace reads
// alone.
describe("a turn's memory is judged by who reads its session", () => {
  /** One more binding of the stage's channel. */
  async function alsoBound(s: SlackAcceptanceStage, kind: string) {
    const installationId = randomUUID();
    await db.execute(sql`
      INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
      VALUES (${installationId}, ${s.workspaceId}, ${`A${installationId}`}, ${SLACK_TEAM})`);
    await db.execute(sql`
      INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id,
        external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure, status)
      VALUES (${randomUUID()}, ${s.workspaceId},
        (SELECT agent_id FROM agent_releases WHERE id = ${await makeFixtureRelease(db, { workspaceId: s.workspaceId })}),
        'slack', ${installationId}, ${SLACK_CHANNEL}, ${kind}, 'on', '{}', 'summary', 'ready')`);
  }
  const kindUnknown = (s: SlackAcceptanceStage) =>
    db.execute(sql`UPDATE surface_bindings SET surface_kind = NULL, status = 'partial'
      WHERE id = ${s.bindingId}`);
  const shownTo = (sessionId: string, scope: string) =>
    db.execute(sql`
      INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
      SELECT id, owner_id, workspace_id, ${scope} FROM sessions WHERE id = ${sessionId}
      ON CONFLICT (session_id) DO UPDATE SET scope = excluded.scope`);

  test.each<
    [
      string,
      (s: SlackAcceptanceStage, sessionId: string) => Promise<unknown>,
      "read_write" | "read_only" | "off",
    ]
  >([
    ["a public channel's", (s) => alsoBound(s, "public_channel"), "read_write"],
    [
      "a private channel's",
      (s) => alsoBound(s, "private_channel"),
      "read_only",
    ],
    ["a channel's of no known kind", kindUnknown, "off"],
    [
      "one shown to its starter alone",
      (_s, sessionId) => shownTo(sessionId, "private"),
      "read_only",
    ],
    [
      "one shown to chosen people",
      (_s, sessionId) => shownTo(sessionId, "people"),
      "read_only",
    ],
    [
      "one shown to chosen teams",
      (_s, sessionId) => shownTo(sessionId, "team"),
      "read_only",
    ],
  ])("%s", async (_what, change, memory) => {
    const s = await stage();
    const at = await started(slackStart(s));
    expect((await judged(at)).memory).toBe("read_write");
    await change(s, at.sessionId);
    expect((await judged(at)).memory).toBe(memory);
  });

  describe("their own session, attached to a thread", () => {
    const folders = async ({ sessionId, sequence }: Turn) => {
      const { read, write } = await memorySince(
        db,
        sessionId,
        sequence,
        slackSessionPlaceParticipation,
      );
      return {
        read: read.map(({ key }) => key.kind).sort(),
        write: write?.key.kind ?? null,
      };
    };

    /** A session its starter alone sees, in no conversation and no thread. */
    async function ownSession(s: SlackAcceptanceStage) {
      const at = await started(slackStart(s));
      await shownTo(at.sessionId, "private");
      await db
        .update(sessions)
        .set({ parentConversationId: null })
        .where(eq(sessions.id, at.sessionId));
      return at;
    }

    const attach = (
      s: SlackAcceptanceStage,
      at: Turn,
      postMode: "allow" | "review",
      channelId = SLACK_CHANNEL,
    ) =>
      db.execute(sql`
        INSERT INTO thread_personal_sessions (session_id, workspace_id, agent_id,
          installation_id, channel_id, thread_ts, requester_user_id, post_mode)
        SELECT id, workspace_id, ${s.agentId}, ${s.installationId}, ${channelId},
          '1700000000.000100', created_by_user_id, ${postMode}
        FROM sessions WHERE id = ${at.sessionId}`);

    test.each(["allow", "review"] as const)(
      "reads what the thread's channel may too, and writes nothing (%s)",
      async (postMode) => {
        const s = await stage();
        const at = await ownSession(s);
        expect(await folders(at)).toMatchObject({ write: "person" });
        expect((await folders(at)).read).toContain("person");
        await attach(s, at, postMode);
        expect(await folders(at)).toEqual({ read: ["everyone"], write: null });
      },
    );

    test("reads nothing where who reads the thread is not known, or someone from outside does", async () => {
      const elsewhere = await stage();
      const unknown = await ownSession(elsewhere);
      await attach(elsewhere, unknown, "allow", "C0NOTIN");
      expect(await folders(unknown)).toEqual({ read: [], write: null });
      const s = await stage();
      const shared = await ownSession(s);
      await attach(s, shared, "allow");
      expect((await folders(shared)).read).toEqual(["everyone"]);
      await db.execute(sql`
        UPDATE surface_bindings SET external_shared = true WHERE id = ${s.bindingId}`);
      expect(await folders(shared)).toEqual({ read: [], write: null });
    });
  });

  test("moved to a code channel, by both who read there and who read where it came from", async () => {
    const s = await stage();
    const at = await started(slackStart(s));
    expect((await judged(at)).memory).toBe("read_write");
    const bindingId = randomUUID();
    await db.execute(sql`
      INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
        installation_id, external_surface_id, surface_kind, mode, ceiling_actions,
        ceiling_disclosure, status, external_shared, external_shared_at)
      SELECT ${bindingId}, workspace_id, agent_id, surface, installation_id,
        'C0CODE', 'public_channel', mode, ceiling_actions, ceiling_disclosure,
        status, false, now()
      FROM surface_bindings WHERE id = ${s.bindingId}`);
    await db.execute(sql`
      INSERT INTO slack_channel_member_cache (installation_id, channel_id, member_ids, fetched_at)
      VALUES (${s.installationId}, 'C0CODE', ARRAY[${WRITER}], now())`);
    // The thread it left keeps its link, closed.
    for (const [binding, channelId, closed] of [
      [s.bindingId, SLACK_CHANNEL, sql`now()`],
      [bindingId, "C0CODE", sql`NULL`],
    ] as const) {
      await db.execute(sql`
        INSERT INTO session_links (id, workspace_id, owner_id, session_id,
          installation_id, surface_binding_id, surface_ref, channel_id, thread_id,
          opened_by_ts, agent_id, release_id, closed_at, closed_reason)
        SELECT gen_random_uuid(), workspace_id, created_by_user_id, id,
          ${s.installationId}, ${binding}, gen_random_uuid()::text, ${channelId},
          '1700000000.000100', '1700000000.000100', ${s.agentId},
          agent_release_id, ${closed}::timestamptz,
          CASE WHEN ${closed}::timestamptz IS NOT NULL THEN 'abandoned' END
        FROM sessions WHERE id = ${at.sessionId}`);
    }
    // Two public channels, read by everyone alike.
    expect((await judged(at)).memory).toBe("read_write");
    const code = (kind: string) =>
      db.execute(sql`
        UPDATE surface_bindings SET surface_kind = ${kind} WHERE id = ${bindingId}`);
    await code("private_channel");
    expect((await judged(at)).memory).toBe("read_only");
    await code("public_channel");
    await db.execute(sql`
      UPDATE surface_bindings SET external_shared = true WHERE id = ${bindingId}`);
    expect((await judged(at)).memory).toBe("off");
  });

  // Keeps a fork, and a fork of it, from writing what its source's channel
  // keeps to itself, though every turn of all three was read-write.
  test.each<
    [
      string,
      (s: SlackAcceptanceStage, sessionId: string) => Promise<unknown>,
      "read_write" | "read_only",
    ]
  >([
    ["a public channel's", (s) => alsoBound(s, "public_channel"), "read_write"],
    [
      "one opened in no channel",
      (_s, sessionId) =>
        db
          .update(sessions)
          .set({ parentConversationId: null })
          .where(eq(sessions.id, sessionId)),
      "read_write",
    ],
    [
      "a private channel's",
      (s) => alsoBound(s, "private_channel"),
      "read_only",
    ],
    ["a channel's of no known kind", kindUnknown, "read_only"],
    [
      "a session whose readers are not known",
      async (s, sessionId) => {
        await alsoBound(s, "public_channel");
        await seedSessionCleanup(db, {
          sessionId,
          workspaceId: s.workspaceId,
          state: "purged",
        });
      },
      "read_only",
    ],
  ])("a fork of %s", async (_what, change, memory) => {
    const s = await stage();
    const source = await readWriteSession(s);
    const fork = await readWriteSession();
    const further = await readWriteSession();
    await forked(fork, source, 0);
    await forked(further, fork, 0);
    await change(s, source.sessionId);
    expect((await judged(fork)).memory).toBe(memory);
    expect((await judged(further)).memory).toBe(memory);
  });

  // Keeps a fork judged by who read its source when the source's turn was
  // handed out, not by a share narrowed since.
  test.each([
    ["workspace", "read_write"],
    ["people", "read_only"],
    ["team", "read_only"],
  ] as const)(
    "a fork of a turn shown to %s, narrowed to its starter since",
    async (scope, memory) => {
      const source = await started(slackStart(await stage()));
      await shownTo(source.sessionId, scope);
      await handOut(source);
      const fork = await readWriteSession();
      await forked(fork, source, 0);
      await shownTo(source.sessionId, "private");
      expect((await judged(fork)).memory).toBe(memory);
    },
  );
});

/** Hands the turn out with the memory it is judged to have now. */
async function handOut(at: Turn) {
  const { access, read, write } = await memorySince(
    db,
    at.sessionId,
    at.sequence,
    slackSessionPlaceParticipation,
  );
  await db
    .update(turns)
    .set({
      startedAt: new Date(),
      memoryAccess: access,
      memoryFolderIds: read.map(({ id }) => id),
      memoryWriteFolderId: write?.id ?? null,
    })
    .where(eq(turns.id, (await rowOf(at)).id));
  return access;
}

/** A session whose one turn was handed out read-write. */
async function readWriteSession(s?: SlackAcceptanceStage) {
  const at = await started(slackStart(s ?? (await stage())));
  expect(await handOut(at)).toBe("read_write");
  return at;
}

const forked = (fork: Turn, source: Turn, revision: number) =>
  db
    .update(sessions)
    .set({
      forkedFromSessionId: source.sessionId,
      forkedFromRevision: revision,
    })
    .where(eq(sessions.id, fork.sessionId));

// Keeps what a read-only turn let in from being written down by a session
// that took its transcript over.
test("a fork's memory is no wider than its source's turns up to the copied checkpoint", async () => {
  const session = () => readWriteSession();
  const memory = async (at: Turn) => (await judged(at)).memory;

  const source = await session();
  const first = await rowOf(source);
  const { id: _, ...later } = first;
  await db.insert(turns).values({
    ...later,
    sequence: 2,
    memoryAccess: "read_only",
    memoryWriteFolderId: null,
  });
  const second = await rowOf({ ...source, sequence: 2 });
  await db.insert(schema.checkpoints).values(
    [first.id, second.id, null].map((turnId, revision) => ({
      sessionId: source.sessionId,
      revision,
      turnId,
      manifestRef: "m",
      manifestSha256: "0",
    })),
  );
  const fork = await session();
  await forked(fork, source, 0);
  expect(await memory(fork)).toBe("read_write");
  await forked(fork, source, 1);
  expect(await memory(fork)).toBe("read_only");
  // Through a fork of its own too, whose turns were all read-write.
  const further = await session();
  await forked(further, fork, 0);
  expect(await memory(further)).toBe("read_only");
  // A checkpoint that names no turn counts every turn.
  await forked(fork, source, 2);
  expect(await memory(fork)).toBe("read_only");
  // A turn whose judgment was not kept is not taken for read-write.
  await db
    .update(turns)
    .set({ memoryAccess: null })
    .where(eq(turns.id, first.id));
  await forked(fork, source, 0);
  expect(await memory(fork)).toBe("read_only");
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

describe("what a look-around run's channels were read of", () => {
  const MEMBER = slackUser(WRITER, "member");
  const read = { direct: [other], inherited: [] };

  test("is among its session's sources, and its task's, where what they were given rests on it, and no other post is", async () => {
    for (const open of [lookAround, lookAroundTask]) {
      const s = await stage();
      await readByConversation(s, MEMBER);
      const all = { direct: [other, slackPlaceAt(SECOND_TS)], inherited: [] };
      const at = await open(s, all, MEMBER, read);
      expect((await rowOf(at)).sources).toEqual(read);
    }
  });

  test("[보안] past what a source set holds is by nobody known", async () => {
    const s = await stage();
    await readByConversation(s, MEMBER);
    const at = await lookAround(s, { ...read, overflow: true }, MEMBER);
    expect(await judged(at)).toEqual({ outside: true, memory: "off" });
  });

  test("deleted since, is by someone inside whose name is gone, and the rest are judged as they were", async () => {
    const s = await stage();
    const gone = slackPlaceAt(SECOND_TS);
    const readWith = async (author: Author) => {
      await readByConversation(s, author);
      return judged(
        await lookAround(s, { direct: [other], inherited: [gone] }, author),
      );
    };
    await db.insert(schema.deletedSources).values({
      workspaceId: s.workspaceId,
      teamId: SLACK_TEAM,
      channelId: SLACK_CHANNEL,
      ts: SECOND_TS,
      deletedAt: new Date(),
    });
    expect(await readWith(MEMBER)).toEqual({
      outside: false,
      memory: "read_write",
    });
    expect(await readWith(slackUser(WRITER, "guest"))).toEqual({
      outside: true,
      memory: "off",
    });
  });
});

describe("a conversation turn that searched Slack's public channels", () => {
  const NOTHING = { direct: [], inherited: [] };
  const mention = slackPlaceAt(FIRST_TS);

  /** The turn that answers the mention, or a web message, having searched. */
  async function searched(
    s: SlackAcceptanceStage,
    from: "slack" | "web",
    found: { posts: number; refused?: "search_off" },
    method: "search" | "history" = "search",
  ): Promise<StoredSourceSet> {
    const turnId = await conversationTurn(s);
    expect(
      await createPostgresChannelReadStore(db).record(turnId, {
        channel: { teamId: SLACK_TEAM, id: "C0OTHER", name: "other" },
        method,
        since: null,
        until: null,
        posts: found.posts,
        refused: found.refused ?? null,
      }),
    ).toBe("recorded");
    if (from === "slack") {
      await db.insert(schema.conversationEngagements).values({
        workspaceId: s.workspaceId,
        agentId: s.agentId,
        teamId: SLACK_TEAM,
        channelId: SLACK_CHANNEL,
        ts: FIRST_TS,
        kind: "mention",
        conversationTurnId: turnId,
      });
      return { ...NOTHING, direct: [mention] };
    }
    const inputId = conversationInputIdSchema.parse(randomUUID());
    const [writer] = await db
      .select({ userId: linkedAccounts.userId })
      .from(linkedAccounts)
      .where(eq(linkedAccounts.externalUserId, WRITER));
    if (writer === undefined) throw new Error("no writer");
    await db.insert(schema.conversationInputs).values({
      id: inputId,
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      topicId: s.topicId,
      seq: 1,
      requesterKind: "user",
      requesterId: writer.userId,
      clientMessageId: randomUUID(),
      conversationTurnId: turnId,
      bodySha256: Buffer.alloc(32),
      slackMirror: "not_target",
    });
    await db.insert(schema.conversationTurnQueue).values({
      turnId,
      inputId,
      attempt: 1,
      topicId: s.topicId,
      state: "ended",
      takeBy: new Date(),
      takeMs: 0,
      outcome: { reason: "decided" },
      endedAt: new Date(),
    });
    return { ...NOTHING, direct: [{ input_id: inputId }] };
  }

  // The mention is a member's.
  const ASKER = slackUser(WRITER, "member");
  const handedOn = async (
    s: SlackAcceptanceStage,
    sources: StoredSourceSet,
  ) => {
    const { sessionId } = await started(slackStart(s));
    return appended(s, sessionId, {
      topic: { topicId: s.topicId, engagement: "bound" },
      sources,
      standings: standingsOf(ASKER),
    });
  };
  const beneath = ({ direct }: StoredSourceSet) => ({
    direct: [],
    inherited: direct,
  });
  // Each hands on the searching turn's own message, and names no found post.
  const HANDED: Record<
    string,
    (s: SlackAcceptanceStage, sources: StoredSourceSet) => Promise<Turn>
  > = {
    "the task it opens": (s, sources) => task(s, sources, ASKER),
    "the task a later turn of its thread opens, and its proposal started": (
      s,
      sources,
    ) => task(s, beneath(sources), ASKER),
    "the request it hands on": handedOn,
    "the session of a look-around run": (s, sources) =>
      lookAround(s, sources, ASKER),
    "the task of a look-around run's proposal": (s, sources) =>
      lookAroundTask(s, sources, ASKER),
    "the task of a web message's draft": (s, sources) =>
      webDraftTask(s, sources, ASKER),
  };
  const asked = (s: SlackAcceptanceStage) =>
    recordSlackPostAuthors(db, s.workspaceId, [
      { place: { ...place, ts: FIRST_TS }, writer: ASKER.writer },
    ]);

  for (const from of ["slack", "web"] as const) {
    for (const [what, open] of Object.entries(HANDED)) {
      // It is given only posts Slack said a member wrote.
      test(`[보안] asked in ${from}: ${what} has its tools and memory, whether it found any`, async () => {
        for (const [found, method] of [
          [{ posts: 2 }, "search"],
          [{ posts: 0 }, "search"],
          [{ posts: 0, refused: "search_off" }, "search"],
          // One read by name keeps its writers with the posts instead.
          [{ posts: 2 }, "history"],
        ] as const) {
          const s = await stage();
          await asked(s);
          const at = await open(s, await searched(s, from, found, method));
          expect(await judged(at)).toEqual({
            outside: false,
            memory: "read_write",
          });
        }
      });
    }
  }

  test("[보안] its task's later turns, and one run again, have what the first had", async () => {
    const s = await stage();
    await asked(s);
    const at = await task(s, await searched(s, "slack", { posts: 1 }), ASKER);
    const first = await rowOf(at);
    const { id: _, ...rest } = first;
    await handOut(at);
    await db
      .update(turns)
      .set({ attemptId: randomUUID(), status: "completed" })
      .where(eq(turns.id, first.id));
    await db.insert(turns).values([
      { ...rest, sequence: 2, textAuthors: [] },
      { ...rest, sequence: 3, textAuthors: textAuthorsAgain(first) as never },
    ]);
    for (const sequence of [2, 3]) {
      expect(await judged({ ...at, sequence })).toEqual({
        outside: false,
        memory: "read_write",
      });
    }
  });
});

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

describe("a post with no writer kept", () => {
  const WRITTEN = slackUser(WRITER, "guest");
  /** A turn that names the post in its sources alone. */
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

  test("counts nobody when it is from before the time every writer is kept from, or no time is written", async () => {
    for (const since of [null, new Date(posted + 60_000)]) {
      await sinceIs(since);
      const at = await handed(await stage());
      expect(await judged(at)).toEqual({
        outside: false,
        memory: "read_write",
      });
      // Nor does one whose turn keeps no list at all.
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
    .set({
      startedAt: new Date(),
      attemptId: randomUUID(),
      memoryAccess: "off",
      status: "completed",
    })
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
