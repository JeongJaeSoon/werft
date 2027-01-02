// Work a person moves from its Slack thread to a code channel, as the store
// keeps it: one channel per ask, one open link at a time, the end told before
// the archive, and who may read what in the two places.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CODE_CHANNEL_REFUSALS,
  type CodeChannelId,
  finalReplyText,
  SLACK_CHANNEL_THREAD_TS,
  SLACK_PEOPLE_KINDS_MAX_AGE_MS,
} from "@werft-ai/contracts";
import {
  CODE_CHANNEL_OUTBOX_PLACES,
  codeChannelKeys,
  type SessionViewer,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import {
  createPostgresAgentEmergencyStopStore,
  createPostgresSessionControl,
  createPostgresSessionOutcomes,
  createPostgresSessionShareStore,
  createPostgresSessionStops,
  createPostgresSurfaceBindingStore,
  createPostgresWorkspaceEmergencyStopStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { idOf, person } from "../testing/people.ts";
import { cancelAgentPosts, stopChannelWork } from "./channel-stop.ts";
import { createPostgresCodeChannelStore } from "./code-channels.ts";
import { postFootOf } from "./post-foot.ts";
import { createPostgresSessionLinkStore } from "./session-links.ts";
import { unnoticedSlackChannels } from "./slack-channel-notices.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { createPostgresUnsureAnswerStore } from "./unsure-answers.ts";

let client: PGlite;
let db: Database;

const WORKSPACE = randomUUID();
const INSTALLATION = randomUUID();
const AGENT = randomUUID();
const BINDING = randomUUID();
const APP = randomUUID();
const TEAM = randomUUID();
const ASKER = randomUUID();
const SLACK_APP = { appId: "A0CODE", teamId: "T1" };
const ORIGIN = "C0ORIGIN";
const THREAD = "900.000100";
const CODE = "C0CODE";

type Work = { session: string; link: string };
let work: Work;

const run = (text: string, values: unknown[] = []) =>
  client.query<Record<string, unknown>>(text, values);
const store = () => createPostgresCodeChannelStore(db);
const outbox = () => createPostgresSlackOutboxStore(db);

async function openWork(threadTs = THREAD, channel = ORIGIN): Promise<Work> {
  const [session, link] = [randomUUID(), randomUUID()];
  await run(
    `INSERT INTO sessions (id, owner_id, workspace_id, repository_mode,
       agent_release_id, created_by_user_id)
     VALUES ($1, $2::text, $2::uuid, 'none', 'rel-1', $3)`,
    [session, WORKSPACE, ASKER],
  );
  await run(
    `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
       installation_id, surface_binding_id, surface_ref, channel_id,
       thread_id, opened_by_ts, agent_id, release_id, report_mode, created_at)
     VALUES ($1, $2::uuid, $2::text, $3, $4, $5, $6, $7, $8, $8, $9, 'rel-1',
       'progress', now() - interval '1 hour')`,
    [
      link,
      WORKSPACE,
      session,
      INSTALLATION,
      BINDING,
      `${channel}:${threadTs}`,
      channel,
      threadTs,
      AGENT,
    ],
  );
  return { session, link };
}

const grant = (scopes: string[]) =>
  run("UPDATE slack_apps SET bot_scopes = $1", [scopes]);
const originIs = (kind: "public_channel" | "private_channel") =>
  run("UPDATE surface_bindings SET surface_kind = $1 WHERE id = $2", [
    kind,
    BINDING,
  ]);
const codeIs = (kind: "public_channel" | "private_channel") =>
  run(
    "UPDATE surface_bindings SET surface_kind = $1 WHERE external_surface_id = $2",
    [kind, CODE],
  );

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows the store reads; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  await run(
    `INSERT INTO agents (id, workspace_id, slug, name, managing_team_id)
     VALUES ($1, $2, 'coder', 'Coder', $3)`,
    [AGENT, WORKSPACE, TEAM],
  );
  await run(
    `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
       client_id, redirect_url)
     VALUES ($1, $2, 'agent', $3, 'created', $4, 'A0CODE.c',
       'https://example.invalid/slack/callback')`,
    [APP, WORKSPACE, AGENT, SLACK_APP.appId],
  );
  await grant(["code_channels:manage"]);
  await run(
    `INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
     VALUES ($1, $2, $3, $4)`,
    [INSTALLATION, WORKSPACE, SLACK_APP.appId, SLACK_APP.teamId],
  );
  await run(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
       installation_id, external_surface_id, surface_kind, status, mode,
       ceiling_actions, ceiling_disclosure, external_shared, external_shared_at)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'ready', 'on',
       '{}', 'full', false, now())`,
    [BINDING, WORKSPACE, AGENT, INSTALLATION, ORIGIN],
  );
  work = await openWork();
}, 60_000);

afterEach(() => client.close());

const ask = (session = work.session) =>
  store().ask({
    sessionId: session,
    requestedBy: ASKER,
    slackUserId: "U1",
    locale: "en",
  });

async function asked(session = work.session): Promise<CodeChannelId> {
  const answer = await ask(session);
  if (answer.outcome !== "asked") throw new Error(answer.outcome);
  return answer.id;
}

async function moved(
  over: { originPrivate?: boolean; channel?: string; session?: string } = {},
): Promise<CodeChannelId> {
  const { originPrivate = false, channel = CODE } = over;
  const id = await asked(over.session);
  await store().opened(id, channel);
  expect(
    await store().move(id, { originPrivate, isPrivate: originPrivate }),
  ).toBe("moved");
  return id;
}

const openLink = async (session = work.session) =>
  (
    await run(
      `SELECT id, channel_id, thread_id, created_at FROM session_links
       WHERE session_id = $1 AND closed_at IS NULL`,
      [session],
    )
  ).rows;
const stateOf = async (id: CodeChannelId) =>
  (await run("SELECT state FROM code_channels WHERE id = $1", [id])).rows[0]
    ?.state;

const members = async (channel: string, ids: string[], ageSeconds = 0) =>
  run(
    `INSERT INTO slack_channel_member_cache (installation_id, channel_id,
       member_ids, fetched_at)
     VALUES ($1, $2, $3, now() - make_interval(secs => $4))
     ON CONFLICT (installation_id, channel_id) DO UPDATE
       SET member_ids = excluded.member_ids, fetched_at = excluded.fetched_at`,
    [INSTALLATION, channel, ids, ageSeconds],
  );
async function kinds(of: Record<string, "member" | "guest" | "external">) {
  await run(
    `INSERT INTO slack_people_reads (installation_id, read_at)
     VALUES ($1, now()) ON CONFLICT (installation_id) DO NOTHING`,
    [INSTALLATION],
  );
  for (const [id, kind] of Object.entries(of)) {
    await run(
      `INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind,
         seen_at) VALUES ($1, $2, $3, now())`,
      [INSTALLATION, id, kind],
    );
  }
}

async function queue(input: {
  kind: string;
  key: string;
  link: string | null;
  channel: string;
  thread: string;
  session?: string | null;
  body?: object;
}): Promise<string> {
  const id = randomUUID();
  if (input.kind === "handoff_line") return queueLine(input);
  await run(
    `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
       installation_id, kind, channel_id, thread_ts, body, dedupe_key,
       session_id, session_link_id, progress_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
      id,
      WORKSPACE,
      AGENT,
      APP,
      INSTALLATION,
      input.kind,
      input.channel,
      input.thread,
      JSON.stringify(input.body ?? { text: input.key }),
      input.key,
      input.session === undefined ? work.session : input.session,
      input.link,
      input.kind === "progress" ? input.key : null,
    ],
  );
  return id;
}

/** The line of what the session handed on: it names no session of its own. */
async function queueLine(at: {
  channel: string;
  thread: string;
}): Promise<string> {
  const [id, line] = [randomUUID(), randomUUID()];
  await run(
    `INSERT INTO handoff_lines (id, workspace_id, giver_session_id,
       giver_turn_sequence)
     SELECT $1, $2, $3, count(*) + 1 FROM handoff_lines`,
    [line, WORKSPACE, work.session],
  );
  await run(
    `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
       installation_id, kind, channel_id, thread_ts, body, dedupe_key,
       progress_key)
     VALUES ($1, $2, $3, $4, $5, 'handoff_line', $6, $7, '{"text":"line"}',
       'handoff_line:' || $8 || ':1', 'handoff:' || $8)`,
    [id, WORKSPACE, AGENT, APP, INSTALLATION, at.channel, at.thread, line],
  );
  return id;
}

/** A pass over the outbox: the keys of the rows that go. */
async function sent() {
  const box = outbox();
  const going: string[] = [];
  for (const claim of await box.claim({ limit: 30, leaseMs: 30_000 })) {
    const begun = await box.beginSend(claim);
    if (begun === false || typeof begun === "string") continue;
    going.push(claim.dedupeKey);
    await box.settle(claim, {
      status: "sent",
      slackTs: `901.${String(going.length).padStart(6, "0")}`,
    });
  }
  return going.sort();
}

