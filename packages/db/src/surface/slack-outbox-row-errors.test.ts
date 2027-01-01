import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  conversationInputIdSchema,
  conversationTurnIdSchema,
} from "@werft-ai/contracts";
import {
  SURFACE_ROW_ERROR_CODE,
  type SurfaceOutboxEntry,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { setWorkspaceStopped } from "../access-control/workspace-stop.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import {
  cancelAgentPosts,
  cancelChannelPosts,
  cancelWorkspacePosts,
  endAgentStopPosts,
  endChannelStop,
  endWorkspaceStopPosts,
} from "./channel-stop.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { readSlackOutboxState } from "./slack-outbox-due.ts";
import { createPostgresUnsureAnswerStore } from "./unsure-answers.ts";

// A row to be tried again after working on it threw keeps its place in its
// thread, and what the metrics read of the outbox.

let client: PGlite;
let db: Database;
const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const APP = crypto.randomUUID();
const THREAD = "1700000000.000100";

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  // The rows a row names are not what is under test; skip their foreign keys.
  await client.exec("SET session_replication_role = replica");
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0APP', 'T0INSTALL')",
    [INSTALL, WORKSPACE],
  );
  await client.query(
    withAdminTeam(
      "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, 'payments', 'Payments Agent', $3)",
    ),
    [AGENT, WORKSPACE, crypto.randomUUID()],
  );
}, 60_000);

afterAll(() => client.close());

beforeEach(async () => {
  await client.exec("DELETE FROM slack_outbox");
});

const outbox = () => createPostgresSlackOutboxStore(db);

async function enqueue(name: string, more: Partial<SurfaceOutboxEntry> = {}) {
  expect(
    await outbox().enqueue({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      appId: APP,
      installationId: INSTALL,
      kind: "reply",
      channelId: "C0ROOM",
      threadTs: THREAD,
      surfaceUserId: null,
      sessionId: null,
      sessionLinkId: null,
      body: { text: name },
      dedupeKey: name,
      ...more,
    } as SurfaceOutboxEntry),
  ).toBe("enqueued");
}

const claim = () => outbox().claim({ limit: 10, leaseMs: 30_000 });
const names = (rows: { dedupeKey: string }[]) =>
  rows.map(({ dedupeKey }) => dedupeKey);

/** Claims the one row there and settles it as a throw does; claims lapse. */
async function threw(name: string) {
  const [row] = await claim();
  if (row?.dedupeKey !== name) throw new Error(`${name} not claimed`);
  await outbox().settle(row, {
    status: "pending",
    errorCode: SURFACE_ROW_ERROR_CODE,
    retryInMs: 30_000,
  });
}

const due = (name: string) =>
  client.query(
    "UPDATE slack_outbox SET next_attempt_at = now() WHERE dedupe_key = $1",
    [name],
  );

test("a claim says how long ago its row was queued", async () => {
  await enqueue("row");
  await client.query(
    "UPDATE slack_outbox SET created_at = now() - interval '90 seconds'",
  );
  const queuedForMs = (await claim())[0]?.queuedForMs;
  expect(queuedForMs).toBeGreaterThanOrEqual(90_000);
  expect(queuedForMs).toBeLessThan(120_000);
});

