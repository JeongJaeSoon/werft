import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConversationTopicId,
  ConversationTurnId,
  HandoffId,
  SessionId,
  TaskProposalId,
  TurnFileHeld,
} from "@werft-ai/contracts";
import {
  EMPTY_SOURCE_SET,
  placeSource,
  readSources,
  type SourceKey,
  type StoredSourceSet,
  storedSourceSet,
  withDirectSources,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { followUpSources } from "../conversations/follow-up-wake.ts";
import { lookAroundSources } from "../conversations/look-around-proposals.ts";
import { createPostgresSessionUnitOfWork } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentHandoffs,
  conversationTopics,
  conversationTurns,
  sessionLinks,
  sessions,
} from "../schema.ts";
import {
  FIRST_TS,
  SECOND_TS,
  SLACK_CHANNEL,
  SLACK_TEAM,
  slackAcceptanceStage,
  slackReply,
  slackStart,
  slackTask,
  slackTaskOrigin,
} from "../testing/slack-acceptance.ts";
import {
  createPostgresSessionFiles,
  withUnreadFiles,
} from "./session-files.ts";
import { recordSlackPostAuthors } from "./slack-post-authors.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(() => client.close());

const placeOf = (ts: string) => ({
  teamId: SLACK_TEAM,
  channelId: SLACK_CHANNEL,
  ts,
});

type Stage = Awaited<ReturnType<typeof slackAcceptanceStage>>;

/** A session with a turn of the message at FIRST_TS. */
async function opened(stage: Stage): Promise<string> {
  const made = await uow().acceptInputAtomic(slackStart(stage));
  if (made.outcome !== "accepted") throw new Error(made.outcome);
  return made.response.session_id;
}

/** A session with a turn of the message at FIRST_TS and one of SECOND_TS. */
async function twoTurns() {
  const stage = await slackAcceptanceStage(db);
  const sessionId = await opened(stage);
  await uow().appendInputAtomic(slackReply(stage, sessionId));
  const attach = (
    ts: string,
    files: { id: string; name: string; held?: TurnFileHeld }[],
  ) =>
    recordSlackPostAuthors(db, stage.workspaceId, [
      {
        place: placeOf(ts),
        writer: { kind: "slack_user", id: "U0ASKER" },
        files,
      },
    ]);
  await attach(FIRST_TS, [
    { id: "F1", name: "a.png" },
    { id: "F2", name: "b.log" },
  ]);
  await attach(SECOND_TS, [{ id: "F3", name: "c.pdf" }]);
  return { ...stage, sessionId, attach };
}

const uow = () => createPostgresSessionUnitOfWork(db);
const files = () => createPostgresSessionFiles(db);
const settledAt = async (sessionId: string) =>
  (
    await db
      .select({ at: sessions.checkpointCollectionSettledAt })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
  )[0]?.at;

test("a turn has the files of its messages so far, its own marked", async () => {
  const { sessionId } = await twoTurns();
  const first = { id: "F1", name: "a.png" };
  const second = { id: "F2", name: "b.log" };
  expect(await files().upToTurn(sessionId, 1)).toEqual([
    { ...first, this_turn: true },
    { ...second, this_turn: true },
  ]);
  expect(await files().upToTurn(sessionId, 2)).toEqual([
    first,
    second,
    { id: "F3", name: "c.pdf", this_turn: true },
  ]);
});

test("a file is read for the sessions whose message has it only", async () => {
  const one = await twoTurns();
  // Another workspace's session of a message at the same place.
  const sessionId = await opened(await slackAcceptanceStage(db));
  expect(await files().reader(one.sessionId, "F1")).toEqual({
    workspaceId: one.workspaceId,
    agentId: one.agentId,
    held: null,
  });
  expect(await files().reader(sessionId, "F1")).toBeNull();
  expect(await files().reader(one.sessionId, "F9")).toBeNull();
});