/** Ends the holds of a pass that sent nothing, as time does. */
const letGo = () =>
  run(
    "UPDATE slack_outbox SET claim_token = NULL, lease_expires_at = NULL WHERE status = 'pending'",
  );

const endWork = (link: string, reason = "completed") =>
  run(
    "UPDATE session_links SET closed_at = now(), closed_reason = $2 WHERE id = $1",
    [link, reason],
  );

describe("asking", () => {
  test("a second press, before Slack answered or after, opens no second channel", async () => {
    const id = await asked();
    expect(await ask()).toEqual({ outcome: "opening" });
    await store().opened(id, CODE);
    await store().move(id, { originPrivate: false, isPrivate: false });
    expect(await ask()).toEqual({ outcome: "there", channelId: CODE });
    expect((await run("SELECT id FROM code_channels")).rows).toHaveLength(1);
  });

  test("every try asks Slack under one id, and a held ask is no other pass's", async () => {
    const id = await asked();
    const first = await store().toOpen(10, 60_000);
    expect(first.map((row) => [row.id, row.attempts, row.channelId])).toEqual([
      [id, 1, null],
    ]);
    expect(await store().toOpen(10, 60_000)).toEqual([]);
    await store().opened(id, CODE);
    await store().retry(id, 0);
    const again = await store().toOpen(10, 60_000);
    // The channel Slack said before the pass died is the one gone on with.
    expect(again.map((row) => [row.id, row.attempts, row.channelId])).toEqual([
      [id, 2, CODE],
    ]);
  });

  test.each([
    ["not_approved", () => grant(["chat:write"])],
    ["shared", () => run("UPDATE surface_bindings SET external_shared = true")],
    ["direct", () => run("UPDATE session_links SET channel_id = 'D0DIRECT'")],
    [
      "private_session",
      () =>
        run(
          `INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
           VALUES ($1, $2::text, $2::uuid, 'private')`,
          [work.session, WORKSPACE],
        ),
    ],
    ["no_thread", () => run("DELETE FROM session_links")],
    ["ended", () => run("UPDATE sessions SET admission_state = 'closed'")],
  ] as const)(
    "%s: refused, and the work stays in its thread",
    async (reason, given) => {
      await given();
      const before = await openLink();
      expect(await ask()).toEqual({ outcome: "refused", reason });
      expect(await openLink()).toEqual(before);
      expect((await run("SELECT id FROM code_channels")).rows).toEqual([]);
    },
  );

  test("each refusal the store keeps is one the asker is told, once", async () => {
    for (const [index, reason] of CODE_CHANNEL_REFUSALS.entries()) {
      if (reason === "not_permitted") continue;
      const { session } = await openWork(`901.${index}`);
      const id = await asked(session);
      await store().refuse(id, reason);
      const told = await store().toTell(10);
      expect(told).toMatchObject([
        { id, state: "refused", reason, originChannelId: ORIGIN },
      ]);
      await store().told(id);
      expect(await store().toTell(10)).toEqual([]);
    }
  });

  test.each([
    ["an app with the permission", null, true],
    [
      "one approved before it was asked for",
      () => grant(["chat:write"]),
      false,
    ],
    [
      "a shared channel",
      () => run("UPDATE surface_bindings SET external_shared = true"),
      false,
    ],
    ["work asked to move already", () => asked(), false],
  ] as const)(
    "the button beside the stop: %s",
    async (_name, given, movable) => {
      await given?.();
      await run(
        `INSERT INTO turns (session_id, sequence, message, status)
       VALUES ($1, 1, 'go', 'running')`,
        [work.session],
      );
      const due = await outbox().progressDue?.(10, 60_000);
      expect(due?.map((row) => row.movable)).toEqual([movable]);
    },
  );
});

describe("moving", () => {
  test("closes the thread's link and opens the channel's, told from the thread all the same", async () => {
    const [before] = await openLink();
    await moved();
    const [link] = await openLink();
    expect(link).toMatchObject({
      channel_id: CODE,
      thread_id: SLACK_CHANNEL_THREAD_TS,
      created_at: before?.created_at,
    });
    const links = createPostgresSessionLinkStore(db);
    // Called in the thread it left, or written in the channel: one work.
    for (const ref of [
      `${ORIGIN}:${THREAD}`,
      `${CODE}:${SLACK_CHANNEL_THREAD_TS}`,
    ]) {
      expect((await links.find(INSTALLATION, ref))?.sessionId).toBe(
        work.session,
      );
    }
    expect((await outbox().progressLink(work.session))?.id).toBe(
      String(link?.id),
    );
    expect(await store().isOpen(SLACK_APP, CODE)).toBe(true);
    expect(await store().movedLink(SLACK_APP, ORIGIN, THREAD)).toBe(
      String(link?.id),
    );
  });

  test("the channel it opens is not told that its posts are read, as another the agent listens to is", async () => {
    await run("UPDATE agents SET conversation_rollout = 'on'");
    await run(
      `INSERT INTO agent_identities (id, workspace_id, agent_id, provider,
         installation_id, external_principal_id, credential_ref)
       VALUES ($1, $2, $3, 'slack_bot', $4, 'U0BOT', 'slack/code-bot')`,
      [randomUUID(), WORKSPACE, AGENT, INSTALLATION],
    );
    await moved();
    await run(
      `UPDATE surface_bindings SET membership = 'joined', listen = 'free'`,
    );
    expect(
      (await unnoticedSlackChannels(db, { limit: 10 })).map(
        (target) => target.channelId,
      ),
    ).toEqual([ORIGIN]);
  });

  test("work that ended while Slack was asked is not moved", async () => {
    const id = await asked();
    await store().opened(id, CODE);
    await endWork(work.link);
    expect(
      await store().move(id, { originPrivate: false, isPrivate: false }),
    ).toBe("gone");
    expect(await store().isOpen(SLACK_APP, CODE)).toBe(false);
  });

  test("the progress post it leaves is edited once more, with no button and no word of the work", async () => {
    await run(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
         installation_id, kind, channel_id, thread_ts, body, dedupe_key,
         session_id, session_link_id, progress_key, progress_ts, status, attempts)
       VALUES ($1, $2, $3, $4, $5, 'progress', $6, $7, '{"text":"working"}',
         'progress:' || $9::text || ':0:running:1', $8, $9::uuid,
         'progress:' || $9::text, '900.1', 'sent', 1)`,
      [
        randomUUID(),
        WORKSPACE,
        AGENT,
        APP,
        INSTALLATION,
        ORIGIN,
        THREAD,
        work.session,
        work.link,
      ],
    );
    await moved();
    const rows = (
      await run(
        "SELECT body, session_id FROM slack_outbox WHERE status = 'pending'",
      )
    ).rows;
    expect(rows).toMatchObject([
      {
        session_id: null,
        body: {
          text: "Moved to a code channel",
          foot: { link: { url: `https://slack.com/archives/${CODE}` } },
          progress: { note: null },
        },
      },
    ]);
    // So the thread is told of it there, and by no line of its own.
    expect(await store().toTell(10)).toMatchObject([{ onProgress: true }]);
    expect(JSON.stringify(rows)).not.toContain("stop");
  });

  test("a turn asked in the thread since is answered there, any other in the channel", async () => {
    await moved();
    const at = (channel: string) =>
      JSON.stringify({ team_id: "T1", channel_id: channel, ts: "950.1" });
    for (const [sequence, channel] of [
      [1, ORIGIN],
      [2, CODE],
    ] as const) {
      await run(
        `INSERT INTO turns (session_id, sequence, message, status, ended_at,
           created_at, slack_message)
         VALUES ($1, $2, 'go', 'failed', now(), now() + interval '1 second', $3)`,
        [work.session, sequence, at(channel)],
      );
    }
    const due = await outbox().unansweredTurns(10);
    expect(
      due.map((turn) => [turn.turnId, turn.channelId, turn.threadTs]),
    ).toEqual([
      [1, ORIGIN, THREAD],
      [2, CODE, SLACK_CHANNEL_THREAD_TS],
    ]);
  });

  test("a later answer in the thread does not stand for the channel's, nor the channel's for it", async () => {
    await moved();
    for (const [sequence, channel] of [
      [1, CODE],
      [2, CODE],
      [3, ORIGIN],
      [4, ORIGIN],
      [5, CODE],
    ] as const) {
      await run(
        `INSERT INTO turns (session_id, sequence, message, status, ended_at,
           created_at, slack_message)
         VALUES ($1, $2, 'go', 'completed', now(), now() + interval '1 second', $3)`,
        [
          work.session,
          sequence,
          JSON.stringify({ team_id: "T1", channel_id: channel, ts: "950.1" }),
        ],
      );
    }
    const due = await outbox().unansweredTurns(10);
    expect(due.map((turn) => [turn.turnId, turn.channelId])).toEqual([
      [4, ORIGIN],
      [5, CODE],
    ]);
  });

  test("a finished answer in the thread waits for a later turn there, but not while an approval is awaited, and goes once", async () => {
    await moved();
    const turn = async (sequence: number, status: string, channel: string) =>
      run(
        `INSERT INTO turns (session_id, sequence, message, status, created_at,
           slack_message)
         VALUES ($1, $2, 'go', $3, now() + interval '1 second', $4)`,
        [
          work.session,
          sequence,
          status,
          JSON.stringify({ team_id: "T1", channel_id: channel, ts: "950.1" }),
        ],
      );
    const owed = async () =>
      (await outbox().unansweredTurns(10)).map((due) => [
        due.turnId,
        due.channelId,
      ]);
    await turn(1, "completed", ORIGIN);
    await turn(2, "completed", CODE);
    await turn(3, "running", ORIGIN);
    await turn(4, "queued", CODE);
    expect(await owed()).toEqual([]);

    const request = (kind: string) =>
      run(
        `INSERT INTO pending_requests (request_id, session_id, turn_id,
           attempt_id, kind, payload, input_hash, expires_at, parked_at)
         SELECT $2, $1, id, 'att-1', $2, '{}', 'h', now() + interval '1 day',
           now() FROM turns WHERE sequence = 3`,
        [work.session, kind],
      );
    await run(
      `INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
         execution_generation, auth_revision, state, lease_expires_at)
       VALUES ('att-1', $1, 'exec-1', 0, 0, 0, 'running',
         now() + interval '1 hour')`,
      [work.session],
    );
    await request("question");
    expect(await owed()).toEqual([]);
    await request("permission");
    // The channel's own answer still waits: its progress message says more.
    expect(await owed()).toEqual([[1, ORIGIN]]);

    const link = String((await openLink())[0]?.id);
    await queue({
      kind: "reply",
      key: `reply:${link}:1`,
      link,
      channel: ORIGIN,
      thread: THREAD,
    });
    expect(await owed()).toEqual([]);
    await run("UPDATE pending_requests SET resolved_at = now()");
    await run("UPDATE turns SET status = 'completed' WHERE sequence > 2");
    expect(await owed()).toEqual([
      [3, ORIGIN],
      [4, CODE],
    ]);
  });

  test("an answer in the thread leads to no post of the channel, one in the channel does", async () => {
    await moved();
    const link = String((await openLink())[0]?.id);
    await queue({
      kind: "progress",
      key: `progress:${link}`,
      link,
      channel: CODE,
      thread: SLACK_CHANNEL_THREAD_TS,
    });
    await sent();
    const under = async (channel: string, thread: string) =>
      (
        await postFootOf(
          db,
          await queue({ kind: "reply", key: channel, link, channel, thread }),
        )
      )?.progressTs;
    expect(await under(CODE, SLACK_CHANNEL_THREAD_TS)).toBe("901.000001");
    expect(await under(ORIGIN, THREAD)).toBeNull();
  });

  test("a turn the thread was answered before the move is not answered again in the channel", async () => {
    await run(
      `INSERT INTO turns (session_id, sequence, message, status, ended_at,
         created_at)
       VALUES ($1, 1, 'go', 'failed', now(), now() - interval '1 minute')`,
      [work.session],
    );
    await queue({
      kind: "failure_notice",
      key: `failure:${work.link}:1`,
      link: work.link,
      channel: ORIGIN,
      thread: THREAD,
    });
    await moved();
    expect(await outbox().unansweredTurns(10)).toEqual([]);
  });
});

