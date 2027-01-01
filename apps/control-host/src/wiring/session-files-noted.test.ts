// What is in a file the session's store holds is noted before a turn is handed
// out for the message the file is attached to: a worker that has the file may
// copy it, then or in a later turn, without asking for it again.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { brandedSessionIdSchema } from "@werft-ai/contracts";
import {
  createPostgresSessionFiles,
  createPostgresSessionUnitOfWork,
  createPostgresSlackSourceMarkStore,
  createWithheldFilesReader,
  type Database,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  deliverTurn,
  finishTurn,
  testWorkerGateway,
} from "@werft-ai/db/testing/gateway";
import { claimLaunch } from "@werft-ai/db/testing/sessions";
import {
  SECOND_TS,
  SLACK_CHANNEL,
  SLACK_TEAM,
  slackAcceptanceStage,
  slackOriginAt,
  slackReply,
  slackStart,
  THIRD_TS,
} from "@werft-ai/db/testing/slack-acceptance";
import type { ChangedOutput } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { testCatalog } from "../testing/catalog.ts";
import { sessionFilesPrefix, wireSessionFiles } from "./session-files.ts";

const TABLE = new TextEncoder().encode("the table");
const COPY = {
  path: "out/copy.csv",
  sha256: createHash("sha256").update(TABLE).digest("hex"),
};
const OWN = { path: "out/own.csv", sha256: null };

let client: PGlite;
let db: Database;
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(() => client.close());

/** A session whose worker is in its first turn, and the store of its files. */
async function laid() {
  const stage = await slackAcceptanceStage(db);
  const work = createPostgresSessionUnitOfWork(db);
  const stored = new Map<string, Uint8Array>();
  const store = { down: false, unlisted: false, reads: 0 };
  const unused = {} as never;
  let made: ChangedOutput[] = [];
  const checkpoints = {
    verify: async () => ({
      status: "verified" as const,
      changedOutputs: made,
    }),
  };
  const sessionFiles = wireSessionFiles({
    files: createPostgresSessionFiles(db),
    objects: {
      list: async (prefix) => {
        if (store.unlisted) throw new Error("the store lists nothing");
        return [...stored.keys()].filter((key) => key.startsWith(prefix));
      },
      putImmutable: unused,
      stream: async (key) => {
        if (store.down) throw new Error("the store is down");
        store.reads += 1;
        return (async function* () {
          yield stored.get(key) ?? new Uint8Array();
        })();
      },
    },
    sent: { ofSession: async () => null, markStored: unused },
    thread: unused,
    apps: unused,
    secrets: unused,
    slack: { apiUrl: "https://slack.com/api" },
    logger: { warn: () => {} },
  });
  const gateway = testWorkerGateway(db, testCatalog(), {
    checkpoints,
    sessionFiles,
  });
  const started = await work.acceptInputAtomic(slackStart(stage));
  if (started.outcome !== "accepted") throw new Error(started.outcome);
  const id = started.response.session_id;
  const { worker } = await claimLaunch(db, gateway, id);
  await deliverTurn(gateway, worker);
  return {
    store,
    /** The post at SECOND_TS has a file, which the session's store holds. */
    async holdsFile() {
      await db.insert(schema.slackPostAuthors).values({
        workspaceId: stage.workspaceId,
        teamId: SLACK_TEAM,
        channelId: SLACK_CHANNEL,
        ts: SECOND_TS,
        authorKind: "slack_user",
        authorId: "U0ASKER",
        files: [{ id: "F2", name: "table.csv" }],
      });
      stored.set(`${sessionFilesPrefix(id)}F2.csv`, TABLE);
    },
    async asked(ts: string) {
      const sent = await work.appendInputAtomic(
        slackReply(stage, id, {
          idempotencyKey: `${SLACK_TEAM}:${SLACK_CHANNEL}:${ts}`,
          origin: slackOriginAt(ts, {
            topic: { topicId: stage.topicId, engagement: "bound" },
          }),
        }),
      );
      expect(sent.outcome).toBe("accepted");
    },
    next: () => deliverTurn(gateway, worker),
    /** What the worker is told of the file when it asks for it. */
    given: () => sessionFiles.store(brandedSessionIdSchema.parse(id), "F2"),
    /** Hands the turn out with nothing noted of the stored files. */
    nextUnnoted: () =>
      deliverTurn(
        testWorkerGateway(db, testCatalog(), { checkpoints }),
        worker,
      ),
    async ends(turn: string, outputs: ChangedOutput[] = []) {
      made = outputs;
      await finishTurn(gateway, worker, turn);
    },
    /** Of the copy and the turn's own file, those not given. */
    async withheld() {
      const files = await createWithheldFilesReader(db).withheldFiles(id);
      return [COPY.path, OWN.path].filter(
        (path) => files.output(path) !== null,
      );
    },
    deleted: () =>
      createPostgresSlackSourceMarkStore(db).markDeleted({
        workspaceId: stage.workspaceId,
        teamId: SLACK_TEAM,
        channelId: SLACK_CHANNEL,
        ts: SECOND_TS,
        at: new Date(),
      }),
  };
}