test("[보안] a held file is named to its turn and read by nobody, where an image before it finds none", async () => {
  const { sessionId, workspaceId, attach } = await twoTurns();
  await attach(SECOND_TS, [
    { id: "F3", name: "c.pdf" },
    { id: "F4", name: "theirs.xlsx", held: "outsider" },
  ]);
  expect(await files().upToTurn(sessionId, 2)).toContainEqual({
    id: "F4",
    name: "theirs.xlsx",
    this_turn: true,
  });
  expect(await files().reader(sessionId, "F4")).toMatchObject({
    held: "outsider",
  });
  expect(await files().kept(sessionId)).not.toContain("F4");
  // The column an image before the table reads every file of.
  const kept = await client.query<{ files: unknown }>(
    `SELECT files FROM slack_post_authors WHERE workspace_id = $1 AND ts = $2`,
    [workspaceId, SECOND_TS],
  );
  expect(kept.rows[0]?.files).toEqual([{ id: "F3", name: "c.pdf" }]);
  // One a member posted too is read from their post.
  await attach(FIRST_TS, [{ id: "F4", name: "theirs.xlsx" }]);
  expect(await files().reader(sessionId, "F4")).toMatchObject({ held: null });
  const mark = createPostgresSlackSourceMarkStore(db);
  await mark.dropFile({ workspaceId, teamId: SLACK_TEAM, fileId: "F4" });
  expect(await files().reader(sessionId, "F4")).toBeNull();
});

test("a deleted message takes its held files along", async () => {
  const { sessionId, workspaceId, attach } = await twoTurns();
  await attach(SECOND_TS, [
    { id: "F4", name: "theirs.xlsx", held: "unknown_poster" },
  ]);
  await createPostgresSlackSourceMarkStore(db).markDeleted({
    workspaceId,
    ...placeOf(SECOND_TS),
    at: new Date(),
  });
  expect(await files().kept(sessionId)).toEqual(new Set(["F1", "F2"]));
  expect(
    (await client.query("SELECT 1 FROM slack_held_files WHERE file_id = 'F4'"))
      .rows.length,
  ).toBe(0);
});

test("[보안] a file of another channel,posted at the same instant or not, is no session's here", async () => {
  const { sessionId, workspaceId } = await twoTurns();
  for (const ts of [FIRST_TS, "1792800000.000900"]) {
    await recordSlackPostAuthors(db, workspaceId, [
      {
        place: { teamId: SLACK_TEAM, channelId: "C0PRIVATE", ts },
        writer: { kind: "slack_user", id: "U0ASKER" },
        files: [{ id: "F0PRIVATE", name: "payroll.pdf" }],
      },
    ]);
  }
  expect(await files().reader(sessionId, "F0PRIVATE")).toBeNull();
  expect(await files().kept(sessionId)).toEqual(new Set(["F1", "F2", "F3"]));
  expect((await files().upToTurn(sessionId, 2)).map(({ id }) => id)).toEqual([
    "F1",
    "F2",
    "F3",
  ]);
});

