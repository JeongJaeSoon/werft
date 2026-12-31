// A request that was stopped before an engine had it goes with the next words
// of its session, only to be known: whoever sent it, from wherever, and as its
// message is now.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  SESSION_SCOPE_VALUES,
  scopesForRole,
  webSessionIdSchema,
} from "@werft-ai/contracts";
import { type Caller, callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationStore } from "../conversations/index.ts";
import {
  createPostgresSessionStops,
  createPostgresSessionUnitOfWork,
  createPostgresTurnInterrupts,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  EDITED_INPUT_LINE,
  LAST_TURN_STOPPED_LINE,
  NEW_REQUEST_LINE,
  NEXT_REQUEST_LINE,
} from "../sessions/cut-off-input.ts";
import { turnAskersOf } from "../sessions/index.ts";
import { createPostgresMessageFiles } from "../sessions/message-files.ts";
import { nextTurnOf } from "../sessions/next-turn.ts";
import { unstartedInputLines } from "../sessions/unstarted-request.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import { gatewayFailure, testWorkerGateway } from "../testing/gateway.ts";
import { idOf, person } from "../testing/people.ts";
import { claimLaunch, sampleAppCatalog } from "../testing/sessions.ts";
import {
  FIRST_TS,
  SLACK_CHANNEL,
  SLACK_TEAM,
  slackAcceptanceStage,
  slackOriginAt,
  slackReply,
  slackStart,
} from "../testing/slack-acceptance.ts";
import { TEST_MODEL } from "../testing/spec-pins.ts";
import { createPostgresSessionFiles } from "./session-files.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";
import { judgedTurnsOf } from "./withheld-files.ts";

let client: PGlite;
let db: Database;
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(() => client.close());

const PLACES = ["Slack", "a Slack DM", "web", "API"] as const;
type Place = (typeof PLACES)[number];

const [BY_PERSON, BY_PERSONS] = unstartedInputLines("a person stopped it");
/** The words of the next turn, told of one request before it. */
const toldOf = (asked: string, now: string, line = BY_PERSON) =>
  `${line}\n\n${asked}\n\n${NEW_REQUEST_LINE}\n\n${now}`;

/** The person, signed in to the console. */
function onTheWeb(
  workspaceId: string,
  userId: string,
  role: "member" | "owner" = "member",
): Caller {
  const caller = callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: workspaceId,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    randomUUID(),
  );
  if (!caller.actor) throw new Error("no actor");
  const webSessionId = webSessionIdSchema.parse(randomUUID());
  return { ...caller, actor: { ...caller.actor, webSessionId } };
}

