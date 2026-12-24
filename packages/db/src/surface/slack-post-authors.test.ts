import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AuthorStanding,
  type PostWriter,
  SOURCE_SET_LIMIT,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { installationConfig, slackPostAuthors } from "../schema.ts";
import {
  markPostAuthorsSince,
  POST_AUTHORS_SINCE_KEY,
} from "../sessions/post-authors-since.ts";
import {
  SLACK_CHANNEL,
  SLACK_TEAM,
  slackAcceptanceStage,
  slackPlaceAt,
} from "../testing/slack-acceptance.ts";
import { deleteConversationRecords } from "./conversation-records.ts";
import { sweepSlackPostAuthors } from "./slack-post-author-sweep.ts";
import {
  authorsToAsk,
  recordSlackPostAuthors,
  textAuthorsFor,
  touchSlackPostAuthors,
} from "./slack-post-authors.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(() => client.close());

const placeOf = (ts: string, channelId = SLACK_CHANNEL) => ({
  teamId: SLACK_TEAM,
  channelId,
  ts,
});
const keyOf = (ts: string) => ({ inputId: null, place: placeOf(ts) });
const post = (ts: string, writer: PostWriter, channelId?: string) => ({
  place: placeOf(ts, channelId),
  writer,
});
const by = (id: string): PostWriter => ({ kind: "slack_user", id });
const UNKNOWN: PostWriter = { kind: "unknown" };
const said = (
  kind: "slack_user" | "bot",
  id: string | null,
  standing: AuthorStanding["standing"],
): AuthorStanding => ({ kind, teamId: SLACK_TEAM, id, standing });

const kept = async (workspaceId: string) =>
  (
    await db
      .select()
      .from(slackPostAuthors)
      .where(eq(slackPostAuthors.workspaceId, workspaceId))
      .orderBy(asc(slackPostAuthors.channelId), asc(slackPostAuthors.ts))
  ).map((row) => [row.ts, row.authorKind, row.authorId]);

/** The post was last looked at that many hours ago. */
const lookedAt = (workspaceId: string, ts: string, hours: number) =>
  db
    .update(slackPostAuthors)
    .set({ checkedAt: sql`now() - make_interval(hours => ${hours})` })
    .where(
      and(
        eq(slackPostAuthors.workspaceId, workspaceId),
        eq(slackPostAuthors.ts, ts),
      ),
    );

/** A turn of the stage's conversation whose sources name the post. */
const named = (
  s: Awaited<ReturnType<typeof slackAcceptanceStage>>,
  ts: string,
) =>
  db.insert(schema.conversationTurns).values({
    id: randomUUID() as never,
    workspaceId: s.workspaceId,
    agentId: s.agentId,
    conversationId: s.conversationId,
    topicId: s.topicId,
    origin: "m2",
    state: "no_decision",
    requesterKind: "slack_user",
    requesterId: "U0ASKER",
    sources: { direct: [slackPlaceAt(ts)], inherited: [] },
    endedAt: new Date(),
  });

