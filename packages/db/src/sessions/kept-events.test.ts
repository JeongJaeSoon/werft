import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { WorkerEvent } from "@werft-ai/contracts";
import type {
  CompanyMasking,
  SessionCatalog,
  WorkerFence,
  WorkerPrincipal,
} from "@werft-ai/platform";
import { companyRules } from "@werft-ai/testkit/company-rules";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { attempts, events, sessions } from "../schema.ts";
import { gatewayFailure, testWorkerGateway } from "../testing/gateway.ts";
import { eventsBefore } from "./attempt-stream.ts";

let client: PGlite;
let db: Database;
let fence: WorkerFence;
let rules: Awaited<ReturnType<CompanyMasking["rulesOf"]>>;

const AT = new Date("2026-12-28T00:00:00.000Z");
const staff = { name: "사번", regex: /staff-\d{4}/g };

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows an append reads: their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  const sessionId = crypto.randomUUID();
  fence = {
    sessionId,
    attemptId: `att-${sessionId}`,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
  };
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: "owner",
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: "app",
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
  });
  await db.insert(attempts).values({
    id: fence.attemptId,
    sessionId,
    executionId: `exec-${sessionId}`,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
    state: "running",
    leaseExpiresAt: new Date("2100-01-01T00:00:00Z"),
  });
  rules = companyRules(staff);
});

afterEach(async () => {
  await client.close();
});

const piece = (sequence: number, text: string) =>
  ({
    event: "assistant",
    data: { type: "assistant", message: { content: [{ type: "text", text }] } },
    source_sequence: sequence,
    occurred_at: AT.toISOString(),
  }) as WorkerEvent;

function append(...batch: WorkerEvent[]) {
  const gateway = testWorkerGateway(db, {} as SessionCatalog, {
    companyRules: {
      rulesOf: async (owner) => {
        expect(owner).toEqual({ sessionId: fence.sessionId });
        return rules;
      },
      eventsBefore: (of, sequence) => eventsBefore(db, of, sequence),
    },
  });
  const { sessionId, attemptId, ...held } = fence;
  return gateway.appendEvents(
    { kind: "session", sessionId, attemptId, ...held } as WorkerPrincipal,
    {
      session_id: sessionId,
      attempt_id: attemptId,
      turn_id: null,
      lease_epoch: held.leaseEpoch,
      execution_generation: held.executionGeneration,
      auth_revision: held.authRevision,
      events: batch,
    },
  );
}

const textOf = (data: unknown) =>
  (data as { message: { content: [{ text: string }] } }).message.content[0]
    .text;

async function stored() {
  const rows = await db
    .select({ payload: events.payload, sentHash: events.sentHash })
    .from(events)
    .where(eq(events.sessionId, fence.sessionId))
    .orderBy(asc(events.id));
  return rows.map(({ payload, sentHash }) => ({
    text: textOf(payload),
    hashed: sentHash !== null,
  }));
}

test("what a worker sends is stored with what the company's rules find hidden", async () => {
  await append(piece(1, "담당자는 staff-1234"), piece(2, "다음 글"));
  expect(await stored()).toEqual([
    { text: "담당자는 [가린 값: 사번]", hashed: true },
    { text: "다음 글", hashed: false },
  ]);
});

test("a value over two appends is hidden in the second by what the first ended with", async () => {
  await append(piece(1, "담당자는 staff-1"));
  await append(piece(2, "234 입니다"));
  expect(await stored()).toEqual([
    { text: "담당자는 staff-1", hashed: false },
    { text: "[가린 값: 사번] 입니다", hashed: true },
  ]);
});

test("the same event sent again is the one stored, whatever the rules are by then", async () => {
  const sent = piece(1, "담당자는 staff-1234");
  await append(sent);
  const first = await stored();
  for (const now of [null, companyRules({ name: "말", regex: /담당자/g })]) {
    rules = now;
    expect(await append(sent)).toMatchObject({ accepted_through: 1 });
  }
  expect(await stored()).toEqual(first);
  expect(await gatewayFailure(append(piece(1, "담당자는 staff-9999")))).toEqual(
    { status: 409, code: "IDEMPOTENCY_CONFLICT" },
  );
});

test("two events under one number are refused though the rules hide what differs", async () => {
  expect(
    await gatewayFailure(
      append(piece(1, "staff-1234"), piece(1, "staff-9999")),
    ),
  ).toEqual({ status: 409, code: "IDEMPOTENCY_CONFLICT" });
  expect(await stored()).toEqual([]);
});

test("the events before one are read up to a hole, oldest first", async () => {
  rules = null;
  await append(piece(1, "하나"), piece(2, "둘"), piece(3, "셋"));
  const texts = async (sequence: number) =>
    (await eventsBefore(db, fence, sequence)).map(({ data }) => textOf(data));
  expect(await texts(4)).toEqual(["하나", "둘", "셋"]);
  expect(await texts(3)).toEqual(["하나", "둘"]);
  expect(await texts(5)).toEqual([]);
});
