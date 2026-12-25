// A channel thread and its session part when the session is shown to fewer
// people than the channel: the session goes on on the web alone.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  conversationIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  type SessionShareScope,
  SLACK_NOTICE_MESSAGES,
  scopesForRole,
} from "@werft-ai/contracts";
import {
  type ConversationToolTurn,
  callerFor,
  type SessionViewer,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresContextFragmentSource } from "../conversations/context-fragments.ts";
import { createPostgresConversationReadToolStore } from "../conversations/conversation-read-tools.ts";
import { threadWorkAdmission } from "../conversations/index.ts";
import { createPostgresSessionShareStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionNoticeThread } from "./action-notices.ts";
import { redrawParkedCards } from "./parked-card-redraws.ts";
import { createPostgresSessionLinkStore } from "./session-links.ts";
import { sessionSlackPlace } from "./session-slack-place.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

let client: PGlite;
let db: Database;

const WORKSPACE = randomUUID();
const INSTALLATION = randomUUID();
const AGENT = randomUUID();
const BINDING = randomUUID();
const APP = randomUUID();
const TEAM = randomUUID();
const CREATOR = randomUUID();
const NAMED = randomUUID();
const ADMIN = randomUUID();
const SLACK_IDS = { [CREATOR]: "U1", [NAMED]: "U2", [ADMIN]: "U3" };

type Work = {
  session: string;
  link: string;
  channel: string;
  thread: string;
};
let work: Work;
/** Another session of the same channel, which no test narrows. */
let other: Work;

