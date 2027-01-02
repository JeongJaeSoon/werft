import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  SLACK_APP_SECRET_PURPOSE_VALUES,
  type SlackAppSecretPurpose,
} from "@werft-ai/contracts";
import { type SecretBox, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { writeSecretInTx } from "../secrets/index.ts";
import { closeSlackApp } from "./slack-app-close.ts";
import { createPostgresSlackAppStore } from "./slack-apps.ts";
import { createPostgresSlackInstallStore } from "./slack-install-states.ts";
import { registerSlackInstallation } from "./slack-installations.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

let client: PGlite;
let db: Database;
const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

const WORKSPACE = randomUUID();
const AGENT = randomUUID();
const OTHER_AGENT = randomUUID();
const MAKING_AGENT = randomUUID();
const TEAM = "T0CLOSE";

type Seeded = {
  slackAppId: string;
  appId: string;
  installationId: string;
  identityId: string;
  otherAppId: string;
};

beforeAll(async () => {
  client = await migratedPGlite();
  // The rows the seeded rows name are not what is under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

let seeded: Seeded;

beforeEach(async () => {
  await client.exec(`
    DELETE FROM slack_outbox; DELETE FROM conversation_inputs;
    DELETE FROM conversation_topics; DELETE FROM conversations;
    DELETE FROM surface_bindings; DELETE FROM agent_identities;
    DELETE FROM slack_installations; DELETE FROM slack_app_cleanups;
    DELETE FROM slack_apps;
    DELETE FROM receipts; DELETE FROM secret_values;`);
  seeded = await seed();
});

async function seed(): Promise<Seeded> {
  const slackAppId = randomUUID();
  const otherAppId = randomUUID();
  const appId = `A0${randomBytes(4).toString("hex").toUpperCase()}`;
  const installationId = randomUUID();
  const otherInstallationId = randomUUID();
  const identityId = randomUUID();
  for (const [id, agent, slackId, install] of [
    [slackAppId, AGENT, appId, installationId],
    [otherAppId, OTHER_AGENT, "A0OTHER", otherInstallationId],
  ] as const) {
    await client.query(
      `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id, client_id, redirect_url)
       VALUES ($1, $2, 'agent', $3, 'created', $4, '1.2', 'https://console.example/cb')`,
      [id, WORKSPACE, agent, slackId],
    );
    await client.query(
      `INSERT INTO slack_installations (id, workspace_id, app_id, team_id, bot_user_id, status, verified_at)
       VALUES ($1, $2, $3, $4, 'U0BOT', 'verified', now() - interval '1 hour')`,
      [install, WORKSPACE, slackId, TEAM],
    );
  }
  await client.query(
    `INSERT INTO agent_identities (id, workspace_id, agent_id, provider, installation_id, external_principal_id, credential_ref)
     VALUES ($1, $2, $3, 'slack_bot', $4, 'U0BOT', $5)`,
    [
      identityId,
      WORKSPACE,
      AGENT,
      installationId,
      `slack-app/${slackAppId}/bot`,
    ],
  );
  for (const [channel, install, agent] of [
    ["C0ONE", installationId, AGENT],
    ["C0TWO", installationId, AGENT],
    ["C0KEEP", otherInstallationId, OTHER_AGENT],
  ] as const) {
    await client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id, external_surface_id, surface_kind, status, mode, listen, ceiling_actions, ceiling_disclosure)
       VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'ready', 'on', 'free', ARRAY['session.read'], 'summary')`,
      [randomUUID(), WORKSPACE, agent, install, channel],
    );
  }
  for (const [status, app, install] of [
    ["pending", slackAppId, installationId],
    ["pending", slackAppId, installationId],
    ["sending", slackAppId, installationId],
    ["sent", slackAppId, installationId],
    ["pending", otherAppId, otherInstallationId],
  ] as const) {
    const sending = status === "sending";
    await client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, status, claim_token, lease_expires_at)
       VALUES ($1, $2, $3, $4, $5, 'reply', 'C0ONE', '', '{"text":"hi"}', $6, $7, $8, $9)`,
      [
        randomUUID(),
        WORKSPACE,
        AGENT,
        app,
        install,
        randomUUID(),
        status,
        sending ? randomUUID() : null,
        sending ? new Date(Date.now() + 60_000) : null,
      ],
    );
  }
  for (const agent of [AGENT, OTHER_AGENT]) {
    const conversation = randomUUID();
    const topic = randomUUID();
    await client.query(
      `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
       VALUES ($1, $2, $3, 'channel', $4, 'C0ONE')`,
      [conversation, WORKSPACE, agent, TEAM],
    );
    await client.query(
      `INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind)
       VALUES ($1, $2, $3, $4, 'channel')`,
      [topic, WORKSPACE, agent, conversation],
    );
    await client.query(
      `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id, seq, slack_team_id, slack_channel_id, slack_ts, requester_kind, requester_id, body, buffer_expires_at)
       VALUES ($1, $2, $3, $4, 1, $5, 'C0ONE', '1700000000.000100', 'slack_user', 'U0PERSON', 'held text', now() + interval '5 minutes')`,
      [randomUUID(), WORKSPACE, agent, topic, TEAM],
    );
  }
  return { slackAppId, appId, installationId, identityId, otherAppId };
}

