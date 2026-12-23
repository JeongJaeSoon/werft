import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { ConversationInputId } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  dropInputMirror,
  unmirroredWebInputs,
} from "../conversations/conversation-inputs.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  NOTICE_LOCALE_CASES,
  seedCardRelease,
  seedRequester,
} from "../testing/notice-locale-cases.ts";
import { markMirrorUnconfirmed, mirrorPosted } from "./slack-input-holds.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

// Where a web DM message is mirrored in Slack: the DM is opened only for the
// person's own message, with im:write, and never while the DM is turned off.

let client: PGlite;
let db: Database;
const TEAM = "T0MIRROR";

beforeAll(async () => {
  client = await migratedPGlite();
  // The rows a row names are not what is under test; skip their foreign keys.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(() => client.close());

/** One agent with its app installed in TEAM, and one person's DM with it. */
async function dmOf(options: {
  scopes?: string[] | null;
  linkedTeam?: string | null;
}) {
  const workspaceId = crypto.randomUUID();
  const agentId = crypto.randomUUID();
  const personId = crypto.randomUUID();
  const appId = `A${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const slackAppId = crypto.randomUUID();
  const installationId = crypto.randomUUID();
  const conversationId = crypto.randomUUID();
  const slackUserId = `U${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  await client.query(
    "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, $3, 'mirror', gen_random_uuid())",
    [agentId, workspaceId, `mirror-${agentId}`],
  );
  await client.query(
    "INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id, client_id, redirect_url, bot_scopes) VALUES ($1, $2, 'agent', $3, 'created', $4, '1.1', 'https://console.example/cb', $5)",
    [
      slackAppId,
      workspaceId,
      agentId,
      appId,
      options.scopes === undefined
        ? ["chat:write", "im:write"]
        : options.scopes,
    ],
  );
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, $3, $4)",
    [installationId, workspaceId, appId, TEAM],
  );
  await client.query(
    "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'Ada')",
    [personId, `${personId}@example.invalid`],
  );
  const linkedTeam =
    options.linkedTeam === undefined ? TEAM : options.linkedTeam;
  if (linkedTeam !== null) {
    await client.query(
      "INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, verified_via, verified_at) VALUES ($1, $2, $3, 'slack', $4, $5, 'slack_oidc', now())",
      [crypto.randomUUID(), workspaceId, personId, linkedTeam, slackUserId],
    );
  }
  await client.query(
    "INSERT INTO conversations (id, workspace_id, agent_id, kind, person_user_id) VALUES ($1, $2, $3, 'dm', $4)",
    [conversationId, workspaceId, agentId, personId],
  );
  const topic = async (
    place: { channelId: string; threadTs: string } | null,
  ) => {
    const id = crypto.randomUUID();
    await client.query(
      "INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts) VALUES ($1, $2, $3, $4, 'dm', $5, $6, $7)",
      [
        id,
        workspaceId,
        agentId,
        conversationId,
        place === null ? null : TEAM,
        place?.channelId ?? null,
        place?.threadTs ?? null,
      ],
    );
    return id;
  };
  /** The person's (or `requesterId`'s) web message in a topic, owed its mirror. */
  const input = async (topicId: string, requesterId = personId) => {
    const id = crypto.randomUUID() as ConversationInputId;
    await client.query(
      "INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id, seq, requester_kind, requester_id, client_message_id, body, slack_mirror) VALUES ($1, $2, $3, $4, 1, 'user', $5, $6, 'hello from the web', 'pending')",
      [id, workspaceId, agentId, topicId, requesterId, crypto.randomUUID()],
    );
    return id;
  };
  /** A person with a user row, linked in `team` as `slackUserId`. */
  const linked = async (userId: string, slackUserId: string, team = TEAM) => {
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'Grace') ON CONFLICT (id) DO NOTHING",
      [userId, `${userId}@example.invalid`],
    );
    await client.query(
      "INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, verified_via, verified_at) VALUES ($1, $2, $3, 'slack', $4, $5, 'slack_oidc', now())",
      [crypto.randomUUID(), workspaceId, userId, team, slackUserId],
    );
  };
  const setDm = (mode: "on" | "off") =>
    client.query("UPDATE agents SET dm_enabled = $2 WHERE id = $1", [
      agentId,
      mode === "on",
    ]);
  return {
    workspaceId,
    agentId,
    personId,
    installationId,
    slackUserId,
    topic,
    input,
    linked,
    setDm,
  };
}

