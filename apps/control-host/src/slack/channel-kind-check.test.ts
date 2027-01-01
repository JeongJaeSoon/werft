import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import type { Database } from "@werft-ai/db";
import { createPostgresInstallationConfigStore } from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { makeFixtureRelease, TEST_MODEL } from "@werft-ai/db/testing/spec-pins";
import type { ChannelSessionPlace, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import ts from "typescript";
import { assembledSource } from "../testing/assembled-source.ts";
import type { ChannelKindAnswer } from "../wiring/channel-kind-sweep.ts";
import { createInstallationConfigSource } from "../wiring/installation-config.ts";
import {
  channelKindCheckState,
  slackChannelKindCheck,
  slackChannelKindCheckStep,
  untilNextChannelKindCheck,
} from "./channel-kind-check.ts";

const at = (iso: string) => Date.parse(iso);

describe("untilNextChannelKindCheck", () => {
  test("waits for the minute of the day, and never runs at once", () => {
    expect(untilNextChannelKindCheck(at("2026-12-21T03:59:00Z"), 240, 24)).toBe(
      60_000,
    );
    expect(untilNextChannelKindCheck(at("2026-12-21T04:00:00Z"), 240, 24)).toBe(
      86_400_000,
    );
  });

  test("a six hour interval falls at 04, 10, 16 and 22", () => {
    let now = at("2026-12-21T00:00:00Z");
    const moments: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      now += untilNextChannelKindCheck(now, 240, 6);
      moments.push(new Date(now).toISOString().slice(11, 16));
    }
    expect(moments).toEqual(["04:00", "10:00", "16:00", "22:00"]);
  });
});

let client: PGlite;
let db: Database;
const workspaceId = randomUUID();
const installationId = randomUUID();
const channels = ["C1", "C2"] as const;
type Channel = (typeof channels)[number];
const sessionIds = {} as Record<Channel, string>;

let slack: Record<string, ChannelKindAnswer> = {};
let asked: string[] = [];
let logged: Record<string, unknown>[] = [];
let warned: Record<string, unknown>[] = [];
let broken: string | null = null;
let hours = 24;
let minute = 240;
let day = 0;

/** A replica of the slack role, with its own memory and clock. */
function replica() {
  const state = channelKindCheckState();
  let now = 0;
  const pass = slackChannelKindCheck({
    db,
    secretKey: {} as SecretKey,
    apiUrl: "https://slack.invalid/api",
    config: {
      read: async () => ({
        get: (key) =>
          (key === "slack_channel_kind_check_utc_minute"
            ? minute
            : hours) as never,
      }),
    },
    logger: {
      info: (_message, fields) => logged.push(fields ?? {}),
      warn: (_message, fields) => warned.push(fields ?? {}),
    },
    state,
    now: () => now,
    kindOf: async (place: ChannelSessionPlace) => {
      asked.push(place.channelId);
      if (place.channelId === broken) throw new Error("Slack is down");
      return slack[place.channelId] ?? { unconfirmed: "missing" };
    },
  });
  return {
    async passAt(time: number) {
      now = time;
      await pass();
    },
  };
}

/** One whole run, each on a later day than the last so its moment is new. */
async function run() {
  day += 1;
  const start = at("2026-12-21T04:00:00Z") + day * 86_400_000;
  logged = [];
  const one = replica();
  await one.passAt(start - 60_000);
  for (const offset of [0, 2_000, 4_000]) await one.passAt(start + offset);
  return logged;
}

const scopeOf = async (channel: Channel) =>
  (
    await client.query<{ scope: string }>(
      "SELECT scope FROM session_shares WHERE session_id = $1",
      [sessionIds[channel]],
    )
  ).rows[0]?.scope ?? "workspace";