/** A session begun there, whose first request is done. */
async function thread(begun: Place = "Slack") {
  const stage = await slackAcceptanceStage(db);
  const work = createPostgresSessionUnitOfWork(db);
  const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
  const web = onTheWeb(stage.workspaceId, stage.userId);

  const keyId = randomUUID();
  await db.insert(schema.apiKeys).values({
    id: keyId,
    keyHash: crypto.getRandomValues(new Uint8Array(32)),
    ownerId: stage.workspaceId,
    workspaceId: stage.workspaceId,
    kind: "personal",
    scopes: [...SESSION_SCOPE_VALUES],
    createdByUserId: stage.userId,
  });
  const api = callerFor(
    {
      kind: "api_key",
      id: keyId,
      owner_id: stage.workspaceId,
      workspace_id: stage.workspaceId,
      scopes: [...SESSION_SCOPE_VALUES],
    },
    { kind: "api" },
    randomUUID(),
    { creatorId: stage.userId, kind: "personal" },
  );
  const inDm = begun === "a Slack DM";
  const channel = inDm ? "D0A1" : SLACK_CHANNEL;
  const subject = {
    ...stage.caller.subject,
    surface: { kind: "slack" as const, channel_id: channel },
  };
  const callers = {
    ...{ Slack: stage.caller, web, API: api },
    "a Slack DM": { ...stage.caller, subject },
  };
  const conversations = createPostgresConversationStore(db);
  const conversationId = inDm
    ? (
        await conversations.findOrCreateConversation({
          kind: "dm",
          workspaceId: stage.workspaceId,
          agentId: stage.agentId,
          personUserId: stage.userId,
        })
      ).id
    : stage.conversationId;
  const topicId = inDm
    ? (
        await conversations.findOrCreateThreadTopic(conversationId, {
          teamId: SLACK_TEAM,
          channelId: channel,
          threadTs: FIRST_TS,
        })
      ).id
    : stage.topicId;
  const sentAt = (ts: string, engagement: "mention" | "bound") =>
    slackOriginAt(
      ts,
      { topic: { topicId, engagement } },
      { channel_id: channel },
    );

  const started =
    begun === "Slack" || inDm
      ? await work.acceptInputAtomic(
          slackStart(stage, {
            principal: callers[begun],
            callerSubject: callers[begun].subject,
            parentConversationId: conversationId,
            ...(inDm && { shareScope: "private" }),
            origin: sentAt(FIRST_TS, "mention"),
          }),
        )
      : await work.acceptInputAtomic({
          principal: callers[begun],
          idempotencyKey: randomUUID(),
          payloadHash: randomUUID(),
          channel: begun === "web" ? "web" : "api",
          repository: "none",
          agentReleaseId: stage.releaseId,
          model: TEST_MODEL,
          message: "write the notes",
          limits: { storageLimitBytes: 1e15 },
        });
  if (started.outcome !== "accepted") throw new Error(started.outcome);
  const id = started.response.session_id;
  const { worker } = await claimLaunch(db, gateway, id);

  /** The input the worker is handed, or null. */
  const takes = async () =>
    (await gateway.nextInput(worker.principal, worker.scope)).input ?? null;
  let saves = 0;
  const ends = async (
    turn: string,
    terminal: {
      status: "completed" | "interrupted" | "failed";
      reason: string | null;
    } = { status: "completed", reason: null },
  ) => {
    const before = terminal.reason?.endsWith("before_input") === true;
    await gateway.finalize(worker.principal, {
      ...worker.scope,
      turn_id: turn,
      finalize_key: `${worker.scope.attempt_id}:${turn}`,
      final_source_sequence: 0,
      terminal: { ...terminal, result: null, usage: null },
      checkpoint: before
        ? null
        : {
            revision: saves,
            manifest_ref: `manifests/${id}/${saves}`,
            manifest_sha256: "c".repeat(64),
          },
    });
    if (!before) saves += 1;
  };
  const tsOf = (nth: number) => FIRST_TS.replace(/100$/, `${nth}00`);
  let said = 1;
  const says = async (
    message: string,
    {
      from = "Slack",
      by,
      files,
    }: { from?: Place; by?: Caller; files?: string[] } = {},
  ) => {
    said += 1;
    const ts = tsOf(said);
    const { outcome } = await work.appendInputAtomic(
      from === "Slack" || from === "a Slack DM"
        ? slackReply(stage, id, {
            principal: callers[from],
            callerSubject: callers[from].subject,
            idempotencyKey: `${SLACK_TEAM}:${channel}:${ts}`,
            origin: sentAt(ts, "bound"),
            message,
          })
        : {
            principal: by ?? callers[from],
            sessionId: id,
            idempotencyKey: randomUUID(),
            payloadHash: randomUUID(),
            channel: from === "web" ? "web" : "api",
            message,
            ...(files && { files: { ids: files } }),
            limits: { storageLimitBytes: 1e15 },
          },
    );
    expect(outcome).toBe("accepted");
    return ts;
  };
  const interrupts = async (turn: number, by: Caller = web) => {
    const { outcome } = await createPostgresTurnInterrupts(db).interruptAtomic({
      principal: by,
      sessionId: id,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      targetTurnId: String(turn),
    });
    expect(outcome).toBe("accepted");
  };
  /** The two ways a person stops a request before an engine has it. */
  const stops = {
    "while it waited": async (from: Place = "Slack", restart = false) => {
      const { outcome } = await createPostgresSessionStops(db).cancelQueued({
        principal: callers[from],
        sessionId: id,
        idempotencyKey: randomUUID(),
        ...(restart && { restart }),
      });
      expect(outcome).toBe("cancelled");
    },
    "as its worker took it": async (from: Place = "web") => {
      const turn = (await takes())?.turn_id;
      if (turn === undefined) throw new Error("no input delivered");
      await interrupts(Number(turn), callers[from]);
      await ends(turn, {
        status: "interrupted",
        reason: "interrupted_before_input",
      });
    },
  };
  const marks = createPostgresSlackSourceMarkStore(db);
  const markOf = (ts: string, seconds = 0) => ({
    workspaceId: stage.workspaceId,
    teamId: SLACK_TEAM,
    channelId: SLACK_CHANNEL,
    ts,
    at: new Date(Date.now() + seconds * 1000),
  });
  const deletes = (ts: string) => marks.markDeleted(markOf(ts));
  /** Slack tells the agent's app of an edit of the message, `seconds` from now. */
  const edits = (
    ts: string,
    text: string | null,
    seconds = 0,
    by: string | null = `U${stage.linkedAccountId.slice(0, 8)}`,
  ) =>
    marks.markEdited(markOf(ts, seconds), text ?? undefined, undefined, {
      ...{ agentId: stage.agentId, by, text },
    });

  expect((await takes())?.turn_id).toBe("1");
  await ends("1");
  return {
    ...{ id, stage, web, api, takes, ends, says, interrupts, stops },
    ...{ deletes, edits },
  };
}
type Thread = Awaited<ReturnType<typeof thread>>;

