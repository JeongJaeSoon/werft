import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { type Database, noteFreshDatabase } from "@werft-ai/db";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  awaitRollout,
  cutTurnRetrySinceMain,
  type DeploymentRead,
  rolledOut,
} from "./cut-turn-retry-since.ts";

const DONE: DeploymentRead = {
  metadata: { generation: 4 },
  spec: { replicas: 2 },
  status: {
    observedGeneration: 4,
    replicas: 2,
    updatedReplicas: 2,
    availableReplicas: 2,
  },
};

describe("whether a Deployment has rolled out", () => {
  test("every replica updated and available, the newest spec seen: rolled out", () => {
    expect(rolledOut(DONE)).toBe(true);
  });

  test.each([
    [
      "the controller has not seen the newest spec",
      { ...DONE, status: { ...DONE.status, observedGeneration: 3 } },
    ],
    [
      "a replica is not updated yet",
      { ...DONE, status: { ...DONE.status, updatedReplicas: 1 } },
    ],
    [
      "a replica of the old spec is still there",
      { ...DONE, status: { ...DONE.status, replicas: 3 } },
    ],
    [
      "an updated replica is not available yet",
      { ...DONE, status: { ...DONE.status, availableReplicas: 1 } },
    ],
    ["no status was read", { metadata: { generation: 1 } }],
  ])("%s: not rolled out", (_name, read) => {
    expect(rolledOut(read as DeploymentRead)).toBe(false);
  });

  test("one scaled to none, whose status names no replica, has rolled out", () => {
    expect(
      rolledOut({
        metadata: { generation: 2 },
        spec: { replicas: 0 },
        status: { observedGeneration: 2 },
      }),
    ).toBe(true);
  });
});

/** A clock that `sleep` moves, and what was slept. */
function clock() {
  let at = 0;
  const slept: number[] = [];
  return {
    now: () => at,
    sleep: async (ms: number) => {
      slept.push(ms);
      at += ms;
    },
    slept,
  };
}

const ROLLOUT = {
  namespace: "werft",
  deployments: ["werft-api", "werft-scheduler"],
  waitMs: 20_000,
  graceMs: 30_000,
};

describe("waiting for the rollout", () => {
  test("once every Deployment has rolled out, it waits the old Pods' grace, then is done", async () => {
    const time = clock();
    let reads = 0;
    const waited = await awaitRollout({
      rollout: ROLLOUT,
      read: async (name) => {
        reads += 1;
        // The scheduler rolls out at the second check.
        return name === "werft-scheduler" && reads < 3
          ? { ...DONE, status: { ...DONE.status, updatedReplicas: 1 } }
          : DONE;
      },
      ...time,
      intervalMs: 5_000,
    });
    expect(waited).toEqual({ done: true });
    expect(time.slept).toEqual([5_000, 30_000]);
  });

  test("a rollout not over in time is not done, names what is pending, and waits no grace", async () => {
    const time = clock();
    const waited = await awaitRollout({
      rollout: ROLLOUT,
      read: async (name) =>
        name === "werft-api"
          ? DONE
          : { ...DONE, status: { ...DONE.status, availableReplicas: 1 } },
      ...time,
      intervalMs: 5_000,
    });
    expect(waited).toEqual({ done: false, pending: ["werft-scheduler"] });
    expect(time.slept).toEqual([5_000, 5_000, 5_000, 5_000]);
  });

  test("a Deployment not found, or not read, is pending", async () => {
    const time = clock();
    const waited = await awaitRollout({
      rollout: { ...ROLLOUT, waitMs: 0 },
      read: async (name) => {
        if (name === "werft-api") return null;
        throw new Error("403 Forbidden");
      },
      ...time,
    });
    expect(waited).toEqual({
      done: false,
      pending: ["werft-api", "werft-scheduler"],
    });
  });
});

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

/** The command, with the database and the cluster as given. */
async function run(
  argv: string[],
  read: (namespace: string, name: string) => Promise<DeploymentRead>,
  refusedOpens = 0,
) {
  const out: string[] = [];
  const err: string[] = [];
  const warned: string[] = [];
  const warnedFields: Record<string, unknown>[] = [];
  let opened = 0;
  const time = clock();
  const exit = await cutTurnRetrySinceMain(argv, {
    env: { DATABASE_URL: "postgres://unused" },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    async openDatabase() {
      opened += 1;
      if (opened <= refusedOpens) throw new Error("connection refused");
      return { db, close: async () => {} };
    },
    readDeployment: read,
    sleep: time.sleep,
    now: time.now,
    warn: (message, fields) => {
      warned.push(message);
      warnedFields.push(fields);
    },
  });
  return { exit, out, err, warned, warnedFields, opened, slept: time.slept };
}

async function written(key = "cut_turn_retry_since"): Promise<string | null> {
  const { rows } = await client.query<{ at: string }>(
    "SELECT value #>> '{}' AS at FROM installation_config WHERE key = $1",
    [key],
  );
  return rows[0]?.at ?? null;
}

const AFTER_ROLLOUT = [
  "--after-rollout",
  "--namespace",
  "werft",
  "--deployment",
  "werft-api",
  "--wait-seconds",
  "10",
  "--grace-seconds",
  "30",
];

