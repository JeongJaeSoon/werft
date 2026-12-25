// What a session told of other channels says in its thread, over the stored
// outbox and the checks the slack role sends with: who reads the thread's
// channel is asked at every post, while the session runs on.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  conversationTurnIdSchema,
  SLACK_NOTICE_MESSAGES,
  scopesForRole,
  type UserLocale,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import {
  createPostgresChannelMemberStore,
  createPostgresChannelReadStore,
  createPostgresConversationProposals,
  createPostgresConversationReplies,
  createPostgresConversationRoutineProposals,
  createPostgresPendingRequests,
  createPostgresSlackOutboxStore,
} from "@werft-ai/db";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { StructuredLogger } from "@werft-ai/observability";
import { callerFor, createPendingRequestService } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { wireAuthorization } from "./authorization.ts";
import { wireOutboxReadChecks } from "./channel-reading.ts";
import { type createRowDelivery, drainSlackOutbox } from "./chat-slack.ts";
import { wireSlackChannelMembers } from "./slack-api.ts";

type RowDelivery = ReturnType<typeof createRowDelivery>;

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const APP = crypto.randomUUID();
const PERSON = crypto.randomUUID();
const HERE = "C0HERE";
const DM = "D0PERSON";

let client: PGlite;
let db: Database;
/**
 * Slack as it stands: who is in each channel, whether it answers, and whether
 * the channel is shared, null while it does not say. `shows` is what it says a
 * channel asked about is, absent while it does not say.
 */
