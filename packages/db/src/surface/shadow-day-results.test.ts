import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { createPostgresShadowDayResultStore } from "./shadow-day-results.ts";

let client: PGlite;
let db: Database;
let store: ReturnType<typeof createPostgresShadowDayResultStore>;

const WORKSPACE = randomUUID();
const OTHER_WORKSPACE = randomUUID();
const DAY_MS = 86_400_000;
const WITHIN_MS = 7 * DAY_MS;
const NOW = new Date("2026-12-22T09:00:00.000Z");
const STARTED = new Date("2026-12-20T09:00:00.000Z");
const ENDED = new Date("2026-12-21T09:00:00.000Z");
const INSTALL = randomUUID();
const OTHER_INSTALL = randomUUID();
/** The conversation of each `agent:channel` a test names. */
const conversations = new Map<string, string>();
/** The agent's day, to a person in the channels of `presentIn`; all by default. */
const dayOf = (
  agentId: string,
  presentIn: string[] = [...conversations.values()],
) => ({
  workspaceId: WORKSPACE,
  agentId,
  startedAt: STARTED,
  endedAt: ENDED,
  viewer: { userId: randomUUID(), agentIds: [agentId], presentIn },
});
const at = (offsetMs: number, from = STARTED) =>
  new Date(from.getTime() + offsetMs);

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows the store reads; foreign keys are not what is under test.
  await client.exec("SET session_replication_role = replica");
  conversations.clear();
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0DAY', 'T0DAY'), ($3, $2, 'A0OTHER', 'T0DAY')",
    [INSTALL, WORKSPACE, OTHER_INSTALL],
  );
  db = drizzle(client, { schema }) as unknown as Database;
  store = createPostgresShadowDayResultStore(db);
});

afterEach(async () => {
  await client.close();
});

let counter = 0;
async function agent(
  record: {
    started?: Date | null;
    ended?: Date | null;
    proactive?: boolean;
    rollout?: "off" | "shadow" | "on";
    deleted?: boolean;
    workspace?: string;
    name?: string;
  } = {},
) {
  counter += 1;
  const workspaceId = record.workspace ?? WORKSPACE;
  const id = await fixtureAgent(db, {
    id: randomUUID(),
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: `day-${counter}`,
    name: record.name ?? `agent ${counter}`,
    proactiveEnabled: record.proactive ?? true,
    conversationRollout: record.rollout ?? "on",
    shadowDayStartedAt: record.started === undefined ? STARTED : record.started,
    shadowDayEndedAt: record.ended === undefined ? ENDED : record.ended,
  });
  if (record.deleted) {
    await client.query(
      "UPDATE agents SET status = 'archived', deleted_at = now(), deleted_by = $2 WHERE id = $1",
      [id, randomUUID()],
    );
  }
  return id;
}

async function conversation(agentId: string, channel: string) {
  const known = conversations.get(`${agentId}:${channel}`);
  if (known !== undefined) return known;
  const id = randomUUID();
  conversations.set(`${agentId}:${channel}`, id);
  await client.query(
    `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
     VALUES ($1, $2, $3, 'channel', 'T0DAY', $4)`,
    [id, WORKSPACE, agentId, channel],
  );
  return id;
}

