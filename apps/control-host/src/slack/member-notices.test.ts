import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { settleDeletionNotices } from "@werft-ai/db/system-notices";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { seedLoginProvider } from "@werft-ai/db/testing/login-provider";
import { memberManageAllow } from "@werft-ai/db/testing/member-manage-allow";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { runMemorySecretScan } from "../reconciler/memory-secrets.ts";
import { staleAgentApp } from "../testing/stale-agent-app.ts";
import { memberNoticeWorld } from "./test-support/member-notices.ts";

// What the workspace's own app tells its members, from the transfer or the
// revoke to the message the fake Slack holds.

const { slack, step, world } = memberNoticeWorld(databasePolicy);
let db: Database;
let close = async () => {};

beforeAll(async () => {
  const client = await migratedPGlite();
  db = drizzle(client, { schema: tables }) as unknown as Database;
  close = () => client.close();
}, 60_000);

afterAll(async () => {
  slack.stop();
  await close();
});

// First: the permissions a version asks for are new to a database once.
test("apps a new version needs approved are told to who may approve them, and a lost answer is not sent again", async () => {
  const w = await world(db);
  await staleAgentApp(db, w.workspaceId);
  await staleAgentApp(db, w.workspaceId);
  let lost = false;
  await step(db, async (...sent) => {
    const response = await fetch(...sent);
    if (lost) return response;
    lost = true;
    throw new Error("the connection closed before the answer");
  });
  await step(db);
  expect((await w.statuses()).sort()).toEqual(["sent", "uncertain"]);
  for (const admin of [w.from, w.to]) {
    expect(w.told(admin).map((message) => message.text)).toEqual([
      expect.stringContaining("Slack에서 승인할 앱이 2개 있습니다"),
    ]);
    expect(JSON.stringify(w.told(admin))).not.toContain("문서");
  }
});

test("a transfer reaches both people, and a revoke the key's owner, once each", async () => {
  const w = await world(db);
  await w.revokeKey();
  expect(await w.transfer()).toEqual({ outcome: "transferred" });
  await step(db);
  await step(db);

  const [given, ...extra] = w.told(w.from);
  expect(extra).toEqual([]);
  expect(given?.text).toContain(
    `<@${w.to.slackUserId}> 님에게 프라이머리 오너를 넘겼습니다`,
  );
  expect(given?.options).not.toHaveProperty("username");
  const texts = w.told(w.to).map((message) => message.text);
  expect(texts).toHaveLength(2);
  expect(texts.join("\n")).toContain(
    `<@${w.from.slackUserId}> 님이 프라이머리 오너를 나에게 넘겼습니다`,
  );
  const revoked = texts.find((text) => text.includes("API 키")) ?? "";
  expect(revoked).toContain("배포 스크립트");
  expect(revoked).not.toContain("박하린");
  expect(revoked).not.toContain(w.from.slackUserId);
  expect(revoked).not.toContain("글로 적은 까닭");
});

test("a way to sign in connected to an account reaches its person alone", async () => {
  const w = await world(db);
  const provider = await seedLoginProvider(db, {
    issuer: "https://keycloak.example.invalid",
    displayName: "Keycloak",
  });
  expect((await w.connectLogin(provider)).outcome).toBe("linked");
  await step(db);
  await step(db);
  expect(w.told(w.to).map((message) => message.text)).toEqual([
    expect.stringContaining("내 계정에 Keycloak 로그인이 추가되었습니다"),
  ]);
  expect(w.told(w.from)).toEqual([]);
});

test("a new owner is told to the owners, but not to the one who made them", async () => {
  const w = await world(db);
  expect((await w.makeAdmin(memberManageAllow)).outcome).toBe("changed");
  await step(db);
  await step(db);
  expect(w.told(w.to).map((message) => message.text)).toEqual([
    expect.stringContaining(
      `오너가 되었습니다\n추가한 사람: <@${w.from.slackUserId}>`,
    ),
  ]);
  expect(w.told(w.from)).toEqual([]);
});

