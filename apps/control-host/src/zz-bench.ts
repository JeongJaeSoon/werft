// @ts-nocheck
// Throwaway: the same requests on a pool that keeps large statements and on one
// that does not, one after the other. Usage: bench.ts <scene> <url> [<pooler url>]
import { createHash, randomUUID } from "node:crypto";
import * as schema from "@werft-ai/db";
import { migrateDatabase } from "@werft-ai/db/migrate";
import { createEnforcedPool, measureWith } from "@werft-ai/db/pool";
import {
  fixtureTeam,
  joinFixtureTeam,
} from "@werft-ai/db/testing/fixture-team";
import { launchSession } from "@werft-ai/db/testing/launches";
import { fixtureSessionThread } from "@werft-ai/db/testing/session-thread";
import { TEST_MODEL } from "@werft-ai/db/testing/spec-pins";
import { createLogger } from "@werft-ai/observability";
import {
  callerFor,
  createReadingPolicy,
  createSessionService,
} from "@werft-ai/platform";
import { DEFAULT_AGENT_BUDGETS_SQL } from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client } from "pg";
import {
  testWorkerGateway,
  workerOf,
} from "../../../packages/db/src/testing/gateway.ts";
import { testCatalog } from "./testing/catalog.ts";
import { releaseIn, sessionReleases, TEST_OWNER } from "./testing/releases.ts";

const S = schema as any;
const [scene = "small", url = "", poolerUrl = ""] = process.argv.slice(2);
const size = Number(process.argv[5] ?? 1);
const quiet = createLogger({ sinks: [{ write() {} }] });
const timeouts = { connectMs: 5_000, statementMs: 60_000, queryMs: 90_000 };
const limits = {
  storageLimitBytes: 1e15,
  sessionCostLimitUsd: 1000,
  sessionTokenLimit: null,
};
const repositories = {
  "sample-app": { url: "https://git.invalid/agent/app.git", branch: "main" },
} as any;
const catalog = testCatalog({ repositories } as any) as any;
const scopes = ["sessions:read", "sessions:write", "sessions:control"];

// Slack is not asked: everybody is in every channel.
const channelMembers = new Proxy(
  {
    isMember: async () => true,
    membership: async () => "member",
    cachedMembership: async () => "member",
    answerMembership: async () => "member",
  } as any,
  {
    get: (known, name) =>
      known[name] ??
      (typeof name === "string" && name !== "then"
        ? (console.log("channelMembers is asked", name), undefined)
        : undefined),
  },
);

type Entry = { text: string; ms: number; values: unknown };
interface Side {
  name: string;
  pool: any;
  db: any;
  service: any;
  gateway: any;
  log: Entry[];
}

const told_ = new Set<string>();
const tops = new Map<string, number[]>();
let toldErrors = 0;
const told = (error: any, text: string) => {
  if (error && toldErrors++ < 5)
    console.log(
      "SQL error",
      error.code,
      error.message,
      String(text).replace(/\\s+/g, " ").slice(0, 200),
    );
};