const owedFor = async (inputId: string) =>
  (await unmirroredWebInputs(db, 100)).filter(
    (input) => input.inputId === inputId,
  );

const mirrorStateOf = async (inputId: string) =>
  (
    await client.query<{ slack_mirror: string }>(
      "SELECT slack_mirror FROM conversation_inputs WHERE id = $1",
      [inputId],
    )
  ).rows[0]?.slack_mirror;

describe("a web DM message owed its Slack mirror", () => {
  test("only when the person wrote first from the web: with no topic placed, the person's own DM is to be opened, through an install holding im:write", async () => {
    const dm = await dmOf({});
    const inputId = await dm.input(await dm.topic(null));
    expect(await owedFor(inputId)).toEqual([
      expect.objectContaining({
        inputId,
        installationId: dm.installationId,
        place: "open_dm",
        dmUserId: dm.slackUserId,
      }),
    ]);
  });

  test("its sender label is in the thread's notice language: the card's, else the person's, else none (English)", async () => {
    const read: (string | null)[] = [];
    for (const one of NOTICE_LOCALE_CASES) {
      const dm = await dmOf({});
      const releaseId = `rel-${crypto.randomUUID()}`;
      await seedCardRelease(client, {
        releaseId,
        agentId: dm.agentId,
        card: one.card,
      });
      await client.query(
        "UPDATE agents SET active_release_id = $2, activation_revision = 0 WHERE id = $1",
        [dm.agentId, releaseId],
      );
      await seedRequester(client, {
        userId: dm.personId,
        locale: one.requester,
      });
      const inputId = await dm.input(await dm.topic(null));
      read.push((await owedFor(inputId))[0]?.locale ?? null);
    }
    expect(read).toEqual(
      NOTICE_LOCALE_CASES.map((one) =>
        one.card === null && one.requester === null ? null : one.expected,
      ),
    );
  });

  test("an install whose grant lacks im:write (approved before it) leaves it on the web, though the manifest asks for it", async () => {
    for (const scopes of [["chat:write"], null]) {
      const dm = await dmOf({ scopes });
      const inputId = await dm.input(await dm.topic(null));
      expect(await owedFor(inputId)).toEqual([
        expect.objectContaining({ place: "web_only", reason: "no_dm_scope" }),
      ]);
    }
  });

  test("a placed topic of the person's DM wins over opening one, with or without im:write", async () => {
    for (const scopes of [["chat:write", "im:write"], ["chat:write"]]) {
      const dm = await dmOf({ scopes });
      await dm.topic({ channelId: "D0PLACED", threadTs: "1700000000.000100" });
      const inputId = await dm.input(await dm.topic(null));
      expect(await owedFor(inputId)).toEqual([
        expect.objectContaining({
          place: "known",
          channelId: "D0PLACED",
          threadTs: "",
        }),
      ]);
    }
  });

  test("the app opens no DM in a team the person is not linked in, nor for a person with no link", async () => {
    for (const linkedTeam of ["T0ELSEWHERE", null]) {
      const dm = await dmOf({ linkedTeam });
      const inputId = await dm.input(await dm.topic(null));
      expect(await owedFor(inputId)).toEqual([]);
    }
  });

  test("while the agent's one-to-one conversations are turned off, a web DM message stays on the web, placed or not; turned on, it opens the DM", async () => {
    const off = await dmOf({});
    await off.setDm("off");
    const unplaced = await off.input(await off.topic(null));
    const placed = await off.input(
      await off.topic({ channelId: "D0OFF", threadTs: "1700000000.000200" }),
    );
    for (const inputId of [unplaced, placed]) {
      expect(await owedFor(inputId)).toEqual([
        expect.objectContaining({ place: "web_only", reason: "dm_off" }),
      ]);
    }
    const on = await dmOf({});
    await on.setDm("off");
    await on.setDm("on");
    const inputId = await on.input(await on.topic(null));
    expect(await owedFor(inputId)).toEqual([
      expect.objectContaining({ place: "open_dm" }),
    ]);
  });
});

