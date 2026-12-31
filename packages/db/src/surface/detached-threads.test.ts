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
import { slackSessionPurgeParticipation } from "./session-purge-participation.ts";
import { sessionSlackPlace } from "./session-slack-place.ts";
import {
  createPostgresSlackFinishTells,
  forgetEndedFinishTells,
} from "./slack-finish-tells.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import {
  holdSlackRequestMark,
  settleSlackRequestMark,
  slackRequestMarksDue,
} from "./slack-request-marks.ts";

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
    [ADMIN, "owner"],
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
    `INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role)
     VALUES ($1, $2, $3, $4, 'manager')`,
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

async function line(
  kind: string,
  key: string,
  at: Work = work,
  body: Record<string, unknown> = {},
) {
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
      JSON.stringify({ text: key, approver_as: "requester", ...body }),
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
     VALUES ('exec-1', $1, 'local_docker', 1, 'running', 'running')`,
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
  // As the share of a private channel's session is kept.
  const kept = () =>
    client.query(
      "UPDATE session_shares SET chosen_scope = scope, chosen_revision = revision, scope = 'private'",
    );
  await share("people");
  expect(await goesTo("people")).toEqual([CREATOR, NAMED]);
  await kept();
  expect(await goesTo("kept_people")).toEqual([CREATOR, NAMED]);
  await share("team");
  expect(await goesTo("team")).toEqual([CREATOR, NAMED]);
  await kept();
  expect(await goesTo("kept_team")).toEqual([CREATOR, NAMED]);
  await share("private");
  expect(await goesTo("private")).toEqual([CREATOR]);
});

test("an approval wait's direct message follows the share's own people and teams as they are now", async () => {
  const goesTo = async (user: string, shown: string, body = {}) => {
    const key = `approval_wait:9:expired:${user}:${shown}:${SLACK_IDS[user]}`;
    await line("approval_dm", key, work, body);
    return (await sends()).includes(key);
  };
  // Another session names the owner, and is shown to a team of theirs.
  const elsewhere = randomUUID();
  await client.query(
    "INSERT INTO member_teams (id, workspace_id, name) VALUES ($1, $2, 'else')",
    [elsewhere, WORKSPACE],
  );
  await client.query(
    `INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role)
     VALUES ($1, $2, $3, $4, 'manager')`,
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
  // A private channel's work goes only where the sender is told what to ask.
  expect(await goesTo(ADMIN, "channel")).toBe(false);
  expect(
    await goesTo(ADMIN, "asked", {
      member_of: {
        user_id: ADMIN,
        channels: [{ agent_id: AGENT, channel_id: work.channel }],
      },
    }),
  ).toBe(true);
});

/** The message that asked for the work at `at`: its emoji, and a turn of it. */
async function asked(
  at: Work,
  work: { status: "running" | "completed"; settled?: boolean },
  by: "mention" | "conversation" = "mention",
) {
  const emoji = work.status === "running" ? "eyes" : "white_check_mark";
  await turn(1, work.status, null, at);
  await client.query(
    `UPDATE turns SET slack_message = jsonb_build_object('ts', $2::text)
     WHERE session_id = $1 AND sequence = 1`,
    [at.session, at.thread],
  );
  const turnId = randomUUID();
  if (by === "conversation") {
    const topicId = randomUUID();
    await client.query(
      `INSERT INTO conversation_topics (id, workspace_id, agent_id,
         conversation_id, conversation_kind, slack_team_id, slack_channel_id,
         slack_thread_ts)
       VALUES ($1, $2, $3, $4, 'channel', 'T1', $5, $6)`,
      [topicId, WORKSPACE, AGENT, randomUUID(), at.channel, at.thread],
    );
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
         conversation_id, topic_id, origin, state, requester_kind,
         requester_id, decision, decision_reason, ended_at)
       SELECT $1, workspace_id, agent_id, conversation_id, id, 'm2', 'decided',
         'user', $3, 'spawn_task', 'asked', now()
       FROM conversation_topics WHERE id = $2`,
      [turnId, topicId, CREATOR],
    );
  }
  await client.query(
    `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
       channel_id, ts, kind, session_id, conversation_turn_id)
     VALUES ($1, $2, 'T1', $3, $4, 'mention', $5, $6)`,
    [
      WORKSPACE,
      AGENT,
      at.channel,
      at.thread,
      by === "mention" ? at.session : null,
      by === "mention" ? null : turnId,
    ],
  );
  await client.query(
    `INSERT INTO slack_request_marks (workspace_id, agent_id, installation_id,
       team_id, channel_id, ts, ask_ts, shown, placed, settled_at)
     VALUES ($1, $2, $3, 'T1', $4, $5, $5, $6, ARRAY[$6],
       CASE WHEN $7 THEN now() END)`,
    [
      WORKSPACE,
      AGENT,
      INSTALLATION,
      at.channel,
      at.thread,
      emoji,
      work.settled ?? work.status === "completed",
    ],
  );
}