test("[보안] a secret found in stored memory is told by its line, to those who may change the file, and its value to nobody", async () => {
  const w = await world(db);
  const [agentId, folderId] = [randomUUID(), randomUUID()];
  await fixtureAgent(db, {
    id: agentId,
    workspaceId: w.workspaceId,
    slug: "docs",
    name: "문서",
    managingTeamId: await fixtureTeam(db, w.workspaceId),
  });
  const value = fakeSecret("github-pat");
  const write = async (path: string, folderId: string | null) => {
    const [id, body] = [randomUUID(), `- 배포는 금요일\n- ${value}\n`];
    await db.execute(sql`
      INSERT INTO memory_documents (id, workspace_id, scope, agent_id, folder_id, path, state)
      VALUES (${id}, ${w.workspaceId}, ${folderId === null ? "agent" : "folder"},
        ${agentId}, ${folderId}, ${path}, 'quarantined')`);
    await db.execute(sql`
      INSERT INTO memory_revisions (document_id, revision, title, body, body_sha256, scan_status, author_user_id)
      VALUES (${id}, 1, 'a', ${body},
        encode(sha256(convert_to(${body}, 'UTF8')), 'hex'), 'clean', ${w.to.id})`);
    await db.execute(sql`
      UPDATE memory_documents SET state = 'active', current_revision = 1
      WHERE id = ${id}`);
    return id;
  };
  await db.execute(sql`
    INSERT INTO memory_folders (id, workspace_id, agent_id, kind, user_id, key)
    VALUES (${folderId}, ${w.workspaceId}, ${agentId}, 'person', ${w.to.id},
      ${`person:${w.to.id}`})`);
  const all = await write("deploy.md", null);
  const own = await write("mine.md", folderId);
  const logged: unknown[] = [];
  const log = (...line: unknown[]) => logged.push(line);
  await runMemorySecretScan({
    db,
    dryRun: false,
    logger: { info: log, warn: log } as never,
  });
  expect(logged).toEqual([
    [
      "Memory files looked through for secrets",
      { files_count: 2, found_count: 2, unchecked_count: 0 },
    ],
  ]);
  // What a database says of a statement it refuses may hold what was written.
  await runMemorySecretScan({
    db: {
      execute: async () => {
        throw new Error(`refused: ${value}`);
      },
    } as never,
    dryRun: false,
    logger: { info: log, warn: log } as never,
  });
  expect(logged).toHaveLength(2);
  await step(db);
  await step(db);
  const said = [w.from, w.to].map((person) => w.told(person));
  expect(said.map(({ length }) => length)).toEqual([1, 1]);
  const [owner, both] = said.map((messages) => JSON.stringify(messages));
  expect(w.told(w.from)[0]?.text).toContain(
    "deploy.md\n문서 · 미분류 기억 · 2번째 줄",
  );
  expect(owner).toContain(`/agents/${agentId}?tab=memory&file=${all}`);
  expect(owner).not.toContain("mine.md");
  expect(both).toContain("deploy.md");
  expect(both).toContain(`/dm/${agentId}?panel=1&file=${own}`);
  expect(JSON.stringify([said, logged])).not.toContain(value);
});

test("a role changes while Slack refuses every message", async () => {
  const w = await world(db);
  slack.failures.set("chat.postMessage", "invalid_auth");
  try {
    await w.makeAdmin(memberManageAllow);
    await step(db);
  } finally {
    slack.failures.delete("chat.postMessage");
  }
  expect(await w.statuses()).toEqual(["failed"]);
  expect((await w.makeAdmin(memberManageAllow)).outcome).toBe("changed");
});

test("a transfer finishes while Slack keeps a send waiting", async () => {
  const w = await world(db);
  await w.revokeKey();
  const held = Promise.withResolvers<void>();
  const reached = Promise.withResolvers<void>();
  slack.holds.set("chat.postMessage", () => {
    reached.resolve();
    return held.promise;
  });
  const waiting = step(db);
  try {
    await reached.promise;
    expect(await w.transfer()).toEqual({ outcome: "transferred" });
  } finally {
    slack.holds.delete("chat.postMessage");
    held.resolve();
    await waiting;
  }
});