const WAYS = ["while it waited", "as its worker took it"] as const;

describe.each([...PLACES])("a request sent from %s", (from) => {
  test.each([...WAYS])(
    "and stopped %s is told to the next, with why",
    async (way) => {
      const at = await thread(from);
      await at.says("make the table", { from });
      await at.stops[way](from);
      await at.says("go on with it", { from });
      const next = await at.takes();
      expect(next).toMatchObject({
        turn_id: "3",
        message: toldOf("make the table", "go on with it"),
      });
      // The same on a redelivery, and nothing of it after that.
      expect((await at.takes())?.message).toBe(next?.message ?? "");
      await at.ends("3");
      await at.says("and now?", { from });
      expect((await at.takes())?.message).toBe("and now?");
    },
  );
});

test("one a person stopped at work is the engine's still: the next is told who stopped it", async () => {
  const at = await thread();
  await at.says("make the table");
  expect((await at.takes())?.message).toBe("make the table");
  await at.interrupts(2);
  await at.ends("2", { status: "interrupted", reason: "interrupted" });
  await at.says("go on with it");
  expect((await at.takes())?.message).toBe(
    `${LAST_TURN_STOPPED_LINE}\n\ngo on with it`,
  );
});

test("several stopped one after another are told together, oldest first", async () => {
  const at = await thread();
  await at.says("make the table");
  await at.says("and the chart");
  await at.stops["while it waited"]();
  await at.says("then the notes");
  await at.stops["as its worker took it"]();
  await at.says("go on with it");
  expect((await at.takes())?.message).toBe(
    toldOf(
      ["make the table", "and the chart", "then the notes"].join(
        `\n\n${NEXT_REQUEST_LINE}\n\n`,
      ),
      "go on with it",
      BY_PERSONS,
    ),
  );
});

test("one whose time ran out before it began says so", async () => {
  const at = await thread();
  await at.says("make the table");
  await at.takes();
  await at.ends("2", { status: "failed", reason: "turn_timeout_before_input" });
  await at.says("go on with it");
  expect((await at.takes())?.message).toBe(
    toldOf(
      "make the table",
      "go on with it",
      unstartedInputLines("its time ran out before it began")[0],
    ),
  );
});

test("one from before the session was started over is not told", async () => {
  const at = await thread();
  await at.says("make the table");
  await at.stops["while it waited"]("Slack", true);
  await at.says("something new");
  const next = await nextTurnOf(db, at.id);
  expect(next?.turn.message).toBe("something new");
  expect(next?.prepended).toEqual([]);
});

test("[보안] one its person may ask for no more is not told", async () => {
  const at = await thread();
  await at.says("make the table");
  await at.stops["while it waited"]();
  await db
    .update(schema.turns)
    .set({ terminalReason: "permission_revoked" })
    .where(
      and(eq(schema.turns.sessionId, at.id), eq(schema.turns.sequence, 2)),
    );
  await at.says("go on with it");
  expect((await at.takes())?.message).toBe("go on with it");
});