const close = () =>
  db.transaction((tx) =>
    closeSlackApp(tx, {
      workspaceId: WORKSPACE,
      slackAppId: seeded.slackAppId,
      appId: seeded.appId,
      agentId: AGENT,
      closedBy: null,
    }),
  );

async function rows<T>(text: string, params: unknown[] = []) {
  return (await client.query<T>(text, params)).rows;
}

async function snapshot() {
  return {
    installs: await rows(
      "SELECT id, status, revoked_at FROM slack_installations ORDER BY id",
    ),
    identities: await rows(
      "SELECT id, status, revoked_at, revision FROM agent_identities ORDER BY id",
    ),
    bindings: await rows(
      "SELECT id, status, revoked_at, revision FROM surface_bindings ORDER BY id",
    ),
    outbox: await rows(
      "SELECT id, status, error_code FROM slack_outbox ORDER BY id",
    ),
    buffered: await rows("SELECT id FROM conversation_inputs ORDER BY id"),
  };
}

describe("closeSlackApp", () => {
  test("closes the app's installs, identities, bindings, unsent outbox and buffer, and nothing else", async () => {
    expect(await close()).toEqual({
      installations: 1,
      identities: 1,
      bindings: 2,
      outbox: 2,
      buffered: 1,
    });
    expect(
      await rows<{ app_id: string; status: string }>(
        "SELECT app_id, status FROM slack_installations ORDER BY app_id = 'A0OTHER' DESC",
      ),
    ).toEqual([
      { app_id: "A0OTHER", status: "verified" },
      { app_id: seeded.appId, status: "revoked" },
    ]);
    expect(
      await rows("SELECT status FROM agent_identities WHERE id = $1", [
        seeded.identityId,
      ]),
    ).toEqual([{ status: "revoked" }]);
    expect(
      await rows(
        "SELECT external_surface_id AS channel, status FROM surface_bindings ORDER BY external_surface_id",
      ),
    ).toEqual([
      { channel: "C0KEEP", status: "ready" },
      { channel: "C0ONE", status: "revoked" },
      { channel: "C0TWO", status: "revoked" },
    ]);
    const outbox = await rows<{
      app: string;
      status: string;
      error_code: string | null;
    }>(
      "SELECT slack_app_id AS app, status, error_code FROM slack_outbox ORDER BY status, slack_app_id",
    );
    expect(outbox.filter((row) => row.app === seeded.slackAppId)).toEqual([
      { app: seeded.slackAppId, status: "failed", error_code: "app_deleted" },
      { app: seeded.slackAppId, status: "failed", error_code: "app_deleted" },
      { app: seeded.slackAppId, status: "sending", error_code: null },
      { app: seeded.slackAppId, status: "sent", error_code: null },
    ]);
    expect(outbox.filter((row) => row.app === seeded.otherAppId)).toEqual([
      { app: seeded.otherAppId, status: "pending", error_code: null },
    ]);
    expect(await rows("SELECT agent_id FROM conversation_inputs")).toEqual([
      { agent_id: OTHER_AGENT },
    ]);
  });

  test("books the delete of what each install it revokes brought in, and no other's", async () => {
    const closedBy = randomUUID();
    await db.transaction((tx) =>
      closeSlackApp(tx, {
        workspaceId: WORKSPACE,
        slackAppId: seeded.slackAppId,
        appId: seeded.appId,
        agentId: AGENT,
        closedBy,
      }),
    );
    expect(
      await rows(
        `SELECT installation_id, booked_by_user_id FROM slack_uninstall_purges
         WHERE installation_id IN (SELECT id FROM slack_installations)`,
      ),
    ).toEqual([
      { installation_id: seeded.installationId, booked_by_user_id: closedBy },
    ]);
  });

  test("a second close, and a late uninstall or tokens_revoked, change nothing", async () => {
    await close();
    const before = await snapshot();
    expect(await close()).toEqual({
      installations: 0,
      identities: 0,
      bindings: 0,
      outbox: 0,
      buffered: 0,
    });
    const installs = createPostgresSlackInstallStore(db);
    // Slack retries an event it got no 200 for; each lands the same.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(
        await installs.revokeInstallation(
          { appId: seeded.appId, teamId: TEAM },
          new Date(),
        ),
      ).toBe("revoked");
    }
    expect(await snapshot()).toEqual(before);
  });

  test("a row claimed before the delete is refused at its send", async () => {
    const outbox = createPostgresSlackOutboxStore(db);
    const claimed = await outbox.claim({ limit: 10, leaseMs: 60_000 });
    const mine = claimed.filter((row) => row.appId === seeded.slackAppId);
    expect(mine.length).toBeGreaterThan(0);
    await close();
    for (const row of mine) {
      expect(
        await outbox.beginSend({ id: row.id, claimToken: row.claimToken }),
      ).toBe(false);
    }
    expect(
      (await outbox.claim({ limit: 10, leaseMs: 60_000 })).filter(
        (row) => row.appId === seeded.slackAppId,
      ),
    ).toEqual([]);
  });

  test("a row claimed as the delete ran, after its sweep, is refused at its send", async () => {
    await createPostgresSlackAppStore(db, key).deleteApp({
      workspaceId: WORKSPACE,
      slackAppId: seeded.slackAppId,
      actor: null,
    });
    const late = randomUUID();
    const fenceId = randomUUID();
    await client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, status, claim_token, lease_expires_at)
       VALUES ($1, $2, $3, $4, $5, 'reply', 'C0LATE', '', '{"text":"late"}', $6, 'pending', $7, now() + interval '1 minute')`,
      [
        late,
        WORKSPACE,
        AGENT,
        seeded.slackAppId,
        seeded.installationId,
        randomUUID(),
        fenceId,
      ],
    );
    const outbox = createPostgresSlackOutboxStore(db);
    expect(await outbox.beginSend({ id: late, claimToken: fenceId })).toBe(
      false,
    );
    expect(
      await rows("SELECT status FROM slack_outbox WHERE id = $1", [late]),
    ).toEqual([{ status: "pending" }]);
  });

  test("a row a running session enqueues after the delete closes as app_deleted", async () => {
    await createPostgresSlackAppStore(db, key).deleteApp({
      workspaceId: WORKSPACE,
      slackAppId: seeded.slackAppId,
      actor: null,
    });
    const late = randomUUID();
    await client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, status)
       VALUES ($1, $2, $3, $4, $5, 'reply', 'C0ONE', '', '{"text":"late"}', $6, 'pending')`,
      [
        late,
        WORKSPACE,
        AGENT,
        seeded.slackAppId,
        seeded.installationId,
        randomUUID(),
      ],
    );
    const outbox = createPostgresSlackOutboxStore(db);
    expect(
      (await outbox.claim({ limit: 10, leaseMs: 60_000 })).map((row) => row.id),
    ).not.toContain(late);
    await outbox.closeUnaddressed();
    expect(
      await rows("SELECT status, error_code FROM slack_outbox WHERE id = $1", [
        late,
      ]),
    ).toEqual([{ status: "failed", error_code: "app_deleted" }]);
  });
});