describe("a row that threw", () => {
  test("holds the later rows of its thread, and no others, until it ends", async () => {
    await enqueue("first");
    await threw("first");
    await enqueue("second");
    await enqueue("reaction", { kind: "reaction" });
    await enqueue("other thread", { threadTs: "1700000000.000900" });
    await enqueue("other channel", { channelId: "C0ELSE" });
    expect(names(await claim())).toEqual([
      "reaction",
      "other thread",
      "other channel",
    ]);

    await due("first");
    const again = await claim();
    expect(names(again)).toEqual(["first"]);
    // The try that threw is not one of those a refused send has.
    expect(again[0]?.attempts).toBe(1);
    if (again[0] === undefined) throw new Error("not claimed");
    // On its way to Slack it still holds its place.
    expect(await outbox().beginSend(again[0])).toBeTruthy();
    expect(names(await claim())).toEqual([]);
    await outbox().settle(again[0], {
      status: "sent",
      slackTs: "1700000000.000200",
    });
    expect(names(await claim())).toEqual(["second"]);
  });

  test.each([
    ["progress", { kind: "progress", progressKey: "progress:1" }],
    ["handoff_line", { kind: "handoff_line", progressKey: "handoff:1" }],
    ["reaction", { kind: "reaction" }],
  ] as const)("holds no row of its thread when it is a %s", async (_, more) => {
    await enqueue("first", more);
    await threw("first");
    await enqueue("second");
    expect(names(await claim())).toEqual(["second"]);
  });

  test("holds no row of another agent's app in the same thread", async () => {
    const [agentId, installationId] = [
      crypto.randomUUID(),
      crypto.randomUUID(),
    ];
    await client.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0OTHER', 'T0INSTALL')",
      [installationId, WORKSPACE],
    );
    await client.query(
      withAdminTeam(
        "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, 'refunds', 'Refunds Agent', $3)",
      ),
      [agentId, WORKSPACE, crypto.randomUUID()],
    );
    await enqueue("first");
    await threw("first");
    await enqueue("same app");
    await enqueue("other app", {
      agentId,
      appId: crypto.randomUUID(),
      installationId,
    });
    expect(names(await claim())).toEqual(["other app"]);
  });

  test("holds no earlier row of its thread", async () => {
    await enqueue("first");
    await enqueue("second");
    const [first, second] = await claim();
    if (first === undefined || second === undefined) {
      throw new Error("not claimed");
    }
    await outbox().settle(first, {
      status: "pending",
      errorCode: "transient",
      retryInMs: 0,
    });
    await outbox().settle(second, {
      status: "pending",
      errorCode: SURFACE_ROW_ERROR_CODE,
      retryInMs: 30_000,
    });
    expect(names(await claim())).toEqual(["first"]);
  });

  describe("a session's answer Slack never confirmed", () => {
    const unsure = () => createPostgresUnsureAnswerStore(db);
    const rowOf = async (name: string) =>
      (
        await client.query<{ status: string; slack_ts: string | null }>(
          "SELECT status, slack_ts FROM slack_outbox WHERE dedupe_key = $1",
          [name],
        )
      ).rows[0];

    /** Sent in its thread, Slack's word on it lost, and due a look. */
    async function unconfirmed(name = "answer") {
      await answers(name);
      await sends(name);
      await due(name);
      const [answer, ...others] = await unsure().due(10);
      if (answer === undefined || others.length > 0) {
        throw new Error("not the one answer to look up");
      }
      return answer;
    }
    /** A session's answer, still to go. */
    async function answers(name: string) {
      const sessionId = crypto.randomUUID();
      const sessionLinkId = crypto.randomUUID();
      await client.query(
        `INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id, surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id, role)
         VALUES ($1, $2, 'owner', $3, $4, $5, $6, 'C0ROOM', $7, $7, $8, 'r1', 'primary')`,
        [
          sessionLinkId,
          WORKSPACE,
          sessionId,
          INSTALL,
          crypto.randomUUID(),
          `ref-${sessionLinkId}`,
          THREAD,
          AGENT,
        ],
      );
      await enqueue(name, { sessionId, sessionLinkId });
    }
    async function sends(name: string) {
      const row = (await claim()).find(({ dedupeKey }) => dedupeKey === name);
      if (row === undefined) throw new Error(`${name} not claimed`);
      expect(await outbox().beginSend(row)).not.toBe(false);
      await outbox().settle(row, { status: "uncertain", errorCode: "timeout" });
      // Slack may still post it.
      expect(await unsure().due(10)).toEqual([]);
      expect(await outbox().untoldUncertain(10)).toEqual([]);
    }

    test("is sent where its post was found, which no other answer is then", async () => {
      const answer = await unconfirmed();
      expect(answer.reply).toMatchObject({
        body: { text: "answer" },
        known: [],
      });
      const ts = "1700000000.000300";
      await unsure().settle(answer, { ts });
      expect(await rowOf("answer")).toEqual({ status: "sent", slack_ts: ts });
      expect(await outbox().untoldUncertain(10)).toEqual([]);

      const other = await unconfirmed("other");
      expect(other.reply?.known).toEqual([ts]);
      await unsure().settle(other, { ts });
      expect((await rowOf("other"))?.status).toBe("uncertain");
    });

    test("goes out once more when Slack does not hold it, and by one look alone", async () => {
      const answer = await unconfirmed();
      await unsure().settle(answer, "not_sent");
      await sends("answer");
      await unsure().settle(answer, "not_sent");
      expect(names(await claim())).toEqual([]);
    });

    test("is looked up with the thread's other answers that may be up too", async () => {
      const others = [
        ["given up", "uncertain", "unconfirmed", null],
        ["sent with no word of where", "failed", "missing_ts", null],
        ["found", "sent", null, "1.2"],
        ["refused", "failed", "channel_not_found", null],
      ] as const;
      for (const [name, ...is] of others) {
        await enqueue(name);
        await client.query(
          "UPDATE slack_outbox SET status = $2, error_code = $3, slack_ts = $4 WHERE dedupe_key = $1",
          [name, ...is],
        );
      }
      await enqueue("elsewhere", { threadTs: "1700000000.000900" });
      await enqueue("under way");
      for (const row of await claim()) {
        expect(await outbox().beginSend(row)).not.toBe(false);
      }
      const { reply } = await unconfirmed();
      expect(reply?.others.map(({ text }) => text).sort()).toEqual([
        "given up",
        "sent with no word of where",
        "under way",
      ]);
    });

    describe("is not sent again once an emergency stop came over it", () => {
      const place = {
        agentId: AGENT,
        installationId: INSTALL,
        channelId: "C0ROOM",
      };
      const BINDING = crypto.randomUUID();
      const inTx = (run: (tx: Database) => Promise<unknown>) =>
        db.transaction((tx) => run(tx as unknown as Database));
      const holds = (table: string, id: string, on: boolean, rest: string) =>
        client.query(
          `UPDATE ${table} SET ${rest}, emergency_stopped_at = ${on ? "now()" : "NULL"},
             emergency_stopped_by = ${on ? "gen_random_uuid()" : "NULL"},
             emergency_stop_reason = ${on ? "'stop'" : "NULL"} WHERE id = $1`,
          [id],
        );
      const stops = {
        agent: {
          begin: () => inTx((tx) => cancelAgentPosts(tx, AGENT)),
          mark: (on: boolean) =>
            holds(
              "agents",
              AGENT,
              on,
              `status = '${on ? "paused" : "active"}'`,
            ),
          end: () => inTx((tx) => endAgentStopPosts(tx, AGENT)),
        },
        workspace: {
          begin: () => inTx((tx) => cancelWorkspacePosts(tx, WORKSPACE)),
          mark: (on: boolean) => setWorkspaceStopped(db, WORKSPACE, on),
          end: () => inTx((tx) => endWorkspaceStopPosts(tx, WORKSPACE)),
        },
        channel: {
          begin: () =>
            inTx((tx) =>
              cancelChannelPosts(tx, { ...place, installationIds: [INSTALL] }),
            ),
          mark: (on: boolean) =>
            holds(
              "surface_bindings",
              BINDING,
              on,
              `mode = '${on ? "off" : "on"}'`,
            ),
          end: () =>
            inTx((tx) =>
              endChannelStop(tx, place, {
                installationIds: [INSTALL],
                bindings: [],
              }),
            ),
        },
      };
      beforeAll(async () => {
        await client.query(
          "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'acme', 'Acme')",
          [WORKSPACE],
        );
        await client.query(
          `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id, external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure)
           VALUES ($1, $2, $3, 'slack', $4, 'C0ROOM', 'public_channel', 'on', '{}', 'summary')`,
          [BINDING, WORKSPACE, AGENT, INSTALL],
        );
      });

      test.each(
        (["agent", "workspace", "channel"] as const).flatMap((scope) =>
          (["while it holds", "once it is over"] as const).map(
            (looked) => [scope, looked] as const,
          ),
        ),
      )("the %s's, looked up %s", async (scope, looked) => {
        const { begin, mark, end } = stops[scope];
        const answer = await unconfirmed();
        await mark(true);
        await begin();
        const over = async () => {
          await mark(false);
          await end();
        };
        if (looked === "once it is over") await over();
        expect(await unsure().due(10)).toHaveLength(1);
        await unsure().settle(answer, "not_sent");
        if (looked === "while it holds") await over();
        expect((await rowOf("answer"))?.status).toBe("failed");
        expect(names(await claim())).toEqual([]);
      });

      test.each(["Slack's word is lost", "its pass dies"])(
        "one under way as the stop came, and %s",
        async (how) => {
          const { begin, mark, end } = stops.agent;
          await answers("answer");
          const [row] = await claim();
          if (row === undefined) throw new Error("not claimed");
          expect(await outbox().beginSend(row)).not.toBe(false);
          await mark(true);
          await begin();
          await mark(false);
          await end();
          if (how === "its pass dies") {
            await client.query(
              "UPDATE slack_outbox SET lease_expires_at = now()",
            );
            await outbox().expireSending();
          } else {
            await outbox().settle(row, {
              status: "uncertain",
              errorCode: "timeout",
            });
          }
          await due("answer");
          const [answer] = await unsure().due(10);
          if (answer === undefined) throw new Error("not looked up");
          await unsure().settle(answer, "not_sent");
          expect((await rowOf("answer"))?.status).toBe("failed");
        },
      );

      test("though it is found where Slack took it", async () => {
        const answer = await unconfirmed();
        await stops.agent.begin();
        await unsure().settle(answer, { ts: "1700000000.000300" });
        expect((await rowOf("answer"))?.status).toBe("sent");
      });
    });

    test("has its thread told once nobody can say, and is never sent again", async () => {
      const answer = await unconfirmed();
      await unsure().putOff(answer, 30_000);
      expect(await unsure().due(10)).toEqual([]);
      await unsure().settle(answer, "unconfirmed");
      expect(names(await outbox().untoldUncertain(10))).toEqual(["answer"]);
      await due("answer");
      expect(await unsure().due(10)).toEqual([]);
      expect(names(await claim())).toEqual([]);
    });
  });

  test("given up, holds nothing back", async () => {
    await enqueue("first");
    await threw("first");
    await enqueue("second");
    await due("first");
    const [row] = await claim();
    if (row === undefined) throw new Error("not claimed");
    await outbox().settle(row, {
      status: "failed",
      errorCode: SURFACE_ROW_ERROR_CODE,
    });
    expect(names(await claim())).toEqual(["second"]);
  });

  describe("is timed from the first throw", () => {
    const MINUTE_MS = 60_000;
    const since = (minutes: number) =>
      client.query(
        "UPDATE slack_outbox SET row_error_since = now() - make_interval(mins => $1), next_attempt_at = now()",
        [minutes],
      );
    async function claimed() {
      const [row] = await claim();
      if (row === undefined) throw new Error("not claimed");
      return row;
    }

    test("through every throw in a row, none of them a try", async () => {
      await enqueue("first");
      expect((await claimed()).rowErrorForMs).toBeNull();
      await client.query("UPDATE slack_outbox SET lease_expires_at = now()");
      await threw("first");
      for (const minutes of [10, 40]) {
        await since(minutes);
        const row = await claimed();
        expect(row.attempts).toBe(1);
        expect(row.rowErrorForMs).toBeGreaterThanOrEqual(minutes * MINUTE_MS);
        expect(row.rowErrorForMs).toBeLessThan((minutes + 1) * MINUTE_MS);
        await outbox().settle(row, {
          status: "pending",
          errorCode: SURFACE_ROW_ERROR_CODE,
          retryInMs: 30_000,
        });
      }
    });

    // Slack put it off, by its answer or as it was about to be asked.
    test.each([
      ["a refused send", "transient", true],
      ["a check not answered", "sharing_unconfirmed", false],
      ["a rate limit", "ratelimited", true],
    ])("and anew after %s", async (_, errorCode, begun) => {
      await enqueue("first");
      await threw("first");
      await since(50);
      const row = await claimed();
      if (begun) expect(await outbox().beginSend(row)).toBeTruthy();
      await outbox().settle(row, {
        status: "pending",
        errorCode,
        retryInMs: 0,
      });
      await client.query("DELETE FROM slack_outbox_rate_blocks");
      await due("first");
      expect((await claimed()).rowErrorForMs).toBeNull();
    });

    test("and anew for a reaction whose send outlived its lease", async () => {
      await enqueue("first", { kind: "reaction" });
      await threw("first");
      await since(50);
      expect(await outbox().beginSend(await claimed())).toBeTruthy();
      await client.query("UPDATE slack_outbox SET lease_expires_at = now()");
      await outbox().expireSending();
      const row = await claimed();
      expect([row.rowErrorForMs, row.attempts]).toEqual([null, 2]);
    });

    test("and anew after another row's rate limit held its send", async () => {
      await enqueue("first");
      await threw("first");
      await since(50);
      const row = await claimed();
      await client.query(
        `INSERT INTO slack_outbox_rate_blocks (installation_id, scope, blocked_until)
         VALUES ($1, 'channel:C0ROOM', now() + interval '1 minute')`,
        [INSTALL],
      );
      expect(await outbox().beginSend(row)).toBe("rate_limited");
      await client.query("DELETE FROM slack_outbox_rate_blocks");
      await due("first");
      expect((await claimed()).rowErrorForMs).toBeNull();
    });
  });

  test("a claimed answer says whether a person called for it", async () => {
    const kinds = ["user", "slack_user", "slack_bot", "agent"] as const;
    for (const kind of kinds) {
      const turn = conversationTurnIdSchema.parse(crypto.randomUUID());
      await client.query(
        `INSERT INTO conversation_turns (id, workspace_id, agent_id,
           conversation_id, topic_id, origin, state, requester_kind,
           requester_id)
         VALUES ($1, $2, $3, gen_random_uuid(), gen_random_uuid(), 'm2',
           'running', $4, 'U0ANY')`,
        [turn, WORKSPACE, AGENT, kind],
      );
      await enqueue(kind, {
        kind: "conversation_reply",
        conversationTurnId: turn,
      });
    }
    await enqueue("reply");
    const asked = (await claim()).map((row) => [
      row.dedupeKey,
      row.personAsked,
    ]);
    expect(asked).toEqual([
      ["user", true],
      ["slack_user", true],
      ["slack_bot", false],
      ["agent", false],
      ["reply", false],
    ]);
  });

  test("a post at the channel's top holds no other there", async () => {
    await enqueue("first", { threadTs: "" });
    await threw("first");
    await enqueue("second", { threadTs: "" });
    expect(names(await claim())).toEqual(["second"]);
  });
});

