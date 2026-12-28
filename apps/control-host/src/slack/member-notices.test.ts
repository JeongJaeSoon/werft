import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import { seedLoginProvider } from "@werft-ai/db/testing/login-provider";
import { memberManageAllow } from "@werft-ai/db/testing/member-manage-allow";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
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
  db = drizzle(client, { schema }) as unknown as Database;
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
  expect(revoked).toContain("어드민이 회원님의 API 키(“배포 스크립트”)");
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
    expect.stringContaining("새 로그인 수단(Keycloak)이 연결되었습니다"),
  ]);
  expect(w.told(w.from)).toEqual([]);
});

test("a new admin is told to the admins, but not to the one who made them", async () => {
  const w = await world(db);
  expect((await w.makeAdmin(memberManageAllow)).outcome).toBe("changed");
  await step(db);
  await step(db);
  expect(w.told(w.to).map((message) => message.text)).toEqual([
    expect.stringContaining(
      "어드민이 되었습니다\n박하린 님이 회원님을 어드민으로 바꿨습니다",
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