async function openWork(channel: string, thread: string): Promise<Work> {
  const [session, link] = [randomUUID(), randomUUID()];
  await client.query(
    `INSERT INTO sessions (id, owner_id, workspace_id, repository_mode,
       agent_release_id, created_by_user_id)
     VALUES ($1, $2, $3, 'none', 'rel-1', $4)`,
    [session, WORKSPACE, WORKSPACE, CREATOR],
  );
  await client.query(
    `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
       installation_id, surface_binding_id, surface_ref, channel_id,
       thread_id, opened_by_ts, agent_id, release_id, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10, 'rel-1',
       now() - interval '1 hour')`,
    [
      link,
      WORKSPACE,
      WORKSPACE,
      session,
      INSTALLATION,
      BINDING,
      `${channel}:${thread}`,
      channel,
      thread,
      AGENT,
    ],
  );
  return { session, link, channel, thread };
}

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows the outbox reads; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  await client.query(
    `INSERT INTO agents (id, workspace_id, slug, name, managing_team_id)
     VALUES ($1, $2, 'notes', 'Notes', $3)`,
    [AGENT, WORKSPACE, TEAM],
  );
  await client.query(
    `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
       client_id, redirect_url)
     VALUES ($1, $2, 'agent', $3, 'created', 'A0APP', 'A0APP.c',
       'https://example.invalid/slack/callback')`,
    [APP, WORKSPACE, AGENT],
  );
  await client.query(
    `INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
     VALUES ($1, $2, 'A0APP', 'T1')`,
    [INSTALLATION, WORKSPACE],
  );
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
       installation_id, external_surface_id, surface_kind, mode,
       ceiling_actions, ceiling_disclosure, external_shared,
       external_shared_at)
     VALUES ($1, $2, $3, 'slack', $4, 'C1', 'public_channel', 'on', '{}',
       'summary', true, now())`,
    [BINDING, WORKSPACE, AGENT, INSTALLATION],
  );
  await client.query(
    `INSERT INTO member_teams (id, workspace_id, name) VALUES ($1, $2, 'notes')`,
    [TEAM, WORKSPACE],
  );
  for (const [user, role] of [
    [CREATOR, "member"],
    [NAMED, "member"],
    [ADMIN, "admin"],
  ] as const) {
    await client.query(
      `INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'person')`,
      [user, `${user}@example.invalid`],
    );
    await client.query(
      `INSERT INTO memberships (workspace_id, user_id, role)
       VALUES ($1, $2, $3)`,
      [WORKSPACE, user, role],
    );
    await client.query(
      `INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
         external_tenant, external_user_id, status, verified_via, verified_at)
       VALUES ($1, $2, $3, 'slack', 'T1', $4, 'active', 'oidc', now())`,
      [randomUUID(), WORKSPACE, user, SLACK_IDS[user]],
    );
  }
  await client.query(
    `INSERT INTO member_team_members (id, workspace_id, team_id, user_id)
     VALUES ($1, $2, $3, $4)`,
    [randomUUID(), WORKSPACE, TEAM, NAMED],
  );
  work = await openWork("C1", "900.000100");
  other = await openWork("C1", "900.000900");
});

afterEach(async () => {
  await client.close();
});

const outbox = () => createPostgresSlackOutboxStore(db);

async function share(scope: SessionShareScope, at: Work = work) {
  const result = await createPostgresSessionShareStore(db).set({
    principal: callerFor(
      {
        kind: "user",
        id: CREATOR,
        workspace_id: WORKSPACE,
        role: "member",
        scopes: [...scopesForRole("member")],
      },
      { kind: "web" },
      randomUUID(),
    ),
    ownerId: WORKSPACE,
    workspaceId: WORKSPACE,
    sessionId: at.session,
    scope,
    userIds: scope === "people" ? [NAMED] : [],
    teamIds: scope === "team" ? [TEAM] : [],
    updatedBy: CREATOR,
    receiptId: randomUUID(),
  });
  expect(result.outcome).toBe("changed");
}

/** The share's row alone: the thread's link stays open. */
const shareAlone = (scope: SessionShareScope, at: Work = work) =>
  client.query(
    `INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (session_id) DO UPDATE SET scope = excluded.scope,
       revision = session_shares.revision + 1`,
    [at.session, WORKSPACE, WORKSPACE, scope],
  );

async function line(kind: string, key: string, at: Work = work) {
  const direct = kind === "approval_dm";
  await client.query(
    `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
       installation_id, kind, channel_id, thread_ts, body, dedupe_key,
       session_id, session_link_id, progress_key, slack_user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [
      randomUUID(),
      WORKSPACE,
      AGENT,
      APP,
      INSTALLATION,
      kind,
      direct ? key.split(":").at(-1) : at.channel,
      direct ? "" : at.thread,
      JSON.stringify({ text: key, approver_as: "requester" }),
      direct ? key.split(":").slice(0, -1).join(":") : key,
      at.session,
      direct ? null : at.link,
      kind === "progress" ? `progress:${at.link}` : null,
      kind === "notice" ? "U1" : null,
    ],
  );
}

/** A pass over the outbox: the text of each row that goes. */
async function sends() {
  const store = outbox();
  await store.closeUnaddressed();
  const going: string[] = [];
  for (const claim of await store.claim({ limit: 30, leaseMs: 30_000 })) {
    const begun = await store.beginSend(claim);
    if (begun === false || typeof begun === "string") continue;
    going.push(claim.body.text);
    await store.settle(claim, { status: "sent", slackTs: "900.000200" });
  }
  return going.sort();
}

const linkOf = async (at: Work = work) =>
  (
    await client.query<{
      closed: boolean;
      revoked: boolean;
      reason: string | null;
    }>(
      `SELECT closed_at IS NOT NULL AS closed, revoked_at IS NOT NULL AS revoked,
         closed_reason AS reason FROM session_links WHERE id = $1`,
      [at.link],
    )
  ).rows[0];
const ATTACHED = { closed: false, revoked: false, reason: null };
const DETACHED = { closed: true, revoked: true, reason: "abandoned" };

const ENDED = SLACK_NOTICE_MESSAGES.en.threadEndedHere;