describe("leaving a web input on the web", () => {
  test("a pending input with no post becomes not_target once, and the pass no longer offers it; turning the DM on again does not bring it back", async () => {
    const dm = await dmOf({});
    await dm.setDm("off");
    const inputId = await dm.input(await dm.topic(null));
    expect(await dropInputMirror(db, inputId)).toBe(true);
    expect(await mirrorStateOf(inputId)).toBe("not_target");
    expect(await dropInputMirror(db, inputId)).toBe(false);
    await dm.setDm("on");
    expect(await owedFor(inputId)).toEqual([]);
  });

  test("an input whose mirror is already on its way is left as it is", async () => {
    const dm = await dmOf({});
    const inputId = await dm.input(await dm.topic(null));
    await client.query(
      "INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, input_id, correlation_id) VALUES ($1, $2, $3, $4, $5, 'input_mirror', 'D0ADA', '', '{\"text\":\"hello\"}', $6, $7, $8)",
      [
        crypto.randomUUID(),
        dm.workspaceId,
        dm.agentId,
        crypto.randomUUID(),
        dm.installationId,
        `input_mirror:${inputId}`,
        inputId,
        crypto.randomUUID(),
      ],
    );
    expect(await dropInputMirror(db, inputId)).toBe(false);
    expect(await mirrorStateOf(inputId)).toBe("pending");
  });

  test("the rows held for its thread close with it, unsent", async () => {
    const dm = await dmOf({});
    const inputId = await dm.input(await dm.topic(null));
    const held = crypto.randomUUID();
    await client.query(
      "INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, held_for_input_id) VALUES ($1, $2, $3, $4, $5, 'failure_notice', 'D0ADA', '1.1', '{\"text\":\"later\"}', $6, $7)",
      [
        held,
        dm.workspaceId,
        dm.agentId,
        crypto.randomUUID(),
        dm.installationId,
        `held:${held}`,
        inputId,
      ],
    );
    expect(await dropInputMirror(db, inputId)).toBe(true);
    const [row] = (
      await client.query<{ status: string; error_code: string | null }>(
        "SELECT status, error_code FROM slack_outbox WHERE id = $1",
        [held],
      )
    ).rows;
    expect(row).toEqual({ status: "failed", error_code: "input_unplaced" });
  });
});