describe("a session's files are those of the posts that asked for its work", () => {
  const ELSEWHERE_TS = "1792700000.000100";
  const EARLIER_TS = "1792800000.000050";
  const key = (ts: string) => placeSource(placeOf(ts));
  const setOf = (direct: SourceKey[]) =>
    storedSourceSet({ ...EMPTY_SOURCE_SET, direct });
  const readBoth = readSources([key(ELSEWHERE_TS), key(EARLIER_TS)]);

  /** A person asked in both threads before, each time with a file. */
  async function twoThreads() {
    const stage = await slackAcceptanceStage(db);
    const elsewhere = randomUUID() as ConversationTopicId;
    await db.insert(conversationTopics).values({
      id: elsewhere,
      workspaceId: stage.workspaceId,
      agentId: stage.agentId,
      conversationId: stage.conversationId,
      conversationKind: "channel",
      slackTeamId: SLACK_TEAM,
      slackChannelId: SLACK_CHANNEL,
      slackThreadTs: ELSEWHERE_TS,
    });
    const asked = (
      topicId: ConversationTopicId,
      ts: string,
      read: SourceKey[] = [],
    ) =>
      db.insert(conversationTurns).values({
        id: randomUUID() as ConversationTurnId,
        workspaceId: stage.workspaceId,
        agentId: stage.agentId,
        conversationId: stage.conversationId,
        topicId,
        origin: "m2",
        state: "running",
        requesterKind: "user",
        requesterId: stage.userId,
        sources: setOf([key(ts), ...read]),
        releaseId: stage.releaseId,
      });
    await asked(elsewhere, ELSEWHERE_TS);
    await asked(stage.topicId, EARLIER_TS);
    // The turn that asks for the work keeps what it read.
    await asked(stage.topicId, FIRST_TS, readBoth);
    await recordSlackPostAuthors(
      db,
      stage.workspaceId,
      (
        [
          [ELSEWHERE_TS, "U0OTHER", "F0ELSEWHERE"],
          [EARLIER_TS, "U0OTHER", "F0EARLIER"],
          [FIRST_TS, "U0ASKER", "F0ASKED"],
        ] as const
      ).map(([ts, id, file]) => ({
        place: placeOf(ts),
        writer: { kind: "slack_user", id },
        files: [{ id: file, name: `${file}.pdf` }],
      })),
    );
    return stage;
  }

  type Threads = Awaited<ReturnType<typeof twoThreads>>;

  const linked = (stage: Threads, sessionId: string) =>
    db.insert(sessionLinks).values({
      id: randomUUID(),
      workspaceId: stage.workspaceId,
      ownerId: stage.userId,
      sessionId,
      installationId: stage.installationId,
      surfaceBindingId: stage.bindingId,
      surfaceRef: `${SLACK_CHANNEL}:${FIRST_TS}`,
      channelId: SLACK_CHANNEL,
      threadId: FIRST_TS,
      openedByTs: FIRST_TS,
      agentId: stage.agentId,
      releaseId: stage.releaseId,
    });

  const started = async (input: ReturnType<typeof slackStart>) => {
    const made = await uow().acceptInputAtomic(input);
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    return made.response.session_id;
  };

  const byTask = async (stage: Threads, sources: StoredSourceSet | null) => {
    const sessionId = await started(
      slackStart(stage, {
        task: slackTask(),
        origin: slackTaskOrigin(stage, sources),
      }),
    );
    await linked(stage, sessionId);
    return sessionId;
  };

  const cases: Record<string, (stage: Threads) => Promise<string>> = {
    "a mention opened": (stage) =>
      byTask(stage, setOf([key(FIRST_TS), ...readBoth])),
    "a proposal's [Start] opened": async (stage) => {
      const [proposalId, runId] = [randomUUID(), randomUUID()];
      await db.execute(sql`SET session_replication_role = replica`);
      await db.execute(sql`
        INSERT INTO task_proposals (id, workspace_id, agent_id, source_kind,
          routine_run_id, target_key, draft, state, expires_at)
        VALUES (${proposalId}::uuid, ${stage.workspaceId}::uuid,
          ${stage.agentId}::uuid, 'look_around', ${runId}::uuid, 'k',
          '{}'::jsonb, 'open', now() + interval '1 day')`);
      await db.execute(sql`SET session_replication_role = origin`);
      await db.execute(sql`
        INSERT INTO task_proposal_sources (proposal_id, workspace_id, team_id,
          channel_id, ts)
        VALUES (${proposalId}::uuid, ${stage.workspaceId}::uuid,
          ${SLACK_TEAM}, ${SLACK_CHANNEL}, ${ELSEWHERE_TS})`);
      const about = await lookAroundSources(db, runId, [
        proposalId as TaskProposalId,
      ]);
      return byTask(
        stage,
        storedSourceSet(withDirectSources(about, [key(FIRST_TS), ...readBoth])),
      );
    },
    "a look back handed on": (stage) =>
      byTask(
        stage,
        followUpSources(setOf(readBoth), {
          teamId: SLACK_TEAM,
          channelId: SLACK_CHANNEL,
          ts: FIRST_TS,
        }),
      ),
    "another agent handed on": async (stage) => {
      const restsOn = setOf([key(FIRST_TS), ...readBoth]);
      const { origin: _, ...unasked } = slackStart(stage);
      const sessionId = await started({
        ...unasked,
        channel: "api",
        readBefore: {
          sources: { direct: [], inherited: [] },
          restsOn,
          standings: [],
        },
      });
      // Of a receiver no row is kept of here.
      await db.execute(sql`SET session_replication_role = replica`);
      await db.insert(agentHandoffs).values({
        id: randomUUID() as HandoffId,
        workspaceId: stage.workspaceId,
        giverAgentId: stage.agentId,
        receiverAgentId: randomUUID(),
        giverTopicId: stage.topicId,
        giverTurnId: randomUUID(),
        giverSourceTs: FIRST_TS,
        conversationId: stage.conversationId,
        sendKey: "k",
        askedByUserId: stage.userId,
        personWroteAt: new Date(),
        state: "working",
        receiverSessionId: sessionId as SessionId,
        openedAt: new Date(),
      });
      await db.execute(sql`SET session_replication_role = origin`);
      return sessionId;
    },
  };

  test.each(Object.keys(cases))("%s", async (name) => {
    const stage = await twoThreads();
    const sessionId = (await cases[name]?.(stage)) as string;
    expect(
      (await files().upToTurn(sessionId, 1)).map(({ id }) => id).sort(),
    ).toEqual(["F0ASKED", "F0EARLIER"]);
    expect(await files().reader(sessionId, "F0ELSEWHERE")).toBeNull();
    // What was stored of it is still the session's to delete.
    expect(await files().kept(sessionId)).toContain("F0ELSEWHERE");
  });
});