let slack: {
  in: Record<string, string[]>;
  shows: Record<string, "public" | "private">;
  up: boolean;
  shared: boolean | null;
};
let calls: string[];
let edits: string[];

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  slack = {
    in: { [HERE]: ["U0PERSON", "U0MATE"], C0PRIV: ["U0PERSON"] },
    shows: {},
    up: true,
    shared: false,
  };
  calls = [];
  edits = [];
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'told', 'told')",
    [WORKSPACE],
  );
  await fixtureAgent(db, {
    id: AGENT,
    workspaceId: WORKSPACE,
    managingTeamId: await fixtureTeam(db, WORKSPACE),
    slug: "told",
    name: "Told",
  });
  // Only the rows the outbox and the checks read.
  await client.exec("SET session_replication_role = replica");
  await client.query(
    `INSERT INTO users (id, email, display_name)
     VALUES ($1, $2, 'Kim')`,
    [PERSON, `${PERSON}@example.invalid`],
  );
  await client.query(
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'admin')",
    [WORKSPACE, PERSON],
  );
  await client.query(
    `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
       client_id, redirect_url)
     VALUES ($1, $2, 'agent', $3, 'created', 'A0TOLD', 'A0TOLD.c',
       'https://example.invalid/slack/callback')`,
    [APP, WORKSPACE, AGENT],
  );
  await client.query(
    `INSERT INTO slack_installations (id, workspace_id, app_id, team_id,
       bot_user_id, status, verified_at)
     VALUES ($1, $2, 'A0TOLD', 'T0TOLD', 'U0BOT', 'verified',
       now() - interval '1 hour')`,
    [INSTALL, WORKSPACE],
  );
  await client.query(
    `INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
       external_tenant, external_user_id, status, verified_via, verified_at)
     VALUES (gen_random_uuid(), $1, $2, 'slack', 'T0TOLD', 'U0PERSON',
       'active', 'oidc', now())`,
    [WORKSPACE, PERSON],
  );
  await client.query(
    `INSERT INTO agent_identities (id, workspace_id, agent_id, provider,
       installation_id, external_principal_id, credential_ref, status)
     VALUES (gen_random_uuid(), $1, $2, 'slack_bot', $3, 'U0BOT', 'told',
       'active')`,
    [WORKSPACE, AGENT, INSTALL],
  );
  for (const [channel, kind] of [
    [HERE, "public_channel"],
    ["C0PUB", "public_channel"],
    ["C0PRIV", "private_channel"],
  ]) {
    await client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
         installation_id, external_surface_id, surface_kind, status,
         membership, external_shared, external_shared_at, mode,
         ceiling_actions, ceiling_disclosure)
       VALUES (gen_random_uuid(), $1, $2, 'slack', $3, $4, $5, 'ready',
         'joined', false, now(), 'on', '{}', 'full')`,
      [WORKSPACE, AGENT, INSTALL, channel, kind],
    );
  }
}, 60_000);

afterEach(async () => {
  await client.close();
});

type Work = { session: string; link: string; channel: string };
let threads = 0;

/**
 * A session and its thread. `told` is what it was started with: the channels
 * read elsewhere, null when they were not kept, absent for none.
 */
async function work(
  told?: readonly string[] | null,
  channel = HERE,
): Promise<Work> {
  const [session, link] = [crypto.randomUUID(), crypto.randomUUID()];
  threads += 1;
  const thread = `900.${String(threads).padStart(6, "0")}`;
  await client.query(
    `INSERT INTO sessions (id, owner_id, workspace_id, repository_mode,
       agent_release_id, created_by_user_id, closed_to_guests,
       told_channel_ids)
     VALUES ($1, $2::uuid, $2::uuid, 'none', 'rel-1', $3, $4, $5)`,
    [session, WORKSPACE, PERSON, told !== undefined, told ?? null],
  );
  await client.query(
    `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
       installation_id, surface_binding_id, surface_ref, channel_id,
       thread_id, opened_by_ts, agent_id, release_id)
     VALUES ($1, $2::uuid, $2::uuid, $3, $4, gen_random_uuid(), $5, $6, $7, $7, $8,
       'rel-1')`,
    [
      link,
      WORKSPACE,
      session,
      INSTALL,
      `${channel}:${thread}`,
      channel,
      thread,
      AGENT,
    ],
  );
  return { session, link, channel };
}

async function line(
  at: Work,
  key: string,
  { kind = "reply", locale = "en" as UserLocale } = {},
) {
  const direct = kind === "approval_dm";
  await client.query(
    `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
       installation_id, kind, channel_id, thread_ts, body, dedupe_key,
       session_id, session_link_id, progress_key, slack_user_id)
     SELECT gen_random_uuid(), $1, $2, $3, $4, $5, $6,
       CASE WHEN $7 THEN '' ELSE l.thread_id END, $8, $9, l.session_id,
       CASE WHEN $7 THEN NULL ELSE l.id END, $10, $11
     FROM session_links l WHERE l.id = $12`,
    [
      WORKSPACE,
      AGENT,
      APP,
      INSTALL,
      kind,
      direct ? "U0PERSON" : at.channel,
      direct,
      JSON.stringify({ text: key, locale, approver_as: "requester" }),
      key,
      kind === "progress" ? `progress:${at.link}` : null,
      kind === "notice" ? "U0PERSON" : null,
      at.link,
    ],
  );
}

const promptKey = (at: Work) => `prompt:${at.link}:${at.link}`;

/** A permission request, named by the link, of a running turn. */
async function request(at: Work) {
  const names = [at.session, `exec-${at.link}`, `att-${at.link}`];
  await client.query(
    `INSERT INTO executions (id, session_id, backend, generation,
       desired_state, observed_state)
     VALUES ($2, $1, 'local_docker', 0, 'running', 'running')`,
    names.slice(0, 2),
  );
  await client.query(
    `INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
       execution_generation, auth_revision, state, lease_expires_at)
     VALUES ($3, $1, $2, 0, 0, 0, 'running', now() + interval '1 hour')`,
    names,
  );
  await client.query(
    `INSERT INTO turns (session_id, sequence, message, status, attempt_id)
     VALUES ($1, 1, 'run it', 'running', $2)`,
    [at.session, `att-${at.link}`],
  );
  await client.query(
    `INSERT INTO pending_requests (request_id, session_id, turn_id,
       attempt_id, kind, payload, input_hash, expires_at)
     SELECT $2, session_id, id, attempt_id, 'permission',
       '{"kind":"permission","tool":"Bash","input":{"command":"make read-elsewhere"}}', 'h',
       now() + interval '1 hour' FROM turns WHERE session_id = $1`,
    [at.session, at.link],
  );
}

async function everyLine(at: Work) {
  await client.query(
    "UPDATE session_links SET report_mode = 'progress' WHERE id = $1",
    [at.link],
  );
  await request(at);
  for (const [kind, key] of LINES) await line(at, key(at), { kind });
}

/** What every earlier session wrote and waits on, gone. */
const clear = () =>
  client.exec(
    `DELETE FROM slack_outbox; DELETE FROM pending_requests; DELETE FROM turns;
     DELETE FROM attempts; DELETE FROM executions`,
  );

/** A row of every kind a session writes for Slack. */
const LINES = [
  ["instruction", (at: Work) => `instruction:${at.link}:1`],
  ["reply", (at: Work) => `reply:${at.link}:1`],
  ["reply", (at: Work) => `after_turn:${at.link}:1:1`],
  ["failure_notice", (at: Work) => `failure:${at.link}:2`],
  ["failure_notice", () => "session_cleanup_notice:notice-1"],
  ["failure_notice", () => "wait-told:wait-1:ended"],
  ["input_notice", (at: Work) => promptKey(at)],
  ["action_notice", () => "action:push-1:succeeded"],
  ["model_notice", () => "model_cut:notice-1"],
  ["progress", (at: Work) => `progress:${at.link}:1:running:1`],
  ["notice", (at: Work) => `failure:${at.link}:3`],
] as const;

const PEOPLE = [
  { id: "U0PERSON", team_id: "T0TOLD" },
  { id: "U0MATE", team_id: "T0TOLD" },
  { id: "U0GUEST", team_id: "T0TOLD", is_restricted: true },
  { id: "U0PARTNER", team_id: "T0ELSE", is_stranger: true },
];

/** Slack says who came or left, which voids the kept list. */
async function membersNow(channel: string, ids: string[]) {
  slack.in[channel] = ids;
  await createPostgresChannelMemberStore(db).forget(INSTALL, channel);
}

/** What the slack role is wired with, over `slack`. */
const wired = () => ({
  db,
  apiUrl: "http://slack.invalid/api/",
  fetch: (async (input: string | URL, init?: RequestInit) => {
    const method = new URL(input).pathname.split("/").at(-1) ?? "";
    calls.push(method);
    if (!slack.up) return new Response(null, { status: 503 });
    const channel = new URLSearchParams(String(init?.body)).get("channel");
    const shown = slack.shows[channel ?? ""];
    return Response.json({
      ok: true,
      ...(shown && { channel: { is_private: shown === "private" } }),
      members:
        method === "users.list" ? PEOPLE : (slack.in[channel ?? ""] ?? []),
    });
  }) as typeof fetch,
  appStore: { findForAgent: async () => ({ id: APP }) } as never,
  secrets: () => ({ get: async () => crypto.randomUUID() }) as unknown as never,
  logger: new StructuredLogger({ sinks: [] }),
});

let sentAt = 0;

/** One pass of the slack role; what went out, in order. */
async function pass(beforeBegin?: (text: string) => Promise<void>) {
  const posted: string[] = [];
  const send = async ({ row, begin }: Parameters<RowDelivery["direct"]>[0]) => {
    await beforeBegin?.(row.body.text);
    if ((await begin()) === false) return { kind: "lease_lost" as const };
    posted.push(row.body.text);
    sentAt += 1;
    return { kind: "sent" as const, ref: `950.${100_000 + sentAt}` };
  };
  const over = new AbortController();
  const deps = wired();
  await drainSlackOutbox({
    outbox: createPostgresSlackOutboxStore(db),
    slack: {
      updateMessage: async (_token: string, edit: object) => {
        edits.push(JSON.stringify(edit));
      },
    } as unknown as Parameters<typeof drainSlackOutbox>[0]["slack"],
    botToken: async () => crypto.randomUUID(),
    delivery: {
      direct: send,
      notifiable: { notify: send },
      approvable: { requestDecision: send },
    } as unknown as RowDelivery,
    sharingOf: async () =>
      slack.shared === null ? null : slack.shared ? "external" : "internal",
    members: wireSlackChannelMembers({
      ...deps,
      store: createPostgresChannelMemberStore(db),
    }),
    ...wireOutboxReadChecks(deps, over.signal),
    logger: { info: () => {}, warn: () => {} },
    consoleOrigin: "https://werft.example",
    batchSize: 30,
    leaseMs: 30_000,
    deadline: Date.now() + 20_000,
  });
  over.abort();
  return posted;
}

/** The next pass, the retries' waits over. */
async function later() {
  await client.query(
    `UPDATE slack_outbox SET next_attempt_at = NULL WHERE status = 'pending'`,
  );
  return pass();
}

const errors = async (at: Work) =>
  (
    await client.query<{ status: string; error_code: string | null }>(
      `SELECT DISTINCT status, error_code FROM slack_outbox
       WHERE session_id = $1`,
      [at.session],
    )
  ).rows;

const ON_WEB = SLACK_NOTICE_MESSAGES.en.continuesOnWeb;
const WITHHELD = { status: "failed", error_code: "channel_read_withheld" };

describe("[보안] a session told of another channel, in its thread", () => {
  test("says every line while members alone read the thread's channel", async () => {
    const at = await work(["C0PUB"]);
    await everyLine(at);
    expect((await pass()).sort()).toEqual(
      LINES.map(([, key]) => key(at)).sort(),
    );
  });

  test("says none of them once someone else reads it, and the thread is told once where the work goes on", async () => {
    for (const change of [
      () => membersNow(HERE, ["U0PERSON", "U0MATE", "U0GUEST"]),
      () => membersNow(HERE, ["U0PERSON", "U0PARTNER"]),
      async () => {
        slack.shared = true;
      },
    ]) {
      slack.shared = false;
      await membersNow(HERE, ["U0PERSON", "U0MATE"]);
      await clear();
      const at = await work(["C0PUB"]);
      await line(at, "before");
      expect(await pass()).toEqual(["before"]);
      await change();
      await clear();
      await everyLine(at);
      expect(await pass()).toEqual([ON_WEB]);
      expect(await errors(at)).toEqual([WITHHELD]);
      await line(at, "after");
      expect(await pass()).toEqual([]);
    }
  }, 30_000);

  test("goes on speaking once they left, and never says late what was held", async () => {
    const at = await work(["C0PUB"]);
    await membersNow(HERE, ["U0PERSON", "U0GUEST"]);
    await line(at, "while a guest was there");
    expect(await pass()).toEqual([ON_WEB]);
    await membersNow(HERE, ["U0PERSON"]);
    await line(at, "after they left");
    expect(await later()).toEqual(["after they left"]);
    await membersNow(HERE, ["U0PERSON", "U0GUEST"]);
    await line(at, "they are back");
    expect(await later()).toEqual([]);
  });

  test("a line under way as someone comes in does not go", async () => {
    const at = await work(["C0PUB"]);
    await line(at, "under way");
    expect(
      await pass(async () => {
        await membersNow(HERE, ["U0PERSON", "U0GUEST"]);
      }),
    ).toEqual([]);
    // Its claim over, it is judged as any other.
    await client.exec(
      "UPDATE slack_outbox SET lease_expires_at = now() - interval '1 second'",
    );
    expect(await later()).toEqual([ON_WEB]);
  });

  test("the thread is told in the language of what was held, and neither why nor of which channel", async () => {
    await membersNow(HERE, ["U0PERSON", "U0GUEST"]);
    for (const locale of ["ko", "en", "ja"] as const) {
      const at = await work(["C0PUB"]);
      await line(at, `held in ${locale}`, { locale });
      expect(await pass()).toEqual([
        SLACK_NOTICE_MESSAGES[locale].continuesOnWeb,
      ]);
      const { rows } = await client.query<{ body: object }>(
        "SELECT body FROM slack_outbox WHERE session_link_id = $1 AND session_id IS NULL",
        [at.link],
      );
      expect(rows.map(({ body }) => body)).toEqual([
        {
          text: SLACK_NOTICE_MESSAGES[locale].continuesOnWeb,
          locale,
          link_url: `https://werft.example/sessions/${at.session}`,
        },
      ]);
    }
  });

  test("a thread closed before its last report went is told too", async () => {
    const at = await work(["C0PUB"]);
    await membersNow(HERE, ["U0PERSON", "U0GUEST"]);
    await line(at, `reply:${at.link}:1`);
    await client.query(
      `UPDATE session_links SET closed_at = now(), closed_reason = 'completed'
       WHERE id = $1`,
      [at.link],
    );
    expect(await pass()).toEqual([ON_WEB]);
  });

  test("a thread that is no longer the session's is not told either", async () => {
    const at = await work(["C0PUB"]);
    await membersNow(HERE, ["U0PERSON", "U0GUEST"]);
    await line(at, "held");
    expect(
      await pass(async () => {
        await client.query(
          "UPDATE session_links SET revoked_at = now() WHERE id = $1",
          [at.link],
        );
      }),
    ).toEqual([]);
  });

  test("while Slack does not say who is there its lines wait in order, then are given up and the thread is told once", async () => {
    const at = await work(["C0PUB"]);
    slack.up = false;
    await line(at, "first");
    expect(await pass()).toEqual([]);
    // One said since, which may go now, does not overtake the one before it.
    await line(at, "second");
    slack.up = true;
    expect(await pass()).toEqual([]);
    expect(await later()).toEqual(["first", "second"]);

    slack.up = false;
    await membersNow(HERE, ["U0PERSON"]);
    await line(at, "third");
    for (let attempt = 1; attempt < 5; attempt += 1) {
      expect(await later()).toEqual([]);
    }
    expect(await later()).toEqual([ON_WEB]);
    const { rows } = await client.query(
      "SELECT status, error_code FROM slack_outbox WHERE dedupe_key = 'third'",
    );
    expect(rows).toEqual([
      { status: "failed", error_code: "channel_read_unconfirmed" },
    ]);
  });

  test("while Slack does not say whether the channel is shared its line waits", async () => {
    const at = await work(["C0PUB"]);
    slack.shared = null;
    await line(at, "waits");
    expect(await pass()).toEqual([]);
    slack.shared = false;
    expect(await later()).toEqual(["waits"]);
  });

  test("one told of its own channel and of another is held to both", async () => {
    const at = await work([HERE, "C0PUB"]);
    await line(at, "members alone");
    expect(await pass()).toEqual(["members alone"]);
    await membersNow(HERE, ["U0PERSON", "U0GUEST"]);
    await line(at, "a guest too");
    expect(await pass()).toEqual([ON_WEB]);
    expect(await errors(at)).toContainEqual(WITHHELD);

    await membersNow(HERE, ["U0PERSON", "U0MATE"]);
    const both = await work([HERE, "C0PRIV"]);
    await line(both, "of a private channel");
    expect(await pass()).toEqual([ON_WEB]);
  });

  test("one told of a channel the agent is not in now waits until Slack shows that one as public", async () => {
    for (const away of [
      "UPDATE surface_bindings SET membership = 'awaiting_invite' WHERE external_surface_id = 'C0PUB'",
      "UPDATE surface_bindings SET membership = 'join_failed' WHERE external_surface_id = 'C0PUB'",
      "UPDATE surface_bindings SET status = 'gone' WHERE external_surface_id = 'C0PUB'",
      `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id, channel_state)
       VALUES (gen_random_uuid(), '${WORKSPACE}', '${AGENT}', 'channel', 'T0TOLD', 'C0PUB', 'archived')`,
      "UPDATE conversations SET channel_state = 'deleted' WHERE channel_id = 'C0PUB'",
    ]) {
      await client.exec(
        `UPDATE surface_bindings SET membership = 'joined', status = 'ready'; ${away}`,
      );
      for (const channel of [HERE, DM]) {
        await clear();
        slack.shows = {};
        const at = await work(["C0PUB"], channel);
        await line(at, "held");
        expect(await pass()).toEqual([]);
        slack.shows = { C0PUB: "private" };
        expect(await later()).toEqual([]);
        slack.shows = { C0PUB: "public" };
        expect(await later()).toEqual(["held"]);
      }
    }
  }, 30_000);

  test("one told of a private channel says nothing anywhere but there", async () => {
    const at = await work(["C0PUB", "C0PRIV"]);
    await line(at, "elsewhere");
    expect(await pass()).toEqual([ON_WEB]);
    const there = await work(["C0PRIV"], "C0PRIV");
    await line(there, "there");
    expect(await pass()).toEqual(["there"]);
  });

  test("one whose channels were not kept is held to who reads its thread", async () => {
    const at = await work(null);
    await line(at, "members alone");
    expect(await pass()).toEqual(["members alone"]);
    await membersNow(HERE, ["U0PERSON", "U0GUEST"]);
    await line(at, "a guest too");
    expect(await pass()).toEqual([ON_WEB]);
  });
});