/** The service over one pool, with each statement's time as the client sees it. */
function side(name: string, keepStatements: boolean, at = url, max = 1): Side {
  const pool = createEnforcedPool(
    at,
    quiet,
    "api",
    name === "seed"
      ? { ...timeouts, statementMs: 1_200_000, queryMs: 1_300_000 }
      : timeouts,
    {
      max,
      keepStatements,
    },
  ) as any;
  const made: Side = { name, pool, log: [] } as any;
  pool.on("connect", (client: any) => {
    const query = client.query.bind(client);
    client.query = (...args: any[]) => {
      const text = typeof args[0] === "string" ? args[0] : args[0]?.text;
      const values = Array.isArray(args[1]) ? args[1] : args[0]?.values;
      const started = performance.now();
      const done = () =>
        made.log.push({ text, ms: performance.now() - started, values });
      const last = args[args.length - 1];
      if (typeof last === "function") {
        args[args.length - 1] = (error: unknown, result: unknown) => {
          done();
          told(error, text);
          last(error, result);
        };
        return query(...args);
      }
      const answer = query(...args);
      answer?.then?.(done, (error: unknown) => {
        done();
        told(error, text);
      });
      return answer;
    };
  });
  made.db = drizzle(pool, { schema }) as any;
  made.gateway = testWorkerGateway(made.db, catalog, {
    pending: S.createPostgresWorkerPendingStore(made.db),
  } as any);
  made.service = createSessionService({
    place: { observe: async () => {} },
    authorization: ((policy: any) =>
      name.includes("asked once")
        ? policy
        : { ...policy, forOneRead: undefined })(
      createReadingPolicy({
        identity: S.createDatabaseIdentityReader(made.db),
        permissions: S.createPostgresPermissionStore(made.db),
        agents: S.createDatabaseAgentAuthority(made.db),
        slackGuests: S.createPostgresSlackGuestSetting(made.db),
        sessions: S.createPostgresSessionShareStore(made.db),
        channelMembers,
        conversations: S.createPostgresConversationAccess(made.db, {
          members: { subject: async () => ({}) },
          channelMembers,
        }),
        bindings: S.createPostgresSurfaceBindingStore(made.db),
        decisions: S.createPostgresDecisionLog(made.db),
        storageUnavailable: (e: any) => {
          if (!told_.has(e?.message)) {
            told_.add(e?.message);
            console.log("policy error", e?.stack?.slice(0, 700));
          }
          return false;
        },
      } as any),
    ),
    catalog,
    controls: S.createPostgresSessionControl(made.db),
    reader: S.createPostgresSessionReader(made.db),
    inputs: S.createPostgresSessionUnitOfWork(made.db),
    limits,
    releases: sessionReleases(made.db, catalog),
  } as any);
  return made;
}

const callerOf = (user: string) =>
  callerFor(
    {
      kind: "api_key",
      id: keys.get(user),
      owner_id: TEST_OWNER,
      workspace_id: TEST_OWNER,
      scopes,
    } as any,
    { kind: "api" } as any,
    randomUUID(),
    { creatorId: user, kind: "personal", issuerId: user } as any,
  );
const keys = new Map<string, string>();
const addUser = async (db: any, id = randomUUID()) => {
  await db
    .insert(S.users)
    .values({ id, email: `${id}@example.invalid`, displayName: "Member" });
  await db
    .insert(S.memberships)
    .values({ workspaceId: TEST_OWNER, userId: id, role: "member" });
  await joinFixtureTeam(db, TEST_OWNER, id);
  keys.set(id, randomUUID());
  await db.insert(S.apiKeys).values({
    id: keys.get(id),
    keyHash: createHash("sha256").update(randomUUID()).digest(),
    ownerId: TEST_OWNER,
    workspaceId: TEST_OWNER,
    scopes,
    kind: "personal",
    name: "bench",
    createdByUserId: id,
  });
  return id;
};
const start = async (
  on: Side,
  user: string,
  release: string,
  message = "hello",
) => {
  const accepted: any = await S.createPostgresSessionUnitOfWork(
    on.db,
  ).acceptInputAtomic({
    limits,
    principal: callerOf(user),
    idempotencyKey: randomUUID(),
    payloadHash: "hash",
    agentReleaseId: release,
    model: TEST_MODEL,
    repository: { id: "sample-app", ...repositories["sample-app"] },
    message,
  });
  if (accepted.outcome !== "accepted")
    throw new Error(JSON.stringify(accepted));
  return accepted.response.session_id as string;
};

// What each request took on each side.
const taken = new Map<
  string,
  { db: number; all: number; statements: number }[]
