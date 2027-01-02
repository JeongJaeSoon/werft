import { beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { SESSION_SCOPE_VALUES } from "@werft-ai/contracts";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  createConversationHidingService,
  requirePermitted,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createDatabaseAgentAuthority } from "../access-control/agent-authority.ts";
import { createPostgresDecisionLog } from "../access-control/authz-decisions.ts";
import { createDatabaseIdentityReader } from "../access-control/identity-reader.ts";
import { createPostgresSessionShareStore } from "../access-control/session-shares.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessionHidingOf } from "../sessions/index.ts";
import {
  allowCodeChannels,
  begunWork,
  moveWork,
} from "../testing/code-channel-hiding.ts";
import { putWords } from "../testing/conversation-words.ts";
import {
  actIn,
  besideAgent,
  copyOf,
  deletedBy,
  HIDING_CHANNEL,
  type HidingWorld,
  hidingDm,
  hidingThread,
  hidingWorld,
} from "../testing/hiding.ts";
import { idOf, person } from "../testing/people.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";

// Who may do what to a hidden conversation, asked of the service over the
// policy as the control host composes it.

let db: Database;
let world: HidingWorld;
let authorization: ReturnType<typeof createAuthorizationPolicy>;
let service: ReturnType<typeof createConversationHidingService>;
let threads = 0;

beforeAll(async () => {
  db = drizzle({ client: await migratedPGlite(), schema }) as Database;
  world = await hidingWorld(db);
  authorization = createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(db),
    agents: createDatabaseAgentAuthority(db),
    sessions: createPostgresSessionShareStore(db),
    decisions: createPostgresDecisionLog(db),
  });
  service = createConversationHidingService({
    authorization,
    store: createPostgresConversationHiding(db, "disabled"),
  });
});

/** "ok", or the refusal's reason, else its code. */
const answer = (work: Promise<unknown>) =>
  work.then(
    () => "ok",
    (error: unknown) => {
      if (!(error instanceof SessionServiceError)) throw error;
      const details = error.details as { reason_code?: string } | null;
      return details?.reason_code ?? error.code;
    },
  );

const newThread = () => hidingThread(db, world, `${1700010000 + ++threads}.0`);

/** The owner's own key, with every scope a key can hold. */
async function adminsKey(): Promise<Caller> {
  const id = randomUUID();
  const workspaceId = world.workspaceId;
  await db.insert(schema.apiKeys).values({
    id,
    keyHash: Buffer.from(randomUUID()),
    ownerId: workspaceId,
    workspaceId,
    kind: "personal",
    createdByUserId: idOf(world.admin),
    scopes: [...SESSION_SCOPE_VALUES],
  });
  return callerFor(
    {
      kind: "api_key",
      id,
      owner_id: workspaceId,
      workspace_id: workspaceId,
      scopes: [...SESSION_SCOPE_VALUES],
    },
    { kind: "api" },
    randomUUID(),
    { creatorId: idOf(world.admin) },
  );
}

/**
 * What becomes of a hidden conversation for each: whether it is in their
 * list, what they are told of a deletion nobody booked, and who brings it
 * back, the last of them being one who may.
 */
async function afterHiding(hiddenId: string, who: Caller) {
  const { items } = await service.list(who, { limit: 100 });
  const row = items.find((item) => item.id === hiddenId);
  return [
    row === undefined ? "not there" : row.conversation ? "whole" : "id alone",
    await answer(service.cancelDeletion(who, hiddenId)),
    await answer(service.restore(who, hiddenId, {})),
  ];
}

test("[보안] who stopped being an owner since the policy let them in hides, deletes and calls off nothing", async () => {
  const store = createPostgresConversationHiding(db, "disabled");
  const demoted = await person(db, world.workspaceId, "owner");
  const [thread, dm] = [await newThread(), await hidingDm(db, world)];
  const booked = await deletedBy(db, world, demoted, thread.sessionId);
  await db.execute(sql`
    UPDATE memberships SET role = 'member'
    WHERE user_id = ${idOf(demoted)}::uuid`);
  const act = () => actIn(world, demoted);
  const refused = { outcome: "refused", refusal: "owner_only" } as const;
  const other = await newThread();
  const ref = { by: "id", id: other.sessionId } as const;
  expect(await store.hide({ ...act(), ref })).toEqual(refused);
  expect(
    await store.scheduleDeletion({ ...act(), ref, reason: "requested" }),
  ).toEqual(refused);
  expect(
    await store.scheduleDeletion({
      ...act(),
      ref: { by: "id", id: dm.sessionId },
      reason: "requested",
    }),
  ).toEqual({ outcome: "refused", refusal: "not_found" });
  expect(await store.cancelDeletion({ ...act(), hiddenId: booked })).toEqual(
    refused,
  );
  for (const { sessionId } of [other, dm]) {
    expect(await sessionHidingOf(db, sessionId)).toBeNull();
  }
});