describe("a person archives the channel", () => {
  test("the work is back in its thread, and the thread is told once", async () => {
    const id = await moved();
    expect(await store().returnToThread(SLACK_APP, CODE)).toMatchObject({
      id,
      sessionId: work.session,
    });
    expect(await openLink()).toMatchObject([
      { channel_id: ORIGIN, thread_id: THREAD },
    ]);
    expect(await store().returnToThread(SLACK_APP, CODE)).toBeNull();
    expect(await store().toTell(10)).toMatchObject([{ id, state: "returned" }]);
    expect(await store().markEnded()).toBe(0);
    // Nothing of the channel holds the thread's words back any more.
    expect(await store().movedLink(SLACK_APP, ORIGIN, THREAD)).toBeNull();
    await asked();
  });

  test("the archive heard again names the work it took back, and a later one does not", async () => {
    const id = await moved();
    const heardAt = new Date(Date.now() - 60_000);
    await store().returnToThread(SLACK_APP, CODE, heardAt);
    const link = await openLink();
    expect(
      await store().returnToThread(SLACK_APP, CODE, heardAt),
    ).toMatchObject({ id, sessionId: work.session });
    expect(
      await store().returnToThread(
        SLACK_APP,
        CODE,
        new Date(Date.now() + 60_000),
      ),
    ).toBeNull();
    expect(await openLink()).toEqual(link);
  });

  test("stopped for the archive, the work is still its thread's, open for the next message", async () => {
    await moved();
    await store().returnToThread(SLACK_APP, CODE);
    await run(
      `INSERT INTO turns (session_id, sequence, message, status, ended_at)
       VALUES ($1, 1, 'go', 'completed', now()), ($1, 2, 'more', 'queued', NULL)`,
      [work.session],
    );
    expect(
      await createPostgresSessionStops(db).cancelQueued({
        principal: { ownerId: WORKSPACE },
        sessionId: work.session,
        idempotencyKey: "archive",
        archived: { bySlackUserId: "U9" },
      }),
    ).toMatchObject({ outcome: "cancelled", cancelled: 1, closed: false });
    expect(await openLink()).toMatchObject([
      { channel_id: ORIGIN, thread_id: THREAD },
    ]);
    expect(
      (
        await run("SELECT admission_state FROM sessions WHERE id = $1", [
          work.session,
        ])
      ).rows,
    ).toEqual([{ admission_state: "active" }]);
    // The one line is the returned channel's; the stop adds none.
    expect(
      (
        await run("SELECT kind FROM slack_outbox WHERE thread_ts = $1", [
          THREAD,
        ])
      ).rows,
    ).toEqual([]);
  });

  test("any other channel's archive takes nothing back", async () => {
    await moved();
    expect(await store().returnToThread(SLACK_APP, ORIGIN)).toBeNull();
    expect(
      await store().returnToThread({ ...SLACK_APP, teamId: "T2" }, CODE),
    ).toBeNull();
  });
});