>();
async function timed<T>(
  what: string,
  on: Side,
  work: () => Promise<T>,
): Promise<T> {
  on.log = [];
  const started = performance.now();
  const answer = await work();
  if (
    scene === "skewed" &&
    on.name === "kept" &&
    /GET session|next input/.test(what)
  )
    for (const q of on.log) {
      const k = `${what} | ${q.text.replace(/\s+/g, " ").slice(0, 420)}`;
      const v = tops.get(k) ?? [0, 0];
      tops.set(k, [v[0] + q.ms, v[1] + 1]);
    }
  const all = performance.now() - started;
  const place = `${what} | ${on.name}`;
  if (!taken.has(place)) taken.set(place, []);
  taken.get(place)!.push({
    all,
    db: on.log.reduce((sum, { ms }) => sum + ms, 0),
    statements: on.log.length,
  });
  return answer;
}
const at = (values: number[], share: number) =>
  [...values].sort((a, b) => a - b)[
    Math.min(values.length - 1, Math.floor(values.length * share))
  ]!;
function report(skip = 0) {
  console.log(
    "| request | pool | n | statements | db median | db p95 | all median | all p95 |\n|---|---|---|---|---|---|---|---|",
  );
  for (const [place, runs] of [...taken].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const kept = runs.slice(skip);
    console.log(
      `| ${place} | ${kept.length} | ${at(
        kept.map((r) => r.statements),
        0.5,
      )} | ${[
        at(
          kept.map((r) => r.db),
          0.5,
        ),
        at(
          kept.map((r) => r.db),
          0.95,
        ),
        at(
          kept.map((r) => r.all),
          0.5,
        ),
        at(
          kept.map((r) => r.all),
          0.95,
        ),
      ]
        .map((v) => v.toFixed(1))
        .join(" | ")} |`,
    );
  }
  taken.clear();
}
async function memory(on: Side) {
  const { rows } =
    await on.pool.query(`SELECT count(*)::int AS statements, coalesce(sum(length(statement)), 0)::int AS chars, count(*) FILTER (WHERE generic_plans > 0)::int AS shared,
    (SELECT round(sum(total_bytes) / 1048576.0, 1) FROM pg_backend_memory_contexts)::float AS all_mb,
    (SELECT round(coalesce(sum(total_bytes), 0) / 1048576.0, 1) FROM pg_backend_memory_contexts WHERE name LIKE 'CachedPlan%')::float AS plans_mb FROM pg_prepared_statements`);
  console.log("memory", on.name, JSON.stringify(rows[0]));
}
async function setUp() {
  await migrateDatabase(url);
  const seed = side("seed", false);
  await seed.pool.query(DEFAULT_AGENT_BUDGETS_SQL);
  const release = await releaseIn(seed.db);
  await fixtureTeam(seed.db, TEST_OWNER);
  const user = await addUser(seed.db);
  return { seed, release, user };
}
const claim = async (on: Side, id: string, launch: any) => {
  const c: any = await on.gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      capabilities: { egress_start_bind: true },
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    },
  );
  void id;
  return workerOf(c, launch.executionId) as any;
};