test("[보안] a member who saw a channel's conversation reads nothing of it by its link once it is hidden", async () => {
  const { member, admin } = world;
  const { sessionId } = await newThread();
  const shown = await service.preview(member, sessionId);
  expect(shown).toMatchObject({ state: "shown", hide_refusal: "role" });
  expect(shown).toHaveProperty("conversation.session_id", sessionId);
  await service.hide(admin, { conversation: sessionId });
  expect(await service.preview(member, sessionId)).toEqual({
    ...shown,
    conversation: null,
  } as never);
});

test("a hidden channel's conversation is the owners' who see it, and a 1:1 its person's", async () => {
  const { member, admin, primaryOwner } = world;
  const other = await person(db, world.workspaceId, "member");
  const [thread, dm] = [await newThread(), await hidingDm(db, world)];
  const hidden = async (by: Caller, conversation: string) =>
    (await service.hide(by, { conversation })).id;
  const [team, own] = [
    await hidden(admin, thread.sessionId),
    await hidden(member, dm.sessionId),
  ];
  const OUT = ["not there", "role", "NOT_FOUND"];
  for (const who of [member, other]) {
    const answers = await afterHiding(team, who);
    expect(answers.slice(0, 2)).toEqual(OUT.slice(0, 2));
    expect(answers[2]).not.toBe("ok");
  }
  expect(await afterHiding(team, primaryOwner)).toEqual([
    "whole",
    "wrong_state",
    "ok",
  ]);
  expect(await afterHiding(own, other)).toEqual([
    "not there",
    "NOT_FOUND",
    "NOT_FOUND",
  ]);
  for (const who of [admin, primaryOwner]) {
    // An owner may delete it by its link, so they are told how it stands.
    expect(await afterHiding(own, who)).toEqual([
      "not there",
      "wrong_state",
      "conversation_unseen",
    ]);
  }
  expect(await afterHiding(own, member)).toEqual([
    "whole",
    "wrong_state",
    "ok",
  ]);
});

test("one whose deletion is booked is answered as it stands to who would hide it, and named by nothing to who knows only what went on from it", async () => {
  const { member, admin } = world;
  const [thread, dm] = [await newThread(), await hidingDm(db, world)];
  const copy = await copyOf(db, world, thread.sessionId, member);
  await db.execute(sql`
    INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
    SELECT id, owner_id, workspace_id, 'private' FROM sessions
    WHERE id = ${copy}::uuid`);
  const book = (conversation: string) =>
    service.delete(admin, { conversation, reason: "personal_data" });
  const booked = await book(thread.sessionId);
  const own = await book(dm.sessionId);
  expect(await service.hide(admin, { conversation: thread.sessionId })).toEqual(
    booked,
  );
  expect(
    await service.hide(member, { conversation: dm.sessionId }),
  ).toMatchObject({
    id: own.id,
    state: "delete_scheduled",
    delete_after: own.delete_after,
  });
  const refused = await service
    .hide(member, { conversation: copy })
    .catch((error: unknown) => error);
  expect(refused).toMatchObject({
    code: "REQUEST_STALE",
    details: {
      reason_code: "already_hidden",
      state: "delete_scheduled",
      delete_after: booked.delete_after,
    },
  });
  expect(Bun.inspect(refused)).not.toContain(booked.id);
});

test("a conversation is placed by its thread, and its channel named only to who may know the name", async () => {
  const { sessionId } = await newThread();
  const named = createConversationHidingService({
    authorization,
    store: createPostgresConversationHiding(db, "disabled"),
    channels: {
      named: async ({ viewerUserId }) => ({
        name: viewerUserId === idOf(world.admin) ? "support" : null,
        is_private: true,
      }),
      botName: async () => null,
    },
  });
  const place = async (caller: Caller) => {
    const found = await named.preview(caller, sessionId);
    return found.state === "shown" ? found.conversation?.place : null;
  };
  const thread_url = `https://slack.com/archives/${HIDING_CHANNEL}/p${1700010000 + threads}0`;
  expect([await place(world.admin), await place(world.primaryOwner)]).toEqual([
    { kind: "channel", channel_name: "support", thread_url, in_slack: true },
    { kind: "channel", channel_name: null, thread_url, in_slack: true },
  ]);
});

