import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { TOLD_ERRORS_MAX } from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import type { WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { toldErrors, workerCredentials } from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { CATALOG } from "../testing/litellm-catalog.ts";
import { claimedSession } from "../testing/sessions.ts";
import { createPostgresToldErrors } from "./told-errors.ts";

const OWNER = testCaller(crypto.randomUUID());

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;
let told: ReturnType<typeof createPostgresToldErrors>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, CATALOG);
  told = createPostgresToldErrors(db as never);
});
afterAll(() => client.close());

const refused = (host: string) => ({
  error: agentError("ADDRESS_NOT_ALLOWED", { fill: { host } }),
  names: [host],
});

async function attempt() {
  const { scope } = await claimedSession(db, gateway, OWNER);
  const credentialOf = async (purpose: string) => {
    const [row] = await db
      .select({ tokenHash: workerCredentials.tokenHash })
      .from(workerCredentials)
      .where(
        and(
          eq(workerCredentials.attemptId, scope.attempt_id),
          eq(workerCredentials.purpose, purpose),
        ),
      );
    if (row === undefined) throw new Error(`no ${purpose} credential`);
    return row.tokenHash;
  };
  return {
    attemptId: scope.attempt_id,
    sessionId: scope.session_id,
    credentialOf,
  };
}

test("an error told again is kept once, with its id, and is of its own attempt alone", async () => {
  const own = await attempt();
  const other = await attempt();
  await told.keep(own, [refused("a.example.com"), refused("a.example.com")]);
  const [first] = await told.ofAttempt(own.attemptId, 60_000);
  // PGlite's clock ticks once a millisecond.
  await Bun.sleep(5);
  await told.keep(own, [refused("b.example.com")]);
  await Bun.sleep(5);
  await told.keep(own, [refused("a.example.com")]);
  const all = await told.ofAttempt(own.attemptId, 60_000);
  // The one that came last is last, under the id it had.
  expect(all.map(({ names }) => names)).toEqual([
    ["b.example.com"],
    ["a.example.com"],
  ]);
  expect(first?.error.id).toStartWith("e_");
  expect(all[1]).toEqual(first as never);
  expect(await told.ofAttempt(other.attemptId, 60_000)).toEqual([]);
});

test("only what came since is read, the newest when there is more than fits", async () => {
  const own = await attempt();
  await told.keep(own, [refused("old.example.com")]);
  await db
    .update(toldErrors)
    .set({ at: sql`now() - interval '1 minute'` })
    .where(eq(toldErrors.attemptId, own.attemptId));
  expect(await told.ofAttempt(own.attemptId, 30_000)).toEqual([]);
  expect(await told.ofAttempt(own.attemptId, 90_000)).toHaveLength(1);
  const many = Array.from({ length: TOLD_ERRORS_MAX }, (_, at) =>
    refused(`h${at}.example.com`),
  );
  await told.keep(own, many);
  const read = await told.ofAttempt(own.attemptId, 90_000);
  expect(read).toHaveLength(TOLD_ERRORS_MAX);
  expect(read.flatMap(({ names }) => names)).not.toContain("old.example.com");
  expect(
    await told.ofAttempt(own.attemptId, 90_000, TOLD_ERRORS_MAX + 1),
  ).toHaveLength(TOLD_ERRORS_MAX + 1);
});

test("what an address was not reached for goes once it is reached, of its own attempt and address alone", async () => {
  const own = await attempt();
  const other = await attempt();
  const token = await own.credentialOf("egress_report");
  const unreached = (host: string) => ({
    error: agentError("ADDRESS_NOT_CONNECTED", { fill: { host } }),
    names: [host],
  });
  const all = [
    unreached("a.example.com"),
    unreached("b.example.com"),
    refused("a.example.com"),
  ];
  await told.keepByToken(token, all);
  await told.keep(other, all);
  await told.keepByToken(token, [], ["a.example.com"]);
  const left = async (attemptId: string) =>
    (await told.ofAttempt(attemptId, 60_000))
      .map(({ error, names }) => `${error.code} ${names}`)
      .sort();
  expect(await left(own.attemptId)).toEqual([
    "address_not_allowed a.example.com",
    "address_not_connected b.example.com",
  ]);
  expect(await left(other.attemptId)).toHaveLength(3);
});

test("[보안] a report is kept for the attempt whose own token it came with, while that token stands", async () => {
  const own = await attempt();
  const say = (tokenHash: Uint8Array) =>
    told.keepByToken(tokenHash, [refused("a.example.com")]);
  // The worker's own credential, or a model call's, is no command's.
  expect(await say(await own.credentialOf("gateway"))).toBe(false);
  expect(await say(await own.credentialOf("provider"))).toBe(false);
  expect(await say(randomBytes(32))).toBe(false);
  const token = await own.credentialOf("egress_report");
  const setCredential = (
    change: Partial<typeof workerCredentials.$inferInsert>,
  ) =>
    db
      .update(workerCredentials)
      .set(change)
      .where(eq(workerCredentials.tokenHash, token));
  await setCredential({ revokedAt: new Date() });
  expect(await say(token)).toBe(false);
  await setCredential({ revokedAt: null, expiresAt: new Date(0) });
  expect(await say(token)).toBe(false);
  expect(await told.ofAttempt(own.attemptId, 60_000)).toEqual([]);
  await setCredential({ expiresAt: new Date(Date.now() + 60_000) });
  expect(await say(token)).toBe(true);
  expect(await told.ofAttempt(own.attemptId, 60_000)).toHaveLength(1);
});
