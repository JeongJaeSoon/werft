import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  agents,
  agentVersions,
  slackAppQuestions,
  slackApps,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { createPostgresStarterQuestions } from "./slack-app-questions.ts";
import { createPostgresSlackAppStore } from "./slack-apps.ts";

let client: PGlite;
let db: Database;
let workspaceId: string;
const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");
const store = () => createPostgresStarterQuestions(db);
const QUESTIONS = [1, 2, 3].map((n) => ({ title: `t${n}`, message: `m${n}` }));

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: "ws", name: "ws" });
});

afterEach(async () => {
  await client.close();
});

/** Makes `role` the agent's active introduction, as a save does. */
async function introduce(agentId: string, role: string) {
  const versionId = randomUUID();
  const releaseId = randomUUID();
  const versionNo =
    (await db.$count(agentVersions, eq(agentVersions.agentId, agentId))) + 1;
  await db.insert(agentVersions).values({
    id: versionId,
    agentId,
    versionNo,
    card: { role },
    contentSha256: String(versionNo).padStart(64, "0"),
  });
  await db.insert(agentReleases).values({
    id: releaseId,
    agentId,
    versionId,
    cardSha256: "0".repeat(64),
    connectionId: TEST_CONNECTION_ID,
    ...releaseSpecColumns(),
    runtimeConfigSnapshot: {},
    effectiveTools: [],
  });
  await db
    .update(agents)
    .set({ activeReleaseId: releaseId, activationRevision: versionNo })
    .where(eq(agents.id, agentId));
}

async function agentApp(role = "Writes release notes") {
  const agentId = randomUUID();
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: `a-${agentId.slice(0, 8)}`,
    name: "bot",
  });
  await introduce(agentId, role);
  const id = randomUUID();
  await db.insert(slackApps).values({
    id,
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    eventsState: "verified",
    appId: `A${id.slice(0, 8).toUpperCase()}`,
    clientId: `1.${id.slice(0, 8)}`,
    redirectUrl: "https://example.invalid/slack/callback",
  });
  return { id, agentId };
}

const hourLater = () =>
  db
    .update(slackAppQuestions)
    .set({ triedAt: sql`now() - interval '61 minutes'` });

const inManifest = async (agentId: string) =>
  (
    await createPostgresSlackAppStore(db, key).manifestAgent(
      workspaceId,
      agentId,
    )
  )?.questions ?? null;

/** Takes the one app due, and has it made and sent. */
async function broughtUp() {
  const app = await store().claim();
  if (app === null) throw new Error("none due");
  await store().keep(app, QUESTIONS);
  await store().markSent(app);
  return app;
}

test("an app is due once for each introduction, and its manifest offers the questions made of the one it has", async () => {
  const { id, agentId } = await agentApp();
  const app = await store().claim();
  expect(app).toEqual({
    appId: id,
    workspaceId,
    agentId,
    introduction: "Writes release notes",
    unmade: true,
  });
  if (app === null) throw new Error("none due");
  // Taken: not another replica's too.
  expect(await store().claim()).toBeNull();
  expect(await inManifest(agentId)).toBeNull();

  await store().keep(app, QUESTIONS);
  expect(await inManifest(agentId)).toEqual(QUESTIONS);
  expect(await store().unsent(app)).toBe(true);
  await store().markSent(app);
  expect(await store().unsent(app)).toBe(false);
  await hourLater();
  expect(await store().claim()).toBeNull();

  // A save that leaves the introduction as it was asks for nothing.
  await introduce(agentId, "Writes release notes");
  expect(await store().claim()).toBeNull();
  expect(await inManifest(agentId)).toEqual(QUESTIONS);

  // Another introduction is due at once, and never beside the old questions.
  await introduce(agentId, "Reviews pull requests");
  expect(await inManifest(agentId)).toBeNull();
  expect(await store().claim()).toMatchObject({
    introduction: "Reviews pull requests",
    unmade: true,
  });
});

test("what did not come out is due again in an hour, and only what is missing", async () => {
  await agentApp();
  const app = await store().claim();
  if (app === null) throw new Error("none due");
  // The introduction went out with no questions: there was no budget.
  await store().markSent(app);
  expect(await store().unsent(app)).toBe(false);
  expect(await store().claim()).toBeNull();
  await hourLater();
  expect(await store().claim()).toMatchObject({ unmade: true });

  // The questions are kept, and Slack did not take them.
  await store().keep(app, QUESTIONS);
  await hourLater();
  expect(await store().claim()).toMatchObject({ unmade: false });
});

test("one waiting for its next try does not hold up another whose introduction changed", async () => {
  const waiting = await agentApp();
  expect(await store().claim()).toMatchObject({ appId: waiting.id });
  const changed = await agentApp();
  expect(await store().claim()).toMatchObject({ appId: changed.id });
  await introduce(changed.agentId, "Reviews pull requests");
  expect(await store().claim()).toMatchObject({ appId: changed.id });
});

test("questions that came to nothing are not asked for again", async () => {
  const { agentId } = await agentApp("");
  const app = await store().claim();
  expect(app).toMatchObject({ introduction: "", unmade: true });
  if (app === null) throw new Error("none due");
  await store().keep(app, []);
  await store().markSent(app);
  await hourLater();
  expect(await store().claim()).toBeNull();
  expect(await inManifest(agentId)).toEqual([]);
});

test("a paused agent, a stopped workspace, and an app not yet finished or being deleted, are not due", async () => {
  const { id, agentId } = await agentApp();
  const [agent, app, workspace] = [
    eq(agents.id, agentId),
    eq(slackApps.id, id),
    eq(workspaces.id, workspaceId),
  ];
  const notDue = async () => expect(await store().claim()).toBeNull();

  await db.update(agents).set({ status: "paused" }).where(agent);
  await notDue();
  await db.update(agents).set({ status: "active" }).where(agent);

  await db
    .update(workspaces)
    .set({ settings: { kill_switch: true } })
    .where(workspace);
  await notDue();
  await db.update(workspaces).set({ settings: {} }).where(workspace);

  await db.update(slackApps).set({ eventsState: "pending" }).where(app);
  await notDue();
  await db
    .update(slackApps)
    .set({ eventsState: "verified", state: "deleting" })
    .where(app);
  await notDue();

  await db.update(slackApps).set({ state: "created" }).where(app);
  expect(await broughtUp()).toMatchObject({ appId: id });
});