/** Sessions that take turns: claim, input, GET, POST, finalize, one side then the other. */
async function turns(
  sides: Side[],
  seed: Side,
  user: string,
  release: string,
  sessions: number,
  each: number,
  label = "",
) {
  for (let i = 0; i < sessions; i++) {
    const first = sides[i % sides.length]!;
    const id = await start(seed, user, release);
    const launch = await launchSession(seed.db, { sessionId: id });
    const w = await timed(`${label}claim`, first, () =>
      claim(first, id, launch),
    );
    for (let turn = 1; turn <= each; turn++) {
      const on = sides[(i + turn) % sides.length]!;
      const next: any = await timed(
        `${label}${turn === 1 ? "first input" : "next input"}`,
        on,
        () => on.gateway.nextInput(w.principal, w.scope),
      );
      if (!next?.input) throw new Error(`no input ${turn}`);
      const turnId = next.input.turn_id;
      for (const s of turn % 2 ? sides : [...sides].reverse()) {
        await timed(`${label}GET session`, s, () =>
          s.service.getSession(callerOf(user), id),
        );
      }
      await timed(`${label}POST message`, on, () =>
        on.service.appendMessage(callerOf(user), id, {
          idempotencyKey: randomUUID(),
          body: { message: "again" },
        }),
      );
      if (turn > 1)
        await timed(`${label}events`, on, () =>
          on.gateway.appendEvents(w.principal, {
            ...w.scope,
            turn_id: turnId,
            batch_key: `a${turn}`,
            events: [
              {
                event: "assistant",
                data: {
                  type: "assistant",
                  message: { content: [{ type: "text", text: "hi" }] },
                },
                source_sequence: turn - 1,
                occurred_at: new Date().toISOString(),
              },
            ],
          }),
        );
      if (turn === each) break;
      const sha = createHash("sha256").update(`${id}:${turn}`).digest("hex");
      await timed(`${label}finalize`, on, () =>
        on.gateway.finalize(w.principal, {
          ...w.scope,
          turn_id: turnId,
          finalize_key: `${w.scope.attempt_id}:${turnId}`,
          final_source_sequence: turn - 1,
          terminal: {
            status: "completed",
            reason: null,
            result: null,
            usage: null,
          },
          checkpoint: {
            revision: turn - 1,
            manifest_ref: `manifests/${id}/${turn - 1}`,
            manifest_sha256: sha,
          },
        }),
      );
    }
  }
}

const { seed, release, user } = await setUp();
if (scene === "small") {
  const sides = [
    side("plain", false),
    side("kept", true),
    side("kept, asked once", true),
  ];
  await turns(sides, seed, user, release, Math.ceil(12 * size), 4, "warm-up ");
  taken.clear();
  await turns(sides, seed, user, release, Math.ceil(100 * size), 6);
  report();
  for (const s of sides) await memory(s);
  // What is left for asking the same thing once: statements a GET repeats to the letter with the same values.
  const kept = sides[1]!;
  const id = await start(seed, user, release);
  const repeats: number[] = [];
  const count: number[] = [];
  for (let i = 0; i < 60; i++) {
    kept.log = [];
    await kept.service.getSession(callerOf(user), id);
    const seen = new Set<string>();
    let ms = 0;
    let n = 0;
    if (i === 59) {
      const by = new Map<string, number[]>();
      for (const q of kept.log) {
        const k = q.text + JSON.stringify(q.values);
        by.set(k, [...(by.get(k) ?? []), q.ms]);
      }
      for (const [k, v] of by)
        if (v.length > 1)
          console.log(
            "REPEAT",
            v.length,
            v.map((x) => x.toFixed(2)).join(","),
            k.length,
            k.replace(/\s+/g, " ").slice(0, 260),
          );
    }
    for (const q of kept.log) {
      const k = q.text + JSON.stringify(q.values);
      if (seen.has(k)) {
        ms += q.ms;
        n++;
      }
      seen.add(k);
    }
    if (i >= 20) {
      repeats.push(ms);
      count.push(n);
    }
  }
  console.log(
    "GET repeats to the letter:",
    at(count, 0.5),
    "statements, median ms",
    at(repeats, 0.5).toFixed(2),
  );
  // Cold: the first GETs of a new connection.
  const cold: Record<string, number[][]> = { plain: [], kept: [] };
  for (let i = 0; i < Math.ceil(15 * size); i++)
    for (const [name, keep] of [
      ["plain", false],
      ["kept", true],
    ] as const) {
      const s = side(name, keep);
      const runs: number[] = [];
      for (let k = 0; k < 12; k++) {
        s.log = [];
        await s.service.getSession(callerOf(user), id);
        runs.push(s.log.reduce((a, q) => a + q.ms, 0));
      }
      cold[name]!.push(runs);
      await s.pool.end();
    }
  for (const [name, runs] of Object.entries(cold))
    console.log(
      "new connection, GET 1..12 median db ms",
      name,
      Array.from({ length: 12 }, (_, k) =>
        at(
          runs.map((r) => r[k]!),
          0.5,
        ).toFixed(0),
      ).join(" "),
    );
}