const slackIdOf = () => `U${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
const revokeInstall = (installationId: string) =>
  client.query(
    "UPDATE slack_installations SET status = 'revoked', revoked_at = now() WHERE id = $1",
    [installationId],
  );
const unlink = (userId: string) =>
  client.query(
    "UPDATE linked_accounts SET status = 'revoked', revoked_at = now(), revoked_reason = 'unlinked' WHERE user_id = $1",
    [userId],
  );

describe("whose DM a web DM message goes to", () => {
  test("another person's message in someone's DM opens no DM, though they are linked in its team", async () => {
    const dm = await dmOf({});
    const other = crypto.randomUUID();
    await dm.linked(other, slackIdOf());
    const inputId = await dm.input(await dm.topic(null), other);
    expect(await owedFor(inputId)).toEqual([]);
  });

  test("an install revoked after the message came in carries nothing of it, even into a placed topic", async () => {
    const dm = await dmOf({});
    await dm.topic({ channelId: "D0REVOKED", threadTs: "1700000000.000300" });
    const inputId = await dm.input(await dm.topic(null));
    await revokeInstall(dm.installationId);
    expect(await owedFor(inputId)).toEqual([]);
  });

  test("once the person links another Slack account, a topic placed for the one before is not their DM: theirs is opened", async () => {
    const dm = await dmOf({});
    const before = await dm.topic({
      channelId: "D0OLDACCOUNT",
      threadTs: "1700000000.000400",
    });
    await client.query(
      "UPDATE conversation_topics SET created_at = created_at - interval '1 minute' WHERE id = $1",
      [before],
    );
    await unlink(dm.personId);
    const current = slackIdOf();
    await dm.linked(dm.personId, current);
    const inputId = await dm.input(await dm.topic(null));
    expect(await owedFor(inputId)).toEqual([
      expect.objectContaining({ place: "open_dm", dmUserId: current }),
    ]);
  });

  test("relinked to another Slack account, a message in the very topic placed for the one before skips that topic's thread: the DM is opened for the one now, or its placed DM taken", async () => {
    const dm = await dmOf({});
    const before = await dm.topic({
      channelId: "D0OLDACCOUNT",
      threadTs: "1700000000.000500",
    });
    // Placed under the link before, which is older still.
    await client.query(
      "UPDATE conversation_topics SET created_at = created_at - interval '1 minute' WHERE id = $1",
      [before],
    );
    await client.query(
      "UPDATE linked_accounts SET created_at = created_at - interval '2 minutes' WHERE user_id = $1",
      [dm.personId],
    );
    const still = await dm.input(before);
    expect(await owedFor(still)).toEqual([
      expect.objectContaining({
        place: "known",
        channelId: "D0OLDACCOUNT",
        threadTs: "1700000000.000500",
      }),
    ]);
    await client.query("DELETE FROM conversation_inputs WHERE id = $1", [
      still,
    ]);
    await unlink(dm.personId);
    const current = slackIdOf();
    await dm.linked(dm.personId, current);
    const inputId = await dm.input(before);
    expect(await owedFor(inputId)).toEqual([
      expect.objectContaining({ place: "open_dm", dmUserId: current }),
    ]);
    await dm.topic({
      channelId: "D0NEWACCOUNT",
      threadTs: "1700000000.000600",
    });
    expect(await owedFor(inputId)).toEqual([
      expect.objectContaining({
        place: "known",
        channelId: "D0NEWACCOUNT",
        threadTs: "",
        senderSlackUserId: current,
      }),
    ]);
  });
});

describe("a DM topic is the person's own thread by when Slack placed it, not when it was made", () => {
  /** A Slack ts this many seconds from now, on Slack's whole-second clock. */
  const tsIn = (seconds: number) =>
    `${Math.floor(Date.now() / 1000) + seconds}.000100`;
  const madeADayAgo = (topicId: string) =>
    client.query(
      "UPDATE conversation_topics SET created_at = now() - interval '1 day' WHERE id = $1",
      [topicId],
    );

  test("G4: relinked to another Slack account, a message in the topic placed for the one before never goes to that account's D channel", async () => {
    const dm = await dmOf({});
    const before = await dm.topic({
      channelId: "D0OLDCHAN",
      threadTs: tsIn(-3600),
    });
    await madeADayAgo(before);
    await client.query(
      "UPDATE linked_accounts SET created_at = now() - interval '2 days' WHERE user_id = $1",
      [dm.personId],
    );
    await unlink(dm.personId);
    const current = slackIdOf();
    await dm.linked(dm.personId, current);
    const inputId = await dm.input(before);
    expect(await owedFor(inputId)).toEqual([
      expect.objectContaining({ place: "open_dm", dmUserId: current }),
    ]);
  });

  test("G5: a topic made on the web before the first link and placed after it goes to its thread, with no im:write", async () => {
    const dm = await dmOf({ scopes: ["chat:write"], linkedTeam: null });
    const threadTs = tsIn(1);
    const topicId = await dm.topic({ channelId: "D0NEWCHAN", threadTs });
    await madeADayAgo(topicId);
    await dm.linked(dm.personId, dm.slackUserId);
    const inputId = await dm.input(topicId);
    expect(await owedFor(inputId)).toEqual([
      expect.objectContaining({
        place: "known",
        channelId: "D0NEWCHAN",
        threadTs,
        senderSlackUserId: dm.slackUserId,
      }),
    ]);
  });

  test("G6: a topic made on the web before the first link and placed after it goes to its thread with im:write too, not to the top of a DM opened again", async () => {
    const dm = await dmOf({ linkedTeam: null });
    const threadTs = tsIn(1);
    const topicId = await dm.topic({ channelId: "D0NEWCHAN", threadTs });
    await madeADayAgo(topicId);
    await dm.linked(dm.personId, dm.slackUserId);
    const inputId = await dm.input(topicId);
    expect(await owedFor(inputId)).toEqual([
      expect.objectContaining({
        place: "known",
        channelId: "D0NEWCHAN",
        threadTs,
        senderSlackUserId: dm.slackUserId,
      }),
    ]);
  });

  test("a new topic's message goes to the top of the D channel a topic made before the link and placed after it names", async () => {
    const dm = await dmOf({ linkedTeam: null });
    const placed = await dm.topic({
      channelId: "D0NEWCHAN",
      threadTs: tsIn(1),
    });
    await madeADayAgo(placed);
    await dm.linked(dm.personId, dm.slackUserId);
    const inputId = await dm.input(await dm.topic(null));
    expect(await owedFor(inputId)).toEqual([
      expect.objectContaining({
        place: "known",
        channelId: "D0NEWCHAN",
        threadTs: "",
        senderSlackUserId: dm.slackUserId,
      }),
    ]);
  });
});

test("a late mirror post restores an unconfirmed input and a later failure cannot undo it", async () => {
  const dm = await dmOf({});
  const inputId = await dm.input(await dm.topic(null));
  const fail = () =>
    db.transaction((tx) => markMirrorUnconfirmed(tx, [inputId]));
  await fail();
  expect(await mirrorStateOf(inputId)).toBe("unconfirmed");

  const post = {
    workspaceId: dm.workspaceId,
    installationId: dm.installationId,
    inputId,
    channelId: "D0LATE",
    threadTs: "",
  };
  await db.transaction((tx) => mirrorPosted(tx, post, "1700000000.000300"));
  await fail();
  expect(await mirrorStateOf(inputId)).toBe("pending");
});

describe("a web input whose mirror never got on its way", () => {
  const HOLD_MS = 60 * 60_000;
  const receivedHoursAgo = (inputId: string) =>
    client.query(
      "UPDATE conversation_inputs SET received_at = now() - interval '2 hours' WHERE id = $1",
      [inputId],
    );
  const outbox = () => createPostgresSlackOutboxStore(db);

  test("received longer than the hold ago, it becomes unconfirmed and the pass no longer offers it; one received since, or one whose mirror is on its way, is left", async () => {
    const dm = await dmOf({});
    const overdue = await dm.input(await dm.topic(null));
    const recent = await dm.input(await dm.topic(null));
    const onItsWay = await dm.input(await dm.topic(null));
    await client.query(
      "INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, input_id, correlation_id) VALUES ($1, $2, $3, $4, $5, 'input_mirror', 'D0ADA', '', '{\"text\":\"hello\"}', $6, $7, $8)",
      [
        crypto.randomUUID(),
        dm.workspaceId,
        dm.agentId,
        crypto.randomUUID(),
        dm.installationId,
        `input_mirror:${onItsWay}`,
        onItsWay,
        crypto.randomUUID(),
      ],
    );
    await receivedHoursAgo(overdue);
    await receivedHoursAgo(onItsWay);
    await outbox().closeOverdueHeld(HOLD_MS);
    expect(await mirrorStateOf(overdue)).toBe("unconfirmed");
    expect(await owedFor(overdue)).toEqual([]);
    expect(await mirrorStateOf(recent)).toBe("pending");
    expect(await owedFor(recent)).toEqual([
      expect.objectContaining({ place: "open_dm" }),
    ]);
    expect(await mirrorStateOf(onItsWay)).toBe("pending");
  });

  test("one an install revoked, or a cut link, left with nowhere to go after it came in ends unconfirmed too, not pending for good", async () => {
    const revoked = await dmOf({});
    const left = await revoked.input(await revoked.topic(null));
    await revokeInstall(revoked.installationId);
    const cut = await dmOf({});
    const unlinked = await cut.input(await cut.topic(null));
    await unlink(cut.personId);
    for (const inputId of [left, unlinked]) {
      expect(await owedFor(inputId)).toEqual([]);
      await receivedHoursAgo(inputId);
    }
    await outbox().closeOverdueHeld(HOLD_MS);
    expect(await mirrorStateOf(left)).toBe("unconfirmed");
    expect(await mirrorStateOf(unlinked)).toBe("unconfirmed");
  });
});
