import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
} from "@werft-ai/contracts";
import type { RepositoryReadLocation } from "@werft-ai/contracts/repository-reads";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { createPostgresConversationStore } from "./conversation-store.ts";
import { recordTurnRepositoryRead } from "./turn-repository-reads.ts";

const TEAM = "T0REPOREAD";
const CHANNEL = "C0REPOREAD";
const REPOSITORY = "catalog-repo-1";

const sha = () => randomBytes(20).toString("hex");

describe("the repository places a turn read", () => {
  let client: PGlite;
  let db: Database;
  let workspaceId: string;
  let agentId: string;
  let conversationId: ConversationId;
  let topicId: ConversationTopicId;

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    workspaceId = randomUUID();
    agentId = randomUUID();
    await client.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'acme', 'acme')",
      [workspaceId],
    );
    const team = await fixtureTeam(db, workspaceId);
    await client.query(
      withAdminTeam(
        "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status) VALUES ($1, $2, $3, 'agent', 'agent', 'active')",
      ),
      [agentId, workspaceId, team],
    );
    const conversations = createPostgresConversationStore(db);
    conversationId = (
      await conversations.findOrCreateConversation({
        kind: "channel",
        workspaceId,
        agentId,
        teamId: TEAM,
        channelId: CHANNEL,
      })
    ).id;
    topicId = (
      await conversations.findOrCreateThreadTopic(conversationId, {
        teamId: TEAM,
        channelId: CHANNEL,
        threadTs: "1700000000.000100",
      })
    ).id;
  }, 60_000);

  afterEach(async () => {
    await client.close();
  });

  /** A running turn of the agent's own, or a routine run's. */
  async function turn(
    origin: "m2" | "routine_run" = "m2",
  ): Promise<ConversationTurnId> {
    const id = randomUUID() as ConversationTurnId;
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
         conversation_id, topic_id, origin, state, requester_kind, requester_id)
       VALUES ($1, $2, $3, $4, $5, $6, 'running', $7, $8)`,
      [
        id,
        workspaceId,
        agentId,
        conversationId,
        topicId,
        origin,
        origin === "m2" ? "agent" : "routine",
        origin === "m2" ? agentId : randomUUID(),
      ],
    );
    return id;
  }

  const file = (path: string, commit: string): RepositoryReadLocation => ({
    kind: "file",
    repository: REPOSITORY,
    path,
    number: null,
    commit,
  });

  const sorted = <T>(list: T[]) =>
    list
      .map((row) => [JSON.stringify(row), row] as const)
      .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
      .map(([, row]) => row);

  const rows = async (turnId: ConversationTurnId) =>
    sorted(
      (
        await client.query<{
          repository: string;
          kind: string;
          path: string | null;
          number: number | null;
          commit_sha: string | null;
        }>(
          "SELECT repository, kind, path, number, commit_sha FROM conversation_turn_repository_reads WHERE turn_id = $1",
          [turnId],
        )
      ).rows,
    );

  const record = (turnId: ConversationTurnId, place: RepositoryReadLocation) =>
    recordTurnRepositoryRead(db, { turnId, place });

  test("a place read twice in a running turn is one row, kept as first read; another place is another row", async () => {
    const turnId = await turn();
    const commit = sha();
    expect(await record(turnId, file("src/a.ts", commit))).toBe("recorded");
    const [first] = (
      await client.query<{ read_at: Date }>(
        "SELECT read_at FROM conversation_turn_repository_reads WHERE turn_id = $1",
        [turnId],
      )
    ).rows;
    // Another line window of the same file is the same place.
    expect(await record(turnId, file("src/a.ts", commit))).toBe("recorded");
    expect(await record(turnId, file("src/b.ts", commit))).toBe("recorded");
    expect(await rows(turnId)).toEqual([
      {
        repository: REPOSITORY,
        kind: "file",
        path: "src/a.ts",
        number: null,
        commit_sha: commit,
      },
      {
        repository: REPOSITORY,
        kind: "file",
        path: "src/b.ts",
        number: null,
        commit_sha: commit,
      },
    ]);
    const [kept] = (
      await client.query<{ read_at: Date }>(
        "SELECT read_at FROM conversation_turn_repository_reads WHERE turn_id = $1 AND path = 'src/a.ts'",
        [turnId],
      )
    ).rows;
    expect(kept?.read_at.toISOString()).toBe(first?.read_at.toISOString());
  });

  test("a pull request's checks at two commits are two rows; one commit, or the pull request's own checks, read twice is one", async () => {
    const turnId = await turn();
    const [a, b] = [sha(), sha()];
    const byCommit = (commit: string): RepositoryReadLocation => ({
      kind: "ci_status",
      repository: REPOSITORY,
      path: null,
      number: null,
      commit,
    });
    const byPullRequest: RepositoryReadLocation = {
      kind: "ci_status",
      repository: REPOSITORY,
      path: null,
      number: 42,
      commit: null,
    };
    for (const place of [
      byCommit(a),
      byCommit(a),
      byCommit(b),
      byPullRequest,
      byPullRequest,
    ]) {
      expect(await record(turnId, place)).toBe("recorded");
    }
    expect(await rows(turnId)).toEqual(
      sorted(
        [
          { number: null, commit_sha: a },
          { number: null, commit_sha: b },
          { number: 42, commit_sha: null },
        ].map((place) => ({
          repository: REPOSITORY,
          kind: "ci_status",
          path: null,
          ...place,
        })),
      ),
    );
  });

  test("an ended turn records nothing, whatever it ended as", async () => {
    for (const end of [
      "state = 'decided', decision = 'no_reply'",
      "state = 'no_decision'",
      "state = 'voided_by_delete'",
    ]) {
      const turnId = await turn();
      await client.query(
        `UPDATE conversation_turns SET ${end}, ended_at = now() WHERE id = $1`,
        [turnId],
      );
      expect([end, await record(turnId, file("src/a.ts", sha()))]).toEqual([
        end,
        "turn_ended",
      ]);
      expect(await rows(turnId)).toEqual([]);
    }
  });

  test("a turn that is gone, or a routine run's, records nothing and throws nothing", async () => {
    const gone = randomUUID() as ConversationTurnId;
    expect(await record(gone, file("src/a.ts", sha()))).toBe("turn_ended");
    const routine = await turn("routine_run");
    expect(await record(routine, file("src/a.ts", sha()))).toBe("turn_ended");
    expect(await rows(routine)).toEqual([]);
  });

  test("deleting a turn takes the places it read", async () => {
    const turnId = await turn();
    const other = await turn();
    await record(turnId, file("src/a.ts", sha()));
    await record(other, file("src/a.ts", sha()));
    await client.query("DELETE FROM conversation_turns WHERE id = $1", [
      turnId,
    ]);
    expect(await rows(turnId)).toEqual([]);
    expect(await rows(other)).toHaveLength(1);
  });

  test("the table refuses a kind it does not know, a place of another kind's shape, and a commit that is not a sha", async () => {
    const turnId = await turn();
    const insert = (
      kind: string,
      path: string | null,
      number: number | null,
      commit: string | null,
    ) =>
      client.query(
        "INSERT INTO conversation_turn_repository_reads (turn_id, repository, kind, path, number, commit_sha) VALUES ($1, $2, $3, $4, $5, $6)",
        [turnId, REPOSITORY, kind, path, number, commit],
      );
    await expect(insert("issue", null, 7, null)).rejects.toThrow(
      /conversation_turn_repository_reads_kind_check/,
    );
    await expect(insert("file", "src/a.ts", 7, sha())).rejects.toThrow(
      /conversation_turn_repository_reads_shape_check/,
    );
    await expect(insert("file", null, null, sha())).rejects.toThrow(
      /conversation_turn_repository_reads_shape_check/,
    );
    await expect(insert("ci_status", null, 7, sha())).rejects.toThrow(
      /conversation_turn_repository_reads_shape_check/,
    );
    await expect(insert("file", "src/a.ts", null, "HEAD")).rejects.toThrow(
      /conversation_turn_repository_reads_place_check/,
    );
    expect(await rows(turnId)).toEqual([]);
  });
});