describe("what is left to do in Slack", () => {
  const store = () => createPostgresSlackAppStore(db, key);
  const failed = {
    outcome: "failed" as const,
    failed_steps: ["apps.manifest.delete" as const],
    message: "clean up in Slack",
    bot_token_unreadable: false,
  };
  const done = { ...failed, outcome: "done" as const, failed_steps: [] };
  const remove = async () => {
    const deleted = await store().deleteApp({
      workspaceId: WORKSPACE,
      slackAppId: seeded.slackAppId,
      actor: null,
    });
    if (deleted.outcome !== "deleted") throw new Error(deleted.outcome);
    return deleted;
  };
  const recheck = () =>
    store().recheckCleanup({
      workspaceId: WORKSPACE,
      slackAppId: seeded.slackAppId,
      actor: null,
    });
  const left = async () =>
    (await store().listLeftInSlack(WORKSPACE)).map(({ app }) => app.id);
  const leaseEnds = () =>
    rows("UPDATE slack_app_cleanups SET next_at = now() - interval '1 second'");

  test("one process at a time has a try, and a late answer does not undo a newer try's", async () => {
    const first = await remove();
    expect(await store().claimCleanup()).toBeNull();
    await leaseEnds();
    const [second] = (
      await Promise.all([store().claimCleanup(), store().claimCleanup()])
    ).filter((tried) => tried !== null);
    expect(second).toMatchObject({ attempt: 2, appId: seeded.appId });
    expect(await store().claimCleanup()).toBeNull();
    expect(
      await store().settleCleanup(first, {
        cleanup: done,
        tokenGone: true,
        deleteRefused: false,
        next: "done",
      }),
    ).toBe(false);
    expect(await rows("SELECT attempts FROM slack_app_cleanups")).toEqual([
      { attempts: 2 },
    ]);
    if (!second) throw new Error("not claimed");
    expect(
      await store().settleCleanup(second, {
        cleanup: done,
        tokenGone: true,
        deleteRefused: false,
        next: "done",
      }),
    ).toBe(true);
    expect(await rows("SELECT 1 FROM slack_app_cleanups")).toEqual([]);
  });

  test("an app is left in Slack only once its cleanup waits for an owner, whose check has a receipt of its own", async () => {
    expect(await left()).toEqual([]);
    const first = await remove();
    expect(await left()).toEqual([]);
    expect((await recheck()).outcome).toBe("settled");
    await store().settleCleanup(first, {
      cleanup: failed,
      tokenGone: true,
      deleteRefused: true,
      next: "admin",
    });
    expect(await left()).toEqual([seeded.slackAppId]);
    expect(await store().claimCleanup()).toBeNull();

    const begun = await recheck();
    if (begun.outcome !== "begun") throw new Error(begun.outcome);
    // The owner's check asks for the delete again.
    expect(begun.tried).toMatchObject({
      appId: seeded.appId,
      attempt: 2,
      deleteRefused: false,
    });
    expect(await left()).toEqual([]);
    expect((await recheck()).outcome).toBe("settled");
    await store().settleCleanup(begun.tried, {
      cleanup: done,
      tokenGone: true,
      deleteRefused: false,
      next: "done",
    });
    expect(
      await rows(
        "SELECT operation, result->'slack_cleanup'->>'outcome' AS outcome FROM receipts ORDER BY operation",
      ),
    ).toEqual([
      { operation: "delete_slack_app", outcome: "failed" },
      { operation: "recheck_slack_app_delete", outcome: "done" },
    ]);
  });

  test("an app an earlier release left deleting waits for an owner, and its delete can be finished", async () => {
    await rows(
      `UPDATE slack_apps SET state = 'deleting' WHERE id = '${seeded.slackAppId}'`,
    );
    expect(await left()).toEqual([seeded.slackAppId]);
    expect(
      (await store().listMade(WORKSPACE)).map(({ app }) => app.id),
    ).toEqual([seeded.otherAppId]);
    expect(await recheck()).toMatchObject({
      outcome: "settled",
      app: { state: "deleting" },
    });
    const finished = await remove();
    expect(finished).toMatchObject({ appId: seeded.appId, attempt: 1 });
    expect(await left()).toEqual([]);
  });

  test("another workspace's app is neither checked nor listed", async () => {
    await store().settleCleanup(await remove(), {
      cleanup: failed,
      tokenGone: true,
      deleteRefused: false,
      next: "admin",
    });
    const other = randomUUID();
    expect(await store().listLeftInSlack(other)).toEqual([]);
    expect(
      await store().recheckCleanup({
        workspaceId: other,
        slackAppId: seeded.slackAppId,
        actor: null,
      }),
    ).toEqual({ outcome: "not_found" });
  });

  test("an app Slack made for a row given up on is booked to be taken out; one recorded after all is not", async () => {
    const made = { appId: "A0UNKEPT", maker: "U0MAKER" };
    expect(
      await store().bookUnkeptApp(WORKSPACE, seeded.slackAppId, {
        ...made,
        appId: seeded.appId,
      }),
    ).toBeNull();
    const givenUp = randomUUID();
    await rows(
      `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, redirect_url)
       VALUES ($1, $2, 'agent', $3, 'abandoned', 'https://console.example/cb')`,
      [givenUp, WORKSPACE, randomUUID()],
    );
    expect(await store().bookUnkeptApp(WORKSPACE, givenUp, made)).toMatchObject(
      { slackAppId: givenUp, ...made, attempt: 1 },
    );
    await leaseEnds();
    expect(await store().claimCleanup()).toMatchObject({
      slackAppId: givenUp,
      ...made,
      attempt: 2,
    });
  });
});