const shareReceipts = async () =>
  (
    await client.query<{ result: Record<string, unknown> }>(
      "SELECT result FROM receipts WHERE operation = 'share_session' ORDER BY created_at",
    )
  ).rows.map((row) => row.result);

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  const releaseId = await makeFixtureRelease(db, {
    workspaceId,
    model: TEST_MODEL,
  });
  const agentId = (
    await client.query<{ agent_id: string }>(
      "SELECT agent_id FROM agent_releases WHERE id = $1",
      [releaseId],
    )
  ).rows[0]?.agent_id as string;
  const creator = randomUUID();
  await client.query(
    "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'u')",
    [creator, `${creator}@example.invalid`],
  );
  await client.query(
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
    [workspaceId, creator],
  );
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, $3, 'T1')",
    [installationId, workspaceId, `A${installationId.slice(0, 8)}`],
  );
  for (const [n, channel] of channels.entries()) {
    const bindingId = randomUUID();
    const parent = randomUUID();
    const id = randomUUID();
    sessionIds[channel] = id;
    await client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id,
         external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure, status)
       VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', '{}', 'full', 'ready')`,
      [bindingId, workspaceId, agentId, installationId, channel],
    );
    await client.query(
      "INSERT INTO channel_contexts (id, workspace_id, team_id, channel_id) VALUES ($1, $2, 'T1', $3)",
      [randomUUID(), workspaceId, channel],
    );
    await client.query(
      "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id) VALUES ($1, $2, $3, 'channel', 'T1', $4)",
      [parent, workspaceId, agentId, channel],
    );
    await client.query(
      `INSERT INTO sessions (id, owner_id, repo_url, branch, workspace_id, created_by_user_id, parent_conversation_id)
       VALUES ($1, $2::text, 'https://example.invalid/repo.git', $3, $2::uuid, $4, $5)`,
      [id, workspaceId, `session/${id}`, creator, parent],
    );
    await client.query(
      `INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id,
         surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id)
       VALUES ($1, $2::uuid, $2::text, $3, $4, $5, $6, $7, $8, $8, $9, $10)`,
      [
        randomUUID(),
        workspaceId,
        id,
        installationId,
        bindingId,
        `${channel}:${n}.1`,
        channel,
        `${n}.1`,
        agentId,
        releaseId,
      ],
    );
  }
}, 60_000);

afterAll(async () => {
  await client?.close();
});

