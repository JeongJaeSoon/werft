import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ConversationTopicId } from "@werft-ai/contracts";
import { SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { fixtureTeamSql } from "../testing/fixture-team.ts";
import {
  EDITED_TEXT_RETENTION_MS,
  type EditedTexts,
  purgeLateEditedTexts,
} from "./edited-texts.ts";
import {
  createPostgresSlackInboundEventStore,
  endCarriedEvent,
} from "./slack-inbound-events.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";

const TEAM = "T0EDITS";
const CHANNEL = "C0EDITS";
const APP = "A0EDITS";
const BOT = "U0EDITS";
const LEASE = { limit: 10, leaseMs: 60_000, maxAttempts: 5 };

let client: PGlite;
let db: Database;
let workspaceId: string;
let agentId: string;
let topicId: ConversationTopicId;
let slackAppId: string;
let ts: string;
let tsSeq = 0;

// What the Slack adapter's withEditedText does, in short: its own tests pin
// it, and the session handler's integration tests run it with these stores.
const editedTexts: EditedTexts = {
  secretKey: SecretKey.fromHex(randomBytes(32).toString("hex"), "test"),
  rewrite: (payload, { text, at }, botUserId) => {
    const stored = payload.event as { type: string };
    const type = text.includes(`<@${botUserId}>`) ? stored.type : "message";
    const event = {
      ...stored,
      type,
      text,
      text_edited_at: at.toISOString(),
    };
    return { payload: { ...payload, event }, stopWord: text === "stop" };
  },
};
const inbox = () => createPostgresSlackInboundEventStore(db, { editedTexts });
const marks = () =>
  createPostgresSlackSourceMarkStore(db, "disabled", editedTexts);

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'ws', 'ws')",
    [workspaceId],
  );
  agentId = randomUUID();
  await client.query(
    withAdminTeam(
      "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status, conversation_rollout) VALUES ($1, $2, $3, 'edits', 'edits', 'active', 'on')",
    ),
    [agentId, workspaceId, await fixtureTeamSql(client, workspaceId)],
  );
  slackAppId = randomUUID();
  await db.insert(schema.slackApps).values({
    id: slackAppId,
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId: APP,
    clientId: "1.1",
    redirectUrl: "https://console.example/cb",
  });
  const installationId = randomUUID();
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id, bot_user_id) VALUES ($1, $2, $3, $4, $5)",
    [installationId, workspaceId, APP, TEAM, BOT],
  );
  await client.query(
    `INSERT INTO agent_identities
       (id, workspace_id, agent_id, provider, installation_id, external_principal_id, credential_ref)
     VALUES ($1, $2, $3, 'slack_bot', $4, $5, 'slack/edits-bot')`,
    [randomUUID(), workspaceId, agentId, installationId, BOT],
  );
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
      installation_id, external_surface_id, surface_kind, mode, listen,
      ceiling_actions, ceiling_disclosure, status)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'free',
      '{}', 'full', 'ready')`,
    [randomUUID(), workspaceId, agentId, installationId, CHANNEL],
  );
});

beforeEach(async () => {
  await client.query("DELETE FROM slack_inbound_events");
  await client.query("DELETE FROM edited_sources");
  ts = `300.${String(++tsSeq).padStart(6, "0")}`;
  const store = createPostgresConversationStore(db);
  const conversation = await store.findOrCreateConversation({
    kind: "channel",
    workspaceId,
    agentId,
    teamId: TEAM,
    channelId: CHANNEL,
  });
  const topic = await store.findOrCreateThreadTopic(conversation.id, {
    teamId: TEAM,
    channelId: CHANNEL,
    threadTs: ts,
  });
  topicId = topic.id as ConversationTopicId;
});

afterAll(async () => {
  await client.close();
});

const place = (at: Date) => ({
  workspaceId,
  teamId: TEAM,
  channelId: CHANNEL,
  ts,
  at,
});

const edit = (text: string, second = 1, of = agentId) =>
  marks().markEdited(place(new Date(1_792_800_000_000 + second * 1000)), text, {
    agentId: of,
    text,
    conversationKey: `${slackAppId}:${CHANNEL}:${ts}`,
    authorUserId: "U0PERSON",
  });

async function arrives(
  event: Record<string, unknown> = {},
  over: { agentId?: string; eventTime?: Date; conversationKey?: null } = {},
) {
  const eventId = `Ev${randomUUID()}`;
  const type = String(event.type ?? "message");
  const payload = {
    type: "event_callback",
    event: { type, channel: CHANNEL, ts, user: "U0PERSON", ...event },
  };
  await inbox().record({
    workspaceId,
    agentId: over.agentId ?? agentId,
    slackAppId,
    teamId: TEAM,
    appId: APP,
    eventId,
    eventType: type,
    eventSubtype: null,
    eventTime: over.eventTime ?? new Date(),
    status: "received",
    payload,
    conversationKey:
      over.conversationKey === null ? null : `${slackAppId}:${CHANNEL}:${ts}`,
  });
  return eventId;
}

const rowOf = async (eventId: string) => {
  const { rows } = await client.query<{
    status: string;
    event_type: string;
    text: string | null;
    stop_word: boolean | null;
  }>(
    `SELECT status, event_type, payload->'event'->>'text' AS text, stop_word
     FROM slack_inbound_events WHERE event_id = $1`,
    [eventId],
  );
  return rows[0];
};

const mark = async () => {
  const { rows } = await client.query<{ sealed: Uint8Array | null }>(
    "SELECT edited_ciphertext AS sealed FROM edited_sources WHERE ts = $1",
    [ts],
  );
  return rows[0];
};

async function claimed() {
  const [claim] = await inbox().claim(LEASE);
  if (claim === undefined) throw new Error("nothing to claim");
  return claim;
}

/** Holds the claimed message for the judgment, its text the payload's. */
function hold(claim: Awaited<ReturnType<typeof claimed>>) {
  const event = claim.payload.event as {
    text: string;
    text_edited_at?: string;
  };
  return inbox().complete(claim, {
    topicId,
    channelId: CHANNEL,
    ts,
    buffered: {
      body: event.text,
      slackUserId: "U0PERSON",
      ...(event.text_edited_at === undefined
        ? {}
        : { editedAt: event.text_edited_at }),
    },
  });
}

const heldBody = async () => {
  const { rows } = await client.query<{ body: string }>(
    "SELECT body FROM conversation_inputs WHERE agent_id = $1 AND slack_ts = $2",
    [agentId, ts],
  );
  return rows[0]?.body;
};

test("a message whose edit came first is stored with the edited text, which waited sealed and goes once the message is held", async () => {
  await edit("the plan for Friday");
  const sealed = (await mark())?.sealed;
  expect(sealed).toBeInstanceOf(Uint8Array);
  expect(Buffer.from(sealed ?? []).includes("Friday")).toBe(false);

  const row = await arrives({ text: "the plan for Monday" });
  expect(await rowOf(row)).toMatchObject({ text: "the plan for Friday" });
  expect(await hold(await claimed())).toBe(true);
  expect(await heldBody()).toBe("the plan for Friday");
  expect(await mark()).toEqual({ sealed: null });
});

test("an edit that takes the mention away, or puts one in, changes what the stored event is", async () => {
  await edit("never mind");
  const lost = await arrives({
    type: "app_mention",
    text: `<@${BOT}> do this`,
  });
  expect(await rowOf(lost)).toMatchObject({
    event_type: "message",
    text: "never mind",
  });
  await client.query("DELETE FROM slack_inbound_events");
  await edit("stop", 2);
  const stop = await arrives({ text: "go on" });
  expect(await rowOf(stop)).toMatchObject({ text: "stop", stop_word: true });
});

test("a message still waiting in the inbox takes the text of its edit", async () => {
  const row = await arrives({ text: "before" });
  await edit("after");
  expect(await rowOf(row)).toMatchObject({ status: "received", text: "after" });
});

test("the latest edit's text is the one used, whichever comes first", async () => {
  await edit("second", 2);
  await edit("first", 1);
  expect(await rowOf(await arrives({ text: "before" }))).toMatchObject({
    text: "second",
  });
});

test("a message edited while its pass holds it goes back and is held with the edited text", async () => {
  const row = await arrives({ text: "before" });
  const claim = await claimed();
  await edit("after");
  expect(await rowOf(row)).toMatchObject({ text: "before" });
  expect(await hold(claim)).toBe(false);
  expect(await heldBody()).toBeUndefined();
  expect(await rowOf(row)).toMatchObject({ status: "received", text: "after" });
  const again = await claimed();
  expect(again.attempts).toBe(1);
  expect(await hold(again)).toBe(true);
  expect(await heldBody()).toBe("after");
});

test("a message given back by its pass takes the text of an edit made meanwhile", async () => {
  const row = await arrives({ text: "before" });
  const claim = await claimed();
  await edit("after");
  expect(await inbox().defer(claim, { retryInMs: 0 })).toBe(true);
  expect(await rowOf(row)).toMatchObject({ text: "after" });
});

test("the second event of a message taken with its mention edited away ends unread", async () => {
  await edit("never mind");
  await arrives({ text: `<@${BOT}> do this` });
  expect(await hold(await claimed())).toBe(true);
  const second = await arrives({
    type: "app_mention",
    text: `<@${BOT}> do this`,
  });
  expect(await rowOf(second)).toMatchObject({
    status: "processed",
    text: null,
  });
});

const HOUR = { retryInMs: 3_600_000 };
const idOf = async (eventId: string) => {
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM slack_inbound_events WHERE event_id = $1",
    [eventId],
  );
  return rows[0]?.id ?? "";
};
const endings: Record<string, (eventId: string) => Promise<unknown>> = {
  "goes to a session or is left alone": async () =>
    inbox().complete(await claimed()),
  "is dropped": async () =>
    inbox().drop(await claimed(), "installation_revoked"),
  "spends its attempts": async () =>
    inbox().fail(await claimed(), { ...HOUR, maxAttempts: 1 }),
  "is lost by its last claim": async () => {
    await claimed();
    await client.query(
      "UPDATE slack_inbound_events SET lease_expires_at = now() - interval '1 second'",
    );
    await inbox().claim({ ...LEASE, maxAttempts: 1 });
  },
  "waits too long": async () =>
    inbox().expire(await claimed(), {
      olderThanMs: 0,
      line: () => {
        throw new Error("no writer to tell");
      },
    }),
  "is of a person who left": async () => {
    await inbox().defer(await claimed(), HOUR);
    await arrives(
      { type: "member_left_channel", ts: undefined },
      { conversationKey: null },
    );
    await inbox().complete(await claimed());
  },
  "goes with another message's turn": async (eventId) => {
    const id = await idOf(eventId);
    await db.transaction((tx) => endCarriedEvent(tx, { agentId }, id));
  },
};
for (const [name, end] of Object.entries(endings)) {
  test(`[보안] a message that ${name} lets its edited text go, and an edit after that keeps none`, async () => {
    await edit("after");
    // A row that waits too long names no writer here: the line that tells
    // them is not under test.
    const row = await arrives({
      text: "before",
      ...(name === "waits too long" ? { user: undefined } : {}),
    });
    expect((await mark())?.sealed).toBeInstanceOf(Uint8Array);
    await end(row);
    expect((await rowOf(row))?.status).not.toBe("received");
    expect(await mark()).toEqual({ sealed: null });

    await edit("later", 2);
    expect(await mark()).toEqual({ sealed: null });
  });
}

test("an older message of the same thread, another person's or an emoji on it does not end the message for its edit", async () => {
  const before = new Date(299_000);
  await arrives({ text: "earlier" }, { eventTime: before });
  await inbox().complete(await claimed());
  await arrives({ text: "theirs", user: "U0OTHER" });
  await inbox().complete(await claimed());
  await arrives({ type: "reaction_added", ts: undefined });
  await inbox().complete(await claimed());
  await edit("after");
  expect((await mark())?.sealed).toBeInstanceOf(Uint8Array);
});

test("[보안] a text stays while another agent's app has the message waiting, and goes when that one ends", async () => {
  const other = randomUUID();
  await client.query(
    withAdminTeam(
      "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status) VALUES ($1, $2, $3, 'other', 'other', 'active')",
    ),
    [other, workspaceId, await fixtureTeamSql(client, workspaceId)],
  );
  await arrives({ text: "before" });
  const first = await claimed();
  const waiting = await arrives({ text: "before" }, { agentId: other });
  await edit("after", 1, other);
  expect(await inbox().complete(first)).toBe(true);
  expect((await mark())?.sealed).toBeInstanceOf(Uint8Array);
  // The agent done with it keeps none for itself, and takes none away.
  await edit("after", 1);
  expect((await mark())?.sealed).toBeInstanceOf(Uint8Array);

  expect(await rowOf(waiting)).toMatchObject({ text: "after" });
  expect(await inbox().complete(await claimed())).toBe(true);
  expect(await mark()).toEqual({ sealed: null });
});

test("a message whose other event still waits takes the text of its edit", async () => {
  await arrives({ text: `<@${BOT}> before` });
  expect(await inbox().complete(await claimed())).toBe(true);
  const second = await arrives({
    type: "app_mention",
    text: `<@${BOT}> before`,
  });
  await edit(`<@${BOT}> after`);
  expect(await rowOf(second)).toMatchObject({ text: `<@${BOT}> after` });
});

test("an edit after the message was taken keeps no text on its mark", async () => {
  await arrives({ text: "before" });
  expect(await hold(await claimed())).toBe(true);
  await edit("after");
  expect(await mark()).toEqual({ sealed: null });
  expect(await heldBody()).toBe("after");
});

test("[보안] a message stored without its text is given none by an edit", async () => {
  await edit("the secret plan");
  const row = await arrives({
    type: "app_mention",
    text: `<@${BOT}>`,
    text_withheld: true,
  });
  expect(await rowOf(row)).toMatchObject({ text: `<@${BOT}>` });
});

test("[보안] a delete takes the edited text with the mark, and an edit after it leaves none", async () => {
  await edit("after");
  await marks().markDeleted(place(new Date()));
  expect(await mark()).toBeUndefined();
  expect(await edit("later", 2)).toBe("deleted");
  expect(await mark()).toBeUndefined();
});

test("[보안] the text of a message that never comes goes after its time, and the mark stays", async () => {
  await edit("after");
  const aged = (ms: number) =>
    client.query(
      "UPDATE edited_sources SET marked_at = now() - $1 * interval '1 millisecond'",
      [ms],
    );
  await aged(EDITED_TEXT_RETENTION_MS - 60_000);
  expect(await purgeLateEditedTexts(db, { limit: 10, dryRun: false })).toBe(0);
  await aged(EDITED_TEXT_RETENTION_MS + 60_000);
  expect(await purgeLateEditedTexts(db, { limit: 10, dryRun: true })).toBe(1);
  expect((await mark())?.sealed).toBeInstanceOf(Uint8Array);
  expect(await purgeLateEditedTexts(db, { limit: 10, dryRun: false })).toBe(1);
  expect(await mark()).toEqual({ sealed: null });
});

test("a text whose mark an older version moved on is not used, and goes", async () => {
  await edit("first");
  await client.query(
    "UPDATE edited_sources SET edited_at = edited_at + interval '1 minute'",
  );
  expect(await rowOf(await arrives({ text: "before" }))).toMatchObject({
    text: "before",
  });
  expect(await mark()).toEqual({ sealed: null });
});