async function judgment(
  agentId: string,
  row: {
    judgedAt: Date;
    refs?: string[];
    decision?: "speak" | "quiet";
    outcome?: "judged" | "not_called" | "failed" | "voided" | null;
    channel?: string;
    target?: string;
    turnId?: string;
  },
) {
  const outcome = row.outcome === undefined ? "judged" : row.outcome;
  const voided = outcome === "voided";
  const refs = voided ? [] : (row.refs ?? ["100.000001"]);
  const decision =
    outcome === null || voided ? null : (row.decision ?? "quiet");
  let reason: string | null = null;
  if (outcome === "judged") {
    reason = decision === "speak" ? "needs_agent" : "human_conversation";
  } else if (outcome === "not_called") reason = "rate_limited";
  else if (outcome === "failed") reason = "timed_out";
  else if (voided) reason = "voided_by_delete";
  await client.query(
    `INSERT INTO conversation_judgments (id, workspace_id, agent_id,
      conversation_id, grade, slack_team_id, slack_channel_id, refs,
      prompt_version, outcome, decision, reason, judged_at, target_ts,
      rule_decision, rule_reason, turn_id)
     VALUES ($1, $2, $3, $4,
      CASE WHEN $7::text IS NULL THEN 'm1_engaged' ELSE 'buffer_m1' END,
      'T0DAY', $5, $6, 1, $7, $8, $9, $10, $11,
      CASE WHEN $7::text IS NULL THEN 'none' END,
      CASE WHEN $7::text IS NULL THEN 'stray_reply' END, $12)`,
    [
      randomUUID(),
      WORKSPACE,
      agentId,
      await conversation(agentId, row.channel ?? "C0PAYMENTS"),
      row.channel ?? "C0PAYMENTS",
      refs,
      outcome,
      decision,
      reason,
      outcome === null ? null : row.judgedAt,
      decision === "speak" ? (row.target ?? null) : null,
      row.turnId ?? null,
    ],
  );
}