describe("the agent's emoji on the message that asked", () => {
  const due = () => slackRequestMarksDue(db, 10);
  const oneDue = async () => {
    const [mark, ...more] = await due();
    expect(more).toEqual([]);
    if (mark === undefined) throw new Error("no mark is due");
    return mark;
  };
  const markOf = async (at: Work = work) =>
    (
      await client.query<{ placed: string[]; settled: boolean }>(
        `SELECT placed, settled_at IS NOT NULL AS settled
         FROM slack_request_marks WHERE ts = $1`,
        [at.thread],
      )
    ).rows[0];
  const waitOver = () =>
    client.query("UPDATE slack_request_marks SET next_at = now()");
  const LET_GO = { placed: [], settled: true };

  describe.each(NARROWED)("shown to %s", (scope) => {
    test.each([
      ["at work", "running", "mention"],
      ["done, its emoji to change no more", "completed", "mention"],
      ["done, asked for in a conversation", "completed", "conversation"],
    ] as const)(
      "comes off as the thread is left, for work %s, and never goes on again",
      async (_name, status, by) => {
        await asked(work, { status }, by);
        await asked(other, { status });
        await shareAlone("workspace", other);
        expect(await due()).toEqual([]);
        await share(scope);
        const mark = await oneDue();
        expect(mark).toMatchObject({
          ts: work.thread,
          wanted: "none",
          current: false,
          placed: [status === "running" ? "eyes" : "white_check_mark"],
          final: true,
        });
        expect(await holdSlackRequestMark(db, mark)).toBe(true);
        await settleSlackRequestMark(db, mark, { kind: "shown" });
        expect(await markOf()).toEqual(LET_GO);
        // Whatever the session does since, shown to all again or not.
        await turn(2, "running");
        expect(await due()).toEqual([]);
        await shareAlone("workspace");
        expect(await due()).toEqual([]);
        expect(await markOf()).toEqual(LET_GO);
        expect((await markOf(other))?.placed).toHaveLength(1);
      },
    );
  });

  test("one Slack did not take off is asked for again, shown to all by then or not", async () => {
    await asked(work, { status: "completed" });
    await share("people");
    const mark = await oneDue();
    await holdSlackRequestMark(db, mark);
    await settleSlackRequestMark(db, mark, { kind: "again", afterMs: 60_000 });
    expect(await due()).toEqual([]);
    await share("workspace");
    await waitOver();
    expect(await oneDue()).toMatchObject({
      wanted: "none",
      placed: ["white_check_mark"],
    });
  });

  test("a try read before the change puts none on after it", async () => {
    await asked(work, { status: "running" });
    await client.query(
      "UPDATE slack_request_marks SET shown = NULL, placed = '{}'",
    );
    const read = await oneDue();
    expect(read.wanted).toBe("eyes");
    await share("private");
    expect(await holdSlackRequestMark(db, read)).toBe(false);
    expect((await markOf())?.placed).toEqual([]);
  });

  test.each([
    ["completed", "white_check_mark"],
    ["running", "none"],
  ] as const)(
    "of work cancelled while its last turn was %s, it reads %s",
    async (status, wanted) => {
      await asked(work, { status, settled: false });
      await client.query(
        "UPDATE slack_request_marks SET shown = NULL, placed = '{}'",
      );
      await client.query(
        "UPDATE sessions SET admission_state = 'closed', task_closed_reason = 'cancelled' WHERE id = $1",
        [work.session],
      );
      expect(await oneDue()).toMatchObject({ wanted, final: true });
    },
  );

  /** What its engine, or its worker, said last of the work. */
  type LastSaid = readonly [type: string, payload: Record<string, unknown>];
  const stopped = (reason?: string): LastSaid => [
    "system",
    {
      type: "system",
      subtype: "background_tasks_stopped",
      commands: ["npm test"],
      ...(reason && { reason }),
    },
  ];
  test.each<[string, LastSaid | null, "white_check_mark" | "warning"]>([
    [
      "ended",
      ["result", { background: { failed: false } }],
      "white_check_mark",
    ],
    ["failed", ["result", { background: { failed: true } }], "warning"],
    ["was idle too long", stopped(), "warning"],
    ["gave its seat up", stopped("seat_handover"), "warning"],
    ["went with its worker", null, "warning"],
  ])(
    "of work that runs on behind its turn, it changes once that %s, and so does what the bell tells",
    async (_how, last, wanted) => {
      await asked(work, { status: "running" });
      const attempt = randomUUID();
      await client.query(
        `INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
           execution_generation, auth_revision, state, lease_expires_at)
         VALUES ($1, $2, 'exe-1', 1, 1, 0, 'running', now())`,
        [attempt, work.session],
      );
      await client.query(
        `UPDATE turns SET status = 'completed', ended_at = now(),
           attempt_id = $2 WHERE session_id = $1`,
        [work.session, attempt],
      );
      await client.query(
        `UPDATE sessions SET execution_id = 'exe-1',
           checkpoint_pending_reason = 'background_writer',
           checkpoint_pending_attempt_id = $2 WHERE id = $1`,
        [work.session, attempt],
      );
      expect(await due()).toEqual([]);
      const tells = createPostgresSlackFinishTells(db);
      const asksToBeTold = () =>
        tells.tellWhenDone({
          workspaceId: WORKSPACE,
          teamId: "T1",
          channelId: work.channel,
          agentId: AGENT,
          ts: work.thread,
          slackUserId: "U0BELL",
        });
      const waiting = async () => {
        await forgetEndedFinishTells(db, sql`true`);
        return (await db.select().from(schema.slackFinishTells)).length;
      };
      await asksToBeTold();
      expect(await waiting()).toBe(1);
      // Nor does a stop change it before it stopped the work.
      await client.query(
        `INSERT INTO session_stops (session_id, idempotency_key, kind,
           running_turn_id, cancelled)
         VALUES ($1, 'stop-1', 'stop', '1', 0)`,
        [work.session],
      );
      expect(await due()).toEqual([]);
      await client.query("DELETE FROM session_stops");

      if (last === null) {
        await client.query(
          "UPDATE sessions SET execution_id = NULL WHERE id = $1",
          [work.session],
        );
      } else {
        await client.query(
          `INSERT INTO events (session_id, turn_id, attempt_id, source_sequence,
             type, payload, neutral)
           SELECT session_id, id, attempt_id, 1, $2, $3::jsonb,
             '{"after_turn": true}'
           FROM turns WHERE session_id = $1`,
          [work.session, last[0], JSON.stringify(last[1])],
        );
        await client.query(
          "UPDATE sessions SET checkpoint_pending_reason = NULL WHERE id = $1",
          [work.session],
        );
      }
      expect((await oneDue()).wanted).toBe(wanted);
      await client.query(
        "UPDATE turns SET ended_at = now() - interval '1 hour'",
      );
      const done = wanted === "white_check_mark";
      const [told] = await tells.due(10);
      if (told !== undefined) expect(told.done).toBe(done);
      expect(await waiting()).toBe(done ? 0 : 1);
    },
  );

  test.each<[string, LastSaid, "white_check_mark" | "warning"]>([
    [
      "ended by itself",
      ["result", { background: { running: false, failed: false } }],
      "white_check_mark",
    ],
    ["was stopped", stopped(), "warning"],
  ])(
    "of work that has only a review to follow, it tells how what ran behind it %s",
    async (_how, last, wanted) => {
      await asked(work, { status: "completed", settled: false });
      await client.query(
        "UPDATE slack_request_marks SET shown = 'eyes', placed = '{eyes}'",
      );
      const attempt = randomUUID();
      await client.query(
        "UPDATE turns SET attempt_id = $2 WHERE session_id = $1",
        [work.session, attempt],
      );
      await client.query(
        `INSERT INTO agent_waits (id, workspace_id, agent_id, session_id,
           armed_turn_sequence, target_kind, repository_id,
           pull_request_number, follows_reviews, state, asked_by_kind,
           asked_by_id, expires_at)
         VALUES ($1, $2, $3, $4, 1, 'pr_review', 'acme/app', 7, true,
           'waiting', 'slack_user', 'U0ASKER', now() + interval '1 day')`,
        [randomUUID(), WORKSPACE, AGENT, work.session],
      );
      await client.query(
        `INSERT INTO events (session_id, turn_id, attempt_id, source_sequence,
           type, payload, neutral)
         SELECT session_id, id, attempt_id, 1, $2, $3::jsonb,
           '{"after_turn": true}'
         FROM turns WHERE session_id = $1`,
        [work.session, last[0], JSON.stringify(last[1])],
      );
      expect((await oneDue()).wanted).toBe(wanted);
    },
  );

  test("one a try was putting on as the thread was left comes off once that try is over", async () => {
    await asked(work, { status: "completed", settled: false });
    await client.query(
      "UPDATE slack_request_marks SET shown = 'eyes', placed = '{eyes}'",
    );
    const trying = await oneDue();
    expect(trying).toMatchObject({ wanted: "white_check_mark", final: true });
    expect(await holdSlackRequestMark(db, trying)).toBe(true);
    await share("private");
    // The try has the mark to itself still, and Slack answers it only now.
    expect(await due()).toEqual([]);
    await settleSlackRequestMark(db, trying, { kind: "shown" });
    expect(await due()).toEqual([]);
    await waitOver();
    expect(await oneDue()).toMatchObject({
      wanted: "none",
      placed: ["eyes", "white_check_mark"],
    });
  });

  test("stays in a DM, whose session its person alone sees", async () => {
    const dm = await openWork("D1", "900.000300");
    await asked(dm, { status: "running" });
    await share("private", dm);
    expect(await due()).toEqual([]);
    expect(await markOf(dm)).toEqual({ placed: ["eyes"], settled: false });
  });

  test("goes on for the thread's new session", async () => {
    await asked(work, { status: "completed" });
    await share("private");
    const next = await openWork(work.channel, work.thread);
    await asked({ ...next, thread: "900.000400" }, { status: "running" });
    await client.query(
      "UPDATE slack_request_marks SET shown = NULL, placed = '{}' WHERE ts = '900.000400'",
    );
    expect(
      new Map((await due()).map(({ ts, wanted }) => [ts, wanted])),
    ).toEqual(
      new Map([
        [work.thread, "none"],
        ["900.000400", "eyes"],
      ]),
    );
  });
});

