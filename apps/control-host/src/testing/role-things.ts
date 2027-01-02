// Test fixtures only: rows that a path of the API names and that no route here
// makes without Slack, GitHub or a worker. They are written past the foreign
// keys: who may reach one is under test, and not how it came to be.
import { createHash, randomUUID } from "node:crypto";
import type { Database } from "@werft-ai/db";
import {
  achievementJudgments,
  checkpointOutputs,
  checkpoints,
  conversationInputs,
  githubWork,
  githubWorkflowDispatches,
  linkedAccounts,
  loginMethods,
  modelCalls,
  pullRequests,
  receipts,
  routineCards,
  sessionAchievements,
  sessionPushes,
  skillRepositories,
  skillRepositorySkills,
  userPhotos,
  webSessions,
  webTaskDrafts,
  workspaceMcpConnections,
  workspaceMcpServerIcons,
  workspaceMcpServers,
} from "@werft-ai/db/schema";
import { sql } from "drizzle-orm";

export const PULL_REQUEST = 7;
export const REPOSITORY = "app";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

type Place = { workspaceId: string; agentId: string };
type Talk = { topicId: string; turnId: string };

const pastForeignKeys = <T>(db: Database, use: (tx: Database) => Promise<T>) =>
  db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    return use(tx as never);
  });

/** What a session made; the values are the path's, by `collection/name`. */
export const sessionThings = (
  db: Database,
  { workspaceId, agentId, bindingId }: Place & { bindingId: string },
  sessionId: string,
  userId: string,
) =>
  pastForeignKeys(db, async (tx) => {
    const of = { sessionId, ownerId: workspaceId };
    const ids = {
      "outputs/path": "a.txt",
      "pushes/push_id": randomUUID(),
      "workflow-runs/run_id": Math.floor(Math.random() * 1e9) + 1,
      "receipts/id": randomUUID(),
      "routine-cards/id": randomUUID(),
      "achievements/id": randomUUID(),
      "pull-requests/number": PULL_REQUEST,
      "model-calls/id": randomUUID(),
    };
    const objectKey = `sessions/${sessionId}/out/a.txt`;
    await tx.insert(checkpoints).values({
      sessionId,
      revision: 1,
      manifestRef: `sessions/${sessionId}/checkpoints/1/manifest`,
      manifestSha256: sha(sessionId),
      committedAt: new Date(),
    } as never);
    await tx
      .insert(checkpointOutputs)
      .values({ sessionId, revision: 1, objectKey, bytes: 10 } as never);
    await tx.insert(sessionPushes).values({
      ...of,
      id: ids["pushes/push_id"],
      requestId: randomUUID(),
      actor: {},
      repositoryId: REPOSITORY,
      ref: "refs/heads/fix",
      turnSequence: 1,
      askedAt: new Date(0),
      sentAt: new Date(0),
    } as never);
    await tx.insert(pullRequests).values({
      ...of,
      url: `https://github.com/acme/${sessionId}/pull/${PULL_REQUEST}`,
      repositoryId: REPOSITORY,
      number: PULL_REQUEST,
      head: "fix",
      base: "main",
    } as never);
    await tx.insert(githubWork).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      sessionId,
      githubRepositoryId: ids["workflow-runs/run_id"],
      repositoryId: REPOSITORY,
      pullRequestNumber: PULL_REQUEST,
      startedBy: "opened",
      turnSequence: 1,
    } as never);
    await tx.insert(githubWorkflowDispatches).values({
      runId: ids["workflow-runs/run_id"],
      repositoryId: REPOSITORY,
      sessionId,
      workflow: "a.yml",
      ref: "main",
      receiptId: ids["receipts/id"],
    } as never);
    await tx.insert(receipts).values({
      id: ids["receipts/id"],
      ownerId: workspaceId,
      operation: "close",
      targetRef: { session_id: sessionId },
    } as never);
    await tx.insert(routineCards).values({
      id: ids["routine-cards/id"],
      workspaceId,
      agentId,
      act: "make",
      subject: "a routine",
      changes: {
        name: "a routine",
        instructions: "look",
        schedule: { kind: "daily", time: "09:00" },
        timeZone: "Asia/Seoul",
      },
      target: {
        bindingId,
        channelId: "C0HIDE",
        threadTs: null,
        runTokenMax: null,
      },
      channelId: "C0HIDE",
      closedToGuests: false,
      sessionId,
      turnSequence: 1,
    } as never);
    const judgmentId = randomUUID();
    await tx.insert(achievementJudgments).values({
      ...of,
      id: judgmentId,
      workspaceId,
      trigger: "idle",
      status: "succeeded",
      nextAttemptAt: new Date(),
    } as never);
    await tx.insert(sessionAchievements).values({
      ...of,
      id: ids["achievements/id"],
      workspaceId,
      agentId,
      ruleId: randomUUID(),
      ruleFamilyId: randomUUID(),
      typeId: randomUUID(),
      title: "done",
      link: `/sessions/${sessionId}`,
      evidenceKind: "conversation",
      judge: "always",
      judgmentId,
      reviewState: "needs_review",
    } as never);
    await tx.insert(modelCalls).values({
      exchangeId: ids["model-calls/id"],
      kind: "session",
      model: "a-model",
      endedAs: "succeeded",
      endedAt: new Date(),
      workspaceId,
      agentId,
      sessionId,
      requesterUserId: userId,
    } as never);
    return ids;
  });