describe("an app made again in place of one cut short", () => {
  const store = () => createPostgresSlackAppStore(db, key);
  const uncertain = randomUUID();
  const again = (newId: string) =>
    store().beginAgentApp({
      workspaceId: WORKSPACE,
      agentId: MAKING_AGENT,
      actor: null,
      redirectUrl: "https://console.example/cb",
      newId,
      staleBefore: new Date(Date.now() + 60_000),
      replaceUncertain: true,
    });
  const setAgent = (activeReleaseId: string | null) =>
    rows(
      `INSERT INTO agents (id, workspace_id, managing_team_id, name, slug, active_release_id, activation_revision)
       VALUES ($1, $2, gen_random_uuid(), 'Translator', 'translator', $3, $4)
       ON CONFLICT (id) DO UPDATE SET active_release_id = excluded.active_release_id,
         activation_revision = excluded.activation_revision`,
      [MAKING_AGENT, WORKSPACE, activeReleaseId, activeReleaseId ? 0 : -1],
    );
  const receipt = async () =>
    (
      await rows<{ result: Record<string, unknown> }>(
        "SELECT result FROM receipts WHERE operation = 'recreate_slack_app'",
      )
    ).map((row) => row.result);

  beforeEach(async () => {
    await setAgent(randomUUID());
    await rows(
      `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, redirect_url)
       VALUES ($1, $2, 'agent', $3, 'creating', 'https://console.example/cb')`,
      [uncertain, WORKSPACE, MAKING_AGENT],
    );
  });

  const ends: [string, (id: string) => Promise<unknown>, object][] = [
    ["Slack's answer is lost again", async () => {}, { outcome: "creating" }],
    [
      "Slack refuses it",
      (id) => store().failCreate(WORKSPACE, id),
      { outcome: "failed", app_id: null },
    ],
    [
      "it is made",
      (id) =>
        store().finishCreate({
          workspaceId: WORKSPACE,
          slackAppId: id,
          created: {
            appId: "A0AGAIN",
            clientId: "1.3",
            clientSecret: randomUUID(),
            signingSecret: randomUUID(),
          },
          tokenUserId: "U0MAKER",
          tokenTeamId: null,
        }),
      { outcome: "created", app_id: "A0AGAIN" },
    ],
    [
      "it could not be recorded",
      (id) =>
        store().bookUnkeptApp(WORKSPACE, id, {
          appId: "A0AGAIN",
          maker: "U0MAKER",
        }),
      { outcome: "failed" },
    ],
  ];
  test.each(ends)("the receipt says so when %s", async (_name, end, result) => {
    const id = randomUUID();
    expect((await again(id)).outcome).toBe("begun");
    await end(id);
    expect(await receipt()).toMatchObject([
      {
        slack_app_id: id,
        replaced_slack_app_id: uncertain,
        agent_id: MAKING_AGENT,
        ...result,
      },
    ]);
  });

  test("an agent that cannot have an app keeps the uncertain one to be seen to", async () => {
    await setAgent(null);
    expect((await again(randomUUID())).outcome).toBe("agent_not_active");
    expect(
      await rows("SELECT state FROM slack_apps WHERE id = $1", [uncertain]),
    ).toEqual([{ state: "creating" }]);
    expect(await receipt()).toEqual([]);
  });
});

