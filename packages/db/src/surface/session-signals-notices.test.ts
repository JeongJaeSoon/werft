import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionSignalCounts } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  sessionSignalWindows,
  sessions,
  slackOutbox,
  slackPeopleKinds,
} from "../schema.ts";
import {
  noteSessionSignals,
  SIGNAL_WINDOW_MINUTES,
  SIGNALS_TOLD_AT,
  type SignalTelling,
} from "../sessions/signal-windows.ts";
import { type RoutineWorld, routineWorld } from "../testing/routines.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { slackSessionThreadNotices } from "./model-cut-notices.ts";
import { noticesNow } from "./notices-now.ts";
import { withoutClosedSession } from "./session-signals-notices.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { surelyOpensSession } from "./surely-opens-session.ts";

let client: PGlite;
let db: Database;
let world: RoutineWorld;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await routineWorld(db);
  await db
    .update(sessions)
    .set({ workspaceId: world.workspaceId })
    .where(eq(sessions.id, world.sessionId));
}, 60_000);

afterEach(async () => {
  await client.close();
});

/** A live member with a linked Slack account, a manager of the agent unless told. */
async function member(slackUserId: string, admin = true): Promise<string> {
  const userId = randomUUID();
  await client.query(
    "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'person')",
    [userId, `${userId}@example.invalid`],
  );
  await client.query(
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
    [world.workspaceId, userId],
  );
  await client.query(
    "INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, status, verified_via, verified_at) VALUES ($1, $2, $3, 'slack', 'T1', $4, 'active', 'slack_oidc', now())",
    [randomUUID(), world.workspaceId, userId, slackUserId],
  );
  if (admin) {
    await client.query(
      "INSERT INTO agent_admins (workspace_id, agent_id, user_id) VALUES ($1, $2, $3)",
      [world.workspaceId, world.agentId, userId],
    );
  }
  return userId;
}

const TELLING: SignalTelling = { notices: slackSessionThreadNotices };
const note = (
  came: Partial<SessionSignalCounts>,
  sessionId = world.sessionId,
  telling = TELLING,
) => db.transaction((tx) => noteSessionSignals(tx, telling, sessionId, came));
const times = async (count: number, came: Partial<SessionSignalCounts>) => {
  for (let n = 0; n < count; n += 1) await note(came);
};
const dms = async () =>
  (await db.select().from(slackOutbox)).filter(
    (row) => row.kind === "agent_admin_dm",
  );
const windowOf = async (sessionId = world.sessionId) => {
  const [row] = await db
    .select()
    .from(sessionSignalWindows)
    .where(eq(sessionSignalWindows.sessionId, sessionId));
  return row;
};
/** Makes the session's window `minutes` older. */
const age = (minutes: number) =>
  client.query(
    "UPDATE session_signal_windows SET opened_at = opened_at - make_interval(mins => $1)",
    [minutes],
  );