describe("a post given up on before it was queued", () => {
  const givenUp = { body: { text: "" }, givenUp: true } as const;

  test("is counted with those that threw, and goes nowhere", async () => {
    await enqueue("answer", givenUp);
    await enqueue("input", {
      ...givenUp,
      kind: "input_mirror",
      inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
      channelId: "",
      threadTs: "",
    });
    await enqueue("progress", {
      ...givenUp,
      kind: "progress",
      progressKey: "progress:1",
    });
    await enqueue("at a direct message's top", {
      ...givenUp,
      channelId: "D0PERSON",
      threadTs: "",
    });
    await enqueue("next");
    expect(names(await claim())).toEqual(["next"]);
    await client.exec("DELETE FROM slack_outbox WHERE dedupe_key = 'next'");
    expect(await readSlackOutboxState(db)).toEqual({
      rowErrors: 4,
      oldestWaitSeconds: 0,
    });
  });

  test("leaves its turn answered, and the next one due", async () => {
    const [session, link] = [crypto.randomUUID(), crypto.randomUUID()];
    await client.query(
      `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
         client_id, redirect_url)
       VALUES ($1, $2, 'agent', $3, 'created', 'A0APP', 'A0APP.c',
         'https://example.invalid/slack/callback')`,
      [APP, WORKSPACE, AGENT],
    );
    await client.query(
      `INSERT INTO sessions (id, owner_id, workspace_id, repository_mode,
         agent_release_id)
       VALUES ($1, $2::uuid, $2::uuid, 'none', 'rel-1')`,
      [session, WORKSPACE],
    );
    await client.query(
      `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
         installation_id, surface_binding_id, surface_ref, channel_id,
         thread_id, opened_by_ts, agent_id, release_id, created_at)
       VALUES ($1, $2::uuid, $2::uuid, $3, $4, gen_random_uuid(), 'C0ROOM:1',
         'C0ROOM', $5, $5, $6, 'rel-1', now() - interval '1 hour')`,
      [link, WORKSPACE, session, INSTALL, THREAD, AGENT],
    );
    await client.query(
      `INSERT INTO turns (session_id, sequence, message, status)
       VALUES ($1, 1, 'first', 'completed'), ($1, 2, 'second', 'completed')`,
      [session],
    );
    const dueTurns = async () =>
      (await outbox().unansweredTurns(10)).map(({ turnId }) => turnId);
    expect(await dueTurns()).toEqual([1, 2]);
    await enqueue(`reply:${link}:1`, {
      ...givenUp,
      sessionId: session,
      sessionLinkId: link,
    });
    expect(await dueTurns()).toEqual([2]);
    await outbox().advanceAnswered();
    const { rows } = await client.query<{ answered_through: number }>(
      "SELECT answered_through FROM session_links WHERE id = $1",
      [link],
    );
    expect(rows).toEqual([{ answered_through: 1 }]);
  });
});