/** What waits on a person: a permission request of a running turn. */
async function request(at: Work = work) {
  await client.query(
    `INSERT INTO executions (id, session_id, backend, generation,
       desired_state, observed_state)
     VALUES ('exec-1', $1, 'local_docker', 0, 'running', 'running')`,
    [at.session],
  );
  await client.query(
    `INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
       execution_generation, auth_revision, state, lease_expires_at)
     VALUES ('att-1', $1, 'exec-1', 0, 0, 0, 'running',
       now() + interval '1 hour')`,
    [at.session],
  );
  await turn(9, "running", null, at);
  await client.query(
    `INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id,
       kind, payload, input_hash, expires_at, parked_at)
     SELECT 'req-1', $1, id, 'att-1', 'permission',
       '{"kind":"permission","tool":"Bash","input":{}}', 'h',
       now() + interval '1 hour', now() FROM turns
     WHERE sequence = 9 AND session_id = $1`,
    [at.session],
  );
}

async function turn(
  sequence: number,
  status: string,
  channel: string | null = null,
  at: Work = work,
) {
  await client.query(
    `INSERT INTO turns (session_id, sequence, message, status, channel,
       ended_at, created_at)
     VALUES ($1, $2, 'run it', $3, $4,
       CASE WHEN $3 = 'running' THEN NULL ELSE now() END,
       now() - interval '1 minute')`,
    [at.session, sequence, status, channel],
  );
}

/** A row of every kind a session writes in its thread. */
const LINES = [
  ["instruction", (at: Work) => `instruction:${at.link}:1`],
  ["reply", (at: Work) => `reply:${at.link}:1`],
  ["reply", (at: Work) => `after_turn:${at.link}:1:1`],
  ["failure_notice", (at: Work) => `failure:${at.link}:2`],
  ["failure_notice", () => "session_cleanup_notice:notice-1"],
  ["failure_notice", () => "wait-told:wait-1:ended"],
  ["input_notice", (at: Work) => `prompt:${at.link}:req-1`],
  ["action_notice", () => "action:push-1:succeeded"],
  ["model_notice", () => "model_cut:notice-1"],
  ["progress", (at: Work) => `progress:${at.link}:1:running:1`],
  ["notice", (at: Work) => `failure:${at.link}:3`],
] as const;

async function everyLine(at: Work = work) {
  await client.query(
    "UPDATE session_links SET report_mode = 'progress' WHERE id = $1",
    [at.link],
  );
  await request(at);
  for (const [kind, key] of LINES) await line(kind, key(at), at);
}

const NARROWED = ["private", "people", "team"] as const;

describe.each(NARROWED)("shown to %s", (scope) => {
  test("rows already queued never go, and the thread is told once that it ended", async () => {
    await everyLine();
    await line("reply", `reply:${other.link}:1`, other);
    await share(scope);
    expect(await linkOf()).toEqual(DETACHED);
    expect(await linkOf(other)).toEqual(ATTACHED);
    expect(await sends()).toEqual([ENDED, `reply:${other.link}:1`].sort());
    expect(await sends()).toEqual([]);
    const left = await client.query(
      "SELECT DISTINCT status, error_code FROM slack_outbox WHERE session_id = $1",
      [work.session],
    );
    expect(left.rows).toEqual([
      { status: "failed", error_code: "not_addressed" },
    ]);
  });

  test("the thread is owed nothing more", async () => {
    await turn(1, "completed", "web");
    await turn(2, "failed");
    await request();
    const owed = async () => {
      const store = outbox();
      return [
        (await store.unpostedInstructions(10)).length,
        (await store.unansweredTurns(10)).length,
        (await store.unpromptedRequests(10)).length,
        (await store.progressDue?.(10, 1_000))?.length,
        (await sessionNoticeThread(db, work.session, "any")) === undefined
          ? 0
          : 1,
      ];
    };
    await client.query("UPDATE session_links SET report_mode = 'progress'");
    expect(await owed()).toEqual([1, 1, 1, 1, 1]);
    await share(scope);
    expect(await owed()).toEqual([0, 0, 0, 0, 0]);
  });

  test("a row claimed before the change does not go after it", async () => {
    await line("reply", `reply:${work.link}:1`);
    await line("reply", `reply:${other.link}:1`, other);
    const store = outbox();
    const claims = await store.claim({ limit: 10, leaseMs: 30_000 });
    expect(claims).toHaveLength(2);
    await shareAlone(scope);
    const begun = await Promise.all(
      claims.map(async (claim) => [
        claim.body.text,
        (await store.beginSend(claim)) !== false,
      ]),
    );
    expect(Object.fromEntries(begun)).toEqual({
      [`reply:${work.link}:1`]: false,
      [`reply:${other.link}:1`]: true,
    });
  });

  test("a narrowed session whose thread is still open is detached by the next pass, told once", async () => {
    await shareAlone(scope);
    await line("reply", `reply:${work.link}:1`);
    expect(await outbox().claim({ limit: 10, leaseMs: 30_000 })).toEqual([]);
    expect(await sends()).toEqual([ENDED]);
    expect(await linkOf()).toEqual(DETACHED);
    expect(await sends()).toEqual([]);
  });
});