describe("the end", () => {
  async function ended(reason = "completed") {
    const id = await moved();
    const link = String((await openLink())[0]?.id);
    await queue({
      kind: "reply",
      key: `reply:${link}:1`,
      link,
      channel: CODE,
      thread: SLACK_CHANNEL_THREAD_TS,
      body: { text: "the result" },
    });
    await run("UPDATE slack_outbox SET status = 'sent', attempts = 1");
    await endWork(link, reason);
    expect(await store().markEnded()).toBe(1);
    return { id, link };
  }

  const WEB = {
    principal: { kind: "user", id: ASKER },
    userId: ASKER,
  } as const;
  const KEY = {
    principal: { kind: "api_key", id: "key-1" },
    userId: ASKER,
  } as const;
  /** Ends the session as `by`, or as the system, and its link as a pass does. */
  async function terminated(by: typeof WEB | typeof KEY | null) {
    await person(db, WORKSPACE, "member", ASKER);
    const [row] = (
      await run("SELECT revision FROM sessions WHERE id = $1", [work.session])
    ).rows;
    const { outcome } = await createPostgresSessionControl(db).terminateAtomic({
      principal: {
        ownerId: WORKSPACE,
        ...(by && {
          actor: { ...by, workspaceId: WORKSPACE, apiKeyId: null },
        }),
      },
      sessionId: work.session,
      idempotencyKey: randomUUID(),
      payloadHash: "end",
      expectedRevision: Number(row?.revision),
      reason: null,
      now: new Date(),
    });
    expect(outcome).toBe("accepted");
    expect(await outbox().closeFinishedLinks(10)).toBe(1);
  }
  const closedFor = async (reason: string | null) => {
    await run(
      `UPDATE sessions SET admission_state = 'closed',
         task_closed_reason = $1`,
      [reason],
    );
    expect(await outbox().closeFinishedLinks(10)).toBe(1);
  };
  const answered = async (sources: object | null = null) => {
    const link = String((await openLink())[0]?.id);
    await queue({
      kind: "reply",
      key: `reply:${link}:1`,
      link,
      channel: CODE,
      thread: SLACK_CHANNEL_THREAD_TS,
      body: { text: "the result" },
    });
    await run(
      "UPDATE slack_outbox SET status = 'sent', attempts = 1, sources = $1",
      [sources === null ? null : JSON.stringify(sources)],
    );
  };

  test.each([
    ["a person on the web", () => terminated(WEB), "ended_on_web"],
    ["a call with an API key", () => terminated(KEY), "completed"],
    ["the system", () => terminated(null), "completed"],
    ["nothing that says why", () => closedFor(null), "completed"],
    ["its pull request", () => closedFor("completed"), "completed"],
    ["its time rules", () => closedFor("abandoned"), "abandoned"],
    ["a cancel", () => closedFor("cancelled"), "cancelled"],
    ["a failure", () => closedFor("failed"), "failed"],
  ] as const)("ended by %s: said as that", async (_name, close, reason) => {
    const id = await moved();
    await close();
    expect(await store().markEnded()).toBe(1);
    expect(await store().toEnd(10, 60_000)).toMatchObject([{ id, reason }]);
  });

  describe.each([
    ["its pull request", () => closedFor("completed")],
    ["a person on the web", () => terminated(WEB)],
  ] as const)("the result of work ended by %s", (_name, close) => {
    const PLACE_OF_ASK = { team_id: "T1", channel_id: ORIGIN, ts: THREAD };

    async function resultSent(meanwhile: () => Promise<unknown>) {
      await members(CODE, ["U1"]);
      await members(ORIGIN, ["U1"]);
      const id = await moved();
      await answered({
        direct: [PLACE_OF_ASK],
        inherited: [],
      });
      await close();
      await store().markEnded();
      await meanwhile();
      expect(await store().queueResult(id)).toBe(true);
      await sent();
      // The code channel is told of a stop from outside by itself.
      const { rows } = await run(
        "SELECT dedupe_key FROM slack_outbox WHERE status = 'sent' AND channel_id = $1",
        [ORIGIN],
      );
      return { id, keys: rows.map((row) => row.dedupe_key) };
    }

    test("goes to the thread, once", async () => {
      const { id, keys } = await resultSent(async () => undefined);
      expect(keys).toEqual([codeChannelKeys.end(id, 0)]);
      expect(await store().endTold(id)).toBe("told");
      expect(await sent()).toEqual([]);
    });

    test.each([
      [
        "an emergency stop of the thread's channel",
        () =>
          run(
            `UPDATE surface_bindings SET mode = 'off',
               emergency_stopped_at = now(), emergency_stop_reason = 'test'
             WHERE id = $1`,
            [BINDING],
          ),
      ],
      [
        "a delete of the message that asked",
        () =>
          run(
            `INSERT INTO deleted_sources (workspace_id, team_id, channel_id,
               ts, deleted_at) VALUES ($1, 'T1', $2, $3, now())`,
            [WORKSPACE, ORIGIN, THREAD],
          ),
      ],
      [
        "a session shown to fewer people on the web",
        () =>
          run(
            `INSERT INTO session_shares (session_id, owner_id, workspace_id,
               scope) VALUES ($1, $2::text, $2::uuid, 'private')`,
            [work.session, WORKSPACE],
          ),
      ],
      [
        "people in the code channel who are not in a private origin",
        async () => {
          await originIs("private_channel");
          await codeIs("private_channel");
          await kinds({ U1: "member", U2: "member" });
          await members(CODE, ["U1", "U2"]);
        },
      ],
    ] as const)("stays out of it after %s", async (_what, meanwhile) => {
      expect((await resultSent(meanwhile)).keys).toEqual([]);
    });
  });

  test("the agent's channels name one at work, and leave it out once archived or back in its thread", async () => {
    const bindings = createPostgresSurfaceBindingStore(db);
    const listed = async () =>
      (await bindings.list(WORKSPACE, AGENT, 10)).map(
        ({ channelId, codeChannel }) => [channelId, codeChannel],
      );
    const stopped = (at: "now()" | "NULL") =>
      run(
        `UPDATE surface_bindings SET emergency_stopped_at = ${at}, mode = 'off',
           emergency_stop_reason = ${at === "NULL" ? "NULL" : "'why'"}
         WHERE external_surface_id = $1`,
        [CODE],
      );
    const both = [
      [ORIGIN, false],
      [CODE, true],
    ];
    const id = await moved();
    expect(await listed()).toEqual(both);

    // Told of its end first: until then the channel is still there.
    await endWork(String((await openLink())[0]?.id));
    await store().markEnded();
    expect(await listed()).toEqual(both);
    await store().archived(id);
    expect(await listed()).toEqual([[ORIGIN, false]]);

    // One stopped stays, for its stop to be lifted.
    await stopped("now()");
    expect(await listed()).toEqual(both);
    await stopped("NULL");
    expect(await listed()).toEqual([[ORIGIN, false]]);

    work = await openWork("900.000200");
    await moved({ channel: "C0BACK" });
    expect(await listed()).toContainEqual(["C0BACK", true]);
    await store().returnToThread(SLACK_APP, "C0BACK");
    expect(await listed()).toEqual([[ORIGIN, false]]);
    expect(
      (await run("SELECT id FROM surface_bindings WHERE revoked_at IS NULL"))
        .rows,
    ).toHaveLength(3);
  });

  describe("a code channel opened again in Slack", () => {
    const listed = async () =>
      (
        await createPostgresSurfaceBindingStore(db).list(WORKSPACE, AGENT, 10)
      ).map(({ channelId }) => channelId);
    const archivedAt = Date.now() * 1_000;
    /** Slack says so, `after` microseconds from its archive. */
    const slackSaid = (state: "archived" | "unarchived", after = 0) =>
      createPostgresConversationStore(db).recordChannelState(
        {
          kind: "channel",
          workspaceId: WORKSPACE,
          agentId: AGENT,
          teamId: SLACK_APP.teamId,
          channelId: CODE,
        },
        state,
        archivedAt + after,
      );
    /** Its work over, by Werft's archive or a person's. */
    const OVER = {
      "that ended": async () => {
        const id = await moved();
        await endWork(String((await openLink())[0]?.id));
        await store().markEnded();
        await store().archived(id);
        return id;
      },
      "back in its thread": async () => {
        const id = await moved();
        await store().returnToThread(SLACK_APP, CODE);
        return id;
      },
    };

    for (const [work, over] of Object.entries(OVER)) {
      test(`with work ${work}, it is in the agent's list until it is archived again`, async () => {
        await over();
        expect(await listed()).toEqual([ORIGIN]);
        await slackSaid("archived");
        expect(await listed()).toEqual([ORIGIN]);
        await slackSaid("unarchived", 1);
        expect(await listed()).toEqual([ORIGIN, CODE]);
        await slackSaid("archived", 2);
        expect(await listed()).toEqual([ORIGIN]);
        await slackSaid("unarchived", 3);
        expect(await listed()).toEqual([ORIGIN, CODE]);
      });

      test(`with work ${work}, that and who hears the channel stay as they were`, async () => {
        const id = await over();
        await slackSaid("archived");
        const now = async () => ({
          state: await stateOf(id),
          heard: await store().channelOf(SLACK_APP, CODE),
          open: await store().isOpen(SLACK_APP, CODE),
          links: (
            await run(
              "SELECT id, channel_id, closed_at, revoked_at FROM session_links ORDER BY id",
            )
          ).rows,
        });
        const before = await now();
        expect(before.open).toBe(false);
        await slackSaid("unarchived", 1);
        expect(await now()).toEqual(before);
      });
    }

    test("one Slack said was open again before is in the list from the first read", async () => {
      await OVER["that ended"]();
      await run(
        "UPDATE conversations SET channel_state = 'active', channel_state_us = $1 WHERE channel_id = $2",
        [archivedAt - 86_400_000_000, CODE],
      );
      expect(await listed()).toEqual([ORIGIN, CODE]);
    });

    test("it is turned off, and stopped, as any other channel is", async () => {
      await OVER["back in its thread"]();
      await slackSaid("archived");
      await slackSaid("unarchived", 1);
      await run(
        "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'code', 'code')",
        [WORKSPACE],
      );
      await run(
        `INSERT INTO agent_identities (id, workspace_id, agent_id, provider,
           installation_id, external_principal_id, credential_ref)
         VALUES ($1, $2, $3, 'slack_bot', $4, 'U0BOT', 'slack/code-bot')`,
        [randomUUID(), WORKSPACE, AGENT, INSTALLATION],
      );
      const bindings = createPostgresSurfaceBindingStore(db);
      const row = async () =>
        (await bindings.list(WORKSPACE, AGENT, 10)).find(
          ({ channelId }) => channelId === CODE,
        );
      const by = {
        principal: await person(db, WORKSPACE, "owner"),
        workspaceId: WORKSPACE,
        agentId: AGENT,
      };
      const turned = async (mode: "on" | "off") => {
        const answer = await bindings.change({
          ...by,
          channelId: CODE,
          channelKind: "public_channel",
          mode,
        });
        expect(answer.outcome).toBe("set");
        expect((await row())?.mode).toBe(mode);
      };
      await turned("off");
      await turned("on");
      const stopped = await bindings.emergencyStop({
        ...by,
        bindingId: String((await row())?.id),
        reason: "a drill",
      });
      expect(stopped.outcome).toBe("stopped");
      expect(await row()).toMatchObject({
        mode: "off",
        emergencyStop: { reason: "a drill" },
      });
    });
  });

  test("work that goes on is not ended, nor ended twice", async () => {
    await moved();
    expect(await store().markEnded()).toBe(0);
    await endWork(String((await openLink())[0]?.id));
    expect(await store().markEnded()).toBe(1);
    expect(await store().markEnded()).toBe(0);
  });

  test("the last answer is queued for the thread, and told only once Slack holds it", async () => {
    await members(CODE, ["U1"]);
    await members(ORIGIN, ["U1"]);
    const { id } = await ended();
    expect(await store().toEnd(10, 60_000)).toMatchObject([
      { id, reason: "completed", channelId: CODE },
    ]);
    expect(await store().endTold(id)).toBe("none");
    expect(await store().queueResult(id)).toBe(true);
    expect(await store().endTold(id)).toBe("waiting");
    expect(await sent()).toEqual([codeChannelKeys.end(id, 0)]);
    expect(
      (
        await run(
          "SELECT channel_id, thread_ts, body FROM slack_outbox WHERE dedupe_key = $1",
          [codeChannelKeys.end(id, 0)],
        )
      ).rows,
    ).toEqual([
      { channel_id: ORIGIN, thread_ts: THREAD, body: { text: "the result" } },
    ]);
    expect(await store().endTold(id)).toBe("told");
  });

  test("an answer Slack refused is queued again, and nothing says it was told", async () => {
    const { id } = await ended();
    await store().queueResult(id);
    await run(
      "UPDATE slack_outbox SET status = 'failed', error_code = 'internal_error' WHERE dedupe_key = $1",
      [codeChannelKeys.end(id, 0)],
    );
    expect(await store().endTold(id)).toBe("none");
    expect(await store().queueResult(id)).toBe(true);
    expect(await store().endTold(id)).toBe("waiting");
    expect(await stateOf(id)).toBe("ended");
  });

  describe("whatever becomes of its line, the end is reached", () => {
    const lineIs = (key: string, status: string) =>
      run("UPDATE slack_outbox SET status = $2 WHERE dedupe_key = $1", [
        key,
        status,
      ]);

    test("a line of Werft's own that Slack may hold is not asked after again", async () => {
      const { id, link } = await ended("cancelled");
      const at = { link, channel: ORIGIN, thread: THREAD, session: null };
      for (const key of [
        codeChannelKeys.end(id, 1),
        codeChannelKeys.held(
          { id, toOrigin: true, lastWent: null },
          codeChannelKeys.end(id, 0),
        ),
      ]) {
        await queue({ ...at, kind: "failure_notice", key });
        expect(await store().endTold(id)).toBe("waiting");
        await lineIs(key, "uncertain");
        expect(await store().endTold(id)).toBe("told");
        await lineIs(key, "failed");
        expect(await store().endTold(id)).toBe("none");
      }
    });

    test("a result Slack may hold waits for the notice that says so, and for no notice of that", async () => {
      const { id, link } = await ended();
      await store().queueResult(id);
      await lineIs(codeChannelKeys.end(id, 0), "uncertain");
      expect(await store().endTold(id)).toBe("waiting");
      const unsure = createPostgresUnsureAnswerStore(db);
      const [answer] = await unsure.due(10);
      if (answer === undefined) throw new Error("not looked up");
      await unsure.settle(answer, "unconfirmed");
      const [owed] = await outbox().untoldUncertain(10);
      expect(owed?.dedupeKey).toBe(codeChannelKeys.end(id, 0));
      expect(await store().endTold(id)).toBe("waiting");
      const key = `uncertain:${owed?.id}`;
      await queue({
        kind: "failure_notice",
        key,
        link,
        channel: ORIGIN,
        thread: THREAD,
      });
      expect(await store().endTold(id)).toBe("waiting");
      for (const status of ["uncertain", "failed", "sent"]) {
        await lineIs(key, status);
        expect(await store().endTold(id)).toBe("told");
      }
    });

    test("one that does not get there is tried for a day", async () => {
      const { id } = await ended();
      await store().queueResult(id);
      const endedAgo = (hours: number) =>
        run(
          "UPDATE code_channels SET ended_at = now() - make_interval(hours => $1)",
          [hours],
        );
      for (const status of ["pending", "failed"]) {
        await lineIs(codeChannelKeys.end(id, 0), status);
        await endedAgo(23);
        expect(await store().endTold(id)).not.toBe("told");
        await endedAgo(25);
        expect(await store().endTold(id)).toBe("told");
      }
    });
  });

  test("a last answer the thread was given already is not given again", async () => {
    const { id, link } = await ended();
    await queue({
      kind: "reply",
      key: `reply:${link}:2`,
      link,
      channel: ORIGIN,
      thread: THREAD,
    });
    await run("UPDATE slack_outbox SET status = 'sent', attempts = 1");
    expect(await store().queueResult(id)).toBe(false);
  });

  describe("with a turn that asked for the move", () => {
    const MOVE = "mcp__werft__move_to_code_channel";
    const NOTE = "mcp__werft__update_progress";
    const PULL = "https://github.com/acme/api/pull/7";

    /** A turn that completed, with the tools it called and what it said last. */
    async function turned(sequence: number, tools: string[], text: string) {
      const { rows } = await run(
        `INSERT INTO turns (session_id, sequence, message, status, ended_at,
           attempt_id, sources)
         VALUES ($1, $2, 'go', 'completed', now(), 'attempt-1',
           '{"direct":[],"inherited":[]}') RETURNING id`,
        [work.session, sequence],
      );
      const events = [
        ...tools.map((name, n) => [
          "tool_use",
          { tool_call: { id: `call-${sequence}-${n}`, name, input: {} } },
        ]),
        ["assistant", { text }],
      ];
      for (const [n, [type, payload]] of events.entries()) {
        await run(
          `INSERT INTO events (session_id, type, payload, turn_id, attempt_id,
             source_sequence) VALUES ($1, $2, $3, $4, 'attempt-1', $5)`,
          [
            work.session,
            type,
            JSON.stringify(payload),
            rows[0]?.id,
            sequence * 100 + n,
          ],
        );
      }
    }
    async function told(
      sequence: number,
      link: string,
      status = "sent",
      channel = CODE,
    ) {
      const key = `reply:${link}:${sequence}`;
      await queue({
        kind: "reply",
        key,
        link,
        channel,
        thread: channel === CODE ? SLACK_CHANNEL_THREAD_TS : THREAD,
      });
      await run(
        "UPDATE slack_outbox SET status = $2, sources_turn = $3 WHERE dedupe_key = $1",
        [key, status, sequence],
      );
    }
    /** Ended after turn 1 did the work and turn 2, calling `tools`, moved it. */
    async function endedAfter(tools: string[], after?: () => Promise<unknown>) {
      await turned(1, ["Bash"], "Fixed the retries.");
      await run(
        `INSERT INTO session_outcomes (id, owner_id, session_id, type, url,
           state, state_changed_at)
         VALUES (gen_random_uuid(), $1, $2, 'github_pull_request', $3, 'open',
           now())`,
        [WORKSPACE, work.session, PULL],
      );
      await turned(2, tools, "I asked for the move.");
      const id = await moved();
      const link = String((await openLink())[0]?.id);
      await told(2, link);
      await after?.();
      await endWork(link);
      expect(await store().markEnded()).toBe(1);
      return id;
    }
    const pullRequest = { url: PULL, repository: "acme/api", number: 7 };

    test("its answer is no result: the one before, never given the thread, is", async () => {
      const id = await endedAfter(["ToolSearch", MOVE, NOTE]);
      expect(await store().queueResult(id)).toBe(false);
      const { result, pullRequest: pull } = await store().unsaidOfEnd(id);
      expect(result).toMatchObject({
        turnId: 1,
        sources: { direct: [], inherited: [] },
      });
      expect(finalReplyText(result?.events ?? [])).toBe("Fixed the retries.");
      expect(pull).toEqual(pullRequest);
    });

    test.each(["sent", "failed", "voided_by_delete", "uncertain"])(
      "a result whose row for the thread is %s is not told again",
      async (status) => {
        const id = await endedAfter([MOVE], () =>
          told(1, work.link, status, ORIGIN),
        );
        expect(await store().queueResult(id)).toBe(false);
        expect(await store().unsaidOfEnd(id)).toEqual({
          result: null,
          pullRequest,
        });
      },
    );

    test("nor is one of a thread the agent was muted in", async () => {
      const id = await endedAfter([MOVE], () =>
        run("UPDATE session_links SET muted = true WHERE id = $1", [work.link]),
      );
      expect((await store().unsaidOfEnd(id)).result).toBeNull();
    });

    test("a turn that also did work gives the result", async () => {
      const id = await endedAfter([MOVE, "Bash"]);
      expect(await store().queueResult(id)).toBe(true);
      const { rows } = await run(
        "SELECT sources_turn FROM slack_outbox WHERE dedupe_key = $1",
        [codeChannelKeys.end(id, 0)],
      );
      expect(rows).toEqual([{ sources_turn: 2 }]);
    });

    test("work asked for since the move gives the result", async () => {
      const id = await endedAfter([MOVE], async () => {
        await turned(3, [], "Renamed it too.");
        await told(3, String((await openLink())[0]?.id));
      });
      expect((await store().unsaidOfEnd(id)).result).toBeNull();
      expect(await store().queueResult(id)).toBe(true);
      const { rows } = await run(
        "SELECT sources_turn FROM slack_outbox WHERE dedupe_key = $1",
        [codeChannelKeys.end(id, 0)],
      );
      expect(rows).toEqual([{ sources_turn: 3 }]);
    });
  });

  test("work that gave no answer queues none", async () => {
    const { id } = await ended("cancelled");
    await run("DELETE FROM slack_outbox");
    expect(await store().queueResult(id)).toBe(false);
  });

  test("a thread no longer the session's to tell is left alone", async () => {
    const { id, link } = await ended();
    await run("UPDATE session_links SET revoked_at = now() WHERE id = $1", [
      link,
    ]);
    await run(
      `INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
       VALUES ($1, $2::text, $2::uuid, 'private')`,
      [work.session, WORKSPACE],
    );
    expect(await store().endTold(id)).toBe("told");
  });

  test("[보안] work shown to fewer people on the web says no more in its code channel", async () => {
    await moved();
    const link = String((await openLink())[0]?.id);
    const at = { link, channel: CODE, thread: SLACK_CHANNEL_THREAD_TS };
    await queue({ ...at, kind: "reply", key: `reply:${link}:1` });
    await run(
      `INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
       VALUES ($1, $2::text, $2::uuid, 'private')`,
      [work.session, WORKSPACE],
    );
    expect(await sent()).toEqual([]);
  });

  const PLACES = ["channel", "code channel", "agent", "workspace"] as const;
  const inTx = <T>(work: (tx: Database) => Promise<T>) =>
    db.transaction((tx) => work(tx as unknown as Database));

  describe.each(PLACES)("[보안] an emergency stop of the work's %s", (what) => {
    /** Begins the stop, and gives what ends it. */
    async function stopped() {
      await run(
        "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'code', 'code')",
        [WORKSPACE],
      );
      const admin = await person(db, WORKSPACE, "owner");
      const by = {
        principal: admin,
        workspaceId: WORKSPACE,
        reason: "a drill",
      };
      const ofAgent = { ...by, agentId: AGENT };
      const ofWorkspace = { ...by, actorUserId: idOf(admin) };
      if (what === "agent") {
        const agents = createPostgresAgentEmergencyStopStore(db);
        expect((await agents.stop(ofAgent)).outcome).toBe("stopped");
        return async () =>
          expect((await agents.reenable(ofAgent)).outcome).toBe("reenabled");
      }
      if (what === "workspace") {
        const workspaces = createPostgresWorkspaceEmergencyStopStore(db);
        expect((await workspaces.stop(ofWorkspace)).outcome).toBe("stopped");
        return async () =>
          expect((await workspaces.reenable(ofWorkspace)).outcome).toBe(
            "reenabled",
          );
      }
      const [bound] = (
        await run(
          "SELECT id FROM surface_bindings WHERE external_surface_id = $1",
          [what === "channel" ? ORIGIN : CODE],
        )
      ).rows;
      const ofChannel = { ...ofAgent, bindingId: String(bound?.id) };
      const channels = createPostgresSurfaceBindingStore(db);
      expect((await channels.emergencyStop(ofChannel)).outcome).toBe("stopped");
      return async () =>
        expect((await channels.endEmergencyStop(ofChannel)).outcome).toBe(
          "ended",
        );
    }

    test("ends what waits to go to either place, then and once it is over", async () => {
      await moved();
      const link = String((await openLink())[0]?.id);
      const rows = [
        { channel: ORIGIN, thread: THREAD },
        { channel: CODE, thread: SLACK_CHANNEL_THREAD_TS },
      ];
      const queued = (key: string) =>
        Promise.all(
          rows.map((at) =>
            queue({
              ...at,
              link,
              session: null,
              kind: "failure_notice",
              key: `${key}:${at.channel}`,
            }),
          ),
        );
      await queued("before");
      const over = await stopped();
      await queued("during");
      // A channel's stop has a line of its own.
      expect(
        (await sent()).filter((key) => !key.startsWith("emergency-stop:")),
      ).toEqual([]);
      await over();
      expect(await sent()).toEqual([]);
      await queued("after");
      expect(await sent()).toEqual([`after:${CODE}`, `after:${ORIGIN}`]);
    });

    test("has the move, its pull request and its end said neither then nor later", async () => {
      const id = await moved();
      const due = async () => ({
        moved: (await store().toTell(10)).length,
        pullRequest: (await store().pullRequestsToShow(10)).length,
        ended: (await store().toEnd(10, 0)).length,
      });
      const none = { moved: 0, pullRequest: 0, ended: 0 };
      await run(
        `INSERT INTO session_outcomes (id, owner_id, session_id, type, url,
           state, state_changed_at)
         VALUES (gen_random_uuid(), $1, $2, 'github_pull_request',
           'https://github.com/acme/api/pull/7', 'open', now())`,
        [WORKSPACE, work.session],
      );
      expect(await due()).toEqual({ ...none, moved: 1 });
      const link = String((await openLink())[0]?.id);
      await queue({
        kind: "reply",
        key: `reply:${link}:1`,
        link,
        channel: CODE,
        thread: SLACK_CHANNEL_THREAD_TS,
      });
      await endWork(link);
      const over = await stopped();
      expect(await store().markEnded()).toBe(1);
      expect(await due()).toEqual(none);
      await over();
      expect(await due()).toEqual({ ...none, ended: 1 });
      // Its last answer was ended with the rest: the channel is put away.
      expect(await store().endTold(id)).toBe("told");
      expect(await store().queueResult(id)).toBe(false);
    });

    test("leaves the end of work it did not end to be told, without the answer it did", async () => {
      const id = await moved();
      const link = String((await openLink())[0]?.id);
      await queue({
        kind: "reply",
        key: `reply:${link}:1`,
        link,
        channel: CODE,
        thread: SLACK_CHANNEL_THREAD_TS,
      });
      await (await stopped())();
      await endWork(link);
      expect(await store().markEnded()).toBe(1);
      expect(await store().endTold(id)).toBe("none");
      expect(await store().queueResult(id)).toBe(false);
    });
  });

  test("[보안] an emergency stop has a pull request told of already, and a later one told", async () => {
    const id = await moved();
    await store().told(id);
    const pullRequest = (number: number) =>
      run(
        `INSERT INTO session_outcomes (id, owner_id, session_id, type, url,
           state, state_changed_at, created_at)
         VALUES (gen_random_uuid(), $1, $2, 'github_pull_request', $3, 'open',
           now(), now() + make_interval(secs => $4))`,
        [
          WORKSPACE,
          work.session,
          `https://github.com/acme/api/pull/${number}`,
          number,
        ],
      );
    const shown = async () =>
      (await store().pullRequestsToShow(10)).map(({ number }) => number);
    await pullRequest(7);
    expect(await shown()).toEqual([7]);
    await inTx((tx) => cancelAgentPosts(tx, AGENT));
    expect(await shown()).toEqual([]);
    await pullRequest(8);
    expect(await shown()).toEqual([8]);
  });

  test.each([
    ["merged", []],
    ["open", [3]],
  ] as const)(
    "a pull request of the first versions, first read as %s, is not told; what becomes of it then is",
    async (first, later) => {
      const id = await moved();
      await store().told(id);
      const told = async () =>
        (await store().pullRequestsToShow(10)).map(({ number }) => number);
      await run(
        `INSERT INTO session_outcomes (id, owner_id, session_id, type, url,
           repository_id, external_id, state, state_changed_at, created_at)
         VALUES (gen_random_uuid(), $1, $2, 'github_pull_request_unread',
           'https://github.com/acme/api/pull/3', 'api', '3', 'open', now(), now())`,
        [WORKSPACE, work.session],
      );
      expect(await told()).toEqual([]);
      const outcomes = createPostgresSessionOutcomes(db);
      const read = async (state: "open" | "merged") => {
        await run(
          "UPDATE session_outcomes SET state_checked_at = NULL WHERE session_id = $1",
          [work.session],
        );
        for (const claimed of await outcomes.claim({
          quotaKey: "q",
          repositoryIds: ["api"],
          max: 10,
          leaseMs: 60_000,
        })) {
          await outcomes.finish(claimed, {
            kind: "state",
            state,
            mergedAt: state === "merged" ? new Date() : null,
            closedAt: state === "merged" ? new Date() : null,
            metadata: {
              title: "t",
              merge_commit_sha: null,
              additions: null,
              deletions: null,
              changed_files: null,
              commits: null,
            },
            fileChanges: null,
          });
        }
      };
      await read(first);
      expect(await told()).toEqual([]);
      await read("merged");
      expect(await told()).toEqual([...later]);
    },
  );

  test("[보안] an emergency stop of another agent leaves a move to be made, and the work's end to be told", async () => {
    const stopAnother = () => inTx((tx) => cancelAgentPosts(tx, randomUUID()));
    const id = await asked();
    await stopAnother();
    expect(await stateOf(id)).toBe("asked");
    expect(await store().toOpen(10, 0)).toHaveLength(1);

    await store().opened(id, CODE);
    await store().move(id, { originPrivate: false, isPrivate: false });
    const link = String((await openLink())[0]?.id);
    await queue({
      kind: "reply",
      key: `reply:${link}:1`,
      link,
      channel: CODE,
      thread: SLACK_CHANNEL_THREAD_TS,
    });
    await endWork(link);
    expect(await store().markEnded()).toBe(1);
    await stopAnother();
    expect(await store().endTold(id)).toBe("none");
  });

  test("[보안] a move asked for as an emergency stop came is not made, then or later", async () => {
    const id = await asked();
    await inTx((tx) => cancelAgentPosts(tx, AGENT));
    expect(await store().toOpen(10, 0)).toEqual([]);
    expect(await stateOf(id)).toBe("refused");
    expect(await store().toTell(10)).toEqual([]);
  });

  test.each([ORIGIN, CODE])(
    "an emergency stop of %s stops the work, which goes on nowhere by itself",
    async (channelId) => {
      const id = await moved();
      const counts = await inTx((tx) =>
        stopChannelWork(
          tx,
          {
            workspaceId: WORKSPACE,
            agentId: AGENT,
            installationId: INSTALLATION,
            channelId,
            installationIds: [INSTALLATION],
          },
          {
            now: new Date(),
            attempt: 0,
            principal: { ownerId: WORKSPACE },
          },
        ),
      );
      expect(counts.sessions).toBe(1);
      expect(await store().markEnded()).toBe(0);
      expect(await stateOf(id)).toBe("open");
    },
  );
});