test("one its person took back is not told", async () => {
  const at = await thread();
  await at.says("make the table");
  await at.stops["while it waited"]();
  await db
    .update(schema.sessionStops)
    .set({ takenOut: 2 })
    .where(eq(schema.sessionStops.sessionId, at.id));
  await at.says("go on with it");
  expect((await at.takes())?.message).toBe("go on with it");
});

test("one the platform went on with from an earlier turn is not told: nobody asked in its words", async () => {
  const at = await thread();
  await at.says("make the table", { from: "API" });
  await at.stops["while it waited"]("API");
  await db
    .update(schema.turns)
    .set({
      requesterAuth: sql`${schema.turns.requesterAuth}
        || '{"carried_from":{"turn":"1","reason":"boundary_stop"}}'::jsonb`,
    })
    .where(
      and(eq(schema.turns.sessionId, at.id), eq(schema.turns.sequence, 2)),
    );
  await at.says("go on with it");
  expect((await at.takes())?.message).toBe("go on with it");
});

describe("a message in Slack", () => {
  test("[보안] deleted once its request was stopped is not told, though the session has not heard of it yet", async () => {
    const at = await thread();
    const ts = await at.says("make the table");
    await at.stops["while it waited"]();
    await at.says("go on with it");
    // The mark commits before the sessions it stops are looked for.
    await db.insert(schema.deletedSources).values({
      workspaceId: at.stage.workspaceId,
      teamId: SLACK_TEAM,
      channelId: SLACK_CHANNEL,
      ts,
      deletedAt: new Date(),
    });
    expect((await at.takes())?.message).toBe("go on with it");
  });

  test("[보안] deleted once its request was stopped lets nothing more go on there", async () => {
    const at = await thread();
    const ts = await at.says("make the table");
    await at.stops["while it waited"]();
    await at.says("go on with it");
    await at.deletes(ts);
    expect(await gatewayFailure(at.takes())).toMatchObject({ status: 409 });
  });

  test("[보안] deleted after the next one was told of it takes what that one did with it", async () => {
    const at = await thread();
    const ts = await at.says("make the table");
    await at.stops["while it waited"]();
    await at.says("go on with it");
    await at.takes();
    await at.ends("3");
    expect((await judgedTurnsOf(db, at.id)).turns).toEqual(new Set());
    await at.deletes(ts);
    expect((await judgedTurnsOf(db, at.id)).turns).toEqual(new Set([2, 3]));
  });

  test.each(["before the stop", "after it"] as const)(
    "edited %s is told as it is now, by its latest edit",
    async (when) => {
      const at = await thread();
      const ts = await at.says("make the table");
      const edited = async () => {
        await at.edits(ts, "make the table in CSV", 20);
        // An older edit that comes late.
        await at.edits(ts, "make a table", 10);
      };
      if (when === "before the stop") await edited();
      await at.stops["while it waited"]();
      if (when === "after it") await edited();
      await at.says("go on with it");
      expect((await at.takes())?.message).toBe(
        toldOf("make the table in CSV", "go on with it"),
      );
    },
  );

  test("edited to no words, or by a version that kept none, is told to be edited alone", async () => {
    const at = await thread();
    const ts = await at.says("make the table");
    await at.stops["while it waited"]();
    await at.edits(ts, "make the table in CSV", 10);
    await at.edits(ts, null, 20);
    await at.says("go on with it");
    expect((await at.takes())?.message).toBe(
      `${EDITED_INPUT_LINE}\n\n${NEW_REQUEST_LINE}\n\ngo on with it`,
    );
  });

  test.each(["U0ANOTHER", null])(
    "[보안] edited by %p, who did not ask for it, is told to be edited alone",
    async (by) => {
      const at = await thread();
      const ts = await at.says("make the table");
      await at.stops["while it waited"]();
      await at.edits(ts, "make the table in CSV", 10, by);
      await at.says("go on with it");
      expect((await at.takes())?.message).toBe(
        `${EDITED_INPUT_LINE}\n\n${NEW_REQUEST_LINE}\n\ngo on with it`,
      );
    },
  );

  test("[보안] edited, of a request made of several, does not stand for them all", async () => {
    const at = await thread();
    const ts = await at.says("make the table\n\nand the chart");
    await db
      .update(schema.turns)
      .set({
        sources: sql`jsonb_set(${schema.turns.sources}, '{direct}',
          ${schema.turns.sources} -> 'direct' || ${JSON.stringify([
            { team_id: SLACK_TEAM, channel_id: SLACK_CHANNEL, ts: "1.000100" },
          ])}::jsonb)`,
      })
      .where(
        and(eq(schema.turns.sessionId, at.id), eq(schema.turns.sequence, 2)),
      );
    await at.stops["while it waited"]();
    await at.edits(ts, "make the table in CSV", 10);
    await at.says("go on with it");
    expect((await at.takes())?.message).toBe(
      `${EDITED_INPUT_LINE}\n\n${NEW_REQUEST_LINE}\n\ngo on with it`,
    );
  });

  test("edited once an engine had it keeps no edited words", async () => {
    const at = await thread();
    const ts = await at.says("make the table");
    await at.takes();
    await at.ends("2");
    await at.edits(ts, "make the table in CSV");
    const [turn] = await db
      .select({ edited: schema.turns.editedMessage })
      .from(schema.turns)
      .where(
        and(eq(schema.turns.sessionId, at.id), eq(schema.turns.sequence, 2)),
      );
    expect(turn).toEqual({ edited: null });
  });
});