if (scene === "skewed") {
  const copies = Math.ceil(100_000 * size);
  const heavy = user;
  const light: string[] = [];
  for (let i = 0; i < 100; i++) light.push(await addUser(seed.db));
  const base = await start(seed, heavy, release);
  const { linkId } = await fixtureSessionThread(seed.db, base);
  const q = (text: string, values: unknown[] = []) =>
    seed.pool.query(text, values);
  await q("SET session_replication_role = replica");
  await q(
    `CREATE TABLE bench_copy AS SELECT n, gen_random_uuid() AS session_id, gen_random_uuid() AS link_id FROM generate_series(1, ${copies}) n`,
  );
  await q(
    `CREATE TABLE bench_place AS SELECT k, gen_random_uuid() AS id FROM generate_series(1, 501) k`,
  );
  await q(
    `INSERT INTO channel_contexts (id, workspace_id, team_id, channel_id) SELECT gen_random_uuid(), l.workspace_id, 'T1', 'C' || p.k FROM bench_place p, session_links l WHERE l.id = $1 ON CONFLICT DO NOTHING`,
    [linkId],
  );
  await q(
    `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id) SELECT p.id, l.workspace_id, l.agent_id, 'channel', 'T1', 'C' || p.k FROM bench_place p, session_links l WHERE l.id = $1`,
    [linkId],
  );
  await q(
    `INSERT INTO surface_bindings SELECT (jsonb_populate_record(NULL::surface_bindings, to_jsonb(b) || jsonb_build_object('id', gen_random_uuid(), 'external_surface_id', 'C' || p.k))).* FROM surface_bindings b, bench_place p WHERE b.external_surface_id = 'C1' AND p.k > 1`,
  );
  // 90 of 100 sessions are one person's; 80 of 100 have a thread, all but one in ten of those in one channel.
  await q(
    `INSERT INTO sessions SELECT (jsonb_populate_record(NULL::sessions, to_jsonb(s) || jsonb_build_object('id', c.session_id,
      'created_by_user_id', CASE WHEN n % 10 = 0 THEN ($2::uuid[])[1 + (n / 10) % 100] ELSE s.created_by_user_id END,
      'parent_conversation_id', CASE WHEN n % 5 = 0 THEN NULL ELSE (SELECT id FROM bench_place WHERE k = CASE WHEN n % 10 = 1 THEN 2 + n % 500 ELSE 1 END) END,
      'created_at', now() - n * interval '7 seconds'))).* FROM sessions s, bench_copy c WHERE s.id = $1`,
    [base, light],
  );
  await q(
    `INSERT INTO turns SELECT (jsonb_populate_record(NULL::turns, to_jsonb(u) || jsonb_build_object('session_id', c.session_id, 'status', 'completed', 'sequence', k,
      'id', nextval(pg_get_serial_sequence('turns', 'id'))))).* FROM turns u, bench_copy c, generate_series(1, 3) k WHERE u.session_id = $1`,
    [base],
  );
  await q(
    `INSERT INTO turns SELECT (jsonb_populate_record(NULL::turns, to_jsonb(u) || jsonb_build_object('session_id', (SELECT session_id FROM bench_copy WHERE n = 1), 'status', 'completed', 'sequence', k,
      'id', nextval(pg_get_serial_sequence('turns', 'id'))))).* FROM turns u, generate_series(4, ${Math.ceil(5_000 * size)}) k WHERE u.session_id = $1`,
    [base],
  );
  await q(
    `INSERT INTO session_links SELECT (jsonb_populate_record(NULL::session_links, to_jsonb(l) || jsonb_build_object('id', c.link_id, 'session_id', c.session_id, 'thread_id', c.n || '.000001',
      'channel_id', CASE WHEN n % 10 = 1 THEN 'C' || (2 + n % 500) ELSE 'C1' END, 'surface_ref', 'slack:T1:C1:' || c.n || '.000001'))).* FROM session_links l, bench_copy c WHERE l.id = $1 AND c.n % 5 <> 0`,
    [linkId],
  );
  console.log("rows are in", Math.round(performance.now() / 1000), "s");
  await q("SET session_replication_role = origin");
  await q("VACUUM ANALYZE");
  const pick = async (where: string) =>
    (
      await q(
        `SELECT session_id FROM bench_copy WHERE ${where} ORDER BY n LIMIT 12`,
      )
    ).rows.map((r: any) => r.session_id as string);
  const cases = {
    "one with 5,000 messages": { who: heavy, ids: await pick("n = 1") },
    "of the person with most": {
      who: heavy,
      ids: await pick("n % 10 IN (2, 3)"),
    },
    "of a person with few": {
      who: light[1]!,
      ids: await pick("n % 1000 = 10"),
    },
    "without a thread": { who: heavy, ids: await pick("n % 10 = 5") },
  };
  // Warmed by the ones with few on one side, by the one with most on the other: the shared plan is made for neither.
  const order = Object.entries(cases);
  for (const [warmth, warm] of [
    ["few first", [...order].reverse()],
    ["most first", order],
  ] as const) {
    const sides = [side("plain", false), side("kept", true)];
    for (const [, { who, ids }] of warm)
      for (let i = 0; i < 8; i++)
        for (const s of sides) {
          await s.service.getSession(callerOf(who), ids[i % ids.length]);
          await s.service.listSessions(callerOf(who), { limit: 50 });
        }
    for (let i = 0; i < Math.ceil(40 * size); i++)
      for (const [name, { who, ids }] of order)
        for (const s of i % 2 ? sides : [...sides].reverse()) {
          await timed(`${warmth}: GET, ${name}`, s, () =>
            s.service.getSession(callerOf(who), ids[i % ids.length]),
          );
          if (i % 2 === 0)
            await timed(`${warmth}: list, ${name}`, s, () =>
              s.service.listSessions(callerOf(who), { limit: 50 }),
            );
        }
    // POST on sessions that accept one.
    for (let i = 0; i < Math.ceil(20 * size); i++)
      for (const [name, { who, ids }] of order)
        for (const s of i % 2 ? sides : [...sides].reverse()) {
          await timed(`${warmth}: POST, ${name}`, s, () =>
            s.service.appendMessage(callerOf(who), ids[i % ids.length], {
              idempotencyKey: randomUUID(),
              body: { message: "again" },
            }),
          );
        }
    report();
    for (const s of sides) await memory(s);
    // Statement by statement: where the kept plan runs longer than one made for the values.
    const [plain, kept] = sides as [Side, Side];
    const worse: string[] = [];
    for (const [name, { who, ids }] of order)
      for (const [what, run] of [
        ["GET", (s: Side) => s.service.getSession(callerOf(who), ids[0])],
        [
          "list",
          (s: Side) => s.service.listSessions(callerOf(who), { limit: 50 }),
        ],
      ] as const) {
        const sums = new Map<Side, Map<string, number[]>>(
          sides.map((s) => [s, new Map()]),
        );
        for (let i = 0; i < 9; i++)
          for (const s of sides) {
            s.log = [];
            await run(s);
            const own = new Map<string, number>();
            for (const e of s.log)
              if (e.text.length >= 2_000)
                own.set(e.text, (own.get(e.text) ?? 0) + e.ms);
            for (const [t, ms] of own) {
              const m = sums.get(s)!;
              if (!m.has(t)) m.set(t, []);
              m.get(t)!.push(ms);
            }
          }
        for (const [t, ms] of sums.get(kept)!) {
          const before = at(sums.get(plain)!.get(t) ?? [0], 0.5);
          const after = at(ms, 0.5);
          if (after > before * 1.1 + 0.3)
            worse.push(
              `${what}, ${name}: ${before.toFixed(1)} -> ${after.toFixed(1)} ms (${t.length} chars) ${t.replace(/\s+/g, " ").slice(0, 90)}`,
            );
        }
      }
    console.log(
      `statements slower when kept (${warmth}):`,
      worse.length === 0 ? "none" : `\n${worse.join("\n")}`,
    );
    await turns(
      sides,
      seed,
      heavy,
      release,
      Math.ceil(20 * size),
      5,
      `${warmth}: `,
    );
    report();
    for (const s of sides) await s.pool.end();
  }
}