describe("[보안] a session told of another channel, in a direct message", () => {
  test("speaks while its person is in the private channel, and not once they left", async () => {
    const at = await work(["C0PRIV"], DM);
    await line(at, "still in");
    await line(at, `approval_wait:9:expired:${PERSON}:member`, {
      kind: "approval_dm",
    });
    expect((await pass()).sort()).toEqual([
      `approval_wait:9:expired:${PERSON}:member`,
      "still in",
    ]);
    await membersNow("C0PRIV", ["U0MATE"]);
    await line(at, "left");
    await line(at, `approval_wait:10:expired:${PERSON}:member`, {
      kind: "approval_dm",
    });
    expect(await pass()).toEqual([ON_WEB]);
  });

  test("says what was read in a public channel, whoever is in it", async () => {
    const at = await work(["C0PUB"], DM);
    await line(at, "public");
    expect(await pass()).toEqual(["public"]);
  });

  test("a person who is a guest now is told nothing", async () => {
    const at = await work(["C0PUB"], DM);
    await client.query(
      `INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind,
         seen_at) VALUES ($1, 'U0PERSON', 'guest', now())`,
      [INSTALL],
    );
    await line(at, "to a guest");
    expect(await pass()).toEqual([ON_WEB]);
  });
});

describe("[보안] the card of a request, of a session told of another channel", () => {
  const card = async (at: Work) => {
    await request(at);
    await line(at, promptKey(at), { kind: "input_notice" });
  };
  const answer = (at: Work) =>
    client.query(
      "UPDATE pending_requests SET resolved_at = now() WHERE session_id = $1",
      [at.session],
    );

  test("waits in the inbox of who may answer it though its thread is not shown it", async () => {
    const at = await work(["C0PUB"]);
    await membersNow(HERE, ["U0PERSON", "U0GUEST"]);
    await card(at);
    expect(await pass()).toEqual([ON_WEB]);
    const inbox = createPendingRequestService({
      authorization: wireAuthorization(wired()).authorization,
      store: createPostgresPendingRequests(db),
    });
    const { items } = await inbox.listAnswerable(
      callerFor(
        {
          kind: "user",
          id: PERSON,
          workspace_id: WORKSPACE,
          role: "admin",
          scopes: [...scopesForRole("admin")],
        },
        { kind: "web" },
        crypto.randomUUID(),
      ),
    );
    expect(items).toMatchObject([
      { session_id: at.session, request: { request_id: at.link } },
    ]);
  });

  test("is drawn with its answer while members alone read there, and with neither what was asked nor the answer once not", async () => {
    for (const guest of [false, true]) {
      edits = [];
      const at = await work(["C0PUB"]);
      await membersNow(HERE, ["U0PERSON"]);
      await card(at);
      expect(await pass()).toEqual([promptKey(at)]);
      if (guest) await membersNow(HERE, ["U0PERSON", "U0GUEST"]);
      await answer(at);
      await pass();
      expect(edits).toHaveLength(1);
      expect(edits[0]?.includes("read-elsewhere")).toBe(!guest);
    }
  });
});