test("a session shown to the workspace takes every line", async () => {
  await everyLine();
  expect(await sends()).toEqual(LINES.map(([, key]) => key(work)).sort());
  expect(await linkOf()).toEqual(ATTACHED);
});

test("a wider share later brings no thread back, and no second line", async () => {
  await share("people");
  await share("workspace");
  await share("team");
  await share("workspace");
  expect(await linkOf()).toEqual(DETACHED);
  await line("reply", `reply:${work.link}:1`);
  await turn(1, "completed", "web");
  expect(await outbox().unansweredTurns(10)).toEqual([]);
  expect(await sends()).toEqual([ENDED]);
});

test("a change that lands and is undone between two passes still detaches", async () => {
  await share("people");
  await share("workspace");
  expect(await sends()).toEqual([ENDED]);
  expect(await linkOf()).toEqual(DETACHED);
});

test("a thread whose work had ended is detached without a line", async () => {
  await client.query(
    "UPDATE sessions SET admission_state = 'closed' WHERE id = $1",
    [work.session],
  );
  await share("private");
  expect(await linkOf()).toEqual(DETACHED);
  expect(await sends()).toEqual([]);
});

test("a closed link keeps why it closed, takes no follow-up and no line", async () => {
  await client.query(
    `UPDATE session_links SET closed_at = now() - interval '1 hour',
       closed_reason = 'completed' WHERE id = $1`,
    [work.link],
  );
  await line("reply", `after_turn:${work.link}:1:1`);
  await share("private");
  expect(await linkOf()).toEqual({ ...DETACHED, reason: "completed" });
  expect(await sends()).toEqual([]);
});

test("a DM's thread and a private channel's stay with their sessions", async () => {
  const dm = await openWork("D1", "900.000300");
  const channel = await openWork("C1", "900.000400");
  await shareAlone("private", dm);
  await shareAlone("private_channel", channel);
  await line("reply", `reply:${dm.link}:1`, dm);
  await line("reply", `reply:${channel.link}:1`, channel);
  expect(await sends()).toEqual(
    [`reply:${dm.link}:1`, `reply:${channel.link}:1`].sort(),
  );
  expect(await linkOf(dm)).toEqual(ATTACHED);
  expect(await linkOf(channel)).toEqual(ATTACHED);
});

test("the thread is free for a new session, whose own lines go", async () => {
  const links = createPostgresSessionLinkStore(db);
  const ref = `${work.channel}:${work.thread}`;
  expect((await links.find(INSTALLATION, ref))?.id).toBe(work.link);
  await share("private");
  expect(await links.find(INSTALLATION, ref)).toBeNull();
  const next = await openWork(work.channel, work.thread);
  await line("reply", `reply:${next.link}:1`, next);
  expect(await sends()).toEqual([ENDED, `reply:${next.link}:1`].sort());
  expect((await links.find(INSTALLATION, ref))?.sessionId).toBe(next.session);
});

test("the thread reads the work it left as closed", async () => {
  const topic = randomUUID();
  await client.query(
    `INSERT INTO conversation_topics (id, workspace_id, conversation_id,
       conversation_kind, agent_id, slack_team_id, slack_channel_id,
       slack_thread_ts)
     VALUES ($1, $2, $3, 'channel', $4, 'T1', $5, $6)`,
    [topic, WORKSPACE, randomUUID(), AGENT, work.channel, work.thread],
  );
  const admission = async () =>
    rowsOf<{ admission: string }>(
      await db.execute(
        sql`SELECT ${threadWorkAdmission(sql`${AGENT}::uuid`, sql`${topic}::uuid`)} AS admission`,
      ),
    )[0]?.admission;
  expect(await admission()).toBe("active");
  await share("private");
  expect(await admission()).toBe("closed");
});

