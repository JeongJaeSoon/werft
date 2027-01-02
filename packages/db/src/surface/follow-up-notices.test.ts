import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type BudgetMissed,
  budgetMissedSaid,
  type ConversationTopicId,
  type ConversationTurnId,
  conversationCallKeySchema,
  SLACK_NOTICE_MESSAGES,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type FollowUpArmInput,
  type FollowUpAskedBy,
  type FollowUpRecord,
  type FollowUpTurnWrite,
  type FollowUpWakeInput,
  hashConversationCallToken,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agentBudgetStands } from "../testing/agent-budget.ts";
import { endedConversationTurn } from "../testing/conversation-turn-ends.ts";
import {
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
  type FollowUpWorld,
  followUpArm,
  followUpArmInput,
  followUpDueSince,
  followUpHeld,
  followUpPlace,
  followUpThread,
  followUpTurn,
  followUpWorld,
} from "../testing/follow-ups.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import {
  createPostgresLateFollowUps,
  createPostgresToldFollowUps,
  followUpMissedKey,
} from "./follow-up-notices.ts";

const MINUTE = 60_000;
const THREAD_TS = "1700000000.000100";
const READ_TS = "1700000000.000150";
const NOTE = "check whether the pull request merged";

describe("what a thread hears of a reminder", () => {
  let client: PGlite;
  let db: Database;
  let world: FollowUpWorld;
  let topicId: ConversationTopicId;
  let bindingId: string;

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    world = await followUpWorld(db);
    topicId = await followUpThread(db, world, THREAD_TS);
    ({ bindingId } = await followUpPlace(db, world));
    await client.query(
      "UPDATE surface_bindings SET external_shared_at = now() WHERE id = $1",
      [bindingId],
    );
    await agentBudgetStands(db, world, "spent");
  }, 60_000);

  afterEach(async () => {
    await client.close();
  });

  /** A member who linked `U0MEMBER`, reading Werft in `locale`. */
  const member = async (
    locale: UserLocale | null,
  ): Promise<FollowUpAskedBy> => {
    const id = randomUUID();
    await client.query(
      "INSERT INTO users (id, email, display_name, locale) VALUES ($1, $2, 'person', $3)",
      [id, `${id}@example.invalid`, locale],
    );
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
      [world.workspaceId, id],
    );
    await client.query(
      `INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
         external_tenant, external_user_id, status, verified_via, verified_at)
       VALUES ($1, $2, $3, 'slack', $4, 'U0MEMBER', 'active', 'slack_oidc', now())`,
      [randomUUID(), world.workspaceId, id, FOLLOW_UP_TEAM],
    );
    return { kind: "user", id };
  };

  const turnWrite = (): FollowUpTurnWrite => {
    const turnId = randomUUID() as ConversationTurnId;
    return {
      turnId,
      tokenHash: hashConversationCallToken(randomUUID()),
      releaseId: null,
      connectionId: "conn-messages",
      path: "/v1/messages",
      model: "claude-haiku-4-5",
      maxTokens: 256,
      maxRequestBytes: 4_096,
      callKey: conversationCallKeySchema.parse(`${turnId}:m2`),
      ttlMs: 180_000,
    };
  };

  /** A due reminder `armedBy` set, a person's turn unless told. */
  async function due(
    overrides: Partial<Omit<FollowUpArmInput, "holder">> = {},
    armedBy?: ConversationTurnId,
  ): Promise<FollowUpRecord> {
    const turnId = armedBy ?? (await followUpTurn(db, world, topicId));
    await client.query(
      "UPDATE conversation_turns SET sources = $2::jsonb WHERE id = $1",
      [
        turnId,
        JSON.stringify({
          direct: [
            {
              team_id: FOLLOW_UP_TEAM,
              channel_id: FOLLOW_UP_CHANNEL,
              ts: READ_TS,
            },
          ],
          inherited: [],
        }),
      ],
    );
    const armed = await followUpArm(
      db,
      followUpArmInput(world, turnId, { note: NOTE, ...overrides }),
    );
    if (armed.outcome !== "armed") throw new Error(armed.outcome);
    await endedConversationTurn(db, {
      turnId,
      end: {
        state: "decided",
        decision: "no_reply",
        reason: null,
        answer: null,
      },
    });
    await followUpDueSince(db, armed.followUp.id, MINUTE);
    return armed.followUp;
  }

  const told = () => createPostgresToldFollowUps(db);
  const wake = (
    followUp: Pick<FollowUpRecord, "id">,
    overrides: Partial<FollowUpWakeInput> = {},
  ) =>
    told().wakeAtomic({
      id: followUp.id,
      workspaceId: world.workspaceId,
      attempt: 1,
      block: "budget_refused",
      asker: null,
      sharing: "internal",
      late: false,
      dryRun: false,
      turn: turnWrite(),
      claimMs: MINUTE,
      ...overrides,
    });

  const lines = async () =>
    (
      await client.query<{
        dedupe_key: string;
        channel_id: string;
        thread_ts: string;
        body: { text: string; tells: string; mention_user_ids?: string[] };
        sources: { direct: { ts: string }[] } | null;
      }>(
        "SELECT dedupe_key, channel_id, thread_ts, body, sources FROM slack_outbox WHERE workspace_id = $1 ORDER BY seq",
        [world.workspaceId],
      )
    ).rows;
  const textOf = async () => (await lines()).map(({ body }) => body.text);

  const said = (locale: UserLocale, missed: Partial<BudgetMissed> = {}) =>
    budgetMissedSaid(locale, {
      work: "reminder",
      name: NOTE,
      why: "spent",
      ...missed,
    }).text;

  /** A turn the reminder woke, whose call was refused as `permit` says. */
  async function refused(
    followUp: FollowUpRecord,
    permit: {
      refusal: string;
      by: string | null;
      reserve?: number;
      held?: boolean;
    },
    end: "no_decision" | "decided" = "no_decision",
  ) {
    const turn = turnWrite();
    expect(await wake(followUp, { block: null, turn })).toMatchObject({
      outcome: "issued",
    });
    await client.query(
      `UPDATE conversation_turn_permits SET refusal = $2, refused_by = $3,
         refused_reserve_cost_usd = $4, refused_budget_held = $5
       WHERE turn_id = $1`,
      [
        turn.turnId,
        permit.refusal,
        permit.by,
        permit.reserve ?? null,
        permit.held ?? null,
      ],
    );
    await endedConversationTurn(db, {
      turnId: turn.turnId,
      end:
        end === "decided"
          ? {
              state: "decided",
              decision: "no_reply",
              reason: null,
              answer: null,
            }
          : { state: "no_decision" },
    });
    return turn.turnId;
  }

  test.each(["ko", "en", "ja"] as const)(
    "one the budget did not take says so once in its thread, calling the one who asked alone, in the language they read Werft in: %s",
    async (locale) => {
      const followUp = await due({ askedBy: await member(locale) });
      await wake(followUp, { dryRun: true });
      expect(await textOf()).toEqual([]);
      expect(await wake(followUp)).toMatchObject({
        outcome: "dropped",
        reason: "budget_refused",
      });
      expect(await wake(followUp)).toEqual({ outcome: "gone" });
      const [line, ...more] = await lines();
      expect(more).toHaveLength(0);
      expect(line).toMatchObject({
        dedupe_key: followUpMissedKey(followUp.id),
        channel_id: FOLLOW_UP_CHANNEL,
        thread_ts: THREAD_TS,
        body: {
          tells: "budgetMissedReminder",
          text: `<@U0MEMBER> ${said(locale)}`,
          mention_user_ids: ["U0MEMBER"],
        },
      });
      // A post its words rest on, deleted before it goes, takes it back.
      expect(line?.sources?.direct.map(({ ts }) => ts)).toContain(READ_TS);
    },
  );

  test("one the agent set itself calls no one, and asks for it if it is still needed", async () => {
    const asked = await due();
    const turn = turnWrite();
    await wake(asked, { block: null, turn });
    const own = await due({}, turn.turnId);
    await wake(own);
    const [line, ...more] = await lines();
    expect(more).toHaveLength(0);
    expect(line?.body.mention_user_ids).toBeUndefined();
    expect(line?.body.text).toBe(said("en", { work: "own_reminder" }));
  });

  test.each([
    ["spent", "spent"],
    ["short", "short"],
    ["zero", "short"],
  ] as const)(
    "with the budget %s, it is said to be %s",
    async (stands, why) => {
      await agentBudgetStands(db, world, stands);
      await wake(await due());
      expect(await textOf()).toEqual([`<@U0ASKER> ${said("en", { why })}`]);
    },
  );

  test.each([
    [
      "all of the budget spent",
      { refusal: "budget", by: "budget" },
      "spent" as const,
    ],
    [
      "too little left for the call",
      { refusal: "budget", by: "budget", reserve: 2 },
      "short" as const,
    ],
    [
      "no budget by then",
      { refusal: "budget", by: "budget_zero" },
      "short" as const,
    ],
    [
      "what other calls hold",
      { refusal: "budget", by: "budget", reserve: 2, held: true },
      null,
    ],
    [
      "a model of unknown price",
      { refusal: "budget", by: "unknown_price_tokens" },
      null,
    ],
    ["a limit of the turn", { refusal: "turn_limit", by: null }, null],
  ])(
    "its call refused for %s: the thread is told when it is the month's budget alone",
    async (_why, permit, why) => {
      // The call is refused before the budget reads so.
      await agentBudgetStands(db, world, "nearly");
      const followUp = await due();
      const turnId = await refused(followUp, permit);
      const input = { id: followUp.id, turnId };
      expect(await told().wokenAtomic(input)).toBe(true);
      expect(await told().wokenAtomic(input)).toBe(false);
      expect(await textOf()).toEqual(
        why === null ? [] : [`<@U0ASKER> ${said("en", { why })}`],
      );
    },
  );

  test("a call refused on the way to an answer is not told of", async () => {
    const followUp = await due();
    const turnId = await refused(
      followUp,
      { refusal: "budget", by: "budget" },
      "decided",
    );
    expect(await told().wokenAtomic({ id: followUp.id, turnId })).toBe(true);
    expect(await textOf()).toEqual([]);
  });

  test.each([
    ["shared with another organization", "external_shared = true"],
    ["never heard not to be", "external_shared_at = NULL"],
  ])(
    "[보안] in a channel %s the budget is not spoken of",
    async (_how, binding) => {
      const followUp = await due();
      const turnId = await refused(followUp, {
        refusal: "budget",
        by: "budget",
      });
      await client.query(
        `UPDATE surface_bindings SET ${binding} WHERE id = $1`,
        [bindingId],
      );
      await told().wokenAtomic({ id: followUp.id, turnId });
      const text = await textOf();
      expect(text).toEqual([`<@U0ASKER> ${said("en", { why: "untold" })}`]);
      expect(text[0]).not.toMatch(/budget/i);
    },
  );

  test("[보안] one set by a turn that read another channel is told of without its name", async () => {
    const followUp = await due();
    await client.query(
      `INSERT INTO conversation_turn_channel_reads (turn_id, team_id,
         channel_id, channel_name, method, posts, read_at)
       VALUES ($1, $2, 'C0ELSEWHERE', 'elsewhere', 'history', 3, now())`,
      [followUp.armedTurnId, FOLLOW_UP_TEAM],
    );
    await wake(followUp);
    const text = await textOf();
    expect(text).toEqual([`<@U0ASKER> ${said("en", { name: null })}`]);
    expect(text[0]).not.toContain(NOTE);
  });

  test("nothing is said where the agent is no longer in the channel", async () => {
    const followUp = await due();
    await client.query(
      "UPDATE surface_bindings SET status = 'revoked', revoked_at = now() WHERE id = $1",
      [bindingId],
    );
    await wake(followUp);
    expect(await textOf()).toEqual([]);
  });

  /** Gives the agent a language of its own. */
  const fixedLanguage = async (language: UserLocale) => {
    const releaseId = await makeFixtureRelease(db, {
      workspaceId: world.workspaceId,
      card: { language },
    });
    // Lent from the fixture's agent: an agent takes a release of its own alone.
    await client.exec("SET session_replication_role = replica");
    await client.query(
      "UPDATE agents SET active_release_id = $2, activation_revision = 0 WHERE id = $1",
      [world.agentId, releaseId],
    );
    await client.query(
      "UPDATE agent_releases SET runtime_config_snapshot = runtime_config_snapshot || $2::jsonb WHERE id = $1",
      [releaseId, JSON.stringify({ language })],
    );
    await client.exec("SET session_replication_role = origin");
  };

  /** Has the thread told of each of the three ends a reminder may come to. */
  const threeLines = async (askedBy: FollowUpAskedBy) => {
    await due({ askedBy });
    await told().cancelAtomic({
      workspaceId: world.workspaceId,
      target: {
        agentId: world.agentId,
        topicId,
        asker: { askedBy, turnId: randomUUID() as ConversationTurnId },
      },
      by: { kind: "agent" },
    });
    const late = await due({ askedBy });
    await createPostgresLateFollowUps(db)(late, {
      attempt: 1,
      block: null,
      asker: null,
      sharing: "internal",
      dryRun: false,
      claimMs: MINUTE,
    });
    const turnId = await followUpTurn(db, world, topicId);
    const held = await followUpHeld(db, turnId);
    await told().armAtomic({
      ...followUpArmInput(world, turnId, { askedBy, hold: "thread_quiet" }),
      holder: held.holder,
    });
    await held.release();
    return (await textOf()).map((text) => text.replace(/^<@\w+> /, ""));
  };
  const threeIn = (locale: UserLocale) => {
    const messages = SLACK_NOTICE_MESSAGES[locale];
    return [
      messages.followUpCancelled,
      messages.followUpServerDown,
      messages.followUpHeldQuiet,
    ];
  };

  test.each(["ko", "en", "ja"] as const)(
    "turned off, passed while the server was down and waiting for a person's words are each said in the asker's language: %s",
    async (locale) => {
      expect(await threeLines(await member(locale))).toEqual(threeIn(locale));
    },
  );

  test("the agent's own language goes before the asker's", async () => {
    await fixedLanguage("ja");
    expect(await threeLines(await member("ko"))).toEqual(threeIn("ja"));
  });

  test.each(["a member with none set", "a person with no Werft account"])(
    "%s, whose language is not known, is told in English",
    async (who) => {
      const asker = who.startsWith("a member")
        ? await member(null)
        : { kind: "slack_user" as const, id: "U0ASKER" };
      expect(await threeLines(asker)).toEqual(threeIn("en"));
    },
  );
});