if (scene === "wide") {
  // Many requests at once on a pool past eight: who keeps statements, and how many.
  const max = size;
  const ways = {
    "none kept": [false, 200_000, 8],
    "8 connections keep": [true, 200_000, 8],
    "all keep a share": [true, Math.floor(1_600_000 / max), 1_000],
    "all keep 200,000": [true, 200_000, 1_000],
  } as const;
  const names = Object.keys(ways) as (keyof typeof ways)[];
  const totals = new Map<string, any[]>();
  for (let round = 0; round < 3; round++)
    for (const atOnce of [4, 12, max]) {
      const order = names.map((_, k) => names[(k + round) % names.length]!);
      for (const name of order) {
        const [keep, chars, connections] = ways[name];
        measureWith(chars, connections);
        const ids: string[] = [];
        for (let i = 0; i < atOnce; i++)
          ids.push(await start(seed, user, release));
        const s = side(`${name}, asked once`, keep, url, max);
        const took = { GET: [] as number[], POST: [] as number[] };
        let counting = false;
        const began = performance.now();
        let from = 0;
        const load = Promise.all(
          ids.map(async (id, k) => {
            for (let i = k; performance.now() - began < 6_000; i++) {
              const what = i % 4 === 3 ? "POST" : "GET";
              const t = performance.now();
              if (what === "GET")
                await s.service.getSession(callerOf(user), id);
              else
                await s.service.appendMessage(callerOf(user), id, {
                  idempotencyKey: randomUUID(),
                  body: { message: "again" },
                });
              if (counting) took[what].push(performance.now() - t);
            }
          }),
        );
        await Bun.sleep(2_500);
        counting = true;
        from = performance.now();
        await load;
        const seconds = (performance.now() - from) / 1000;
        const open = await Promise.all(
          Array.from({ length: s.pool.totalCount }, () => s.pool.connect()),
        );
        let mb = 0;
        let keeping = 0;
        for (const c of open) {
          const { rows } = await c.query(
            "SELECT coalesce(sum(total_bytes), 0)::float / 1048576 AS mb, (SELECT count(*) FROM pg_prepared_statements)::int AS n FROM pg_backend_memory_contexts WHERE name LIKE 'CachedPlan%'",
          );
          mb += rows[0].mb;
          keeping += rows[0].n > 0 ? 1 : 0;
        }
        for (const c of open) c.release();
        const place = `${atOnce} | ${name}`;
        totals.set(place, [
          ...(totals.get(place) ?? []),
          {
            rate: (took.GET.length + took.POST.length) / seconds,
            get50: at(took.GET, 0.5),
            get95: at(took.GET, 0.95),
            post50: at(took.POST, 0.5),
            post95: at(took.POST, 0.95),
            open: open.length,
            keeping,
            mb,
          },
        ]);
        await s.pool.end();
      }
    }
  console.log(`pool of ${max}; each cell is the three rounds`);
  const columns = [
    "rate",
    "get50",
    "get95",
    "post50",
    "post95",
    "open",
    "keeping",
    "mb",
  ];
  console.log(
    `| at once | who keeps | ${columns.join(" | ")} |\n|${"---|".repeat(columns.length + 2)}`,
  );
  for (const [place, runs] of totals)
    console.log(
      `| ${place} | ${columns.map((c) => runs.map((r) => r[c].toFixed(0)).join(" ")).join(" | ")} |`,
    );
}