describe("the open tasks a conversation of the thread reads", () => {
  const CONVERSATION = conversationIdSchema.parse(randomUUID());
  const viewer = (userId: string): SessionViewer => ({
    userId,
    apiKeyId: null,
    agentIds: [AGENT],
    privateChannels: [],
  });
  const VIEWERS = [
    ["no person", null],
    ["the one who asked for the work", viewer(CREATOR)],
    ["someone it is shown to", viewer(NAMED)],
  ] as const;

  const turnAt = (at: Work): ConversationToolTurn => ({
    turnId: conversationTurnIdSchema.parse(randomUUID()),
    workspaceId: WORKSPACE,
    agentId: AGENT,
    conversationId: CONVERSATION,
    topicId: conversationTopicIdSchema.parse(randomUUID()),
    requester: { kind: "user", id: CREATOR },
    installationId: INSTALLATION,
    place: { kind: "channel", teamId: "T1", channelId: "C1", private: false },
    thread: { teamId: "T1", channelId: at.channel, ts: at.thread },
  });
  const listed = async (as: SessionViewer | null) =>
    (
      await createPostgresConversationReadToolStore(db).openTasks({
        turn: turnAt(work),
        viewer: as,
        limit: 20,
      })
    )
      .map((task) => task.sessionId)
      .sort();
  const ownTask = async (as: SessionViewer | null, at: Work = work) =>
    (
      await createPostgresConversationReadToolStore(db).threadTask({
        turn: turnAt(at),
        viewer: as,
        events: 30,
      })
    )?.sessionId ?? null;
  /** The sessions the conversation's context says the agent took part in. */
  const tookPart = async () =>
    (
      await createPostgresContextFragmentSource(db).read({
        kind: "channel",
        workspaceId: WORKSPACE,
        agentId: AGENT,
        teamId: "T1",
        channelId: "C1",
      })
    ).fragments
      .flatMap((f) =>
        f.kind === "engagement" && f.target.kind === "session"
          ? [f.target.sessionId]
          : [],
      )
      .sort();

  const adopt = async (at: Work) => {
    await client.query(
      "UPDATE sessions SET parent_conversation_id = $2 WHERE id = $1",
      [at.session, CONVERSATION],
    );
    await client.query(
      `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
         channel_id, ts, kind, session_id)
       VALUES ($1, $2, 'T1', $3, $4, 'mention', $5)`,
      [WORKSPACE, AGENT, at.channel, at.thread, at.session],
    );
  };

  beforeEach(async () => {
    await client.query(
      `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id,
         channel_id) VALUES ($1, $2, $3, 'channel', 'T1', 'C1')`,
      [CONVERSATION, WORKSPACE, AGENT],
    );
    await adopt(work);
    await adopt(other);
  });

  const both = () => [work.session, other.session].sort();

  test("hold every session that is still its thread's", async () => {
    for (const [, as] of VIEWERS) {
      expect(await listed(as)).toEqual(both());
      expect(await ownTask(as)).toBe(work.session);
    }
    expect(await tookPart()).toEqual(both());
  });

  test.each(NARROWED)(
    "hold none that left its thread, shown to %s, whoever asks",
    async (scope) => {
      await share(scope);
      for (const [who, as] of VIEWERS) {
        expect(await listed(as), who).toEqual([other.session]);
        expect(await ownTask(as), who).toBeNull();
      }
      expect(await tookPart()).toEqual([other.session]);
    },
  );

  test.each(NARROWED)(
    "hold none shown to %s whose link is not closed yet",
    async (scope) => {
      await shareAlone(scope);
      for (const [who, as] of VIEWERS) {
        expect(await listed(as), who).toEqual([other.session]);
        expect(await ownTask(as), who).toBeNull();
      }
      expect(await tookPart()).toEqual([other.session]);
    },
  );

  test("hold none that left its thread and was widened again", async () => {
    await share("people");
    await share("workspace");
    for (const [who, as] of VIEWERS) {
      expect(await listed(as), who).toEqual([other.session]);
      expect(await ownTask(as), who).toBeNull();
    }
    expect(await tookPart()).toEqual([other.session]);
  });

  test("hold the new session of a thread another left", async () => {
    await share("private");
    const next = await openWork(work.channel, work.thread);
    await client.query(
      "UPDATE sessions SET parent_conversation_id = $2 WHERE id = $1",
      [next.session, CONVERSATION],
    );
    for (const [who, as] of VIEWERS) {
      expect(await listed(as), who).toEqual(
        [next.session, other.session].sort(),
      );
      expect(await ownTask(as), who).toBe(next.session);
    }
  });

  test("hold a private channel's own", async () => {
    await shareAlone("private_channel");
    expect(await listed(null)).toEqual(both());
    expect(await ownTask(null)).toBe(work.session);
    expect(await tookPart()).toEqual(both());
  });

  test("leave a DM's own conversation as it was", async () => {
    const dm = randomUUID();
    await client.query(
      `INSERT INTO conversations (id, workspace_id, agent_id, kind,
         person_user_id) VALUES ($1, $2, $3, 'dm', $4)`,
      [dm, WORKSPACE, AGENT, CREATOR],
    );
    await client.query(
      "UPDATE sessions SET parent_conversation_id = $2 WHERE id = $1",
      [work.session, dm],
    );
    await shareAlone("private");
    const { fragments } = await createPostgresContextFragmentSource(db).read({
      kind: "dm",
      workspaceId: WORKSPACE,
      agentId: AGENT,
      personUserId: CREATOR,
    });
    expect(fragments).toMatchObject([
      { target: { kind: "session", sessionId: work.session } },
    ]);
  });
});