/** Someone else inside the agent, who writes in the session on the web. */
async function another(at: Thread) {
  const { workspaceId } = at.stage;
  const userId = idOf(await person(db, workspaceId, "owner"));
  await joinFixtureTeam(db, workspaceId, userId);
  return onTheWeb(workspaceId, userId, "owner");
}

test("[보안] whoever asked for it counts with the next turn, before that is handed out and after", async () => {
  const at = await thread("web");
  await at.says("make the table", { from: "web" });
  await at.stops["while it waited"]("web");
  const other = await another(at);
  await at.says("go on with it", { from: "web", by: other });
  const both = new Set([idOf(at.web), idOf(other)]);
  const next = await nextTurnOf(db, at.id);
  expect(next?.prepended).toEqual([2]);
  const askers = async (prepended: readonly number[]) => {
    const asked = { sessionId: at.id, sequence: 3, prepended };
    return new Set((await turnAskersOf(db, asked)).askers);
  };
  expect(await askers(next?.prepended ?? [])).toEqual(both);
  await at.takes();
  expect(await askers([])).toEqual(both);
});

test("a file that came with it is given with the next turn", async () => {
  const at = await thread("web");
  const id = randomUUID().replaceAll("-", "");
  await createPostgresMessageFiles(db).add({
    id,
    workspaceId: at.stage.workspaceId,
    userId: idOf(at.web),
    name: "rows.csv",
    bytes: 3,
    sha256: "a".repeat(64),
  });
  await at.says("read this", { from: "web", files: [id] });
  await at.stops["while it waited"]("web");
  await at.says("go on with it", { from: "web" });
  expect((await at.takes())?.message).toContain("read this\n\n📎 rows.csv");
  const given = async () =>
    (await createPostgresSessionFiles(db).upToTurn(at.id, 3)).map(
      ({ name }) => name,
    );
  expect(await given()).toEqual(["rows.csv"]);
});

test("a turn told of it that was then lost gives it to the next as stopped, and not as work to finish", async () => {
  const at = await thread();
  await at.says("make the table");
  await at.stops["while it waited"]();
  await at.says("go on with it");
  await at.takes();
  await db.execute(sql`
    UPDATE turns SET status = 'failed', terminal_reason = 'storage_unavailable',
      ended_at = now() WHERE session_id = ${at.id}::uuid AND sequence = 3`);
  await db.execute(sql`
    DELETE FROM queue_messages WHERE session_id = ${at.id}::uuid`);
  await at.says("and now?");
  const told = (await at.takes())?.message ?? "";
  expect(told).toContain(
    "The request before this one was stopped by a person.",
  );
  expect(told).toContain("make the table");
  expect(told).not.toContain("Nothing of it was done");
});
