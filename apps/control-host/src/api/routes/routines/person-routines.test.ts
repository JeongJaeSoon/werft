import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  type PersonRoutine,
  parseUserId,
  REQUEST_BODY_MAX_BYTES,
  type RoutineLocalTime,
  type RoutineTimeZone,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import {
  makeFixtureRelease,
  releaseAgent,
} from "@werft-ai/db/testing/spec-pins";
import { createPersonRoutineService } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { fakeWebSessions } from "../../../testing/web-session.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerPersonRoutineRoutes } from "./person-routines.ts";

const createApiApp = recordRouteErrors(
  "routes/routines/person-routines.test.ts",
);

const workspaceId = randomUUID();
const people = {
  primary: randomUUID(),
  owner: randomUUID(),
  member: randomUUID(),
  other: randomUUID(),
};
type Who = keyof typeof people;
const web = fakeWebSessions(workspaceId);
const cookieOf = (who: Who) =>
  web.cookieFor(who === "member" || who === "other" ? "member" : "owner", {
    userId: people[who],
  });
let client: PGlite;
let db: schema.Database;
let app: ReturnType<typeof createApiApp>;
let store: ReturnType<typeof schema.createPostgresPersonRoutineStore>;
let agentId: string;

const PATH = "/v1/assistant/routines";
const WORDS = {
  name: "Quiet list",
  instructions: "Gather the quiet things due today.",
  schedule: { kind: "daily", time: "09:00" },
  time_zone: "Asia/Seoul",
};

async function ask(
  who: Who,
  method: string,
  path = "",
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const response = await app.request(`${PATH}${path}`, {
    method,
    headers: {
      Cookie: cookieOf(who),
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}
const made = async (who: Who, over: object = {}) => {
  const answer = await ask(who, "POST", "", {
    id: randomUUID(),
    ...WORDS,
    ...over,
  });
  expect(answer.status).toBe(200);
  return answer.body.routine as PersonRoutine;
};
const personOf = (who: Who) => ({
  workspaceId,
  agentId,
  userId: parseUserId(people[who]),
});
const drafted = (who: Who, replacesId: string | null = null) =>
  store.draft(personOf(who), {
    id: randomUUID(),
    name: "Draft",
    instructions: "The draft's words.",
    schedule: { kind: "daily", time: "10:00" as RoutineLocalTime },
    timeZone: "Asia/Seoul" as RoutineTimeZone,
    replacesId,
  });

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: tables }) as unknown as schema.Database;
  await db
    .insert(schema.workspaces)
    .values({ id: workspaceId, slug: "acme", name: "Acme" });
  for (const [name, id] of Object.entries(people)) {
    await db.insert(schema.users).values({
      id,
      email: `${id}@example.test`,
      displayName: name,
    });
    await db.insert(schema.memberships).values({
      workspaceId,
      userId: id,
      role: name === "member" || name === "other" ? "member" : "owner",
    });
  }
  await db
    .update(schema.workspaces)
    .set({ primaryOwnerUserId: people.primary })
    .where(eq(schema.workspaces.id, workspaceId));
  store = schema.createPostgresPersonRoutineStore(db);
  const authorization = databasePolicy(db);
  app = createApiApp({
    identity: web.identity,
    // A member's own key, who may do all this themselves.
    keyStore: {
      async find(hash) {
        const key = await web.keyStore.find(hash);
        return (
          key && {
            ...key,
            createdByUserId: people.member,
            creatorRole: "member" as const,
          }
        );
      },
    },
    authorization,
    registerRoutes: (router) =>
      registerPersonRoutineRoutes(
        router,
        createPersonRoutineService({
          authorization,
          assistants: schema.createPostgresAssistantStore(db),
          store,
        }),
      ),
  });
}, 60_000);
afterAll(() => client.close());

test("there is none before the workspace has its assistant", async () => {
  const id = randomUUID();
  const revision = { revision: 0 };
  for (const [method, path, body] of [
    ["GET", "", undefined],
    ["POST", "", { id, ...WORDS }],
    ["PUT", `/${id}`, { ...WORDS, ...revision }],
    ["POST", `/${id}/start`, revision],
    ["POST", `/${id}/pause`, undefined],
    ["DELETE", `/${id}`, undefined],
  ] as const) {
    expect((await ask("member", method, path, body)).status).toBe(404);
  }
  const release = await makeFixtureRelease(db, {
    workspaceId,
    assistant: true,
  });
  ({ agentId } = await releaseAgent(db, release));
  await db.insert(schema.agentUsage).values({ workspaceId, agentId });
});

test("a person makes, edits, stops, starts and deletes their own", async () => {
  const id = randomUUID();
  const first = await ask("member", "POST", "", { id, ...WORDS });
  expect(first.body).toMatchObject({
    routine: { id, state: "on", instructions: WORDS.instructions, revision: 0 },
    receipt_id: expect.any(String),
  });
  expect((await ask("member", "POST", "", { id, ...WORDS })).body).toEqual({
    ...first.body,
    receipt_id: null,
  });

  const edit = { ...WORDS, name: "Louder list", revision: 0 };
  expect(
    (await ask("member", "PUT", `/${id}`, edit)).body.routine,
  ).toMatchObject({ name: "Louder list", revision: 1 });
  expect((await ask("member", "PUT", `/${id}`, edit)).status).toBe(409);

  expect(
    (await ask("member", "POST", `/${id}/pause`)).body.routine,
  ).toMatchObject({
    state: "paused",
    paused_reason: "person",
    next_run_at: null,
  });
  const start = (revision: number) =>
    ask("member", "POST", `/${id}/start`, { revision });
  expect((await start(0)).status).toBe(409);
  expect((await start(1)).body.routine).toMatchObject({
    state: "on",
    next_run_at: expect.any(String),
  });

  expect((await ask("member", "DELETE", `/${id}`)).status).toBe(200);
  expect((await ask("member", "DELETE", `/${id}`)).status).toBe(404);
  expect((await ask("member", "GET")).body).toEqual({ routines: [] });
});

