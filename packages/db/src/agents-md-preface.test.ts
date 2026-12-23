import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { WorkerCapabilities } from "@werft-ai/contracts";
import type { WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "./schema.ts";
import { agentReleases, agentVersions, sessions, turns } from "./schema.ts";
import { cancelQueuedInput } from "./sessions/control-unit-of-work.ts";
import { NEW_WORKER_LINE } from "./sessions/cut-off-input.ts";
import {
  runNextTurn,
  type TestWorker,
  testWorkerGateway,
} from "./testing/gateway.ts";
import { confirmExecutionGone } from "./testing/launches.ts";
import {
  claimLaunch,
  queuedSession,
  sampleAppCatalog,
  sendInput,
} from "./testing/sessions.ts";
import {
  activatedRelease,
  makeFixtureRelease,
  TEST_MODEL,
} from "./testing/spec-pins.ts";

/**
 * The agent's instructions reach a work session twice: whole in the claim's
 * runtime_config, for a worker that announced `agents_md`, and as a turn's
 * preface when they changed since the session's previous turn. A resumed
 * engine replays the system prompt it recorded, so the preface is what tells
 * it of a change, on whichever attempt the next turn runs.
 */

const OWNER = testCaller(randomUUID());
const CAPABLE: WorkerCapabilities = { agents_md: true };

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
});

afterEach(async () => {
  await client.close();
});

const digestOf = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const cardOf = (text: string | null) =>
  text === null ? {} : { agents_md: text };

/** A session on a release whose card holds `text`. */
async function sessionWith(text: string | null) {
  const release = await makeFixtureRelease(db, { card: cardOf(text) });
  const sessionId = await queuedSession(db, {
    principal: OWNER,
    agentReleaseId: release,
  });
  return { release, sessionId };
}

/** A later release of the agent, made active, whose card holds `text`. */
async function activatedWith(earlier: string, text: string | null) {
  const [row] = await db
    .select({ version: agentVersions })
    .from(agentReleases)
    .innerJoin(agentVersions, eq(agentVersions.id, agentReleases.versionId))
    .where(eq(agentReleases.id, earlier));
  if (!row) throw new Error("no version");
  const { agents_md: _, ...card } = row.version.card as Record<string, unknown>;
  const versionId = randomUUID();
  const next = { ...card, ...cardOf(text) };
  await db.insert(agentVersions).values({
    ...row.version,
    id: versionId,
    versionNo: row.version.versionNo + 1,
    card: next,
    contentSha256: digestOf(JSON.stringify(next)),
  });
  return activatedRelease(db, earlier, {}, { versionId });
}

async function next(worker: TestWorker) {
  const answer = await gateway.nextInput(worker.principal, worker.scope);
  if (!answer.input) throw new Error("no input delivered");
  return answer.input;
}

async function turnRow(sessionId: string, turnId: string) {
  const [row] = await db
    .select({ digest: turns.agentsMdDigest, message: turns.message })
    .from(turns)
    .where(
      and(eq(turns.sessionId, sessionId), eq(turns.sequence, Number(turnId))),
    );
  return row;
}

/**
 * The session's first turn ran under `before` on one worker, which went;
 * `after` is in force when the next worker claims the second.
 */
async function secondTurn(before: string | null, after: string | null) {
  const { release, sessionId } = await sessionWith(before);
  const first = await claimLaunch(db, gateway, sessionId, CAPABLE);
  await runNextTurn(gateway, first.worker);
  await confirmExecutionGone(db, first.worker.executionId);
  if (after !== before) await activatedWith(release, after);
  await sendInput(db, OWNER, sessionId, "second input");
  return { sessionId, ...(await claimLaunch(db, gateway, sessionId, CAPABLE)) };
}

