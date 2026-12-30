// A turn may be handed an earlier request with its own message: of work that
// was not saved, or of a turn cut off before it. Once that request is deleted,
// what came of it goes, whichever turn made it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { TURN_RAN_LONG_REASON } from "@werft-ai/contracts";
import type { ChangedOutput } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionUnitOfWork,
  createWithheldFilesReader,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  checkpointOf,
  deliverTurn,
  finalizeTurn,
  testWorkerGateway,
} from "../testing/gateway.ts";
import { confirmExecutionGone } from "../testing/launches.ts";
import { claimLaunch, sampleAppCatalog } from "../testing/sessions.ts";
import {
  SECOND_TS,
  SLACK_CHANNEL,
  SLACK_TEAM,
  slackAcceptanceStage,
  slackOriginAt,
  slackReply,
  slackStart,
  THIRD_TS,
} from "../testing/slack-acceptance.ts";
import { TEST_MODEL } from "../testing/spec-pins.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";
import { withoutWithheldCalls } from "./withheld-files.ts";

const ASKED = "make the table";
const FOURTH_TS = "1792800000.000400";

let client: PGlite;
let db: Database;
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(() => client.close());

type Before = "its work not saved" | "cut off";

/**
 * The second request ends as `before` says, and a new worker takes the third,
 * which the platform cuts and carries on in turn 4. The fourth request is
 * turn 5. Each turn from the third on writes `out/<turn>.csv`.
 */
async function played(before: Before) {
  const stage = await slackAcceptanceStage(db);
  const work = createPostgresSessionUnitOfWork(db);
  let made: ChangedOutput[] = [];
  const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]), {
    checkpoints: {
      verify: async () => ({ status: "verified", changedOutputs: made }),
    },
  });
  const started = await work.acceptInputAtomic(slackStart(stage));
  if (started.outcome !== "accepted") throw new Error(started.outcome);
  const id = started.response.session_id;
  const reply = async (ts: string, message: string) => {
    const sent = await work.appendInputAtomic(
      slackReply(stage, id, {
        idempotencyKey: `${SLACK_TEAM}:${SLACK_CHANNEL}:${ts}`,
        origin: slackOriginAt(ts, {
          topic: { topicId: stage.topicId, engagement: "bound" },
        }),
        message,
      }),
    );
    expect(sent.outcome).toBe("accepted");
  };
  const worker = async () => {
    await db
      .update(schema.sessions)
      .set({ restoreRetryAt: null })
      .where(eq(schema.sessions.id, id));
    const { claimed, worker: at } = await claimLaunch(db, gateway, id, {
      workspace_restore: true,
      workspace_stale: true,
    });
    if (claimed.restore !== null) {
      await gateway.ready(at.principal, {
        ...at.scope,
        restored_revision: claimed.restore.revision,
      });
    }
    return at;
  };
  const writes = (turn: string) => {
    made = [{ path: `out/${turn}.csv`, sha256: null }];
  };
  const deleted = () =>
    createPostgresSlackSourceMarkStore(db).markDeleted({
      workspaceId: stage.workspaceId,
      teamId: SLACK_TEAM,
      channelId: SLACK_CHANNEL,
      ts: SECOND_TS,
      at: new Date(),
    });

  const first = await worker();
  await deliverTurn(gateway, first);
  await finalizeTurn(gateway, first, "1", 0);
  await reply(SECOND_TS, ASKED);
  await deliverTurn(gateway, first);
  if (before === "cut off") {
    // The engine had it by then: what it did left a trace.
    await db.execute(sql`UPDATE turns SET forward_allowed_at = now()
      WHERE session_id = ${id}::uuid AND sequence = 2`);
  } else await finalizeTurn(gateway, first, "2", null);
  await confirmExecutionGone(db, first.executionId);
  await reply(THIRD_TS, "go on");
  return { id, gateway, second: await worker(), reply, writes, deleted };
}

type Played = Awaited<ReturnType<typeof played>>;

/** Turns 3 to 5 are done; whether the third was told of the second. */
async function finished({ id, gateway, second, reply, writes }: Played) {
  const { input } = await gateway.nextInput(second.principal, second.scope);
  expect(input?.turn_id).toBe("3");
  writes("3");
  await gateway.finalize(second.principal, {
    ...second.scope,
    turn_id: "3",
    finalize_key: `${second.scope.attempt_id}:3`,
    final_source_sequence: 0,
    terminal: {
      status: "interrupted",
      reason: TURN_RAN_LONG_REASON,
      result: null,
      usage: null,
    },
    checkpoint: checkpointOf(id, 1),
  });
  expect(await deliverTurn(gateway, second)).toBe("4");
  writes("4");
  await finalizeTurn(gateway, second, "4", 2);
  await reply(FOURTH_TS, "something else");
  expect(await deliverTurn(gateway, second)).toBe("5");
  writes("5");
  await finalizeTurn(gateway, second, "5", 3);
  return input?.message.includes(ASKED);
}

/** Of turns 3 to 5: whose file, tool record and own message are not given. */
async function withheld(id: string) {
  const files = await createWithheldFilesReader(db).withheldFiles(id);
  const turns = [3, 4, 5];
  const call = (turn: number) =>
    ({
      event: "tool_use",
      data: {
        turn_id: String(turn),
        data: { name: "Write", input: { text: "row" }, tool_use_id: "t" },
      },
    }) as never;
  const calls = await Promise.all(
    turns.map(async (turn) =>
      JSON.stringify(await withoutWithheldCalls(db, id, [call(turn)])),
    ),
  );
  return {
    files: turns.filter((turn) => files.output(`out/${turn}.csv`) !== null),
    answers: turns.filter((turn) => files.turn(turn) !== null),
    calls: turns.filter((_, index) => !calls[index]?.includes("row")),
    messages: turns.filter((turn) => files.message(turn) !== null),
  };
}
const NOTHING = { files: [], answers: [], calls: [], messages: [] };
// Not the message of the turn that was told, nor a later request's own work.
const OF_THE_SECOND = {
  files: [3, 4],
  answers: [3, 4],
  calls: [3, 4],
  messages: [],
};

test.each<Before>(["its work not saved", "cut off"])(
  "[보안] a deleted request told with a later one takes what came of it there: %s",
  async (before) => {
    const scene = await played(before);
    expect(await finished(scene)).toBe(true);
    expect(await withheld(scene.id)).toEqual(NOTHING);
    await scene.deleted();
    expect(await withheld(scene.id)).toEqual(OF_THE_SECOND);
  },
);

test("[보안] the session's own record of unsaved work says which turn was told of it", async () => {
  const scene = await played("its work not saved");
  expect(await finished(scene)).toBe(true);
  // From here only the session names the work.
  await db.execute(sql`UPDATE turns SET quoted_after = NULL,
    quoted_through = NULL WHERE session_id = ${scene.id}::uuid`);
  expect(await withheld(scene.id)).toEqual(NOTHING);
  await scene.deleted();
  expect(await withheld(scene.id)).toEqual(OF_THE_SECOND);
});