test("the session is still judged by the channel it came from", async () => {
  const place = () =>
    sessionSlackPlace(db, {
      sessionId: work.session,
      agentId: AGENT,
      channelId: null,
    });
  expect(await place()).toBe("external");
  await share("private");
  expect(await place()).toBe("external");
});

test("an approval wait's direct message goes only to those who still see the session", async () => {
  // The expiry's line goes whatever became of the request.
  const key = (user: string, shown: string) =>
    `approval_wait:9:expired:${user}:${shown}:${SLACK_IDS[user]}`;
  const people = [CREATOR, NAMED, ADMIN];
  const goesTo = async (shown: string) => {
    for (const user of people) await line("approval_dm", key(user, shown));
    const told = await sends();
    return people.filter((user) => told.includes(key(user, shown)));
  };
  expect(await goesTo("workspace")).toEqual([CREATOR, NAMED, ADMIN]);
  await share("people");
  expect(await goesTo("people")).toEqual([CREATOR, NAMED]);
  await share("team");
  expect(await goesTo("team")).toEqual([CREATOR, NAMED]);
  await share("private");
  expect(await goesTo("private")).toEqual([CREATOR]);
});

test("an approval wait's direct message follows the share's own people and teams as they are now", async () => {
  const goesTo = async (user: string, shown: string) => {
    const key = `approval_wait:9:expired:${user}:${shown}:${SLACK_IDS[user]}`;
    await line("approval_dm", key);
    return (await sends()).includes(key);
  };
  // Another session names the admin, and is shown to a team of theirs.
  const elsewhere = randomUUID();
  await client.query(
    "INSERT INTO member_teams (id, workspace_id, name) VALUES ($1, $2, 'else')",
    [elsewhere, WORKSPACE],
  );
  await client.query(
    `INSERT INTO member_team_members (id, workspace_id, team_id, user_id)
     VALUES ($1, $2, $3, $4)`,
    [randomUUID(), WORKSPACE, elsewhere, ADMIN],
  );
  for (const [user, team] of [
    [ADMIN, null],
    [null, elsewhere],
  ]) {
    await client.query(
      `INSERT INTO session_share_targets (id, workspace_id, session_id,
         user_id, team_id, added_by) VALUES ($1, $2, $3, $4, $5, $6)`,
      [randomUUID(), WORKSPACE, other.session, user, team, CREATOR],
    );
  }
  await share("people");
  expect(await goesTo(ADMIN, "people")).toBe(false);
  await share("team");
  expect(await goesTo(ADMIN, "team")).toBe(false);
  expect(await goesTo(NAMED, "member")).toBe(true);
  await client.query(
    "UPDATE member_team_members SET removed_at = now() WHERE user_id = $1",
    [NAMED],
  );
  expect(await goesTo(NAMED, "removed")).toBe(false);
  await client.query("UPDATE member_team_members SET removed_at = NULL");
  await client.query(
    "UPDATE member_teams SET archived_at = now() WHERE id = $1",
    [TEAM],
  );
  expect(await goesTo(NAMED, "archived")).toBe(false);
  await shareAlone("private_channel");
  expect(await goesTo(ADMIN, "channel")).toBe(true);
});