describe("who may read it", () => {
  const PEOPLE = {
    U1: "member",
    U2: "member",
    G1: "guest",
    X1: "external",
  } as const;
  /** Who is where, and whether words pass, for each kind of origin. */
  const CASES: [string, string[], string[], boolean, boolean][] = [
    ["the same people", ["U1"], ["U1", "U2"], true, true],
    ["a member not in the origin", ["U1", "U2"], ["U1"], true, false],
    ["a guest not in the origin", ["U1", "G1"], ["U1"], false, false],
    ["a guest in both", ["U1", "G1"], ["U1", "G1"], true, true],
    ["another organization's", ["U1", "X1"], ["U1"], false, false],
    ["someone Slack did not say", ["U1", "U9"], ["U1"], false, false],
  ];

  test.each(CASES)("%s", async (_name, here, there, ofPublic, ofPrivate) => {
    await kinds(PEOPLE);
    await members(CODE, here);
    await members(ORIGIN, there);
    const id = await moved();
    expect(await store().allInOrigin(id)).toBe(ofPublic);
    // Made private since, both of them: judged as they are now.
    await originIs("private_channel");
    await codeIs("private_channel");
    expect(await store().allInOrigin(id)).toBe(ofPrivate);
  });

  test("a private origin's work is told in a private code channel alone, by what each is now", async () => {
    await kinds(PEOPLE);
    await members(CODE, ["U1"]);
    await members(ORIGIN, ["U1"]);
    const id = await moved();
    const link = String((await openLink())[0]?.id);
    const rows = async (n: number) => {
      const at = { link, kind: "reply" };
      await queue({
        ...at,
        key: `reply:${link}:${n}`,
        channel: CODE,
        thread: SLACK_CHANNEL_THREAD_TS,
      });
      await queue({
        ...at,
        key: `reply:${link}:${n + 1}`,
        channel: ORIGIN,
        thread: THREAD,
      });
      return sent();
    };
    expect(await rows(1)).toHaveLength(2);
    await originIs("private_channel");
    expect(await store().allInOrigin(id)).toBe(false);
    expect(await rows(3)).toEqual([]);
    // One no binding tells the kind of is as good as public.
    await codeIs("private_channel");
    const boundTo = (from: string, to: string) =>
      run(
        "UPDATE surface_bindings SET external_surface_id = $2 WHERE external_surface_id = $1",
        [from, to],
      );
    await boundTo(CODE, "C0OTHER");
    expect(await store().allInOrigin(id)).toBe(false);
    await boundTo("C0OTHER", CODE);
    expect(await store().allInOrigin(id)).toBe(true);
    await letGo();
    expect(await sent()).toHaveLength(2);
  });

  test("the last result is judged as any answer before it, and Slack's word on a person for as long as it is new", async () => {
    await kinds(PEOPLE);
    await members(CODE, ["U1", "U2"]);
    await members(ORIGIN, ["U1"]);
    const id = await moved();
    const link = String((await openLink())[0]?.id);
    await queue({
      kind: "reply",
      key: `reply:${link}:1`,
      link,
      channel: CODE,
      thread: SLACK_CHANNEL_THREAD_TS,
    });
    expect(await sent()).toHaveLength(1);
    await endWork(link);
    await store().markEnded();
    expect(await store().queueResult(id)).toBe(true);
    const readAgo = (ms: number) =>
      run(
        "UPDATE slack_people_reads SET read_at = now() - make_interval(secs => $1)",
        [ms / 1000],
      );
    await readAgo(SLACK_PEOPLE_KINDS_MAX_AGE_MS + 60_000);
    expect(await store().allInOrigin(id)).toBe(false);
    expect(await sent()).toEqual([]);
    await readAgo(SLACK_PEOPLE_KINDS_MAX_AGE_MS - 60_000);
    expect(await store().allInOrigin(id)).toBe(true);
    await letGo();
    expect(await sent()).toEqual([codeChannelKeys.end(id, 0)]);
  });

  test.each([
    ["no list of the code channel", async () => members(ORIGIN, ["U1"])],
    [
      "a list of the code channel past its time",
      async () => {
        await members(CODE, ["U1"], 6 * 60);
        await members(ORIGIN, ["U1"]);
      },
    ],
    [
      "a list a change made void",
      async () => {
        await members(CODE, []);
        await members(ORIGIN, ["U1"]);
      },
    ],
  ] as const)("%s: taken as someone who may not", async (_name, given) => {
    await kinds(PEOPLE);
    await given();
    const id = await moved({ originPrivate: true });
    expect(await store().allInOrigin(id)).toBe(false);
  });

  test("a channel that was private as the work left stays so, whatever it is now", async () => {
    await kinds(PEOPLE);
    await members(CODE, ["U1", "U2"]);
    await members(ORIGIN, ["U1"]);
    const id = await moved({ originPrivate: true });
    await originIs("public_channel");
    expect(await store().allInOrigin(id)).toBe(false);
  });

  const HELD = Object.entries(CODE_CHANNEL_OUTBOX_PLACES).flatMap(
    ([kind, place]) => (place === "held" ? [kind] : []),
  );
  test("each kind of row that carries the session's words waits on it, in both places", async () => {
    await members(CODE, ["U1", "X1"]);
    await members(ORIGIN, ["U1"]);
    await moved({ originPrivate: true });
    const link = String((await openLink())[0]?.id);
    const rows: string[] = [];
    for (const kind of HELD) {
      for (const [channel, thread] of [
        [CODE, SLACK_CHANNEL_THREAD_TS],
        [ORIGIN, THREAD],
      ] as const) {
        const id = await queue({
          kind,
          key: `${kind}:${link}:${rows.length + 1}`,
          link,
          channel,
          thread,
        });
        rows.push(id);
        expect(await store().audienceOfRow(id)).toMatchObject({
          toOrigin: channel === ORIGIN,
        });
      }
    }
    expect(rows).toHaveLength(HELD.length * 2);
    expect(await sent()).toEqual([]);
  });

  test("from a public channel, what is said in the code channel is held from no one there", async () => {
    await moved();
    const link = String((await openLink())[0]?.id);
    const at = { link, channel: CODE, thread: SLACK_CHANNEL_THREAD_TS };
    const id = await queue({ ...at, kind: "reply", key: `reply:${link}:1` });
    expect(await store().audienceOfRow(id)).toBeNull();
    expect(await sent()).toEqual([`reply:${link}:1`]);
  });

  // It has no link, and the session is its person's own.
  async function postTo(channel: string, thread: string) {
    const session = randomUUID();
    await run(
      `INSERT INTO thread_personal_sessions (session_id, workspace_id, agent_id,
         installation_id, channel_id, thread_ts, requester_user_id, post_mode)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'allow')`,
      [session, WORKSPACE, AGENT, INSTALLATION, channel, thread, ASKER],
    );
    return queue({
      kind: "thread_post",
      key: `thread_post:${channel}`,
      link: null,
      session,
      channel,
      thread,
    });
  }
  test("a person's own session posts to the code channel of a private origin while everyone there is in both", async () => {
    await kinds(PEOPLE);
    await members(CODE, ["U1", "U2"]);
    await members(ORIGIN, ["U1"]);
    await moved({ originPrivate: true });
    const there = await postTo(CODE, SLACK_CHANNEL_THREAD_TS);
    expect(await store().audienceOfRow(there)).toMatchObject({
      toOrigin: false,
    });
    // One attached to the thread was told nothing of the code channel.
    const back = await postTo(ORIGIN, THREAD);
    expect(await store().audienceOfRow(back)).toBeNull();
    expect(await sent()).toEqual([`thread_post:${ORIGIN}`]);
    await letGo();
    await members(ORIGIN, ["U1", "U2"]);
    expect(await sent()).toEqual([`thread_post:${CODE}`]);
  });

  test.each(["ended", "archived", "returned"])(
    "and to one that is %s by the same rule",
    async (state) => {
      await kinds(PEOPLE);
      await members(CODE, ["U1", "U2"]);
      await members(ORIGIN, ["U1"]);
      await moved({ originPrivate: true });
      await run(
        "UPDATE code_channels SET state = $1, ended_at = now(), archived_at = now()",
        [state],
      );
      const id = await postTo(CODE, SLACK_CHANNEL_THREAD_TS);
      expect(await store().audienceOfRow(id)).toMatchObject({
        toOrigin: false,
      });
      expect(await sent()).toEqual([]);
      await letGo();
      await members(ORIGIN, ["U1", "U2"]);
      expect(await sent()).toEqual([`thread_post:${CODE}`]);
    },
  );

  test("work that went back to its thread is answered there whoever is in the code channel", async () => {
    await kinds(PEOPLE);
    await members(CODE, ["U1"]);
    await members(ORIGIN, ["U1", "U2"]);
    await moved({ originPrivate: true });
    const link = String((await openLink())[0]?.id);
    await run("UPDATE code_channels SET state = 'returned'", []);
    const id = await queue({
      kind: "reply",
      key: `reply:${link}:1`,
      link,
      channel: ORIGIN,
      thread: THREAD,
    });
    expect(await store().audienceOfRow(id)).toBeNull();
    expect(await sent()).toEqual([`reply:${link}:1`]);
  });

  test("and to that of a public one whoever is there", async () => {
    await moved();
    const id = await postTo(CODE, SLACK_CHANNEL_THREAD_TS);
    expect(await store().audienceOfRow(id)).toBeNull();
  });

  test("a line of Werft's own goes whoever is there", async () => {
    await moved({ originPrivate: true });
    const link = String((await openLink())[0]?.id);
    const id = await queue({
      kind: "failure_notice",
      key: "code_channel_held:x",
      link,
      channel: CODE,
      thread: SLACK_CHANNEL_THREAD_TS,
      session: null,
    });
    expect(await store().audienceOfRow(id)).toBeNull();
    expect(await sent()).toEqual(["code_channel_held:x"]);
  });

  test("on the web, work from a private channel is seen by those in both, before and after its end", async () => {
    const origin = randomUUID();
    await run("UPDATE sessions SET parent_conversation_id = $1", [origin]);
    await run(
      `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
       VALUES ($1, $2, $3, 'channel', 'T1', $4)`,
      [origin, WORKSPACE, AGENT, ORIGIN],
    );
    await run(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
      [WORKSPACE, ASKER],
    );
    await originIs("private_channel");
    const shares = createPostgresSessionShareStore(db);
    const sees = (present: string[]) => {
      const viewer: SessionViewer = {
        userId: ASKER,
        apiKeyId: null,
        agentIds: [AGENT],
        privateChannels: present,
      };
      return shares.visibleTo(WORKSPACE, work.session, viewer);
    };
    expect(await sees([origin])).toBe(true);
    const id = await moved({ originPrivate: true });
    const [place] = (
      await shares.privateChannels(WORKSPACE, work.session)
    ).filter((found) => found.channelId === CODE);
    expect(place).toMatchObject({ openedFromChannelId: ORIGIN });
    const code = String(place?.conversationId);
    for (const state of ["open", "ended", "archived"]) {
      await run("UPDATE code_channels SET state = $2 WHERE id = $1", [
        id,
        state,
      ]);
      expect(
        await Promise.all([[origin, code], [origin], [code], []].map(sees)),
      ).toEqual([true, false, false, false]);
    }
  });

  test("the code channels of a session are told whatever channel its work came from, until it is brought back", async () => {
    const shares = createPostgresSessionShareStore(db);
    const told = async (session = work.session) =>
      (await shares.codeChannels(WORKSPACE, session)).map(
        ({ channelId, openedFromChannelId }) => [
          channelId,
          openedFromChannelId,
        ],
      );
    expect(await told()).toEqual([]);
    const id = await moved();
    for (const kind of ["public_channel", "private_channel"] as const) {
      await originIs(kind);
      for (const state of ["open", "ended", "archived"]) {
        await run("UPDATE code_channels SET state = $2 WHERE id = $1", [
          id,
          state,
        ]);
        expect(await told()).toEqual([[CODE, ORIGIN]]);
      }
    }
    await run("UPDATE code_channels SET state = 'returned' WHERE id = $1", [
      id,
    ]);
    expect(await told()).toEqual([]);
    expect(await told("no-session-id")).toEqual([]);
  });

  test("[보안] a pull request says which other channels its session was told of", async () => {
    const id = await moved();
    await store().told(id);
    await run(
      `INSERT INTO session_outcomes (id, owner_id, session_id, type, url,
         state, state_changed_at)
       VALUES (gen_random_uuid(), $1, $2, 'github_pull_request',
         'https://github.com/acme/app/pull/7', 'open', now())`,
      [WORKSPACE, work.session],
    );
    const at = {
      workspaceId: WORKSPACE,
      agentId: AGENT,
      installationId: INSTALLATION,
      channelId: CODE,
      dm: false,
      personUserId: null,
    };
    for (const [closed, channels, told] of [
      [false, null, null],
      [true, `{${CODE}}`, null],
      [true, "{C0OTHER}", { ...at, channels: ["C0OTHER"] }],
      [true, null, { ...at, channels: null }],
    ] as const) {
      await run(
        `UPDATE sessions SET closed_to_guests = $2, told_channel_ids = $3
         WHERE id = $1`,
        [work.session, closed, channels],
      );
      expect(await store().pullRequestsToShow(10)).toMatchObject([
        { id, repository: "acme/app", told },
      ]);
    }
  });
});