/** What is the person's own, beside their conversations. */
export const personThings = (
  db: Database,
  { workspaceId, agentId }: Place,
  userId: string,
  dm: Talk,
  team: Talk,
) =>
  pastForeignKeys(db, async (tx) => {
    const ids = {
      "login-sessions/id": randomUUID(),
      "linked-accounts/id": randomUUID(),
      "login-methods/id": randomUUID(),
      "messages/message_id": randomUUID(),
      "task-drafts/turn_id": dm.turnId,
    };
    await tx.insert(webSessions).values({
      id: ids["login-sessions/id"],
      userId,
      tokenHash: sha(randomUUID()),
      expiresAt: new Date(Date.now() + 3_600_000),
    } as never);
    await tx.insert(linkedAccounts).values({
      id: ids["linked-accounts/id"],
      workspaceId,
      userId,
      provider: "github",
      externalTenant: "github.com",
      externalUserId: randomUUID(),
      verifiedVia: "oauth",
      verifiedAt: new Date(),
    } as never);
    await tx.insert(loginMethods).values({
      id: ids["login-methods/id"],
      userId,
      kind: "oidc",
      issuer: "https://login.example.invalid",
      subject: userId,
    } as never);
    // What is said in the DM itself, outside its threads.
    const floor = { topicId: randomUUID(), turnId: randomUUID() };
    await tx.execute(sql`
      INSERT INTO conversation_topics (id, workspace_id, agent_id,
        conversation_id, conversation_kind, floor)
      SELECT ${floor.topicId}::uuid, workspace_id, agent_id, conversation_id,
        conversation_kind, true
      FROM conversation_topics WHERE id = ${dm.topicId}::uuid`);
    for (const talk of [floor, dm, team]) {
      const id = talk === floor ? ids["messages/message_id"] : randomUUID();
      await tx.insert(conversationInputs).values({
        id,
        workspaceId,
        agentId,
        topicId: talk.topicId,
        seq: 1,
        requesterKind: "user",
        requesterId: userId,
        clientMessageId: id,
        body: "read it",
        slackMirror: "not_target",
      } as never);
      await tx.insert(webTaskDrafts).values({
        turnId: talk.turnId,
        body: "read it",
        sources: { direct: [], inherited: [] },
      } as never);
    }
    return ids;
  });

/** What the workspace has of other services. */
export const workspaceThings = (
  db: Database,
  { workspaceId, agentId }: Place,
  { owner, own, photoOf }: { owner: string; own: string; photoOf: string },
) =>
  pastForeignKeys(db, async (tx) => {
    const serverId = randomUUID();
    const sourceId = randomUUID();
    const skillId = randomUUID();
    await tx.insert(userPhotos).values({
      userId: photoOf,
      loginMethodId: randomUUID(),
      contentType: "image/png",
      bytes: Buffer.from("a"),
      version: "1",
    } as never);
    await tx.insert(workspaceMcpServers).values({
      id: serverId,
      workspaceId,
      name: "notes",
      url: "https://mcp.example.invalid/",
      authKind: "bearer",
      acceptedAuthKinds: ["oauth", "bearer"],
      connectionLayers: ["workspace", "agent", "user"],
      network: "unchecked",
    } as never);
    await tx.insert(workspaceMcpConnections).values([
      { serverId, subject: "workspace" },
      { serverId, subject: `agent:${agentId}`, authKind: "bearer" },
      {
        serverId,
        subject: `user:${own}`,
        authKind: "bearer",
        state: "active",
        connectedByUserId: own,
        connectedAt: new Date(),
        // One tool, off until the person turns it on.
        toolList: { generation: 0, tools: [{ name: "a" }], off: { a: "new" } },
      },
    ] as never);
    await tx.insert(workspaceMcpServerIcons).values({
      serverId,
      contentType: "image/png",
      bytes: Buffer.from("a"),
      version: "1",
    } as never);
    await tx.insert(skillRepositories).values({
      id: sourceId,
      workspaceId,
      repositoryId: 1,
      repository: "acme/skills",
      sourceName: "acme",
      ref: "main",
      connectionId: randomUUID(),
      installationId: 1,
      ownerId: 1,
      createdBy: owner,
    } as never);
    await tx.insert(skillRepositorySkills).values({
      id: skillId,
      skillRepositoryId: sourceId,
      name: "notes",
      path: "notes",
      treeSha: "0".repeat(40),
      fileCount: 1,
      totalBytes: 1,
      hasScripts: false,
    } as never);
    return {
      "mcp-servers/id": serverId,
      "workspace-servers/server_id": serverId,
      "skill-repositories/id": sourceId,
      "skills/skill_id": skillId,
    };
  });
