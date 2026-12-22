import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type LookAroundImportance,
  type LookAroundSource,
  slackNoticeText,
  type UserLocale,
} from "@werft-ai/contracts";
import type { ClaimedRoutine } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import {
  createPostgresLookAroundPosts,
  lookAroundCardText,
  lookAroundPostKey,
  lookAroundProposalKey,
} from "./look-around-posts.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

describe("what a look-around run proposed, in its routine's channel", () => {
  let client: PGlite;
  let db: Database;
  let world: RoutineWorld;

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    world = await routineWorld(db);
  }, 60_000);

  afterEach(async () => {
    await client.close();
  });

  const DAY = 86_400_000;
  const SOURCE: LookAroundSource = {
    id: "src-issues",
    kind: "issues",
    repositoryId: randomUUID(),
  };

  const startDue = ({ routine }: ClaimedRoutine) => ({
    start: routine.nextRunAt ?? Date.now(),
    skipped: null,
    nextRunAt: (routine.nextRunAt ?? Date.now()) + DAY,
  });

  /** A look-around routine's run, over unless told. */
  async function run(state: "ended" | "open" = "ended") {
    const store = createPostgresRoutineStore(db);
    const routine = await store.create(
      routineInput(world, { kind: "look_around", sources: [SOURCE] }),
    );
    const claim = await store.claim(startDue, { routineId: routine.id });
    if (claim?.run == null) throw new Error("no run");
    if (state === "ended") {
      await client.query(
        "UPDATE routine_runs SET state = 'ended', ended_at = now() WHERE id = $1",
        [claim.run.id],
      );
    }
    return { runId: claim.run.id, name: routine.name };
  }

  // Each proposal opens a millisecond after the one before, as it is posted.
  let made = 0;

  /** An open proposal of the run, or past its time when told. */
  async function proposal(
    runId: string,
    goal: string,
    expired = false,
    importance: LookAroundImportance | null = null,
  ) {
    const id = randomUUID();
    made += 1;
    await client.query(
      `INSERT INTO task_proposals (id, workspace_id, agent_id, source_kind,
         routine_run_id, target_key, draft, state, opened_at, expires_at,
         importance)
       VALUES ($1, $2, $3, 'look_around', $4, $5, $6, 'open',
         $7::timestamptz - interval '1 day', $7, $8)`,
      [
        id,
        world.workspaceId,
        world.agentId,
        runId,
        `issue:${id}`,
        { goal, doneWhen: `${goal} is done`, repository: null },
        new Date(Date.now() + (expired ? -60_000 : DAY) + made),
        importance,
      ],
    );
    return id;
  }

  const rows = async () =>
    (
      await client.query<{
        dedupe_key: string;
        kind: string;
        channel_id: string;
        thread_ts: string;
        body: { text: string; locale: UserLocale; proposal_id?: string };
      }>(
        "SELECT dedupe_key, kind, channel_id, thread_ts, body FROM slack_outbox WHERE kind LIKE 'look_around_%' ORDER BY seq",
      )
    ).rows;

  const post = () =>
    createPostgresLookAroundPosts(db, createPostgresSlackOutboxStore(db))(50);

  const draftOf = (goal: string) => ({
    goal,
    doneWhen: `${goal} is done`,
    repository: null,
  });

  test("a run's one proposal goes once to the top of the channel as its card, however often it is asked for", async () => {
    const { runId } = await run();
    const id = await proposal(runId, "fix the flaky test");
    await post();
    await post();
    const [card, ...more] = await rows();
    expect(more).toEqual([]);
    const locale = card?.body.locale ?? "en";
    expect(card).toEqual({
      dedupe_key: lookAroundProposalKey(id),
      kind: "look_around_proposal",
      channel_id: "C1",
      thread_ts: "",
      body: {
        text: lookAroundCardText(locale, draftOf("fix the flaky test")),
        proposal_id: id,
        locale,
      },
    });
  });

  test("more than one go under one post listing them, and each card goes in its thread once Slack has the post", async () => {
    const { runId, name } = await run();
    const first = await proposal(runId, "fix the flaky test");
    const second = await proposal(runId, "close the stale issue");
    await post();
    await post();
    const [top, ...more] = await rows();
    expect(more).toEqual([]);
    const locale = top?.body.locale ?? "en";
    expect(top).toEqual({
      dedupe_key: lookAroundPostKey(runId),
      kind: "look_around_post",
      channel_id: "C1",
      thread_ts: "",
      body: {
        text: [
          slackNoticeText(locale, {
            message: "lookAroundPostHeading",
            count: 2,
          }).replaceAll("{name}", name),
          "",
          "1. fix the flaky test",
          "2. close the stale issue",
        ].join("\n"),
        locale,
      },
    });

    await client.query(
      "UPDATE slack_outbox SET status = 'sent', slack_ts = '100.000200' WHERE dedupe_key = $1",
      [lookAroundPostKey(runId)],
    );
    await post();
    await post();
    const cards = (await rows()).slice(1);
    expect(cards.map((card) => [card.dedupe_key, card.thread_ts])).toEqual([
      [lookAroundProposalKey(first), "100.000200"],
      [lookAroundProposalKey(second), "100.000200"],
    ]);
  });

  const sent = (key: string, ts: string) =>
    client.query(
      "UPDATE slack_outbox SET status = 'sent', slack_ts = $2 WHERE dedupe_key = $1",
      [key, ts],
    );

  test("a run's post lists the most important first, whenever each was proposed, and its cards go in its thread in that order", async () => {
    const { runId } = await run();
    const low = await proposal(runId, "tidy the readme", false, "low");
    const unsaid = await proposal(runId, "close the stale issue");
    const high = await proposal(runId, "fix the failing deploy", false, "high");
    const medium = await proposal(runId, "rename the flag", false, "medium");
    await post();
    const [top] = await rows();
    expect(top?.body.text.split("\n").slice(2)).toEqual([
      "1. fix the failing deploy",
      "2. close the stale issue",
      "3. rename the flag",
      "4. tidy the readme",
    ]);
    await sent(lookAroundPostKey(runId), "100.000200");
    await post();
    expect((await rows()).slice(1).map((card) => card.dedupe_key)).toEqual(
      [high, unsaid, medium, low].map(lookAroundProposalKey),
    );
  });

  test("nothing goes up for a run still open, a proposal past its time or no longer open, or a run's proposals while its post waits for Slack", async () => {
    const open = await run("open");
    await proposal(open.runId, "still looking");
    const over = await run();
    await proposal(over.runId, "too late", true);
    const withdrawn = await run();
    await client.query(
      "UPDATE task_proposals SET state = 'withdrawn', ended_at = now() WHERE id = $1",
      [await proposal(withdrawn.runId, "taken back")],
    );
    await post();
    expect(await rows()).toEqual([]);

    const waiting = await run();
    await proposal(waiting.runId, "one");
    await proposal(waiting.runId, "two");
    await post();
    await post();
    expect((await rows()).map((row) => row.kind)).toEqual(["look_around_post"]);
  });

  test("nothing goes up for an agent with no Slack app in the routine's install", async () => {
    const { runId } = await run();
    await proposal(runId, "fix the flaky test");
    await client.query("DELETE FROM slack_apps WHERE agent_id = $1", [
      world.agentId,
    ]);
    await post();
    expect(await rows()).toEqual([]);
  });
});
