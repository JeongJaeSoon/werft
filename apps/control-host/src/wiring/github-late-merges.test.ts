import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionId } from "@werft-ai/contracts";
import {
  type Database,
  githubMentionReads,
  githubMentions,
  githubWork,
  sessionOutcomes,
  sessionPushes,
  turns,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  MAIN,
  type MentionWorld,
  mentionWorld,
  SLUG,
} from "../testing/github-mentions.ts";
import { endLastTurn, runLastTurn } from "../testing/handoffs.ts";

// A merge a comment on GitHub asked for, done by the agent's tool: into which
// branch, and past an hour after the comment was written for which commits.

const PULL = 42;
const HOUR = 60 * 60_000;

let client: PGlite;
let db: Database;
let world: MentionWorld;
let teammate: Awaited<ReturnType<MentionWorld["writer"]>>;
let sessionId: SessionId;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client?.close();
});

beforeEach(async () => {
  await db.delete(githubMentions);
  await db.delete(githubWork);
  world = await mentionWorld(db);
  teammate = await world.writer();
  world.github.opens(PULL, teammate);
  await world.mayMerge();
  sessionId = await world.opened(teammate.caller, PULL);
  await endLastTurn(db, sessionId, "completed", { result: "It is open." });
  world.judges({
    outcome: "decided",
    decision: { tool: "route_to_task", asksChange: true },
  });
}, 60_000);

/** The comment is read, which notes the commit the pull request is on. */
async function asks() {
  world.github.comments(PULL, teammate, `@${SLUG} merge it once CI passes`);
  await world.read();
  return world.github.head();
}
async function runs() {
  await world.work();
  await world.confirm();
  await runLastTurn(db, sessionId);
}
/** Its turn ends, and what that waited for has the session at work again. */
async function wakes(more: object = {}) {
  const last = (await world.turnsOf(sessionId)).at(-1);
  if (last === undefined) throw new Error("no turn");
  await endLastTurn(db, sessionId, "completed", { result: "I wait for CI." });
  const {
    id: _,
    position: __,
    ...row
  } = last as typeof last & { position?: 1 };
  await db.insert(turns).values({
    ...row,
    sequence: last.sequence + 1,
    clientMessageId: randomUUID(),
    status: "queued",
    attemptId: null,
    startedAt: null,
    requesterAuth: {
      ...(last.requesterAuth as object),
      method: "wait",
      wait_id: randomUUID(),
      ...more,
    },
  } as typeof turns.$inferInsert);
  await runLastTurn(db, sessionId);
}
const merges = (sha = world.github.head(), meanwhile?: () => void) =>
  world.merges(teammate, sessionId, PULL, sha, meanwhile);

const TURNS = [
  [
    "begun past it",
    async () => {
      await world.ages(2 * HOUR);
      await runs();
    },
  ],
  [
    "begun within it, and at work for long",
    async () => {
      await runs();
      await world.ages(2 * HOUR);
    },
  ],
  [
    "woken past it",
    async () => {
      await runs();
      await world.ages(2 * HOUR);
      await wakes();
    },
  ],
] as const;

describe.each(TURNS)("in a turn %s", (_, comesTo) => {
  test("the commit it was asked for on is merged, and the request names it", async () => {
    const asked = await asks();
    await comesTo();
    expect(await merges()).toBe("merged");
    expect(world.github.merges).toEqual([asked]);
  });

  test("one that was pushed since is not, and GitHub is not asked", async () => {
    const asked = await asks();
    await comesTo();
    world.github.pushes();
    expect(await merges()).toBe("mention_late");
    expect(await merges(asked)).toBe("head_moved");
    expect(world.github.merges).toEqual([]);
  });
});

test("within the hour a commit pushed since is merged", async () => {
  await asks();
  await runs();
  const pushed = world.github.pushes();
  expect(await merges()).toBe("merged");
  expect(world.github.merges).toEqual([pushed]);
});

test("one pushed just as GitHub is asked is not merged", async () => {
  const asked = await asks();
  await world.ages(2 * HOUR);
  await runs();
  expect(await merges(asked, () => world.github.pushes())).toBe("head_moved");
  // The request named the commit it was for, which GitHub holds it to.
  expect(world.github.merges).toEqual([asked]);
});

test("one first read long after it was written has no commit to merge", async () => {
  const hoursAgo = (n: number) => new Date(Date.now() - n * HOUR);
  await db
    .update(githubMentionReads)
    .set({ startedAt: hoursAgo(3), commentsSince: hoursAgo(3) });
  world.github.comments(PULL, teammate, `@${SLUG} merge it`, {
    createdAt: hoursAgo(2),
  });
  await world.read();
  await runs();
  expect(await world.mentionsOf()).toMatchObject([
    { headSha: null, base: "main" },
  ]);
  expect(await merges()).toBe("mention_late");
});