describe("who wrote a post", () => {
  test("is kept by its writer's id, a Werft agent's post as that agent's, in its own workspace", async () => {
    const s = await slackAcceptanceStage(db);
    const other = await slackAcceptanceStage(db);
    await db.execute(sql`
      INSERT INTO agent_identities (id, workspace_id, agent_id, provider,
        external_principal_id, installation_id, credential_ref)
      VALUES (${randomUUID()}::uuid, ${s.workspaceId}::uuid,
        ${s.agentId}::uuid, 'slack_bot', 'U0AGENT',
        ${s.installationId}::uuid, 'slack-bot')`);
    const bot: PostWriter = { kind: "bot", id: "B1", userId: "U0AGENT" };
    await recordSlackPostAuthors(db, s.workspaceId, [
      post("1.000001", by("U1")),
      post("2.000001", bot),
      post("3.000001", { kind: "bot", id: "B2", userId: "U0BOT" }),
      post("4.000001", { kind: "bot", id: null }),
      post("5.000001", UNKNOWN),
    ]);
    // Nor is the same user id of another Slack team the workspace's agent.
    const elsewhere = { ...placeOf("6.000001"), teamId: "T0OTHER" };
    await recordSlackPostAuthors(db, s.workspaceId, [
      { place: elsewhere, writer: bot },
    ]);
    // The same bot is no agent of another workspace's.
    await recordSlackPostAuthors(db, other.workspaceId, [
      post("2.000001", bot),
    ]);
    expect(await kept(s.workspaceId)).toEqual([
      ["1.000001", "slack_user", "U1"],
      ["2.000001", "agent", s.agentId],
      ["3.000001", "bot", "B2"],
      ["4.000001", "bot", null],
      ["5.000001", "unknown", null],
      ["6.000001", "bot", "B1"],
    ]);
    expect(await kept(other.workspaceId)).toEqual([["2.000001", "bot", "B1"]]);
  });

  test("read again is written again, but a writer not known now leaves the known one", async () => {
    const { workspaceId } = await slackAcceptanceStage(db);
    const write = (one: PostWriter, two: PostWriter) =>
      recordSlackPostAuthors(db, workspaceId, [
        post("1.000001", one),
        post("2.000001", two),
      ]);
    await write(by("U1"), UNKNOWN);
    await write(UNKNOWN, by("U2"));
    expect(await kept(workspaceId)).toEqual([
      ["1.000001", "slack_user", "U1"],
      ["2.000001", "slack_user", "U2"],
    ]);
  });

  test("goes with the post, and is not kept of one deleted before", async () => {
    const { workspaceId } = await slackAcceptanceStage(db);
    const posts = [post("1.000001", by("U1")), post("2.000001", by("U2"))];
    await recordSlackPostAuthors(db, workspaceId, posts);
    await createPostgresSlackSourceMarkStore(db).markDeleted({
      workspaceId,
      ...placeOf("1.000001"),
      at: new Date(),
    });
    expect(await kept(workspaceId)).toEqual([["2.000001", "slack_user", "U2"]]);
    await recordSlackPostAuthors(db, workspaceId, posts);
    expect(await kept(workspaceId)).toEqual([["2.000001", "slack_user", "U2"]]);
  });

  test("goes with an admin's delete of the conversation's records, and another channel's stays", async () => {
    const s = await slackAcceptanceStage(db);
    await recordSlackPostAuthors(db, s.workspaceId, [
      post("1.000001", by("U1")),
      post("1.000001", by("U1"), "C0KEPT"),
    ]);
    await named(s, "1.000001");
    const email = `${randomUUID()}@example.invalid`;
    const admin = randomUUID();
    await db.execute(sql`INSERT INTO users (id, email, display_name)
      VALUES (${admin}::uuid, ${email}, 'a')`);
    await db.execute(sql`INSERT INTO memberships (workspace_id, user_id, role)
      VALUES (${s.workspaceId}::uuid, ${admin}::uuid, 'admin')`);
    await deleteConversationRecords(db, {
      conversationId: s.conversationId,
      by: email,
    });
    expect(
      await db
        .select({ channelId: slackPostAuthors.channelId })
        .from(slackPostAuthors)
        .where(eq(slackPostAuthors.workspaceId, s.workspaceId)),
    ).toEqual([{ channelId: "C0KEPT" }]);
  });
});