describe("an answer made from another channel that is not posted", () => {
  const NOT_POSTED =
    "I did not post this answer: what I read in other channels could not be confirmed as fine to show here now. Please ask again.";

  /** A person's turn in a thread that read another channel, its answer queued. */
  async function answered() {
    const [conversation, topic] = [crypto.randomUUID(), crypto.randomUUID()];
    const turn = conversationTurnIdSchema.parse(crypto.randomUUID());
    await client.query(
      `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id,
         channel_id) VALUES ($1, $2, $3, 'channel', 'T0TOLD', $4)`,
      [conversation, WORKSPACE, AGENT, HERE],
    );
    await client.query(
      `INSERT INTO conversation_topics (id, workspace_id, agent_id,
         conversation_id, conversation_kind, slack_team_id, slack_channel_id,
         slack_thread_ts)
       VALUES ($1, $2, $3, $4, 'channel', 'T0TOLD', $5, '700.000001')`,
      [topic, WORKSPACE, AGENT, conversation, HERE],
    );
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
         conversation_id, topic_id, origin, state, requester_kind,
         requester_id, slack_installation_id, decision, decision_reason,
         answer_text, ended_at)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'decided', 'user', $6, $7, 'reply',
         'asked', 'the answer', now())`,
      [turn, WORKSPACE, AGENT, conversation, topic, PERSON, INSTALL],
    );
    await client.query(
      `INSERT INTO conversation_turn_channel_reads (turn_id, team_id,
         channel_id, channel_name, method, posts)
       VALUES ($1, 'T0TOLD', 'C0PUB', 'pub', 'history', 1)`,
      [turn],
    );
    const openForMs = async () => 60_000;
    expect(
      await createPostgresConversationReplies(
        db,
        createPostgresSlackOutboxStore(db),
        createPostgresConversationProposals(db, { openForMs }),
        createPostgresConversationRoutineProposals(db, { openForMs }),
      ).post(turn),
    ).toBe("enqueued");
    return turn;
  }

  test("is posted while members alone read the thread", async () => {
    await answered();
    expect(await pass()).toEqual(["the answer"]);
  });

  test("has its thread told so once, for everyone there to read", async () => {
    const turn = await answered();
    await membersNow(HERE, ["U0PERSON", "U0GUEST"]);
    expect(await pass()).toEqual([NOT_POSTED]);
    expect(await later()).toEqual([]);
    const { rows } = await client.query(
      `SELECT kind, channel_id, thread_ts, slack_user_id, status
       FROM slack_outbox ORDER BY seq`,
    );
    expect(rows).toMatchObject([
      { kind: "conversation_reply", status: "failed" },
      {
        kind: "failure_notice",
        channel_id: HERE,
        thread_ts: "700.000001",
        slack_user_id: null,
        status: "sent",
      },
    ]);
    const turns = await client.query(
      "SELECT answer_text FROM conversation_turns WHERE id = $1",
      [turn],
    );
    expect(turns.rows).toEqual([{ answer_text: NOT_POSTED }]);
  });

  test("has its thread told so by the next try, when the one that held it back did not", async () => {
    const turn = await answered();
    await createPostgresChannelReadStore(db).withhold(turn, NOT_POSTED);
    await client.exec(
      `UPDATE slack_outbox SET claim_token = gen_random_uuid(),
         lease_expires_at = now() - interval '1 second'`,
    );
    expect(await pass()).toEqual([NOT_POSTED]);
    expect(await later()).toEqual([]);
  });
});

test("a line working on which throws for an hour ends and its thread is told so once; its next line waits for that and the other threads' do not", async () => {
  const [first, faulty, last] = [await work(), await work(), await work()];
  await line(first, "reply:first:1");
  await line(faulty, "reply:faulty:1");
  await line(faulty, "reply:faulty:2");
  await line(last, "reply:last:1");
  const throwing = () =>
    pass(async (text) => {
      if (text === "reply:faulty:1") throw new Error("not this one");
    });
  const waitsOver = (minutes: number) =>
    client.query(
      `UPDATE slack_outbox SET next_attempt_at = NULL, claim_token = NULL,
         lease_expires_at = NULL,
         row_error_since = row_error_since - make_interval(mins => $1)
       WHERE status = 'pending'`,
      [minutes],
    );
  const faults = async () =>
    (
      await client.query(
        `SELECT status, attempts, error_code FROM slack_outbox
         WHERE dedupe_key = 'reply:faulty:1'`,
      )
    ).rows;

  expect(await throwing()).toEqual(["reply:first:1", "reply:last:1"]);
  const waits = { status: "pending", attempts: 0, error_code: "row_error" };
  expect(await faults()).toEqual([waits]);
  // Six more tries, 54 minutes in all.
  for (let tries = 0; tries < 6; tries += 1) {
    await waitsOver(9);
    expect(await throwing()).toEqual([]);
    expect(await faults()).toEqual([waits]);
  }
  await waitsOver(9);
  expect(await throwing()).toEqual([
    "reply:faulty:2",
    "We couldn't confirm the answer was sent. Check it on the web",
  ]);
  expect(await faults()).toEqual([{ ...waits, status: "failed" }]);
  await waitsOver(0);
  expect(await throwing()).toEqual([]);
});

describe("a session told of no other channel", () => {
  test("says every line whoever reads there, and Slack is asked nothing for it", async () => {
    slack.shared = true;
    slack.in[HERE] = ["U0PERSON", "U0GUEST"];
    // Told of none, one started with its person's own words alone, and one that
    // was read the channel it speaks in and no other.
    for (const told of [undefined, [], [HERE]]) {
      await clear();
      const at = await work(told);
      await everyLine(at);
      expect((await pass()).sort()).toEqual(
        LINES.map(([, key]) => key(at)).sort(),
      );
    }
    expect(calls).toEqual([]);
  });
});