if (scene === "pooler") {
  const ids: string[] = [];
  for (let i = 0; i < 6; i++) ids.push(await start(seed, user, release));
  const direct = (await seed.pool.query("SHOW server_version")).rows[0]
    .server_version;
  console.log("PostgreSQL", direct);
  const load = async (s: Side) => {
    const failed = new Map<string, number>();
    let ok = 0;
    await Promise.all(
      Array.from({ length: 6 }, async (_, k) => {
        for (let i = 0; i < 25; i++)
          for (const work of [
            () => s.service.getSession(callerOf(user), ids[k]),
            () =>
              s.service.appendMessage(callerOf(user), ids[k], {
                idempotencyKey: randomUUID(),
                body: { message: "again" },
              }),
          ]) {
            try {
              await work();
              ok++;
            } catch (e: any) {
              let c = e;
              while (c?.cause) c = c.cause;
              const why = `${c?.code}: ${String(c?.message).slice(0, 90)}`;
              failed.set(why, (failed.get(why) ?? 0) + 1);
            }
          }
      }),
    );
    return { ok, failed: [...failed] };
  };
  const through = side("kept, through the pooler", true, poolerUrl, 6);
  console.log(
    "this change through the pooler:",
    JSON.stringify(await load(through)),
  );
  await through.pool.end();
  // The same without asking who answers, to see that the pooler does break names here.
  const query = Client.prototype.query as any;
  (Client.prototype as any).query = function (this: any, ...args: any[]) {
    if (args[0] === "SELECT pg_backend_pid() AS pid") {
      const done = args[1];
      args[1] = (error: unknown, result: any) => {
        if (result?.rows[0]) result.rows[0].pid = this.processID;
        done(error, result);
      };
    }
    return query.apply(this, args);
  };
  const forced = side("forced", true, poolerUrl, 6);
  console.log(
    "the same with names used regardless:",
    JSON.stringify(await load(forced)),
  );
}