describe("what the metrics read of the outbox", () => {
  const state = () => readSlackOutboxState(db);
  const age = (name: string, minutes: number) =>
    client.query(
      "UPDATE slack_outbox SET created_at = now() - make_interval(mins => $2) WHERE dedupe_key = $1",
      [name, minutes],
    );

  test("is nothing when none waits and none failed", async () => {
    expect(await state()).toEqual({ rowErrors: 0, oldestWaitSeconds: 0 });
  });

  test("counts the rows that ended on their own error, and the oldest that waits", async () => {
    for (const name of ["threw", "refused", "waits", "newer"]) {
      await enqueue(name, { threadTs: `1700000000.${name}` });
    }
    const rows = await claim();
    for (const [index, errorCode] of [
      [0, SURFACE_ROW_ERROR_CODE],
      [1, "channel_not_found"],
    ] as const) {
      const row = rows[index];
      if (row === undefined) throw new Error("not claimed");
      await outbox().settle(row, { status: "failed", errorCode });
    }
    await age("threw", 90);
    await age("waits", 10);
    const read = await state();
    expect(read.rowErrors).toBe(1);
    expect(read.oldestWaitSeconds).toBeGreaterThanOrEqual(600);
    expect(read.oldestWaitSeconds).toBeLessThan(660);
  });

  test("does not count a row that cannot go yet as waiting", async () => {
    await enqueue("held");
    await client.query(
      "UPDATE slack_outbox SET held_for_input_id = gen_random_uuid()",
    );
    await enqueue("unheard", { kind: "channel_notice", threadTs: "" });
    await enqueue("unapproved", { channelId: "C0WAITS" });
    await client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
         installation_id, external_surface_id, surface_kind, status,
         membership, external_shared, external_shared_at, mode,
         ceiling_actions, ceiling_disclosure)
       VALUES (gen_random_uuid(), $1, $2, 'slack', $3, 'C0WAITS',
         'private_channel', 'pending_approval', 'joined', false, now(), 'on',
         '{}', 'full')`,
      [WORKSPACE, AGENT, INSTALL],
    );
    expect(await state()).toEqual({ rowErrors: 0, oldestWaitSeconds: 0 });
  });
});