describe("the bell on the message that asked", () => {
  const tells = () => createPostgresSlackFinishTells(db);
  const bell = (slackUserId: string, at: Work = work) =>
    tells().tellWhenDone({
      workspaceId: WORKSPACE,
      teamId: "T1",
      channelId: at.channel,
      agentId: AGENT,
      ts: at.thread,
      slackUserId,
    });
  const PEOPLE = [SLACK_IDS[CREATOR] ?? "", SLACK_IDS[NAMED] ?? ""].sort();
  /** Who the pass has to do with, and whether it tells them. */
  const owed = async () =>
    (await tells().due(10))
      .map(({ slackUserId, done }) => [slackUserId, done] as const)
      .sort();
  const toNone = PEOPLE.map((who) => [who, false] as const);

  /** The line that work is done, as the pass that read `at` done writes it. */
  const finishLine = async (at: Work) => {
    const tell = (await tells().due(10)).find(({ ts }) => ts === at.thread);
    if (tell === undefined || tell.sessionId === null)
      throw new Error("no tell");
    expect(tell).toMatchObject({ done: true, sessionId: at.session });
    await client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
         installation_id, kind, channel_id, thread_ts, body, dedupe_key)
       VALUES ($1, $2, $3, $4, $5, 'finish_dm', $6, '', $7, $8)`,
      [
        randomUUID(),
        WORKSPACE,
        AGENT,
        APP,
        INSTALLATION,
        tell.slackUserId,
        JSON.stringify({
          text: `done ${at.thread}`,
          finished: { channel_id: at.channel, session_id: tell.sessionId },
        }),
        `finish-dm:${at.thread}:${tell.slackUserId}`,
      ],
    );
  };
  const finishRows = async () =>
    (
      await client.query<{ status: string; error: string | null }>(
        `SELECT status, error_code AS error FROM slack_outbox
         WHERE kind = 'finish_dm' ORDER BY seq`,
      )
    ).rows;

  test.each(NARROWED)(
    "tells no one of work shown to %s, whenever it was put on and whoever by",
    async (scope) => {
      await asked(work, { status: "running" });
      for (const who of PEOPLE) await bell(who);
      expect(await owed()).toEqual([]);
      await share(scope);
      await client.query(
        "UPDATE turns SET status = 'completed', ended_at = now()",
      );
      expect(await owed()).toEqual(toNone);
      for (const tell of await tells().due(10)) await tells().settle(tell);
      for (const who of PEOPLE) await bell(who);
      expect(await owed()).toEqual(toNone);
      // Shown to all again, the thread is told of it no more than before.
      await shareAlone("workspace");
      expect(await owed()).toEqual(toNone);
    },
  );

  test("a line already written does not go once the thread is left, nor once all see the session again", async () => {
    for (const at of [work, other]) {
      await asked(at, { status: "completed" });
      await client.query(
        "UPDATE turns SET ended_at = now() - interval '1 hour'",
      );
      await bell(PEOPLE[0] ?? "", at);
      await finishLine(at);
    }
    await share("team");
    await share("workspace");
    expect(await sends()).toEqual([ENDED, `done ${other.thread}`].sort());
    expect(await finishRows()).toEqual([
      { status: "failed", error: "not_addressed" },
      { status: "sent", error: null },
    ]);
  });

  test("a line whose send was about to begin as the thread was left does not go", async () => {
    await asked(work, { status: "completed" });
    await client.query("UPDATE turns SET ended_at = now() - interval '1 hour'");
    await bell(PEOPLE[0] ?? "");
    await finishLine(work);
    const store = outbox();
    const [claim] = await store.claim({ limit: 10, leaseMs: 30_000 });
    if (claim === undefined) throw new Error("no claim");
    expect(claim.kind).toBe("finish_dm");
    await share("private");
    expect(await store.beginSend(claim)).toBe(false);
    await store.closeUnaddressed();
    expect(await finishRows()).toEqual([
      { status: "failed", error: "not_addressed" },
    ]);
  });

  test("tells of work in a DM, whose session its person alone sees", async () => {
    const dm = await openWork("D1", "900.000300");
    await asked(dm, { status: "completed" });
    await client.query("UPDATE turns SET ended_at = now() - interval '1 hour'");
    await share("private", dm);
    await bell(PEOPLE[0] ?? "", dm);
    await finishLine(dm);
    expect(await sends()).toEqual([`done ${dm.thread}`]);
  });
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

  describe("of the session's own words", () => {
    const SOURCE = { team_id: "T1", channel_id: "C1", ts: "900.000100" };
    /** An update of the message with the agent's note in it, made from SOURCE. */
    const noted = async (n: number, now: string, sources: object) => {
      const key = `progress:${work.link}:${n}:running:${n}`;
      await line("progress", key);
      await client.query(
        `UPDATE slack_outbox SET body = $2, sources = $3, sources_turn = 1
         WHERE dedupe_key = $1`,
        [
          key,
          JSON.stringify({
            text: now,
            progress: {
              stage: "running",
              note: {
                plan: null,
                now,
                changed: null,
                learned: null,
                blockedOn: null,
              },
              stop: { s: work.session, r: work.link },
            },
          }),
          JSON.stringify(sources),
        ],
      );
      return key;
    };
    const deleteSource = () =>
      client.query(
        `INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts,
           deleted_at) VALUES ($1, $2, $3, $4, now())`,
        [WORKSPACE, SOURCE.team_id, SOURCE.channel_id, SOURCE.ts],
      );
    const CLOSED_BODY = {
      text: "Closed",
      locale: "en",
      foot: { text: expect.stringMatching(/^Closed · /) },
      progress: { stage: "ended", note: null },
    };
    const DIRECT = { direct: [SOURCE], inherited: [] };

    beforeEach(async () => {
      await client.query("UPDATE session_links SET report_mode = 'progress'");
      await turn(1, "running");
    });

    test.each([
      ["it was made from", DIRECT],
      ["it inherited", { direct: [], inherited: [SOURCE] }],
      [
        "it no longer lists",
        { direct: [], inherited: [], overflow: true as const },
      ],
    ])(
      "the closing message has none, and goes, with a source of the last note deleted that %s",
      async (_name, sources) => {
        await client.query(
          "UPDATE turns SET sources = $2 WHERE session_id = $1",
          [work.session, JSON.stringify(DIRECT)],
        );
        await noted(1, "said before", sources);
        await sends();
        await deleteSource();
        const { store, edit } = await afterwards();
        expect(edit.body).toEqual(CLOSED_BODY as never);
        // It goes all the same, so the message's button goes with it.
        expect(await store.beginSend(edit)).toMatchObject({
          progress: { ts: "900.000200" },
        });
      },
    );

    test("a source deleted as the closing message waits does not keep it back", async () => {
      await noted(1, "said before", DIRECT);
      await sends();
      const { store, edit } = await afterwards();
      expect(edit.body).toEqual(CLOSED_BODY as never);
      await deleteSource();
      expect(await store.beginSend(edit)).toMatchObject({
        progress: { ts: "900.000200" },
      });
    });

    test("none is left in any line once the session is purged, sent or not", async () => {
      await noted(1, "said, then sent", DIRECT);
      await sends();
      const going = await noted(2, "said, on its way", DIRECT);
      await client.query(
        `UPDATE slack_outbox SET status = 'sending', claim_token = $2,
           lease_expires_at = now() + interval '1 minute'
         WHERE dedupe_key = $1`,
        [going, randomUUID()],
      );
      await noted(3, "said, still waiting", DIRECT);
      await share("private");
      const said = async () =>
        (
          await client.query(
            "SELECT 1 FROM slack_outbox WHERE body::text LIKE '%said, %'",
          )
        ).rows.length;
      expect(await said()).toBe(3);
      await slackSessionPurgeParticipation.clear(db, {
        sessionId: work.session,
        turnIds: [],
      });
      expect(await said()).toBe(0);
      const left = await client.query<{ kind: string; body: unknown }>(
        "SELECT kind, body FROM slack_outbox ORDER BY kind",
      );
      expect(left.rows).toEqual([
        {
          kind: "failure_notice",
          body: { tells: "threadEndedHere", text: ENDED, locale: "en" },
        },
        { kind: "progress", body: CLOSED_BODY },
      ]);
    });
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
        silenced: true,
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

  describe("calls turned off for channels shared with another organization", () => {
    const calls = (on: boolean) =>
      client.query(
        `INSERT INTO workspaces (id, slug, name, settings)
         VALUES ($1, 'acme', 'Acme', $2)
         ON CONFLICT (id) DO UPDATE SET settings = excluded.settings`,
        [WORKSPACE, { shared_channel_calls: on }],
      );
    const channelIs = (set: string) =>
      client.query(`UPDATE surface_bindings SET ${set}`);

    test.each([
      ["shared", "external_shared = true, external_shared_at = now()", true],
      [
        "not heard of",
        "external_shared = false, external_shared_at = NULL",
        true,
      ],
      [
        "internal",
        "external_shared = false, external_shared_at = now()",
        false,
      ],
    ])(
      "a channel %s: no status goes on, and none left at work stays",
      async (_name, set, off) => {
        await channelIs(set);
        await calls(false);
        await status("processing");
        expect((await claims()).map((claim) => claim.silenced)).toEqual(
          off ? [true] : [],
        );
        await client.query(
          `UPDATE slack_thread_status SET claim_token = NULL,
             lease_expires_at = NULL, sent_status = 'active',
             dirty_rev = dirty_rev + 1`,
        );
        expect((await claims()).map((claim) => claim.silenced)).toEqual(
          off ? [] : [false],
        );
      },
    );

    test.each([true, false])(
      "a card whose request ended says what came of it only with calls on: %s",
      async (on) => {
        await calls(on);
        await request();
        await line("input_notice", `prompt:${work.link}:req-1`);
        await sends();
        const { cards } = outbox();
        await client.query("UPDATE pending_requests SET resolved_at = now()");
        await cards?.markDue();
        expect(
          await cards?.claim({ limit: 10, leaseMs: 30_000, graceMs: 0 }),
        ).toEqual([expect.objectContaining({ detached: !on })]);
      },
    );

    test("the emoji on a message that asked comes off, and is back with calls", async () => {
      await asked(work, { status: "running" });
      const due = async () =>
        (await slackRequestMarksDue(db, 10)).map(({ wanted, final }) => ({
          wanted,
          final,
        }));
      await calls(true);
      expect(await due()).toEqual([]);
      await calls(false);
      expect(await due()).toEqual([{ wanted: "none", final: false }]);
      await client.query(
        "UPDATE slack_request_marks SET shown = NULL, placed = '{}'",
      );
      expect(await due()).toEqual([]);
      await calls(true);
      expect(await due()).toEqual([{ wanted: "eyes", final: false }]);
    });
  });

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