describe("what comes often in one session, told to its agent's managers", () => {
  test("one under the count tells no one, the one that reaches it tells every owner once, and more in the same window tell no one again", async () => {
    await member("U0ADMINA");
    await member("U0ADMINB");
    await member("U0MEMBER", false);
    await times(SIGNALS_TOLD_AT - 1, { egress: 1 });
    expect(await dms()).toEqual([]);
    await note({ egress: 1 });
    const told = await dms();
    expect(told.map((row) => row.channelId).sort()).toEqual([
      "U0ADMINA",
      "U0ADMINB",
    ]);
    for (const row of told) {
      expect(row).toMatchObject({
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        installationId: world.installationId,
        threadTs: "",
        sessionId: null,
        sessionLinkId: null,
        status: "pending",
      });
    }
    await times(SIGNALS_TOLD_AT * 2, { refused: 1 });
    expect(await dms()).toHaveLength(2);
  });

  test.each([
    [
      "their account is disabled",
      "UPDATE users SET disabled_at = now() WHERE id = $1",
    ],
    [
      "their membership is disabled",
      "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
    ],
    [
      "their Slack account is unlinked",
      "UPDATE linked_accounts SET status = 'revoked', revoked_reason = 'unlinked', revoked_at = now() WHERE user_id = $1",
    ],
    [
      "their Slack account is of another team",
      "UPDATE linked_accounts SET external_tenant = 'T2' WHERE user_id = $1",
    ],
    [
      "the agent's app is not installed",
      "UPDATE slack_installations SET status = 'revoked', revoked_at = now() WHERE $1::uuid IS NOT NULL",
    ],
    [
      "the agent's app is being deleted",
      "UPDATE slack_apps SET state = 'deleting' WHERE $1::uuid IS NOT NULL",
    ],
  ])("an owner is not told while %s", async (_why, change) => {
    const admin = await member("U0ADMIN");
    await client.query(change, [admin]);
    await note({ egress: SIGNALS_TOLD_AT });
    expect((await windowOf())?.egress).toBe(SIGNALS_TOLD_AT);
    expect(await dms()).toEqual([]);
  });

  test("the window lasts ten minutes from its first signal, and the next one counts from nothing and tells once more", async () => {
    await member("U0ADMIN");
    await times(SIGNALS_TOLD_AT - 1, { egress: 1 });
    await age(SIGNAL_WINDOW_MINUTES);
    await note({ masked: 1 });
    expect(await windowOf()).toMatchObject({
      egress: 0,
      refused: 0,
      masked: 1,
    });
    expect(await dms()).toEqual([]);
    await times(SIGNALS_TOLD_AT - 1, { masked: 1 });
    expect(await dms()).toHaveLength(1);
    // Not yet over: still the same window.
    await age(SIGNAL_WINDOW_MINUTES - 1);
    await times(SIGNALS_TOLD_AT, { egress: 1 });
    expect(await dms()).toHaveLength(1);
    await age(1);
    await times(SIGNALS_TOLD_AT, { egress: 1 });
    expect(await dms()).toHaveLength(2);
  });

  test("the three kinds count together, and many that come at once tell once", async () => {
    await member("U0ADMIN");
    await times(4, { egress: 1 });
    await times(3, { refused: 1 });
    await note({ masked: SIGNALS_TOLD_AT - 8 });
    expect(await dms()).toEqual([]);
    await note({ refused: 1, masked: 30 });
    expect(await dms()).toHaveLength(1);
    expect(await windowOf()).toMatchObject({
      egress: 4,
      refused: 4,
      masked: 32,
    });
  });

  test("another session's are not added to it, and none that came write nothing", async () => {
    await member("U0ADMIN");
    const other = await newPartitionedSession(db, "signals");
    await note({ egress: SIGNALS_TOLD_AT - 1 });
    await note({ egress: SIGNALS_TOLD_AT - 1 }, other.sessionId);
    expect(await dms()).toEqual([]);
    expect((await windowOf())?.egress).toBe(SIGNALS_TOLD_AT - 1);
    expect((await windowOf(other.sessionId))?.egress).toBe(SIGNALS_TOLD_AT - 1);
    await client.query("DELETE FROM session_signal_windows");
    await note({ egress: 0, masked: 0 });
    await note({});
    expect(await windowOf()).toBeUndefined();
  });

  test("a message that fails to be written takes its count back, says so by the session alone, and leaves the caller's transaction as it was", async () => {
    const warned: unknown[] = [];
    const telling: SignalTelling = {
      notices: {
        enqueueSignalDms: async (inner) => {
          // A statement the table refuses aborts the transaction it is in.
          await inner.execute("SELECT 1 FROM no_such_table");
          return 0;
        },
      },
      logger: {
        warn: (_message: string, fields?: Record<string, unknown>) =>
          void warned.push(fields),
      } as unknown as NonNullable<SignalTelling["logger"]>,
    };
    await note({ egress: SIGNALS_TOLD_AT - 1 });
    await db.transaction(async (tx) => {
      await noteSessionSignals(tx, telling, world.sessionId, { egress: 1 });
      await tx.execute("SELECT 1");
    });
    expect(warned).toEqual([
      { session_id: world.sessionId, error: expect.any(String) },
    ]);
    expect((await windowOf())?.egress).toBe(SIGNALS_TOLD_AT - 1);
    // The next one reaches the count again, and tells.
    await member("U0ADMIN");
    await note({ egress: 1 });
    expect(await dms()).toHaveLength(1);
  });
});