async function binding(
  channel: string,
  kind: string,
  agentId: string,
  install = INSTALL,
) {
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
      installation_id, external_surface_id, surface_kind, mode, listen,
      ceiling_actions, ceiling_disclosure, status)
     VALUES ($1, $2, $3, 'slack', $4, $5, $6, 'on', 'free', '{}', 'full',
      'ready')`,
    [randomUUID(), WORKSPACE, agentId, install, channel, kind],
  );
}

describe("the agents whose first day is a result", () => {
  const listed = async (now = NOW) =>
    (
      await store.agents({ workspaceId: WORKSPACE, now, withinMs: WITHIN_MS })
    ).map((row) => row.name);

  test("an agent on and speaking first is listed with its day's two times, the latest end first", async () => {
    await agent({ name: "earlier", ended: at(-DAY_MS, ENDED) });
    await agent({ name: "later", ended: at(-1_000, NOW) });
    const [first] = await store.agents({
      workspaceId: WORKSPACE,
      now: NOW,
      withinMs: WITHIN_MS,
    });
    expect(first).toMatchObject({
      name: "later",
      startedAt: STARTED,
      endedAt: at(-1_000, NOW),
    });
    expect(await listed()).toEqual(["later", "earlier"]);
  });

  test("an agent whose day ended exactly 7 days ago is not listed, one millisecond less is", async () => {
    await agent({ name: "just in", ended: at(-WITHIN_MS + 1, NOW) });
    await agent({ name: "just out", ended: at(-WITHIN_MS, NOW) });
    expect(await listed()).toEqual(["just in"]);
  });

  test("an agent that does not speak first, is not on, has no record of a day, is deleted or is of another workspace is not listed", async () => {
    await agent({ name: "off", proactive: false });
    await agent({ name: "shadow", rollout: "shadow" });
    await agent({ name: "no record", started: null, ended: null });
    await agent({ name: "deleted", deleted: true });
    await agent({ name: "elsewhere", workspace: OTHER_WORKSPACE });
    await agent({ name: "shown" });
    expect(await listed()).toEqual(["shown"]);
  });
});

describe("what an agent judged in its day", () => {
  test("the day begins at its start and stops before its end: a judgment at the start is counted, one at the end is not", async () => {
    const id = await agent();
    await judgment(id, { judgedAt: at(-1) });
    await judgment(id, { judgedAt: STARTED });
    await judgment(id, { judgedAt: at(-1, ENDED) });
    await judgment(id, { judgedAt: ENDED });
    expect(await store.tally(dayOf(id))).toEqual({
      judged: 2,
      wouldSpeak: 0,
    });
  });

  test("a judgment that read three messages counts three, and one that spoke counts once as would speak", async () => {
    const id = await agent();
    await judgment(id, {
      judgedAt: at(1_000),
      refs: ["1.000001", "2.000001", "3.000001"],
      decision: "speak",
      target: "2.000001",
    });
    // One it did answer that day, in a thread it took part in.
    await judgment(id, {
      judgedAt: at(2_000),
      refs: ["4.000001", "5.000001"],
      decision: "speak",
      target: "5.000001",
      turnId: randomUUID(),
    });
    await judgment(id, { judgedAt: at(3_000) });
    expect(await store.tally(dayOf(id))).toEqual({
      judged: 6,
      wouldSpeak: 1,
    });
  });

  test("a voided record, one still waiting for its judge, another agent's and a judgment that was not called or failed are counted as the review counts them", async () => {
    const id = await agent();
    const other = await agent();
    await judgment(id, { judgedAt: at(1_000), outcome: "voided" });
    await judgment(id, { judgedAt: at(1_000), outcome: null });
    await judgment(other, { judgedAt: at(1_000) });
    await judgment(id, { judgedAt: at(1_000), outcome: "not_called" });
    await judgment(id, { judgedAt: at(1_000), outcome: "failed" });
    expect(await store.tally(dayOf(id))).toEqual({
      judged: 2,
      wouldSpeak: 0,
    });
  });

  test("an agent that heard nothing has zeroes", async () => {
    expect(await store.tally(dayOf(await agent()))).toEqual({
      judged: 0,
      wouldSpeak: 0,
    });
  });
});

describe("the messages it would have answered", () => {
  test("the latest speak judgments of the day, newest first, each with the message it answers", async () => {
    const id = await agent();
    await judgment(id, {
      judgedAt: at(1_000),
      decision: "speak",
      refs: ["1.000001", "2.000001"],
      target: "1.000001",
      channel: "C0PAYMENTS",
    });
    await judgment(id, {
      judgedAt: at(2_000),
      decision: "speak",
      refs: ["3.000001", "4.000001"],
      channel: "G0SECRET",
    });
    await judgment(id, { judgedAt: at(3_000), decision: "quiet" });
    await judgment(id, {
      judgedAt: at(4_000),
      decision: "speak",
      channel: "C0GONE",
    });
    await judgment(id, { judgedAt: ENDED, decision: "speak" });
    expect(await store.examples({ ...dayOf(id), limit: 3 })).toEqual([
      { channelId: "C0GONE", ts: "100.000001", judgedAt: at(4_000) },
      { channelId: "G0SECRET", ts: "4.000001", judgedAt: at(2_000) },
      { channelId: "C0PAYMENTS", ts: "1.000001", judgedAt: at(1_000) },
    ]);
    expect(await store.examples({ ...dayOf(id), limit: 1 })).toHaveLength(1);
  });

  test("a channel the reader may not see is in no example, takes no place in the limit and is in no count; another agent's binding tells the channel's kind too", async () => {
    const id = await agent();
    const other = await agent();
    await binding("C0PAYMENTS", "public_channel", id);
    await binding("C0TURNED", "public_channel", id);
    await binding("C0TURNED", "private_channel", other, OTHER_INSTALL);
    for (const [channel, minute] of [
      ["C0PAYMENTS", 1],
      ["C0TURNED", 2],
      ["C0UNBOUND", 3],
    ] as const) {
      await judgment(id, {
        judgedAt: at(minute * 60_000),
        decision: "speak",
        channel,
      });
    }
    const shown = async (...presentIn: string[]) => ({
      examples: (
        await store.examples({ ...dayOf(id, presentIn), limit: 1 })
      ).map((example) => example.channelId),
      tally: await store.tally(dayOf(id, presentIn)),
    });
    expect(await shown()).toEqual({
      examples: ["C0PAYMENTS"],
      tally: { judged: 1, wouldSpeak: 1 },
    });
    expect(await shown(await conversation(id, "C0TURNED"))).toEqual({
      examples: ["C0TURNED"],
      tally: { judged: 2, wouldSpeak: 2 },
    });
  });
});