describe("what an event's channel is", () => {
  test("opening until it is known, then open, then over; never another app's", async () => {
    const at = (channel = CODE) => store().channelOf(SLACK_APP, channel);
    expect(await at()).toBeNull();
    const id = await asked();
    expect(await at()).toBe("opening");
    // A channel the agent is in already is no new one.
    expect(await at(ORIGIN)).toBeNull();
    await store().opened(id, CODE);
    expect(await at("C0OTHER")).toBeNull();
    await store().move(id, { originPrivate: false, isPrivate: false });
    expect(await at()).toMatchObject({ open: true });
    expect(
      await store().channelOf({ ...SLACK_APP, appId: "A0OTHER" }, CODE),
    ).toBeNull();
    await endWork(String((await openLink())[0]?.id));
    await store().markEnded();
    expect(await at()).toMatchObject({ open: false });
  });

  test("a channel opened and then given up stays Werft's, heard up to then as part of the opening", async () => {
    const id = await asked();
    await store().opened(id, CODE);
    const before = Date.now() - 1_000;
    await store().refuse(id, "ended");
    const at = await store().channelOf(SLACK_APP, CODE);
    expect(at).toMatchObject({ open: false });
    expect(
      typeof at === "object" && at !== null && at.openedAt.getTime(),
    ).toBeGreaterThan(before);
    // One refused with no channel names none.
    const other = await openWork("902.1");
    await store().refuse(await asked(other.session), "open_failed");
    expect(await store().channelOf(SLACK_APP, "C0OTHER")).toBeNull();
  });
});
