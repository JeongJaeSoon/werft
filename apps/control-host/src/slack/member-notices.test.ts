import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { seedLoginProvider } from "@werft-ai/db/testing/login-provider";
import { memberManageAllow } from "@werft-ai/db/testing/member-manage-allow";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { staleAgentApp } from "../testing/stale-agent-app.ts";
import { memberNoticeWorld } from "./test-support/member-notices.ts";

// What the workspace's own app tells its members, from the transfer or the
// revoke to the message the fake Slack holds.

const { slack, step, world } = memberNoticeWorld();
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
      expect.stringContaining("회원님이 승인할 앱은 2개입니다"),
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
  expect(given?.text).toContain("프라이머리 오너를 김도현 님에게 넘겼습니다");
  expect(given?.options).not.toHaveProperty("username");
  const texts = w.told(w.to).map((message) => message.text);
  expect(texts).toHaveLength(2);
  expect(texts.join("\n")).toContain("박하린 님이 한빛랩의 프라이머리 오너를");
  const revoked = texts.find((text) => text.includes("API 키")) ?? "";
  expect(revoked).toContain("오너가 회원님의 API 키(“배포 스크립트”)");
  expect(revoked).not.toContain("박하린");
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
    expect.stringContaining("새 로그인 방법(Keycloak)이 연결되었습니다"),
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
      "오너가 되었습니다\n박하린 님이 회원님을 오너로 바꿨습니다",
    ),
  ]);
  expect(w.told(w.from)).toEqual([]);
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
  expect(asked?.text).toContain("대화 삭제가 예약됐습니다");
  const here = () => slack.updates.filter((update) => update.ts === asked?.ts);
  await step(db);
  expect(here()).toEqual([]);

  await db.execute(sql`
    UPDATE hidden_conversations SET state = 'hidden', delete_reason = NULL,
      delete_by_user_id = NULL, delete_after = NULL
    WHERE id = ${hiddenId}::uuid`);
  await step(db);
  await step(db);
  expect(here()).toEqual([
    expect.objectContaining({
      channelId: w.from.slackUserId.replace("U", "D"),
      text: expect.stringContaining("삭제 예약이 취소됐습니다"),
    }),
  ]);
  expect(JSON.stringify(here())).not.toContain("/sessions/hidden");
  expect(w.told(w.from)).toHaveLength(1);
});