// The tests follow one installation through its days, in order.
describe("the scheduled channel kind check", () => {
  // Each test starts with every channel unseen: the order is the sorted one.
  beforeEach(async () => {
    await client.query("DELETE FROM slack_channel_kind_checks");
  });

  test("a channel found private narrows its session, with the check's receipt", async () => {
    slack = {
      C1: { kind: "private_channel" },
      C2: { kind: "public_channel" },
    };
    const lines = await run();
    expect(lines).toEqual([
      {
        event: "slack.channel_kind_check",
        channels: 2,
        sessions_moved: 1,
        bindings_changed: 1,
        unconfirmed_channels: 0,
        channels_left: 0,
        run_id: lines[0]?.run_id,
      },
    ]);
    expect(await scopeOf("C1")).toBe("private_channel");
    expect(await shareReceipts()).toEqual([
      {
        scope: "private_channel",
        previous_scope: "workspace",
        reason: "daily_channel_kind_check",
        no_install: false,
        people_losing: null,
        run_id: lines[0]?.run_id,
        by: "scheduled_check",
      },
    ]);
  });

  test("the next run moves nothing and writes no receipt", async () => {
    const lines = await run();
    expect(lines[0]).toMatchObject({
      sessions_moved: 0,
      bindings_changed: 0,
    });
    expect(await shareReceipts()).toHaveLength(1);
  });

  test("a channel Slack does not answer for is left as it is and counted", async () => {
    slack = {
      C1: { unconfirmed: "ratelimited" },
      C2: { kind: "public_channel" },
    };
    const lines = await run();
    expect(lines[0]).toMatchObject({
      sessions_moved: 0,
      unconfirmed_channels: 1,
    });
    expect(await scopeOf("C1")).toBe("private_channel");
  });

  test("a public channel of an agent with no install stays, and is counted", async () => {
    slack = {
      C1: { kind: "private_channel" },
      C2: { unconfirmed: "SLACK_NOT_INSTALLED" },
    };
    const lines = await run();
    expect(lines[0]).toMatchObject({
      sessions_moved: 0,
      unconfirmed_channels: 1,
    });
    expect(await scopeOf("C2")).toBe("workspace");
  });

  test("a private channel of an agent with no install narrows by its binding, and the receipt says so", async () => {
    await client.query(
      "UPDATE session_shares SET scope = 'workspace' WHERE session_id = $1",
      [sessionIds.C1],
    );
    slack = {
      C1: { unconfirmed: "SLACK_NOT_INSTALLED" },
      C2: { kind: "public_channel" },
    };
    const lines = await run();
    expect(lines[0]).toMatchObject({
      sessions_moved: 1,
      unconfirmed_channels: 1,
    });
    expect(await scopeOf("C1")).toBe("private_channel");
    expect((await shareReceipts()).at(-1)).toMatchObject({
      scope: "private_channel",
      no_install: true,
    });
  });

  /** Runs with C1's agent without an install and a public binding of `channel`. */
  async function runUninstalled(channel: string) {
    const [was] = (
      await client.query<{ id: string; kind: string; status: string }>(
        "SELECT id, surface_kind AS kind, status FROM surface_bindings WHERE external_surface_id = 'C1'",
      )
    ).rows;
    if (was === undefined) throw new Error("C1 has no binding");
    const bind = (to: string, kind: string, status: string) =>
      client.query(
        "UPDATE surface_bindings SET external_surface_id = $1, surface_kind = $2, status = $3 WHERE id = $4",
        [to, kind, status, was.id],
      );
    slack = {
      C1: { unconfirmed: "SLACK_NOT_INSTALLED" },
      C2: { kind: "public_channel" },
    };
    await bind(channel, "public_channel", "ready");
    try {
      return await run();
    } finally {
      await bind("C1", was.kind, was.status);
    }
  }

  test("a private session stays private when its agent has no install, though the binding says public", async () => {
    expect(await scopeOf("C1")).toBe("private_channel");
    const receipts = await shareReceipts();
    expect((await runUninstalled("C1"))[0]).toMatchObject({
      sessions_moved: 0,
      unconfirmed_channels: 1,
    });
    expect(await scopeOf("C1")).toBe("private_channel");
    expect(await shareReceipts()).toEqual(receipts);
  });

  test("with no install and no binding that knows the channel, its session is narrowed", async () => {
    await client.query(
      "UPDATE session_shares SET scope = 'workspace' WHERE session_id = $1",
      [sessionIds.C1],
    );
    expect((await runUninstalled("C9"))[0]).toMatchObject({
      sessions_moved: 1,
    });
    expect(await scopeOf("C1")).toBe("private_channel");
  });

  test("a channel made public again widens its session", async () => {
    slack = { C1: { kind: "public_channel" }, C2: { kind: "public_channel" } };
    const lines = await run();
    expect(lines[0]).toMatchObject({
      sessions_moved: 1,
      bindings_changed: 1,
    });
    expect(await scopeOf("C1")).toBe("workspace");
    expect(await shareReceipts()).toHaveLength(4);
  });

  test("a start does not check, and channels are asked one a pass, apart", async () => {
    asked = [];
    day += 1;
    const moment = at("2026-12-21T04:00:00Z") + day * 86_400_000;
    const one = replica();
    await one.passAt(moment + 1);
    expect(asked).toEqual([]);
    const next = moment + 86_400_000;
    day += 1;
    await one.passAt(next);
    await one.passAt(next + 1_999);
    expect(asked).toEqual(["C1"]);
    await one.passAt(next + 2_000);
    expect(asked).toEqual(["C1", "C2"]);
  });

  test("a changed interval applies from the next moment it gives", async () => {
    asked = [];
    day += 1;
    const moment = at("2026-12-21T04:00:00Z") + day * 86_400_000;
    const one = replica();
    await one.passAt(moment + 60_000);
    await one.passAt(moment + 6 * 3_600_000);
    expect(asked).toEqual([]);
    hours = 6;
    try {
      await one.passAt(moment + 12 * 3_600_000);
      expect(asked).toEqual(["C1"]);
    } finally {
      hours = 24;
    }
  });

  test("of two replicas due at once, one asks Slack", async () => {
    asked = [];
    day += 1;
    const moment = at("2026-12-21T04:00:00Z") + day * 86_400_000;
    const both = [replica(), replica()];
    for (const one of both) await one.passAt(moment - 1_000);
    for (const offset of [0, 2_000, 4_000]) {
      await Promise.all(both.map((one) => one.passAt(moment + offset)));
    }
    expect(asked).toEqual(["C1", "C2"]);
  });

  test("a time moved to within a run of the last one starts no second run", async () => {
    asked = [];
    day += 1;
    const moment = at("2026-12-21T04:00:00Z") + day * 86_400_000;
    const one = replica();
    const other = replica();
    await one.passAt(moment - 1_000);
    await other.passAt(moment - 1_000);
    await one.passAt(moment);
    minute = 250;
    try {
      await other.passAt(moment + 10 * 60_000);
      expect(asked).toEqual(["C1"]);
    } finally {
      minute = 240;
    }
  });

  /** A run that reaches one channel: the pass after the limit ends it. */
  async function shortRun(one: ReturnType<typeof replica>) {
    day += 1;
    const moment = at("2026-12-21T04:00:00Z") + day * 86_400_000;
    await one.passAt(moment - 1_000);
    await one.passAt(moment);
    await one.passAt(moment + 50 * 60_000);
  }

  test("a run is still under way one millisecond before its limit", async () => {
    asked = [];
    day += 1;
    const moment = at("2026-12-21T04:00:00Z") + day * 86_400_000;
    const one = replica();
    await one.passAt(moment - 1_000);
    await one.passAt(moment);
    expect(asked).toEqual(["C1"]);
    await one.passAt(moment + 50 * 60_000 - 1);
    expect(asked).toEqual(["C1", "C2"]);
  });

  test("runs too short for every channel reach them all, going on from the one seen longest ago, also after a restart", async () => {
    asked = [];
    logged = [];
    const one = replica();
    await shortRun(one);
    expect(logged[0]).toMatchObject({ channels: 2, channels_left: 1 });
    await shortRun(one);
    await shortRun(replica());
    await shortRun(replica());
    expect(asked).toEqual(["C1", "C2", "C1", "C2"]);
  });

  test("a check of the same channel by another agent or in another install does not count as this one's", async () => {
    asked = [];
    await client.query(
      `INSERT INTO slack_channel_kind_checks
         SELECT $1::uuid, $2::uuid, 'C1', now()
         UNION ALL SELECT $3::uuid, agent_id, 'C1', now()
           FROM session_links WHERE channel_id = 'C1'`,
      [installationId, randomUUID(), randomUUID()],
    );
    await shortRun(replica());
    expect(asked).toEqual(["C1"]);
  });

  test("with no channel to look at, a run ends at once", async () => {
    asked = [];
    // One Slack deleted, with its sessions still linked, is not looked at.
    await client.query("UPDATE conversations SET channel_state = 'deleted'");
    try {
      const lines = await run();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        channels: 0,
        unconfirmed_channels: 0,
        channels_left: 0,
      });
      expect(asked).toEqual([]);
    } finally {
      await client.query("UPDATE conversations SET channel_state = 'active'");
    }
  });

  test("a channel with a conversation and no session follows, its revoked bindings of every agent too", async () => {
    const other = await makeFixtureRelease(db, {
      workspaceId,
      model: TEST_MODEL,
    });
    const otherInstall = randomUUID();
    await client.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, $3, 'T1')",
      [otherInstall, workspaceId, `A${otherInstall.slice(0, 8)}`],
    );
    await client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id,
         external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure, status, revoked_at)
       SELECT $1, $2, agent_id, 'slack', $3, 'C1', 'public_channel', 'on', '{}', 'full', 'revoked', now()
       FROM agent_releases WHERE id = $4`,
      [randomUUID(), workspaceId, otherInstall, other],
    );
    await client.query("UPDATE session_links SET session_id = NULL");
    await client.query(
      "UPDATE surface_bindings SET status = 'revoked', revoked_at = now() WHERE revoked_at IS NULL",
    );
    const kinds = async () =>
      (
        await client.query<{ channel: string; kind: string }>(
          "SELECT external_surface_id AS channel, surface_kind AS kind FROM surface_bindings ORDER BY 1, 2",
        )
      ).rows.map((row) => `${row.channel} ${row.kind}`);
    try {
      slack = {
        C1: { kind: "private_channel" },
        C2: { kind: "public_channel" },
      };
      asked = [];
      const [line] = await run();
      expect(asked).toEqual(["C1", "C2"]);
      expect(line).toMatchObject({ channels: 2, sessions_moved: 0 });
      expect(await kinds()).toEqual([
        "C1 private_channel",
        "C1 private_channel",
        "C2 public_channel",
      ]);
      slack = { ...slack, C1: { kind: "public_channel" } };
      await run();
      expect(await kinds()).toEqual([
        "C1 public_channel",
        "C1 public_channel",
        "C2 public_channel",
      ]);
    } finally {
      await client.query(
        "UPDATE surface_bindings SET status = 'ready', revoked_at = NULL WHERE installation_id = $1",
        [installationId],
      );
      for (const channel of channels) {
        await client.query(
          "UPDATE session_links SET session_id = $1 WHERE channel_id = $2",
          [sessionIds[channel], channel],
        );
      }
    }
  });

  test("a channel whose check fails is counted and logged, and the run goes on", async () => {
    asked = [];
    warned = [];
    broken = "C1";
    try {
      const lines = await run();
      expect(asked).toEqual(["C1", "C2"]);
      expect(lines[0]).toMatchObject({
        channels: 2,
        unconfirmed_channels: 1,
        channels_left: 0,
      });
      expect(warned).toEqual([
        { agent_id: expect.any(String), channel_id: "C1", error_name: "Error" },
      ]);
      // Seen all the same, or the failing channel would be asked first forever.
      expect(
        (await client.query("SELECT 1 FROM slack_channel_kind_checks")).rows,
      ).toHaveLength(2);
    } finally {
      broken = null;
    }
  });
});

describe("the check's step in the slack pass", () => {
  test("main runs it once, before the routines and the outbox", async () => {
    const source = ts.createSourceFile(
      "main.ts",
      assembledSource(join(import.meta.dir, "main.ts"), import.meta.dir),
      ts.ScriptTarget.Latest,
      true,
    );
    const calls: { name: string; at: number; firstArgument: string }[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        calls.push({
          name: node.expression.text,
          at: node.getStart(),
          firstArgument: node.arguments[0]?.getText() ?? "",
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    const named = (name: string) => calls.filter((call) => call.name === name);
    const [step, ...more] = named("slackChannelKindCheckStep");
    expect(more).toEqual([]);
    expect(step?.firstArgument.startsWith("slackChannelKindCheck(")).toBe(true);
    const [routines] = named("slackRoutinesThenOutbox");
    expect(step?.at).toBeLessThan(routines?.at ?? Number.NaN);
  });

  test("a check that fails is logged and leaves the pass its other steps", async () => {
    const lines: Record<string, unknown>[] = [];
    const logger = {
      warn: (_m: string, f?: Record<string, unknown>) => lines.push(f ?? {}),
    };
    await slackChannelKindCheckStep(async () => {
      throw new TypeError("connection lost");
    }, logger);
    expect(lines).toEqual([{ error_name: "TypeError" }]);
  });
});

describe("the check's settings", () => {
  test("default to every hour; a save leaves one receipt", async () => {
    const store = createPostgresInstallationConfigStore(db);
    const source = createInstallationConfigSource({ store, warn: () => {} });
    const view = await source.view();
    expect(view.slack_channel_kind_check_utc_minute.default).toBe(240);
    expect(view.slack_channel_kind_check_interval_hours.default).toBe(1);
    const userId = randomUUID();
    await db.insert(schema.users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      displayName: "Owner",
    });
    await db
      .insert(schema.memberships)
      .values({ workspaceId, userId, role: "owner" });
    await store.setValues({
      values: {
        slack_channel_kind_check_utc_minute: 600,
        slack_channel_kind_check_interval_hours: 6,
      },
      audit: {
        userId,
        workspaceId,
        receiptId: randomUUID(),
        requestId: "req_channel_kind_check",
      },
    });
    const saved = await source.view();
    expect(saved.slack_channel_kind_check_utc_minute.value).toBe(600);
    const receipts = await client.query(
      "SELECT 1 FROM receipts WHERE operation = 'update_installation_config'",
    );
    expect(receipts.rows).toHaveLength(1);
  });
});