describe("deleteApp", () => {
  test("closes all in one transaction with a receipt that holds no token, and keeps the bot token until it is revoked", async () => {
    const store = createPostgresSlackAppStore(db, key);
    const bot = `bot-${randomUUID()}`;
    await db.transaction((tx) =>
      writeSecretInTx(
        tx,
        key,
        {
          workspaceId: WORKSPACE,
          owner: { kind: "slack_app", id: seeded.slackAppId },
          purpose: "slack_bot_token",
        },
        bot,
      ),
    );
    const finished = await store.deleteApp({
      workspaceId: WORKSPACE,
      slackAppId: seeded.slackAppId,
      actor: null,
    });
    if (finished.outcome !== "deleted") throw new Error("not deleted");
    expect(finished.botToken).toBe(bot);
    expect(finished.botTokenUnreadable).toBe(false);
    expect(finished.app.state).toBe("deleted");
    expect(finished.closed).toEqual({
      installations: 1,
      identities: 1,
      bindings: 2,
      outbox: 2,
      buffered: 1,
    });
    const secretsLeft = () =>
      rows("SELECT purpose FROM secret_values WHERE owner_ref LIKE $1", [
        `%${seeded.slackAppId}%`,
      ]);
    expect(await secretsLeft()).toEqual([{ purpose: "slack_bot_token" }]);
    const failed = (step: "auth.revoke" | "apps.manifest.delete") => ({
      outcome: "failed" as const,
      failed_steps: [step],
      message: "clean up in Slack",
      bot_token_unreadable: false,
    });
    await store.settleCleanup(finished, {
      cleanup: failed("auth.revoke"),
      tokenGone: false,
      deleteRefused: true,
      next: { inMs: 0 },
    });
    expect(await secretsLeft()).toEqual([{ purpose: "slack_bot_token" }]);
    const again = await store.claimCleanup();
    expect(again).toMatchObject({
      slackAppId: seeded.slackAppId,
      appId: seeded.appId,
      botToken: bot,
      deleteRefused: true,
      attempt: 2,
    });
    if (again === null) throw new Error("not claimed");
    await store.settleCleanup(again, {
      cleanup: failed("apps.manifest.delete"),
      tokenGone: true,
      deleteRefused: false,
      next: "admin",
    });
    const [receipt] = await rows<{
      operation: string;
      result: Record<string, unknown>;
    }>("SELECT operation, result FROM receipts");
    expect(receipt?.operation).toBe("delete_slack_app");
    expect(receipt?.result).toMatchObject({
      slack_app_id: seeded.slackAppId,
      app_id: seeded.appId,
      agent_id: AGENT,
      closed: finished.closed,
      bot_token_unreadable: false,
      slack_cleanup: {
        outcome: "failed",
        failed_steps: ["apps.manifest.delete"],
      },
    });
    expect(JSON.stringify(receipt)).not.toContain(bot);
    expect(await secretsLeft()).toEqual([]);
  });

  test("an app an earlier version left half deleted is deleted by asking again", async () => {
    await rows("UPDATE slack_apps SET state = 'deleting' WHERE id = $1", [
      seeded.slackAppId,
    ]);
    const deleted = await createPostgresSlackAppStore(db, key).deleteApp({
      workspaceId: WORKSPACE,
      slackAppId: seeded.slackAppId,
      actor: null,
    });
    expect(deleted.outcome).toBe("deleted");
    expect(
      await rows("SELECT state FROM slack_apps WHERE id = $1", [
        seeded.slackAppId,
      ]),
    ).toEqual([{ state: "deleted" }]);
  });

  test("secrets sealed under another key drop unopened: the app is deleted and the receipt says the token went unrevoked", async () => {
    const store = createPostgresSlackAppStore(db, key);
    const otherKey = SecretKey.fromHex(
      randomBytes(32).toString("hex"),
      "OTHER_KEY",
    );
    const sealed = Object.fromEntries(
      SLACK_APP_SECRET_PURPOSE_VALUES.map((purpose) => [
        purpose,
        `${purpose}-${randomUUID()}`,
      ]),
    );
    await db.transaction(async (tx) => {
      for (const [purpose, value] of Object.entries(sealed)) {
        await writeSecretInTx(
          tx,
          otherKey,
          {
            workspaceId: WORKSPACE,
            owner: { kind: "slack_app", id: seeded.slackAppId },
            purpose: purpose as SlackAppSecretPurpose,
          },
          value,
        );
      }
    });
    const finished = await store.deleteApp({
      workspaceId: WORKSPACE,
      slackAppId: seeded.slackAppId,
      actor: null,
    });
    if (finished.outcome !== "deleted") throw new Error("not deleted");
    expect(finished.botToken).toBeNull();
    expect(finished.botTokenUnreadable).toBe(true);
    expect(
      await rows("SELECT state FROM slack_apps WHERE id = $1", [
        seeded.slackAppId,
      ]),
    ).toEqual([{ state: "deleted" }]);
    expect(
      await rows("SELECT 1 FROM secret_values WHERE owner_ref LIKE $1", [
        `%${seeded.slackAppId}%`,
      ]),
    ).toEqual([]);
    const [receipt] = await rows<{ result: Record<string, unknown> }>(
      "SELECT result FROM receipts",
    );
    expect(receipt?.result).toMatchObject({
      slack_app_id: seeded.slackAppId,
      bot_token_unreadable: true,
    });
    for (const value of Object.values(sealed)) {
      expect(JSON.stringify(receipt)).not.toContain(value);
    }
  });

  // Only a value that does not open may be dropped unread; any other failure
  // reading the bot token must refuse the delete, or a token the server could
  // have revoked is lost without a word.
  const readFailures: Array<[string, Error]> = [
    ["a TypeError", new TypeError("cannot read properties of undefined")],
    [
      "a database-shaped error",
      Object.assign(new Error("canceling statement due to statement timeout"), {
        code: "57014",
      }),
    ],
  ];
  test.each(readFailures)(
    "a bot token read that fails with %s is not a token that does not open: the delete is refused and nothing is dropped",
    async (_name, failure) => {
      for (const purpose of SLACK_APP_SECRET_PURPOSE_VALUES) {
        await db.transaction((tx) =>
          writeSecretInTx(
            tx,
            key,
            {
              workspaceId: WORKSPACE,
              owner: { kind: "slack_app", id: seeded.slackAppId },
              purpose,
            },
            `${purpose}-${randomUUID()}`,
          ),
        );
      }
      const input = {
        workspaceId: WORKSPACE,
        slackAppId: seeded.slackAppId,
        actor: null,
      };
      const before = await snapshot();
      const receipts = await rows("SELECT id FROM receipts ORDER BY id");
      const failing: SecretBox = {
        useKey: (use) => key.useKey(use),
        withKeysAtHand: (work) =>
          work({
            version: key.version,
            seal: (binding, value) => key.seal(binding, value),
            open() {
              throw failure;
            },
            need() {},
            done() {},
          }),
      };
      await expect(
        createPostgresSlackAppStore(db, failing).deleteApp(input),
      ).rejects.toBe(failure);
      expect(
        await rows("SELECT state FROM slack_apps WHERE id = $1", [
          seeded.slackAppId,
        ]),
      ).toEqual([{ state: "created" }]);
      expect(
        await rows("SELECT 1 FROM secret_values WHERE owner_ref LIKE $1", [
          `%${seeded.slackAppId}%`,
        ]),
      ).toHaveLength(SLACK_APP_SECRET_PURPOSE_VALUES.length);
      expect(await rows("SELECT id FROM receipts ORDER BY id")).toEqual(
        receipts,
      );
      expect(await snapshot()).toEqual(before);
    },
  );

  test("a failure partway leaves every row as it was", async () => {
    const store = createPostgresSlackAppStore(db, key);
    const before = await snapshot();
    // The receipt insert is the last write; a trigger refuses it.
    await client.exec(`
      CREATE FUNCTION fail_delete_receipt() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'receipt refused'; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER fail_delete_receipt BEFORE INSERT ON receipts
        FOR EACH ROW EXECUTE FUNCTION fail_delete_receipt();
      ALTER TABLE receipts ENABLE ALWAYS TRIGGER fail_delete_receipt;`);
    try {
      await expect(
        store.deleteApp({
          workspaceId: WORKSPACE,
          slackAppId: seeded.slackAppId,
          actor: null,
        }),
      ).rejects.toThrow();
    } finally {
      await client.exec(`
        DROP TRIGGER fail_delete_receipt ON receipts;
        DROP FUNCTION fail_delete_receipt();`);
    }
    expect(await snapshot()).toEqual(before);
    expect(
      await rows("SELECT state FROM slack_apps WHERE id = $1", [
        seeded.slackAppId,
      ]),
    ).toEqual([{ state: "created" }]);
  });

  test("a second delete that began alongside finds it done: no second close or receipt", async () => {
    const store = createPostgresSlackAppStore(db, key);
    const input = {
      workspaceId: WORKSPACE,
      slackAppId: seeded.slackAppId,
      actor: null,
    };
    expect((await store.deleteApp(input)).outcome).toBe("deleted");
    const before = await snapshot();
    expect(await store.deleteApp(input)).toMatchObject({
      outcome: "settled",
      app: { state: "deleted" },
    });
    expect(await snapshot()).toEqual(before);
    expect(
      await rows(
        "SELECT count(*)::int AS n FROM receipts WHERE operation = 'delete_slack_app'",
      ),
    ).toEqual([{ n: 1 }]);
  });

  test("an install consent or an operator register after the delete reopens nothing", async () => {
    await createPostgresSlackAppStore(db, key).deleteApp({
      workspaceId: WORKSPACE,
      slackAppId: seeded.slackAppId,
      actor: null,
    });
    const before = await snapshot();
    const installs = createPostgresSlackInstallStore(db);
    for (const teamId of [TEAM, "T0LATE"]) {
      expect(
        await installs.recordInstallation({
          workspaceId: WORKSPACE,
          appId: seeded.appId,
          teamId,
          botUserId: "U0LATEBOT",
        }),
      ).toEqual({ outcome: "revoked" });
    }
    expect(
      await registerSlackInstallation(db, {
        workspaceId: WORKSPACE,
        appId: seeded.appId,
        teamId: TEAM,
      }),
    ).toEqual({ outcome: "app_deleted" });
    expect(await snapshot()).toEqual(before);
    expect(
      await rows(
        "SELECT team_id, status FROM slack_installations WHERE app_id = $1 ORDER BY team_id",
        [seeded.appId],
      ),
    ).toEqual([{ team_id: TEAM, status: "revoked" }]);
  });
});