describe("the cut-turn-retry-since command", () => {
  test("with no option, writes now and prints it", async () => {
    const ran = await run([], async () => DONE);
    const at = await written();
    expect(ran.exit).toBe(0);
    expect(at).toEqual(expect.any(String));
    const authors = await written("post_authors_since");
    expect(authors).toEqual(expect.any(String));
    const calls = await written("github_mentions_since");
    expect(calls).toEqual(expect.any(String));
    expect(ran.out).toEqual([
      JSON.stringify({
        cut_turn_retry_since: at,
        post_authors_since: authors,
        github_mentions_since: calls,
      }),
    ]);
  });

  test("ahead of an older release calls begin no more, once any being begun have their turn; run again it waits for none", async () => {
    await run([], async () => DONE);
    const at = await written();
    const ran = await run(["--before-older-release"], async () => DONE);
    expect(ran.exit).toBe(0);
    expect(await written("github_mentions_since")).toBeNull();
    expect(await written()).toBe(at);
    expect(ran.slept).toEqual([30_000]);
    expect(ran.out).toEqual([
      JSON.stringify({
        github_mentions_since: null,
        turns_withdrawn: 0,
        waits_ended: 0,
        sessions_at_work: [],
      }),
    ]);
    const again = await run(["--before-older-release"], async () => DONE);
    expect(again.slept).toEqual([]);
    expect(again.out).toEqual(ran.out);
  });

  test("--before-older-release with another option is refused", async () => {
    const ran = await run(
      ["--before-older-release", "--after-older-release"],
      async () => DONE,
    );
    expect(ran.exit).toBe(2);
    expect(ran.err[0]).toStartWith(
      "cut-turn-retry-since: --before-older-release takes no other option\n",
    );
  });

  test("on a database migrate found empty calls begin at once, and on another's not", async () => {
    await noteFreshDatabase(db, false);
    expect(await written("github_mentions_since")).toBeNull();
    await noteFreshDatabase(db, true);
    const at = await written("github_mentions_since");
    expect(at).toEqual(expect.any(String));
    await run([], async () => DONE);
    expect(await written("github_mentions_since")).toBe(at);
  });

  test("run again, it moves the first time and leaves the second as first written, unless told an older release ran since", async () => {
    await run([], async () => DONE);
    const first = {
      retry: await written(),
      authors: await written("post_authors_since"),
    };
    await run([], async () => DONE);
    expect(await written()).not.toBe(first.retry);
    expect(await written("post_authors_since")).toBe(first.authors);
    const again = await run(["--after-older-release"], async () => DONE);
    expect(again.exit).toBe(0);
    expect(await written("post_authors_since")).not.toBe(first.authors);
  });

  test("after the rollout and its grace, writes now", async () => {
    const ran = await run(AFTER_ROLLOUT, async () => DONE);
    expect(ran.exit).toBe(0);
    expect(ran.slept).toEqual([30_000]);
    expect(await written()).toEqual(expect.any(String));
  });

  test("the first rollout on a database migrate found empty waits no grace, and only that one", async () => {
    await noteFreshDatabase(db, true);
    const first = await run(AFTER_ROLLOUT, async () => DONE);
    expect(first.slept).toEqual([]);
    expect(await written()).toEqual(expect.any(String));
    const next = await run(AFTER_ROLLOUT, async () => DONE);
    expect(next.slept).toEqual([30_000]);
  });

  test("a first install tried again, or installed again on the database it left, waits the grace", async () => {
    await noteFreshDatabase(db, true);
    // Its migrate runs before the hook and finds the schema already there.
    await noteFreshDatabase(db, false);
    const ran = await run(AFTER_ROLLOUT, async () => DONE);
    expect(ran.slept).toEqual([30_000]);
  });

  test("a database that does not say whether this is the first rollout is waited for", async () => {
    await noteFreshDatabase(db, true);
    const ran = await run(AFTER_ROLLOUT, async () => DONE, 1);
    expect(ran.slept).toEqual([30_000]);
    expect(await written()).toEqual(expect.any(String));
  });

  test("a rollout not over in time writes nothing, says so in one line, and exits 0", async () => {
    const ran = await run(AFTER_ROLLOUT, async () => ({
      ...DONE,
      status: { ...DONE.status, updatedReplicas: 1 },
    }));
    expect(ran.exit).toBe(0);
    expect(ran.opened).toBe(0);
    expect(await written()).toBeNull();
    expect(await written("post_authors_since")).toBeNull();
    expect(await written("github_mentions_since")).toBeNull();
    expect(ran.out).toEqual([
      JSON.stringify({
        cut_turn_retry_since: null,
        post_authors_since: null,
        github_mentions_since: null,
        pending: ["werft-api"],
      }),
    ]);
    expect(ran.warned).toEqual([
      "Cut-off turns are not run again by themselves yet: the rollout was not over in time, so no time was written; run cut-turn-retry-since once it is",
    ]);
  });

  test("the control-hosts rolled out but the egress proxy not: nothing written, the line names the proxy", async () => {
    const ran = await run(
      [...AFTER_ROLLOUT, "--deployment", "werft-egress-proxy"],
      async (_namespace, name) =>
        name === "werft-egress-proxy"
          ? { ...DONE, status: { ...DONE.status, availableReplicas: 1 } }
          : DONE,
    );
    expect(ran.exit).toBe(0);
    expect(ran.opened).toBe(0);
    expect(await written()).toBeNull();
    expect(ran.warnedFields).toEqual([
      { namespace: "werft", pending: ["werft-egress-proxy"] },
    ]);
  });

  test("rollout options without --after-rollout are refused", async () => {
    const ran = await run(["--namespace", "werft"], async () => DONE);
    expect(ran.exit).toBe(2);
    expect(ran.err[0]).toStartWith(
      "cut-turn-retry-since: those options are for --after-rollout\n",
    );
    expect(await written()).toBeNull();
  });

  test("--after-rollout without a Deployment is refused", async () => {
    const ran = await run(
      ["--after-rollout", "--namespace", "werft"],
      async () => DONE,
    );
    expect(ran.exit).toBe(2);
    expect(ran.err[0]).toStartWith(
      "cut-turn-retry-since: --after-rollout needs --namespace and at least one --deployment\n",
    );
  });
});