test("a file that could not be read shows on the turn it came with, until it is read or gone", async () => {
  const { sessionId, workspaceId } = await twoTurns();
  const other = await twoTurns();
  const shown = async (of = sessionId, deleted: string | null = null) =>
    (
      await withUnreadFiles(
        db,
        of,
        ["1", "2"].map((turn_id) => ({
          turn_id,
          source_deleted_at: deleted,
        })) as never[],
      )
    ).map((turn: { unread_files?: unknown }) => turn.unread_files);
  expect(await shown()).toEqual([undefined, undefined]);
  await files().noteUnread(sessionId, "F2", "failed");
  await files().noteUnread(sessionId, "F2", "too_large");
  await files().noteUnread(sessionId, "F1", "unsupported");
  await files().noteUnread(sessionId, "F3", "failed");
  const first = [
    { name: "a.png", reason: "unsupported" },
    { name: "b.log", reason: "too_large" },
  ];
  expect(await shown()).toEqual([first, [{ name: "c.pdf", reason: "failed" }]]);
  expect(await shown(other.sessionId)).toEqual([undefined, undefined]);
  expect(await shown(sessionId, "2026-12-25T00:00:00.000Z")).toEqual([
    undefined,
    undefined,
  ]);
  await files().noteUnread(sessionId, "F3", null);
  expect(await shown()).toEqual([first, undefined]);
  await createPostgresSlackSourceMarkStore(db).dropFile({
    workspaceId,
    teamId: SLACK_TEAM,
    fileId: "F1",
  });
  expect(await shown()).toEqual([first.slice(1), undefined]);
});

test("a deleted message takes its files along, and its settled session is collected again", async () => {
  const { sessionId, workspaceId } = await twoTurns();
  await db.execute(sql`UPDATE sessions SET
    checkpoint_collection_settled_at = now() WHERE id = ${sessionId}::uuid`);
  await createPostgresSlackSourceMarkStore(db).markDeleted({
    workspaceId,
    ...placeOf(FIRST_TS),
    at: new Date(),
  });
  expect(await files().kept(sessionId)).toEqual(new Set(["F3"]));
  expect(await files().reader(sessionId, "F1")).toBeNull();
  expect(await settledAt(sessionId)).toBeNull();
});

test("a deleted file goes from every message of its workspace, and the others stay", async () => {
  const one = await twoTurns();
  const other = await twoTurns();
  await db.execute(sql`UPDATE sessions SET
    checkpoint_collection_settled_at = now()`);
  await createPostgresSlackSourceMarkStore(db).dropFile({
    workspaceId: one.workspaceId,
    teamId: SLACK_TEAM,
    fileId: "F1",
  });
  expect(await files().kept(one.sessionId)).toEqual(new Set(["F2", "F3"]));
  expect(await files().kept(other.sessionId)).toEqual(
    new Set(["F1", "F2", "F3"]),
  );
  expect(await settledAt(one.sessionId)).toBeNull();
  expect(await settledAt(other.sessionId)).not.toBeNull();
});
