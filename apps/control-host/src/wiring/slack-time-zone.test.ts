import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  conversationRuntimeIdSchema,
  type RoutineLocalTime,
  type RoutineTimeZone,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  FOLLOW_UP_CHANNEL,
  followUpSession,
} from "@werft-ai/db/testing/follow-ups";
import { jsonResult, onPersonsClock } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { createTopicSessionsMoved } from "../api/api-metrics.ts";
import {
  followUpComesDue,
  followUpPass,
  followUpSet,
} from "../testing/follow-up-pass.ts";
import { type WokenTurnWorld, wokenTurnWorld } from "../testing/woken-turns.ts";
import { wireConversationReads } from "./conversation-repository-reads.ts";
import { type SlackTimeZoneDeps, turnClockNotes } from "./slack-time-zone.ts";
import { wireSlackTurns } from "./worker-turns.ts";

let client: Awaited<ReturnType<typeof migratedPGlite>>;
let w: WokenTurnWorld;
beforeAll(async () => {
  client = await migratedPGlite();
  w = await wokenTurnWorld(client);
}, 60_000);
afterAll(async () => {
  await client.close();
});

// 21:04 UTC on Saturday the 26th: Sunday the 27th in Tokyo.
const SATURDAY_NIGHT_UTC = new Date("2026-12-26T21:04:00.000Z");
const TOKYO = "It is now Sunday, 2026-12-27 06:04 (Asia/Tokyo).";
const UTC = "It is now Saturday, 2026-12-26 21:04 (UTC).";

/** Slack says `zone` of everyone, and whom it was asked about. */
function slack(zone: () => Promise<string | null>) {
  const asked: string[] = [];
  const botToken = randomBytes(8).toString("hex");
  const deps: SlackTimeZoneDeps = {
    db: w.db,
    appStore: {
      findForAgent: async () => ({
        installation: { status: "verified" },
        app: { status: "active" },
      }),
    } as never,
    secrets: () => ({ get: async () => botToken }) as never,
    slack: {
      timeZoneOf: async (_token: string, userId: string) => {
        asked.push(userId);
        return zone();
      },
    } as never,
    logger: w.logger,
  };
  return { deps, asked };
}
const notesOf = (deps: SlackTimeZoneDeps) =>
  turnClockNotes({ ...deps, now: () => SATURDAY_NIGHT_UTC, zoneWaitMs: 50 });

