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
import { checkedWith } from "@werft-ai/system";
import { companyRules } from "@werft-ai/testkit/company-rules";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createDatabaseAgentAuthority } from "../access-control/agent-authority.ts";
import { createPostgresDecisionLog } from "../access-control/authz-decisions.ts";
import { createDatabaseIdentityReader } from "../access-control/identity-reader.ts";
import { createPostgresSessionShareStore } from "../access-control/session-shares.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  allowCodeChannels,
  begunWork,
  moveWork,
} from "../testing/code-channel-hiding.ts";
import { putWords } from "../testing/conversation-words.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import {
  besideAgent,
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
 * What the person may do to a conversation: ask to hide it, hide it, find it
 * in the list once hidden, have to do with its deletion, and bring it back.
 * Nothing is booked, so who may is told so.
 */
async function may(who: Caller, sessionId: string) {
  const asks = await answer(
    service.request(who, { conversation_id: sessionId, reason: null }),
  );
  const hide = (caller: Caller) =>
    service.hide(caller, {
      conversation: sessionId,
      reason: "sensitive",
      keep_session_ids: [],
    });
  const hides = await answer(hide(who));
  if (hides !== "ok") await hide(world.primaryOwner);
  const { items } = await service.list(world.primaryOwner, { limit: 1 });
  const hiddenId = items[0]?.id ?? "";
  const listed = await service.list(who, { limit: 1 }).then(
    ({ items: [row] }) =>
      row?.id !== hiddenId
        ? "not there"
        : row.conversation === null
          ? "id alone"
          : "whole",
    () => "refused",
  );
  const deletes = await answer(service.cancelDeletion(who, hiddenId));
  const restores = await answer(service.restore(who, hiddenId));
  return [asks, hides, listed, deletes, restores];
}

describe("the permission table", () => {
  const PEOPLE = {
    "the primary owner": async () => world.primaryOwner,
    "an owner": async () => world.admin,
    "the agent's manager": async () => {
      const lead = await person(db, world.workspaceId, "member");
      await joinFixtureTeam(db, world.workspaceId, idOf(lead));
      return lead;
    },
    "who started it": async () => world.member,
    "another member": () => person(db, world.workspaceId, "member"),
    "an owner's API key": adminsKey,
  };

  test.each([
    ["the primary owner", ["NOT_FOUND", "ok", "whole", "wrong_state", "ok"]],
    ["an owner", ["NOT_FOUND", "ok", "whole", "wrong_state", "ok"]],
    ["the agent's manager", ["NOT_FOUND", "role", "refused", "role", "role"]],
    ["who started it", ["ok", "role", "refused", "role", "role"]],
    ["another member", ["NOT_FOUND", "role", "refused", "role", "role"]],
    ["an owner's API key", ["role", "role", "refused", "role", "role"]],
  ] as const)("a thread everyone sees, %s", async (who, expected) => {
    const { sessionId } = await newThread();
    expect(await may(await PEOPLE[who](), sessionId)).toEqual([...expected]);
  });

  test.each([
    ["the primary owner", ["NOT_FOUND", "ok", "whole", "wrong_state", "ok"]],
    [
      "an owner",
      ["NOT_FOUND", "ok", "id alone", "wrong_state", "primary_owner_only"],
    ],
    ["the agent's manager", ["NOT_FOUND", "role", "refused", "role", "role"]],
    ["who started it", ["ok", "role", "refused", "role", "role"]],
    ["another member", ["NOT_FOUND", "role", "refused", "role", "role"]],
  ] as const)("another's DM, %s", async (who, expected) => {
    const { sessionId } = await hidingDm(db, world);
    expect(await may(await PEOPLE[who](), sessionId)).toEqual([...expected]);
  });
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
    { kind: "channel", channel_name: "support", thread_url },
    { kind: "channel", channel_name: null, thread_url },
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
  const rules = companyRules({ name: "Weekday", regex: /monday/g });
  const told = async (of: typeof authorization) => {
    const found = await createConversationHidingService({
      authorization: of,
      store,
      checked: (_owner, run) => checkedWith({ rules }, run),
    }).preview(world.admin, topic.sessionId);
    if (found.state !== "shown") throw new Error(found.state);
    const { routine_count, routines, unsettled_work } =
      found.conversation ?? {};
    return [routine_count, routines?.map(({ name }) => name), unsettled_work];
  };
  const named = (userId: string | null) =>
    db.update(schema.routines).set({ nameByUserId: userId });
  await named(idOf(world.member));
  expect(await told(authorization)).toEqual([
    1,
    ["[Hidden value: Weekday] pull requests"],
    false,
  ]);
  await named(idOf(world.admin));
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
    for (const { sessionId } of [seen, dm]) {
      await service.hide(world.primaryOwner, {
        conversation: sessionId,
        reason: "other",
        keep_session_ids: [],
      });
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
