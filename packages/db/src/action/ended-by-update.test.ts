import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessionPushes, sessions, turns } from "../schema.ts";
import { endedByUpdateLine } from "./ended-by-update.ts";

const commit = randomBytes(20).toString("hex");
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

type Push = Partial<typeof sessionPushes.$inferInsert> & {
  /** Made by a `git push`, whose request has an id of its own. */
  own?: boolean;
};

/** What the second turn is told, the first handed out ten minutes ago. */
async function told(push: Push, sequence = 2): Promise<string | null> {
  const sessionId = randomUUID();
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: "owner",
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
  });
  await db.insert(turns).values(
    [minutesAgo(10), minutesAgo(1), null].map((deliveryStartedAt, index) => ({
      sessionId,
      sequence: index + 1,
      message: "push it",
      status: "completed" as const,
      deliveryStartedAt,
    })),
  );
  const { own, ...values } = push;
  const id = randomUUID();
  await db.insert(sessionPushes).values({
    id,
    ownerId: "owner",
    sessionId,
    requestId: own ? randomUUID() : id,
    actor: {},
    repositoryId: "app",
    ref: "refs/heads/fix/it",
    commit,
    state: "refused",
    reason: "server_updated",
    endedAt: minutesAgo(5),
    ...values,
  });
  return endedByUpdateLine(db, { sessionId, sequence });
}

test("the turn after an update hears what became of each push that waited, and what is left to do", async () => {
  const lines = async (push: Push) => (await told(push))?.split("\n");
  expect(await lines({})).toEqual([
    expect.stringContaining("Werft was updated"),
    "- app fix/it: it was not sent. If it is still wanted, push it with `git push`.",
  ]);
  const pushed = { state: "pushed" } as const;
  for (const [reason, left] of [
    ["pull_request_not_opened", "Its pull request was not opened"],
    ["pull_request_unknown", "Whether its pull request was opened"],
  ] as const) {
    const line = (await lines({ ...pushed, reason }))?.[1];
    expect(line).toContain(`commit ${commit} is on GitHub`);
    expect(line).toContain("do not push it again");
    expect(line).toContain(left);
  }
  const unknown = await lines({
    state: "sent",
    reason: null,
    sentAt: minutesAgo(5),
    endedAt: null,
  });
  expect(unknown?.[1]).toContain("`git ls-remote` before pushing it again");
});

test("a turn is told once: not of what the turn before it was handed out after", async () => {
  expect(await told({}, 2)).not.toBeNull();
  expect(await told({}, 3)).toBeNull();
  expect(await told({ endedAt: minutesAgo(20) }, 2)).toBeNull();
});

test("nothing is said of a push that went through, or of the session's own git push", async () => {
  expect(await told({ state: "pushed", reason: null })).toBeNull();
  expect(
    await told({
      own: true,
      state: "sent",
      reason: null,
      sentAt: minutesAgo(5),
      endedAt: null,
    }),
  ).toBeNull();
  expect(await told({ reason: "a rule of the branch" })).toBeNull();
});