describe("turnClockNotes", () => {
  test("a turn a person called and one their reminder woke are both told the day of the person's Slack profile", async () => {
    const thread = await w.newThread();
    const { deps, asked } = slack(async () => "Asia/Tokyo");
    const notes = notesOf(deps);
    const { turnId } = await w.askedTurn(thread.topicId);
    expect(await notes.ofConversation(turnId)).toStartWith(TOKYO);
    // What the turn's search tells its days in.
    expect(await notes.zoneOfConversation(turnId)).toBe("Asia/Tokyo");
    await w.answered(turnId);

    const followUp = await followUpSet(w, thread);
    await followUpComesDue(w, followUp.id);
    await followUpPass(w);
    const { rows } = await client.query<{ woken_turn_id: string }>(
      "SELECT woken_turn_id FROM conversation_follow_ups WHERE id = $1",
      [followUp.id],
    );
    const woken = rows[0]?.woken_turn_id;
    if (woken == null) throw new Error("the reminder woke nothing");
    expect(await notes.ofConversation(woken)).toStartWith(TOKYO);
    expect(asked).toEqual(Array(3).fill(w.person.slackUserId));
  });

  test("a time a tool gives is told on the person's clock in a channel and in a one-to-one talk in Slack, and in UTC where Slack does not say", async () => {
    const at = "2026-12-26T21:04:00.000Z";
    const told = async (deps: SlackTimeZoneDeps, turnId: string) => {
      const { content } = await onPersonsClock(
        { call: async () => jsonResult({ started_at: at, id: "1" }) } as never,
        () => notesOf(deps).zoneOfConversation(turnId),
      ).call({}, {} as never);
      return JSON.parse(content[0]?.text ?? "");
    };
    const { topicId } = await w.newThread();
    const { turnId } = await w.askedTurn(topicId);
    const tokyo = { started_at: "2026-12-27 06:04 (Asia/Tokyo)", id: "1" };
    const { deps } = slack(async () => "Asia/Tokyo");
    expect(await told(deps, turnId)).toEqual(tokyo);
    await client.query(
      `UPDATE conversation_turns SET slack_subject = jsonb_set(
         slack_subject, '{subject,surface,channel_kind}', '"im"') WHERE id = $1`,
      [turnId],
    );
    expect(await told(deps, turnId)).toEqual(tokyo);
    expect(await told(slack(async () => null).deps, turnId)).toEqual({
      started_at: at,
      id: "1",
    });
    await w.answered(turnId);
  });

  test("a turn whose person's zone Slack does not say, refuses to say or is slow to say is told UTC, with the name of it", async () => {
    const { topicId } = await w.newThread();
    const { turnId } = await w.askedTurn(topicId);
    for (const zone of [
      async () => null,
      () => Promise.reject(new Error("ratelimited")),
      () => new Promise<never>(() => {}),
    ]) {
      expect(
        await notesOf(slack(zone).deps).ofConversation(turnId),
      ).toStartWith(UTC);
    }
    await w.answered(turnId);
  });

  test("a turn that cannot be read, or is not there, is told UTC and logged: it is never held back for its day", async () => {
    const { deps } = slack(async () => "Asia/Tokyo");
    const warned: [string, Record<string, unknown>][] = [];
    const notes = notesOf({
      ...deps,
      logger: { warn: (...line) => void warned.push(line) },
    });
    const sessionId = crypto.randomUUID();
    const turnId = crypto.randomUUID();
    expect(await notes.ofSession("not-a-session", "1")).toStartWith(UTC);
    expect(await notes.ofSession(sessionId, "7")).toStartWith(UTC);
    expect(await notes.ofConversation(turnId)).toStartWith(UTC);
    const notFound = "Turn not found for its time zone: told UTC";
    expect(warned).toEqual([
      [
        "Time zone of a turn not read",
        {
          session_id: "not-a-session",
          turn_id: "1",
          error: expect.any(String),
        },
      ],
      [notFound, { session_id: sessionId, turn_id: "7" }],
      [notFound, { turn_id: turnId }],
    ]);
  });

  test("the worker gateway tells a routine's run the time in the routine's zone, and asks Slack nothing", async () => {
    const { threadTs } = await w.newThread();
    const sessionId = await followUpSession(w.db, w.world, threadTs);
    const { id } = await schema.createPostgresRoutineStore(w.db).create({
      id: crypto.randomUUID(),
      workspaceId: w.world.workspaceId,
      agentId: w.world.agentId,
      createdByUserId: null,
      name: "morning report",
      instructions: "report on the day",
      schedule: { kind: "daily", time: "09:00" as RoutineLocalTime },
      timeZone: "America/Los_Angeles" as RoutineTimeZone,
      installationId: w.place.installationId,
      channelId: FOLLOW_UP_CHANNEL,
      threadTs: null,
      talk: null,
      runTokenMax: null,
      kind: "task",
      sources: null,
      nextRunAt: Date.now(),
    });
    // The turn's row id is not its sequence.
    await client.query("SELECT setval('turns_id_seq', 1000)");
    await w.db.insert(schema.turns).values({
      sessionId,
      sequence: 1,
      message: "what day is it",
      status: "queued",
      requesterKind: "routine",
      requesterId: id,
    });
    const { deps, asked } = slack(async () => "Asia/Tokyo");
    const { gateway } = wireSlackTurns(
      deps as Parameters<typeof wireSlackTurns>[0],
      { readOutputs: async () => null } as never,
      undefined,
    );
    expect(await gateway.clockNote(sessionId, "1")).toMatch(
      /^It is now .+ \(America\/Los_Angeles\)\. /,
    );
    expect(asked).toEqual([]);
  });

  test("a turn is handed to its runtime with the note, in both of the texts it may start from", async () => {
    const { topicId } = await w.newThread();
    const { turnId } = await w.askedTurn(topicId);
    const { deps } = slack(async () => "Asia/Tokyo");
    const { topicSessionChecks } = wireConversationReads(
      createTopicSessionsMoved(),
      {
        ...deps,
        catalog: { connections: {}, repositories: {} },
        store: { previousTurn: async () => null },
        sharing: { sharingOf: async () => "internal" },
        status: { version: "test" },
      } as unknown as Parameters<typeof wireConversationReads>[1],
    );
    const text = "what day is tomorrow";
    const out = await topicSessionChecks.handOut(
      {
        turn_id: turnId,
        scope: {
          workspace_id: w.world.workspaceId,
          agent_id: w.world.agentId,
          conversation_id: w.world.conversationId,
          topic_id: topicId,
        },
        input: { text },
        fresh_input: { text },
      } as Parameters<typeof topicSessionChecks.handOut>[0],
      conversationRuntimeIdSchema.parse(crypto.randomUUID()),
      true,
    );
    expect(out.input.text).toMatch(
      /^It is now .+\(Asia\/Tokyo\)\..+\n\nwhat day is tomorrow$/,
    );
    expect(out.fresh_input.text).toMatch(
      /It is now .+\(Asia\/Tokyo\)\..+\n\n\[now\] what day is tomorrow$/,
    );
    await w.answered(turnId);
  });
});