describe("the sweep of posts' writers", () => {
  const sweep = (dryRun = false) =>
    sweepSlackPostAuthors(db, { limit: 100, dryRun });

  test("deletes the ones nothing names any more, after a day, and leaves the rest for another day", async () => {
    await db.delete(slackPostAuthors);
    const s = await slackAcceptanceStage(db);
    const { workspaceId } = s;
    const [unused, used, proposed, young] = [
      "1.000001",
      "2.000001",
      "3.000001",
      "4.000001",
    ] as const;
    await recordSlackPostAuthors(
      db,
      workspaceId,
      [unused, used, proposed, young].map((ts) => post(ts, by("U1"))),
    );
    await named(s, used);
    // The proposal the row names is not what is under test.
    await client.exec("SET session_replication_role = replica");
    await db.execute(sql`
      INSERT INTO task_proposal_sources (workspace_id, proposal_id, team_id,
        channel_id, ts)
      VALUES (${workspaceId}::uuid, ${randomUUID()}::uuid, ${SLACK_TEAM},
        ${SLACK_CHANNEL}, ${proposed})`);
    await client.exec("SET session_replication_role = origin");
    for (const ts of [unused, used, proposed]) {
      await lookedAt(workspaceId, ts, 25);
    }
    await lookedAt(workspaceId, young, 23);
    expect(await sweep(true)).toBe(1);
    expect(await kept(workspaceId)).toHaveLength(4);
    expect(await sweep()).toBe(1);
    expect((await kept(workspaceId)).map(([ts]) => ts)).toEqual([
      used,
      proposed,
      young,
    ]);
    // Looked at just now, so left alone though nothing names them.
    await db.delete(schema.conversationTurns);
    expect(await sweep()).toBe(0);
    await lookedAt(workspaceId, used, 25);
    expect(await sweep()).toBe(1);
  });

  test("a post a new source set names again is good for another day", async () => {
    await db.delete(slackPostAuthors);
    const { workspaceId } = await slackAcceptanceStage(db);
    await recordSlackPostAuthors(db, workspaceId, [
      post("1.000001", by("U1")),
      post("2.000001", by("U2")),
    ]);
    await lookedAt(workspaceId, "1.000001", 25);
    await lookedAt(workspaceId, "2.000001", 25);
    await touchSlackPostAuthors(db, workspaceId, [keyOf("1.000001")]);
    expect(await sweep()).toBe(1);
    expect(await kept(workspaceId)).toEqual([["1.000001", "slack_user", "U1"]]);
  });
});