describe("what the thread already shows", () => {
  /** What goes to the thread after the change, the progress message's edit last. */
  const afterwards = async () => {
    await share("private");
    // An interval passed since the last update.
    await client.query("UPDATE slack_outbox SET next_attempt_at = NULL");
    const store = outbox();
    await store.closeUnaddressed();
    const claims = await store.claim({ limit: 10, leaseMs: 30_000 });
    const edit = claims.find((claim) => claim.kind === "progress");
    if (edit === undefined) throw new Error("no edit");
    return { store, claims, edit };
  };
  const CLOCK = /^<!date\^[0-9]+\^\{time\}\|[0-9]{2}:[0-9]{2} UTC>$/;

  test("the thread reads once that it ended, and its progress message closes as any other session's", async () => {
    await client.query("UPDATE session_links SET report_mode = 'progress'");
    await line("progress", `progress:${work.link}:1:running:1`);
    await sends();
    expect((await outbox().progressLink(work.session))?.id).toBe(work.link);
    const { store, claims, edit } = await afterwards();
    expect(await outbox().progressLink(work.session)).toBeNull();
    expect(claims.map((claim) => claim.kind).sort()).toEqual([
      "failure_notice",
      "progress",
    ]);
    expect(
      claims.filter((claim) => JSON.stringify(claim.body).includes(ENDED)),
    ).toEqual([expect.objectContaining({ kind: "failure_notice" })]);
    const [word, at, ...rest] = edit.body.foot?.text.split(" · ") ?? [];
    expect([word, rest]).toEqual(["Closed", []]);
    expect(at).toMatch(CLOCK);
    expect(edit.body).toEqual({
      text: "Closed",
      locale: "en",
      foot: { text: `Closed · ${at}` },
      progress: { stage: "ended", note: null },
    });
    expect(await store.beginSend(edit)).toMatchObject({
      progress: { ts: "900.000200" },
    });
  });

  test("the closed progress message keeps the note the thread already read, and none written since", async () => {
    await client.query("UPDATE session_links SET report_mode = 'progress'");
    const note = (now: string) => ({
      plan: null,
      now,
      changed: "one file",
      learned: null,
      blockedOn: null,
    });
    const noted = async (key: string, now: string) => {
      await line("progress", key);
      await client.query(
        "UPDATE slack_outbox SET body = $2 WHERE dedupe_key = $1",
        [
          key,
          JSON.stringify({
            text: now,
            progress: {
              stage: "running",
              note: note(now),
              stop: { s: work.session, r: work.link },
            },
          }),
        ],
      );
    };
    await noted(`progress:${work.link}:1:running:1`, "reading");
    await sends();
    // One on its way as the share changed, and one still waiting.
    const going = `progress:${work.link}:2:running:2`;
    await noted(going, "not known to be posted");
    await client.query(
      `UPDATE slack_outbox SET status = 'sending', claim_token = $2,
         lease_expires_at = now() + interval '1 minute' WHERE dedupe_key = $1`,
      [going, randomUUID()],
    );
    await noted(`progress:${work.link}:3:running:3`, "not posted");
    await share("private");
    const closing = await client.query<{ body: Record<string, unknown> }>(
      "SELECT body FROM slack_outbox WHERE dedupe_key LIKE 'progress:%:closed:%'",
    );
    expect(closing.rows.map(({ body }) => body)).toEqual([
      expect.objectContaining({
        text: "reading\n\none file",
        progress: { stage: "ended", note: note("reading") },
      }),
    ]);
  });

  test("a progress message gone from Slack is not put up again", async () => {
    await client.query("UPDATE session_links SET report_mode = 'progress'");
    await line("progress", `progress:${work.link}:1:running:1`);
    await sends();
    const { store, edit } = await afterwards();
    expect(await store.beginSend(edit)).toMatchObject({
      progress: { reposted: true },
    });
  });

  const status = async (sent: string) => {
    await client.query(
      `INSERT INTO slack_thread_status (session_link_id, dirty_rev, sent_rev,
         sent_status, sent_at) VALUES ($1, 2, 2, $2, now())`,
      [work.link, sent],
    );
  };
  const claims = async () =>
    (await outbox().threadStatus?.claim({
      limit: 10,
      leaseMs: 30_000,
      graceMs: 0,
    })) ?? [];

  test.each(["processing", "suspended"])(
    "a status left at %s is set idle once, then follows the session no more",
    async (sent) => {
      await status(sent);
      expect(await claims()).toEqual([]);
      await share("private");
      const [claim, ...more] = await claims();
      expect(more).toEqual([]);
      expect(claim).toMatchObject({
        sessionLinkId: work.link,
        detached: true,
      });
      if (claim === undefined) throw new Error("no claim");
      const store = outbox().threadStatus;
      const startedAt = await store?.beginSend(claim, 0);
      await store?.finish(claim, {
        dirtyRev: claim.dirtyRev,
        status: "active",
        startedAt: startedAt ?? new Date(),
        uncertainRev: claim.uncertainRev,
        windowMs: 0,
      });
      await client.query(
        "UPDATE slack_thread_status SET dirty_rev = dirty_rev + 1",
      );
      expect(await claims()).toEqual([]);
      expect(
        await store?.reconcileBatch({ limit: 10, disabledForMs: 0 }),
      ).toEqual([expect.objectContaining({ sessionLinkId: other.link })]);
    },
  );

  test("a thread that has a new session shows that one's status", async () => {
    await status("processing");
    await share("private");
    await openWork(work.channel, work.thread);
    expect(await claims()).toEqual([]);
  });

  test("a posted card stays until its request ends, and is then redrawn as one the thread lost", async () => {
    await request();
    await line("input_notice", `prompt:${work.link}:req-1`);
    expect(await sends()).toHaveLength(1);
    await share("private");
    const cards = outbox().cards;
    if (cards === undefined) throw new Error("no card store");
    expect(await cards.markDue()).toBe(0);
    await client.query("UPDATE pending_requests SET resolved_at = now()");
    expect(await cards.markDue()).toBe(1);
    expect(
      await cards.claim({ limit: 10, leaseMs: 30_000, graceMs: 0 }),
    ).toEqual([expect.objectContaining({ detached: true })]);
  });

  test("a park redraws the card of a thread its session still has, and none of one it left", async () => {
    await request();
    await line("input_notice", `prompt:${work.link}:req-1`);
    expect(await sends()).toHaveLength(1);
    const cards = outbox().cards;
    if (cards === undefined) throw new Error("no card store");
    const redrawn = async () => {
      await redrawParkedCards(db, {
        sessionId: work.session,
        requestIds: ["req-1"],
      });
      return (await cards.claim({ limit: 10, leaseMs: 30_000, graceMs: 0 }))
        .length;
    };
    await share("private");
    expect(await redrawn()).toBe(0);
    await client.query("DELETE FROM session_shares");
    await client.query("UPDATE session_links SET revoked_at = NULL");
    expect(await redrawn()).toBe(1);
  });
});