test("a message whose answer was lost is not sent again", async () => {
  const w = await world(db);
  await w.revokeKey();
  await step(db, async (...sent) => {
    await fetch(...sent);
    throw new Error("the connection closed before the answer");
  });
  expect(await w.statuses()).toEqual(["uncertain"]);
  await step(db);
  expect(w.told(w.to)).toHaveLength(1);
});

test("a refusal of one send leaves the app installed and the next notice going", async () => {
  const w = await world(db);
  await w.revokeKey();
  slack.failures.set("chat.postMessage", "invalid_auth");
  try {
    await step(db);
  } finally {
    slack.failures.delete("chat.postMessage");
  }
  expect(await w.installStatus()).toBe("verified");
  await w.transfer();
  await step(db);
  expect(w.told(w.from)).toHaveLength(1);
  expect(w.told(w.to)).toHaveLength(1);
});

test("a token Slack no longer takes disconnects the app and sends nothing more", async () => {
  const w = await world(db);
  await w.transfer();
  slack.failures.set("chat.postMessage", "token_revoked");
  try {
    await step(db);
  } finally {
    slack.failures.delete("chat.postMessage");
  }
  expect(await w.installStatus()).toBe("revoked");
  await step(db);
  expect(await w.statuses()).toEqual(["failed", "failed"]);
  expect([...w.told(w.from), ...w.told(w.to)]).toEqual([]);
});

test("a booked deletion says what became of it where it was told", async () => {
  const w = await world(db);
  const [hiddenId, nameId] = [randomUUID(), randomUUID()];
  const after = new Date(Date.now() + 604_800_000);
  await db.insert(schema.hiddenConversations).values({
    id: hiddenId,
    workspaceId: w.workspaceId,
    sessionId: nameId as never,
    state: "delete_scheduled",
    reason: "other",
    hiderSaw: true,
    hiddenAt: new Date(),
    deleteReason: "personal_data",
    deleteByUserId: w.to.id,
    deleteAfter: after,
  });
  await db.insert(schema.receipts).values({
    id: randomUUID(),
    ownerId: w.workspaceId,
    operation: "schedule_conversation_deletion",
    targetRef: { session_id: null, turn_id: null, request_id: null },
    status: "succeeded",
    result: {
      hidden_id: hiddenId,
      name_id: nameId,
      delete_after: after.toISOString(),
    },
  });
  await schema.enqueueMemberNotice(db, {
    workspaceId: w.workspaceId,
    userId: w.from.id,
    sourceKey: `conversation_deletion:${hiddenId}:${after.toISOString()}`,
    kind: "conversation_deletion_scheduled",
    facts: {
      agent_id: randomUUID(),
      agent_name: null,
      place: "web",
      short_id: nameId.slice(0, 8),
      hidden_id: hiddenId,
      booker_name: "김도현",
      requester_name: null,
      reason: "personal_data",
      reason_written: false,
      delete_after: after.toISOString(),
    },
  });
  await step(db);
  const [asked] = w.told(w.from);
  expect(asked?.text).toContain("대화 삭제를 예약했습니다");
  const here = () => slack.updates.filter((update) => update.ts === asked?.ts);
  await step(db);
  expect(here()).toEqual([]);

  await db.execute(sql`
    UPDATE hidden_conversations SET state = 'hidden', delete_reason = NULL,
      delete_by_user_id = NULL, delete_after = NULL
    WHERE id = ${hiddenId}::uuid`);
  await settleDeletionNotices(
    db,
    { workspaceId: w.workspaceId, hiddenId },
    { state: "cancelled", byUserId: w.to.id, returned: false },
  );
  await step(db);
  await step(db);
  expect(here()).toEqual([
    expect.objectContaining({
      channelId: w.from.slackUserId.replace("U", "D"),
      text: expect.stringContaining("대화 삭제 예약을 취소했습니다"),
    }),
  ]);
  // It stays hidden, and can be opened there.
  expect(JSON.stringify(here())).toContain(`/sessions/hidden/${hiddenId}`);
  expect(w.told(w.from)).toHaveLength(1);
});