describe("agent instructions in the claim", () => {
  test("a worker that announced agents_md is handed the instructions whole", async () => {
    const text = `Answer as the release reviewer. ${randomUUID()}`;
    const { sessionId } = await sessionWith(text);
    const { claimed } = await claimLaunch(db, gateway, sessionId, CAPABLE);
    expect(claimed.runtime_config.agents_md).toBe(text);
  });

  test("a worker that did not announce agents_md is handed none, and its claim goes through", async () => {
    const { sessionId } = await sessionWith("Be brief.");
    const { claimed } = await claimLaunch(db, gateway, sessionId, {});
    expect(claimed.session_id).toBe(sessionId);
    expect("agents_md" in claimed.runtime_config).toBe(false);
  });

  test("a preview session keeps its own release's instructions when another release is active", async () => {
    const { release, sessionId } = await sessionWith("own");
    await db
      .update(sessions)
      .set({ preview: true })
      .where(eq(sessions.id, sessionId));
    await activatedWith(release, "active");
    const { claimed } = await claimLaunch(db, gateway, sessionId, CAPABLE);
    expect(claimed.runtime_config.agents_md).toBe("own");
  });
});

describe("a turn's preface", () => {
  test("the first turn carries none and records the digest it was handed out under", async () => {
    const text = `Be brief. ${randomUUID()}`;
    const { sessionId } = await sessionWith(text);
    const { worker } = await claimLaunch(db, gateway, sessionId, CAPABLE);
    const first = await next(worker);
    expect(first.preface).toBeUndefined();
    expect((await turnRow(sessionId, first.turn_id))?.digest).toBe(
      digestOf(text),
    );
  });

  test("unchanged instructions add no preface", async () => {
    const { worker } = await secondTurn("Be brief.", "Be brief.");
    expect((await next(worker)).preface).toBeUndefined();
  });

  test("changed instructions come whole as the preface, the turn records their digest, and the person's input stays theirs", async () => {
    const after = `Be thorough. ${randomUUID()}`;
    const { sessionId, claimed, worker } = await secondTurn("Be brief.", after);
    expect(claimed.runtime_config.agents_md).toBe(after);
    const second = await next(worker);
    expect(second.preface).toEqual({ agents_md: after });
    expect(second.message).toBe(`${NEW_WORKER_LINE}\n\nsecond input`);
    expect(await turnRow(sessionId, second.turn_id)).toEqual({
      digest: digestOf(after),
      message: "second input",
    });
  });

  test("instructions taken out come as a preface of none", async () => {
    const { sessionId, worker } = await secondTurn("Be brief.", null);
    const second = await next(worker);
    expect(second.preface).toEqual({ agents_md: null });
    expect((await turnRow(sessionId, second.turn_id))?.digest).toBeNull();
  });

  test("a third turn is weighed against the second, not the first", async () => {
    const after = `Be thorough. ${randomUUID()}`;
    const { sessionId, worker } = await secondTurn("Be brief.", after);
    await runNextTurn(gateway, worker);
    await sendInput(db, OWNER, sessionId, "third input");
    expect((await next(worker)).preface).toBeUndefined();
  });

  test("an earlier turn that was never handed out is passed over", async () => {
    const { sessionId } = await sessionWith("Be brief.");
    const { worker } = await claimLaunch(db, gateway, sessionId, CAPABLE);
    await runNextTurn(gateway, worker);
    await sendInput(db, OWNER, sessionId, "withdrawn input");
    await cancelQueuedInput(db, sessionId, {
      now: new Date(),
      by: "terminate",
    });
    await sendInput(db, OWNER, sessionId, "third input");
    const third = await next(worker);
    expect(third.message).toBe("third input");
    expect(third.preface).toBeUndefined();
  });

  test("a turn handed out again carries the same preface", async () => {
    const after = `Be thorough. ${randomUUID()}`;
    const { worker } = await secondTurn("Be brief.", after);
    const handed = await next(worker);
    const again = await next(worker);
    expect(again.turn_id).toBe(handed.turn_id);
    expect(again.preface).toEqual({ agents_md: after });
  });
});