describe.each([
  ["within the hour", 0],
  ["past it", 2 * HOUR],
])("into the branch it was to go into as it was read, %s", (_, ms) => {
  /** As one that someone else opened, whose branch is on no record here. */
  const notOfIts = () =>
    db
      .delete(sessionOutcomes)
      .where(eq(sessionOutcomes.ownerId, world.workspaceId));
  const comes = async () => {
    await world.ages(ms);
    await runs();
  };

  test("it is merged", async () => {
    const asked = await asks();
    await notOfIts();
    await comes();
    expect(await world.mentionsOf()).toMatchObject([{ base: "main" }]);
    expect(await merges()).toBe("merged");
    expect(world.github.merges).toEqual([asked]);
  });

  test("into another one it is not", async () => {
    await asks();
    await notOfIts();
    await comes();
    world.github.retargets("release");
    expect(await merges()).toBe("mention_base_changed");
    expect(world.github.merges).toEqual([]);
  });

  test("nor where that branch is not known", async () => {
    await asks();
    await comes();
    await db.update(githubMentions).set({ base: null });
    expect(await merges()).toBe("mention_base_changed");
    expect(world.github.merges).toEqual([]);
  });

  test("one the session opened is held as it goes into another one", async () => {
    await asks();
    await comes();
    world.github.retargets("release");
    expect(await merges()).toBe("merge_blocked");
    expect(world.github.merges).toEqual([]);
  });
});

test("one read while GitHub did not say where it goes is not merged", async () => {
  world.github.failing.add("pulls");
  await asks();
  world.github.failing.delete("pulls");
  await runs();
  expect(await world.mentionsOf()).toMatchObject([
    { headSha: null, base: null },
  ]);
  expect(await merges()).toBe("mention_base_changed");
});

describe("with what the agent pushed for it since", () => {
  test("one push after another, across its turns, is merged", async () => {
    await asks();
    await runs();
    await world.pushes(sessionId);
    await wakes();
    const last = await world.pushes(sessionId);
    await world.ages(2 * HOUR);
    expect(await merges()).toBe("merged");
    expect(world.github.merges).toEqual([last]);
  });

  test("so is one push of several commits", async () => {
    const asked = await asks();
    await runs();
    const { commits } = world.github;
    await world.pushes(sessionId, commits(commits(commits(asked))));
    await world.ages(2 * HOUR);
    expect(await merges()).toBe("merged");
  });

  test("so is one that takes in the base branch", async () => {
    const asked = await asks();
    await runs();
    const { commits } = world.github;
    await world.pushes(sessionId, commits(commits(asked, MAIN)));
    await world.ages(2 * HOUR);
    expect(await merges()).toBe("merged");
  });

  /** What else came to be, each after a push of its own. */
  const ELSE: [string, (asked: string) => Promise<unknown>][] = [
    [
      "someone else's push among them",
      async () => {
        world.github.pushes();
        await world.pushes(sessionId);
      },
    ],
    ["someone else's push last", async () => world.github.pushes()],
    [
      "one of them not on record",
      async () => {
        await world.pushes(sessionId);
        const [second] = await db
          .select({ id: sessionPushes.id })
          .from(sessionPushes)
          .where(eq(sessionPushes.commit, world.github.head()));
        await world.pushes(sessionId);
        await db
          .delete(sessionPushes)
          .where(eq(sessionPushes.id, second?.id ?? ""));
      },
    ],
    [
      "one of them GitHub's answer to is not known",
      async () => {
        await world.pushes(sessionId, undefined, false);
        await world.pushes(sessionId);
      },
    ],
    [
      "one of them found refused later",
      async () => {
        await world.pushes(sessionId);
        await db
          .update(sessionPushes)
          .set({ laterAnswer: "refused" })
          .where(eq(sessionPushes.commit, world.github.head()));
      },
    ],
    [
      "one of them pushed to another repository",
      async () => {
        await world.pushes(sessionId);
        await db
          .update(sessionPushes)
          .set({ repositoryId: "docs-site" })
          .where(eq(sessionPushes.commit, world.github.head()));
      },
    ],
    [
      "another branch merged in",
      async () => {
        const { commits, head } = world.github;
        await world.pushes(sessionId, commits(head(), commits(MAIN)));
      },
    ],
    [
      "the commit it was asked for on gone",
      () => world.pushes(sessionId, world.github.commits(MAIN)),
    ],
    [
      "one of them taken back by the next",
      (asked) => world.pushes(sessionId, world.github.commits(asked)),
    ],
    [
      "one of a turn nobody asked for",
      async () => {
        await wakes({ unasked: true });
        await world.pushes(sessionId);
        await wakes({ unasked: undefined });
      },
    ],
  ];

  test.each(ELSE)("not with %s", async (_, comes) => {
    const asked = await asks();
    await runs();
    await world.pushes(sessionId);
    await comes(asked);
    await world.ages(2 * HOUR);
    expect(await merges()).toBe("mention_late");
    expect(world.github.merges).toEqual([]);
  });

  test("nor what it pushed for another comment", async () => {
    const asked = await asks();
    await runs();
    await world.pushes(sessionId);
    await endLastTurn(db, sessionId, "completed", { result: "Pushed." });
    await world.work();
    world.github.comments(PULL, teammate, `@${SLUG} merge it now`);
    await world.read();
    // As if this one had been read before that push.
    await db
      .update(githubMentions)
      .set({ headSha: asked })
      .where(eq(githubMentions.state, "received"));
    await runs();
    expect(await world.turnsOf(sessionId)).toHaveLength(3);
    await world.ages(2 * HOUR);
    expect(await merges()).toBe("mention_late");
  });
});