describe("who wrote what a turn is given", () => {
  const set = (direct: string[], inherited: string[] = []) => ({
    direct: direct.map(slackPlaceAt),
    inherited: inherited.map(slackPlaceAt),
  });
  const forget = () =>
    db
      .delete(installationConfig)
      .where(eq(installationConfig.key, POST_AUTHORS_SINCE_KEY));

  test("each once, with what Slack said just before; one it was not asked about is unknown", async () => {
    const s = await slackAcceptanceStage(db);
    const { workspaceId } = s;
    await recordSlackPostAuthors(db, workspaceId, [
      post("1.000001", by("U1")),
      post("2.000001", by("U1")),
      post("3.000001", by("U2")),
      post("4.000001", { kind: "bot", id: "B1" }),
      post("5.000001", by("U3")),
      post("6.000001", UNKNOWN),
    ]);
    const sources = set(
      ["1.000001", "2.000001", "3.000001"],
      ["4.000001", "5.000001", "6.000001"],
    );
    const asked = await authorsToAsk(db, workspaceId, sources);
    const channelIds = [SLACK_CHANNEL];
    const teamId = SLACK_TEAM;
    expect(asked).toHaveLength(4);
    expect(asked).toEqual(
      expect.arrayContaining([
        { kind: "slack_user", teamId, id: "U1", channelIds },
        { kind: "slack_user", teamId, id: "U2", channelIds },
        { kind: "slack_user", teamId, id: "U3", channelIds },
        { kind: "bot", teamId, id: "B1", channelIds },
      ]),
    );
    const authors = await textAuthorsFor(db, {
      workspaceId,
      sources,
      standings: [
        said("slack_user", "U1", "member"),
        said("slack_user", "U2", "guest"),
        said("bot", "B1", "external"),
        // Of another team: not the one who wrote here.
        { ...said("slack_user", "U3", "member"), teamId: "T0OTHER" },
      ],
    });
    const team_id = SLACK_TEAM;
    expect(authors).toHaveLength(5);
    expect(authors).toEqual(
      expect.arrayContaining([
        { kind: "slack_user", team_id, id: "U1", standing: "member" },
        { kind: "slack_user", team_id, id: "U2", standing: "guest" },
        { kind: "slack_user", team_id, id: "U3", standing: "unknown" },
        { kind: "bot", team_id, id: "B1", standing: "external" },
        { kind: "unknown", standing: "unknown" },
      ]),
    );
  });

  test("a post with no row is unrecorded before the time every writer is kept from, and unknown after", async () => {
    const { workspaceId } = await slackAcceptanceStage(db);
    const authorsOf = (sources: object) =>
      textAuthorsFor(db, { workspaceId, sources, standings: [] });
    const now = Date.now() / 1000;
    const before = `${Math.floor(now) - 100}.000001`;
    const after = `${Math.floor(now) + 100}.000001`;
    const unrecorded = { kind: "unknown", standing: "unrecorded" } as const;
    const unknown = { kind: "unknown", standing: "unknown" } as const;
    await forget();
    expect(await authorsOf(set([before, after]))).toEqual([unrecorded]);
    await markPostAuthorsSince(db);
    expect(await authorsOf(set([before]))).toEqual([unrecorded]);
    expect(await authorsOf(set([after]))).toEqual([unknown]);
    // Only inherited, an unrecorded one is left out.
    expect(await authorsOf(set([], [before]))).toEqual([]);
    expect(await authorsOf(set([], [after]))).toEqual([unknown]);
    await forget();
  });

  test("a set cut short is by somebody unknown too", async () => {
    const { workspaceId } = await slackAcceptanceStage(db);
    await recordSlackPostAuthors(db, workspaceId, [
      post("1.000001", { kind: "slack_user", id: "U1" }),
    ]);
    expect(
      await textAuthorsFor(db, {
        workspaceId,
        sources: { ...set(["1.000001"]), overflow: true },
        standings: [said("slack_user", "U1", "member")],
      }),
    ).toContainEqual({ kind: "unknown", standing: "unknown" });
    expect(SOURCE_SET_LIMIT).toBe(256);
  });

  test("a web input is its writer's, though an agent's app posted its copy", async () => {
    const s = await slackAcceptanceStage(db);
    const { workspaceId, agentId, topicId, userId } = s;
    const inputId = randomUUID();
    await db.execute(sql`
      INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
        seq, client_message_id, slack_team_id, slack_channel_id, slack_ts,
        requester_kind, requester_id, body, slack_mirror)
      VALUES (${inputId}::uuid, ${workspaceId}::uuid, ${agentId}::uuid,
        ${topicId}::uuid, 1, ${randomUUID()}, ${SLACK_TEAM}, ${SLACK_CHANNEL},
        '1.000001', 'user', ${userId}, 'from the web', 'pending')`);
    await recordSlackPostAuthors(db, workspaceId, [
      post("1.000001", { kind: "bot", id: "B1" }),
    ]);
    for (const direct of [
      [{ input_id: inputId }],
      [slackPlaceAt("1.000001")],
    ]) {
      const sources = { direct, inherited: [] };
      expect(await authorsToAsk(db, workspaceId, sources)).toEqual([]);
      expect(
        await textAuthorsFor(db, { workspaceId, sources, standings: [] }),
      ).toEqual([{ kind: "user", id: userId }]);
    }
  });
});

test("the time from which writers are kept is written once, and again only when asked", async () => {
  await db.delete(installationConfig);
  await markPostAuthorsSince(db);
  const first = "2026-01-01T00:00:00+00:00";
  await db.update(installationConfig).set({ value: first });
  expect(await markPostAuthorsSince(db)).toBe(first);
  expect(await markPostAuthorsSince(db, true)).not.toBe(first);
});