describe("whether the message names the session", () => {
  /** The bodies told, by the Slack user each went to. */
  const bodies = async () => {
    await note({ egress: SIGNALS_TOLD_AT });
    return new Map((await dms()).map((row) => [row.channelId, row.body]));
  };
  const share = (scope: string) =>
    client.query(
      "INSERT INTO session_shares (session_id, owner_id, workspace_id, scope) SELECT id, owner_id, workspace_id, $2 FROM sessions WHERE id = $1",
      [world.sessionId, scope],
    );
  const heldBy = (userId: string) =>
    db
      .update(sessions)
      .set({ createdByUserId: userId })
      .where(eq(sessions.id, world.sessionId));

  const noticeTo = (userId: string) => ({
    to: userId,
    said: expect.objectContaining({ kind: "session_signals" }),
  });

  test("one the workspace may open is named to each owner", async () => {
    const owner = await member("U0ADMIN");
    expect((await bodies()).get("U0ADMIN")).toEqual({
      tells: "session.signals",
      text: expect.any(String),
      locale: "en",
      session_id: world.sessionId,
      person_notice: noticeTo(owner),
    });
  });

  test("one kept to a person is named to them alone, and another owner is told the same without it", async () => {
    const holder = await member("U0HOLDER");
    const other = await member("U0OTHER");
    await heldBy(holder);
    await share("private");
    const told = await bodies();
    expect(told.get("U0HOLDER")?.session_id).toBe(world.sessionId);
    const { text, ...rest } = told.get("U0OTHER") ?? {};
    expect(text).toBe(told.get("U0HOLDER")?.text as string);
    expect(rest).toEqual({
      tells: "session.signals",
      locale: "en",
      person_notice: noticeTo(other),
    });
  });

  test("[보안] its title is filled in for the two notices that may say it alone, for a reader who opens it too", async () => {
    await db
      .update(sessions)
      .set({ title: "Roll back the release", titleSource: "user" })
      .where(eq(sessions.id, world.sessionId));
    const facts = {
      agent: { agent: world.agentId },
      session: { session: world.sessionId },
    };
    const since = new Date().toISOString();
    const counts = { connections: 1, tools: 0, masked: 0 };
    const reader = {
      workspaceId: world.workspaceId,
      userId: await member("U0ADMIN"),
    };
    const waiting = { state: "waiting", channel: null, at: since } as const;
    const now = await noticesNow(
      db,
      reader,
      [
        { kind: "approval_waiting", facts: { ...facts, ...waiting } },
        { kind: "session_signals", facts: { ...facts, ...counts, since } },
      ],
      async () => true,
    );
    expect(now.map((one) => one.facts)).toMatchObject([
      { session: { opens: true, title: "Roll back the release" } },
      { session: { opens: true, title: null } },
    ]);
  });

  test("one of another workspace is not opened by an owner of this one", async () => {
    const userId = await member("U0ADMIN");
    const asked = {
      sessionId: world.sessionId,
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      userId,
    };
    expect(await surelyOpensSession(db, asked)).toBe(true);
    await db
      .update(sessions)
      .set({ workspaceId: null })
      .where(eq(sessions.id, world.sessionId));
    expect(await surelyOpensSession(db, asked)).toBe(false);
  });

  test("one behind a private channel is named to no one, as only Slack can say who is in it", async () => {
    const holder = await member("U0HOLDER");
    await heldBy(holder);
    await share("private_channel");
    expect((await bodies()).get("U0HOLDER")).toEqual({
      tells: "session.signals",
      text: expect.any(String),
      locale: "en",
      person_notice: noticeTo(holder),
    });
  });

  const hide = async () => {
    // What hid it is not under test; skip its keys.
    await client.exec("SET session_replication_role = replica");
    await client.query(
      "INSERT INTO hidden_sessions (session_id, hidden_id, relation) VALUES ($1, $2, 'own')",
      [world.sessionId, randomUUID()],
    );
    await client.exec("SET session_replication_role = origin");
  };

  test("one an owner hid is named to no one", async () => {
    await member("U0ADMIN");
    await hide();
    expect((await bodies()).get("U0ADMIN")).not.toHaveProperty("session_id");
  });

  test("it is judged again as the message goes out: named while it still opens, and told without it once it was kept to another or hidden", async () => {
    const going = async () =>
      (
        await createPostgresSlackOutboxStore(db).claim({
          limit: 10,
          leaseMs: 30_000,
        })
      )
        .filter((claim) => claim.kind === "agent_admin_dm")
        .map((claim) => [claim.channelId, claim.body.session_id]);
    const again = async (change: () => Promise<unknown>) => {
      await client.query("DELETE FROM session_signal_windows");
      await client.query("DELETE FROM slack_outbox");
      expect((await bodies()).get("U0ADMIN")?.session_id).toBe(world.sessionId);
      await change();
      return going();
    };
    await member("U0ADMIN");
    const holder = await member("U0HOLDER", false);
    await heldBy(holder);
    expect(await again(async () => {})).toEqual([["U0ADMIN", world.sessionId]]);
    expect(await again(() => share("private"))).toEqual([
      ["U0ADMIN", undefined],
    ]);
    await client.query("DELETE FROM session_shares");
    expect(await again(hide)).toEqual([["U0ADMIN", undefined]]);
  });

  test("a message whose session cannot be judged as it goes out is told without it", async () => {
    const row = {
      agentId: world.agentId,
      workspaceId: world.workspaceId,
      body: { text: "told", session_id: world.sessionId },
      dedupeKey: `session-signals:${world.sessionId}:not-a-person:1`,
    };
    const unread = new Proxy({} as typeof db, {
      get() {
        throw new Error("the database cannot be read");
      },
    });
    for (const reader of [db, unread]) {
      const { body } = await withoutClosedSession(reader, row);
      expect(body).toMatchObject({ text: "told" });
      expect("session_id" in body).toBe(false);
    }
    // Any other message keeps the session it names.
    const other = { ...row, dedupeKey: "isolation-lowered:x" };
    expect(await withoutClosedSession(db, other)).toBe(other);
  });

  test("an owner Slack says is a guest is told without it", async () => {
    await member("U0GUEST");
    await db.insert(slackPeopleKinds).values({
      installationId: world.installationId,
      slackUserId: "U0GUEST",
      kind: "guest",
      seenAt: new Date(),
    });
    expect((await bodies()).get("U0GUEST")).not.toHaveProperty("session_id");
  });

  test("an owner Slack has not said anything of yet is told without it, one with the workspace's owner role too, and with it once Slack says they are a member", async () => {
    const roleHolder = await member("U0ROLE");
    await member("U0UNTOLD");
    await client.query(
      "UPDATE memberships SET role = 'owner' WHERE user_id = $1",
      [roleHolder],
    );
    // The agent's bot stands in the team, so Slack can be asked who they are.
    await client.query(
      "INSERT INTO agent_identities (id, workspace_id, agent_id, provider, installation_id, external_principal_id, credential_ref) VALUES ($1, $2, $3, 'slack_bot', $4, 'U0BOT', 'slack-bot')",
      [randomUUID(), world.workspaceId, world.agentId, world.installationId],
    );
    await client.query(
      "UPDATE slack_installations SET verified_at = now() WHERE id = $1",
      [world.installationId],
    );
    const told = await bodies();
    expect(told.size).toBe(2);
    for (const body of told.values()) {
      expect(body).not.toHaveProperty("session_id");
    }
    await db.insert(slackPeopleKinds).values(
      ["U0ROLE", "U0UNTOLD"].map((slackUserId) => ({
        installationId: world.installationId,
        slackUserId,
        kind: "member" as const,
        seenAt: new Date(Date.now() + 60_000),
      })),
    );
    await client.query("DELETE FROM session_signal_windows");
    await client.query("DELETE FROM slack_outbox");
    for (const body of (await bodies()).values()) {
      expect(body.session_id).toBe(world.sessionId);
    }
  });
});