test("the link to any message of a code channel finds the thread its work came from", async () => {
  await allowCodeChannels(db, world);
  const threadTs = `${1700010000 + ++threads}.000100`;
  const work = await begunWork(db, world, threadTs);
  await moveWork(db, world, work, "C0CODE");
  const { sessionId } = await hidingThread(
    db,
    await besideAgent(db, world),
    "1700020000.000100",
    world.member,
    "C0CODE",
  );
  for (const pasted of [
    "https://acme.slack.com/archives/C0CODE/p1700020000000900?thread_ts=1700020000.000100&cid=C0CODE",
    "https://acme.slack.com/archives/C0CODE/p1700020001000200",
  ]) {
    const found = await service.preview(world.admin, pasted);
    if (found.state !== "shown") throw new Error(found.state);
    expect(found.conversation).toMatchObject({
      topic_id: work.topicId,
      place: {
        thread_url: `https://slack.com/archives/${HIDING_CHANNEL}/p${threadTs.replace(".", "")}`,
      },
    });
    expect(found.conversation?.sessions.map(({ id }) => String(id))).toEqual([
      work.sessionId,
      sessionId,
    ]);
  }
});

test("a routine made there is named only to who may see its agent, and work nobody knows the end of is told of", async () => {
  const topic = await newThread();
  const threadTs = `${1700010000 + threads}.0`;
  await putWords(db, world, topic, randomUUID(), {
    threadTs,
    besideTs: threadTs,
  });
  const store = createPostgresConversationHiding(db, "disabled");
  const unseeing: typeof authorization = {
    ...authorization,
    authorize: async (request, how) => {
      const decided = await authorization.authorize(request, how);
      return request.action === "agent.read"
        ? { ...decided, outcome: "deny" }
        : decided;
    },
  };
  const told = async (of: typeof authorization) => {
    const found = await createConversationHidingService({
      authorization: of,
      store,
    }).preview(world.admin, topic.sessionId);
    if (found.state !== "shown") throw new Error(found.state);
    const { routine_count, routines, unsettled_work } =
      found.conversation ?? {};
    return [routine_count, routines?.map(({ name }) => name), unsettled_work];
  };
  expect(await told(authorization)).toEqual([
    1,
    ["monday pull requests"],
    false,
  ]);
  await db.execute(sql`
    UPDATE sessions SET workspace_retained_until = now() + interval '1 day'
    WHERE id = ${topic.sessionId}::uuid`);
  expect(await told(unseeing)).toEqual([1, [], true]);
});

describe("a session of a hidden conversation", () => {
  const read = (caller: Caller, sessionId: string) =>
    answer(
      requirePermitted(authorization, caller, "session.read", {
        kind: "session",
        id: sessionId,
      }),
    );
  const audit = (caller: Caller, sessionId: string) =>
    answer(
      requirePermitted(
        authorization,
        {
          ...caller,
          subject: {
            ...caller.subject,
            justification_category: "security_incident",
            justification_reference: "SEC-1",
          },
        },
        "session.audit_read",
        { kind: "session", id: sessionId },
        "looking into it",
      ),
    );

  test("is read by nobody but the primary owner with a reason, and only who saw it is told why", async () => {
    const [seen, dm] = [await newThread(), await hidingDm(db, world)];
    const key = await adminsKey();
    expect(await read(key, seen.sessionId)).toBe("ok");
    for (const [by, { sessionId }] of [
      [world.admin, seen],
      [world.member, dm],
    ] as const) {
      await service.hide(by, { conversation: sessionId });
    }
    expect([
      await read(world.member, seen.sessionId),
      await read(world.admin, seen.sessionId),
      await read(key, seen.sessionId),
      await read(world.member, dm.sessionId),
      await read(world.admin, dm.sessionId),
      await read(world.admin, randomUUID()),
    ]).toEqual([
      "conversation_hidden",
      "conversation_hidden",
      "conversation_hidden",
      "conversation_hidden",
      "NOT_FOUND",
      "NOT_FOUND",
    ]);
    expect(await audit(world.primaryOwner, dm.sessionId)).toBe("ok");
    expect(await audit(world.primaryOwner, seen.sessionId)).toBe("ok");
    expect(await audit(world.admin, seen.sessionId)).toBe("role");
  });
});