test("[보안] a stored file with no note is noted by the next turn, whose copy of it goes with its message", async () => {
  const scene = await laid();
  await scene.ends("1");
  await scene.holdsFile();
  await scene.asked(SECOND_TS);
  await scene.nextUnnoted();
  await scene.ends("2");
  expect(scene.store.reads).toBe(0);
  await scene.asked(THIRD_TS);
  expect(await scene.next()).toBe("3");
  await scene.ends("3", [COPY, OWN]);
  expect(await scene.withheld()).toEqual([]);
  await scene.deleted();
  expect(await scene.withheld()).toEqual([COPY.path]);
});

test.each(["down", "unlisted"] as const)(
  "[보안] a stored file that stays unread holds no turn back, and what may be a copy of it goes with its message: %s",
  async (how) => {
    const scene = await laid();
    await scene.ends("1");
    await scene.holdsFile();
    await scene.asked(SECOND_TS);
    await scene.nextUnnoted();
    await scene.ends("2");
    await scene.asked(THIRD_TS);
    scene.store[how] = true;
    const answers: string[] = [];
    while (answers.length < 20 && answers.at(-1) !== "turn 3") {
      answers.push(
        await scene.next().then(
          (turn) => `turn ${turn}`,
          () => "asked again",
        ),
      );
    }
    expect(answers).toEqual([...Array(4).fill("asked again"), "turn 3"]);
    await scene.ends("3", [COPY, OWN]);
    // Nor any turn after it, at the first try.
    await scene.asked("1792800000.000400");
    expect(await scene.next()).toBe("4");
    expect(await scene.withheld()).toEqual([]);
    await scene.deleted();
    expect(await scene.withheld()).toEqual([COPY.path, OWN.path]);
  },
);

test("[보안] a file unread at first is known once a worker is given it", async () => {
  const scene = await laid();
  await scene.ends("1");
  await scene.holdsFile();
  await scene.asked(SECOND_TS);
  scene.store.down = true;
  for (let asked = 0; asked < 4; asked += 1) {
    await expect(scene.next()).rejects.toThrow("the store is down");
  }
  expect(await scene.next()).toBe("2");
  scene.store.down = false;
  expect(await scene.given()).toMatchObject({ outcome: "stored" });
  await scene.ends("2");
  await scene.asked(THIRD_TS);
  expect(await scene.next()).toBe("3");
  await scene.ends("3", [COPY, OWN]);
  await scene.deleted();
  expect(await scene.withheld()).toEqual([COPY.path]);
});

test("[보안] a file first opened in the thread is noted, once, when its message asks for a turn", async () => {
  const scene = await laid();
  await scene.holdsFile();
  await scene.ends("1");
  await scene.asked(SECOND_TS);
  // The turn waits in line while the content cannot be noted.
  scene.store.down = true;
  await expect(scene.next()).rejects.toThrow("the store is down");
  scene.store.down = false;
  expect(await scene.next()).toBe("2");
  await scene.ends("2");
  await scene.asked(THIRD_TS);
  await scene.next();
  expect(scene.store.reads).toBe(1);
  await scene.ends("3", [COPY, OWN]);
  await scene.deleted();
  expect(await scene.withheld()).toEqual([COPY.path]);
});