test("the same Idempotency-Key makes one routine and answers as it did", async () => {
  const body = { id: randomUUID(), ...WORDS };
  const sent = { "Idempotency-Key": randomUUID() };
  const create = (given: object, headers: Record<string, string>) =>
    ask("member", "POST", "", given, headers);
  const first = await create(body, sent);
  expect(first).toMatchObject({
    status: 200,
    body: { receipt_id: expect.any(String) },
  });
  expect(await create(body, sent)).toEqual(first);
  expect(await create({ ...body, id: randomUUID() }, sent)).toMatchObject({
    status: 409,
    body: { error: { code: "IDEMPOTENCY_CONFLICT" } },
  });
  expect((await create(body, { "Idempotency-Key": "" })).status).toBe(400);
  expect((await ask("member", "GET")).body.routines).toHaveLength(1);

  // A key is its person's: another's with the same one makes their own.
  const theirs = { id: randomUUID(), ...WORDS };
  expect(await ask("other", "POST", "", theirs, sent)).toMatchObject({
    status: 200,
    body: { routine: { id: theirs.id } },
  });
  await ask("other", "DELETE", `/${theirs.id}`);
  await ask("member", "DELETE", `/${body.id}`);
});

test("[보안] nobody else's is there: not another member's, an owner's or the primary owner's to see", async () => {
  const { id } = await made("member");
  for (const who of ["other", "owner", "primary"] as const) {
    expect((await ask(who, "GET")).body).toEqual({ routines: [] });
    const answers = [
      await ask(who, "PUT", `/${id}`, { ...WORDS, revision: 0 }),
      await ask(who, "POST", `/${id}/start`, { revision: 0 }),
      await ask(who, "POST", `/${id}/pause`),
      await ask(who, "DELETE", `/${id}`),
      await ask(who, "POST", "", { id, ...WORDS }),
    ];
    for (const { status, body } of answers) {
      expect(status).toBe(404);
      expect(JSON.stringify(body)).not.toContain("uiet");
    }
  }
  expect((await ask("member", "GET")).body.routines).toHaveLength(1);
  expect((await ask("member", "DELETE", `/${id}`)).status).toBe(200);
});

test("[보안] a draft waits for its person, and is started only as they read it", async () => {
  const first = await made("member");
  const draft = await drafted("member", first.id);
  const listed = (await ask("member", "GET")).body.routines as PersonRoutine[];
  expect(listed.find(({ id }) => id === draft.id)).toMatchObject({
    state: "draft",
    instructions: "The draft's words.",
    replaces_id: first.id,
    next_run_at: null,
  });
  expect((await ask("member", "POST", `/${draft.id}/pause`)).status).toBe(400);
  const start = (revision: number) =>
    ask("member", "POST", `/${draft.id}/start`, { revision });
  expect((await start(draft.revision + 1)).status).toBe(409);
  expect((await start(draft.revision)).body.routine).toMatchObject({
    id: first.id,
    state: "on",
    instructions: "The draft's words.",
  });
  expect((await ask("member", "DELETE", `/${first.id}`)).status).toBe(200);
});

test("whoever may not use the assistant any more only looks, stops and deletes", async () => {
  const { id } = await made("other");
  await db
    .update(schema.agentUsage)
    .set({ scope: "private" })
    .where(eq(schema.agentUsage.agentId, agentId));
  const refused = [
    await ask("other", "POST", "", { id: randomUUID(), ...WORDS }),
    await ask("other", "PUT", `/${id}`, { ...WORDS, revision: 0 }),
    await ask("other", "POST", `/${id}/start`, { revision: 0 }),
  ];
  expect(refused.map(({ status }) => status)).toEqual([403, 403, 403]);
  expect((await ask("other", "GET")).body.routines).toHaveLength(1);
  expect((await ask("other", "POST", `/${id}/pause`)).status).toBe(200);
  expect((await ask("other", "DELETE", `/${id}`)).status).toBe(200);
  await db
    .update(schema.agentUsage)
    .set({ scope: "workspace" })
    .where(eq(schema.agentUsage.agentId, agentId));
});

test("a schedule that never runs, a body that is none and a key are refused", async () => {
  const id = randomUUID();
  const never = {
    schedule: { kind: "once", date: "2020-01-01", time: "09:00" },
  };
  for (const body of [{ id, ...WORDS, ...never }, { id }, {}]) {
    expect((await ask("member", "POST", "", body)).status).toBe(400);
  }
  const huge = {
    id,
    ...WORDS,
    instructions: "x".repeat(REQUEST_BODY_MAX_BYTES),
  };
  for (const [method, path] of [
    ["POST", ""],
    ["PUT", `/${id}`],
    ["POST", `/${id}/start`],
  ] as const) {
    expect((await ask("member", method, path, {})).status).toBe(400);
    expect((await ask("member", method, path, huge)).status).toBe(413);
  }
  const byKey = await app.request(PATH, {
    headers: { Authorization: `Bearer ${web.key.plaintext}` },
  });
  expect(byKey.status).toBe(403);
});