if (scene === "migrating") {
  const ids: string[] = [];
  for (let i = 0; i < 6; i++) ids.push(await start(seed, user, release));
  const s = side("kept", true, url, 6);
  const tables = [
    "sessions",
    "turns",
    "agents",
    "users",
    "memberships",
    "member_team_members",
    "agent_releases",
    "api_keys",
    "workspaces",
    "queue_messages",
  ];
  let running = true;
  let ok = 0;
  const failed = new Map<string, number>();
  const load = Promise.all(
    ids.map(async (id) => {
      while (running)
        for (const work of [
          () => s.service.getSession(callerOf(user), id),
          () =>
            s.service.appendMessage(callerOf(user), id, {
              idempotencyKey: randomUUID(),
              body: { message: "again" },
            }),
        ]) {
          try {
            await work();
            ok++;
          } catch (e: any) {
            let c = e;
            while (c?.cause) c = c.cause;
            const why = `${c?.code}: ${String(c?.message).slice(0, 90)}`;
            failed.set(why, (failed.get(why) ?? 0) + 1);
          }
        }
    }),
  );
  await Bun.sleep(3_000);
  for (let round = 0; round < 4; round++)
    for (const table of tables) {
      await seed.pool.query(
        `ALTER TABLE ${table} ADD COLUMN bench_${round} int DEFAULT 1`,
      );
      await Bun.sleep(100);
    }
  await seed.pool.query(
    "CREATE INDEX CONCURRENTLY bench_turns_idx ON turns (created_at)",
  );
  await seed.pool.query("DROP INDEX bench_turns_idx");
  await Bun.sleep(1_000);
  running = false;
  await load;
  console.log(
    "40 columns added under load: answered",
    ok,
    "failed",
    JSON.stringify([...failed]),
  );
  await memory(s);
}
for (const [k, [ms, n]] of [...tops]
  .sort((a, b) => b[1][0]! - a[1][0]!)
  .slice(0, 12))
  console.log("TOP", (ms! / n!).toFixed(1), "ms x", n, k);
process.exit(0);
