import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import {
  InvalidCursorError,
  type SessionViewer,
  type UsageSummaryFilter,
} from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { servedTitle } from "./conversations/index.ts";
import { migrate } from "./migrate.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  agentReleases,
  agents,
  agentUsage,
  agentVersions,
  events,
  memberships,
  sessionShares,
  sessions,
  users,
  workspaces,
} from "./schema.ts";
import {
  toolCallDays,
  toolCallHours,
  toolCallPage,
} from "./sessions/tool-call-pages.ts";
import { projectToolCalls } from "./sessions/tool-calls.ts";
import { fixtureAgent } from "./testing/fixture-agent.ts";
import { fixtureTeam } from "./testing/fixture-team.ts";
import { seedSessionCleanup } from "./testing/session-cleanups.ts";
import {
  releaseSpecColumns,
  sessionPinColumns,
  TEST_CONNECTION_ID,
} from "./testing/spec-pins.ts";
import { createPostgresUsageReader } from "./usage/usage-reader.ts";

const OWNER = "owner-a";
const ME = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const WORKSPACE = "00000000-0000-4000-8000-0000000000aa";
const AGENT = "00000000-0000-4000-8000-0000000000bb";
const RELEASE = "rel-tool-call-pages";
const T0 = new Date("2026-10-20T12:00:00.000Z");
const at = (ms: number) => new Date(T0.getTime() + ms);
const SINCE = new Date("2026-10-20T00:00:00.000Z");
const UNTIL = new Date("2026-10-21T00:00:00.000Z");
const installation: UsageSummaryFilter = { kind: "installation" };
const me: UsageSummaryFilter = { kind: "user", ownerId: OWNER, userId: ME };
const myView: SessionViewer = { userId: ME, apiKeyId: null, agentIds: [] };

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeAll(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: `${import.meta.dir}/../migrations` });
  await db.insert(users).values([
    { id: ME, email: "me@example.invalid", displayName: "me" },
    { id: OTHER, email: "other@example.invalid", displayName: "other" },
  ]);
  await db.insert(workspaces).values({ id: WORKSPACE, slug: "ws", name: "ws" });
  await fixtureAgent(db, {
    id: AGENT,
    workspaceId: WORKSPACE,
    managingTeamId: await fixtureTeam(db, WORKSPACE),
    slug: "bot",
    name: "Bot",
  });
  const versionId = crypto.randomUUID();
  await db.insert(agentVersions).values({
    id: versionId,
    agentId: AGENT,
    versionNo: 1,
    card: { role: "r", instructions: "i", model: "m", capabilities: {} },
    contentSha256: "0".repeat(64),
  });
  await db.insert(agentReleases).values({
    id: RELEASE,
    agentId: AGENT,
    versionId,
    cardSha256: "0".repeat(64),
    connectionId: TEST_CONNECTION_ID,
    ...releaseSpecColumns(),
    runtimeConfigSnapshot: {},
    effectiveTools: [],
  });
  await db
    .update(agents)
    .set({ activeReleaseId: RELEASE, activationRevision: 0 })
    .where(eq(agents.id, AGENT));
  await db
    .insert(memberships)
    .values({ workspaceId: WORKSPACE, userId: ME, role: "member" });
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE tool_call_days, tool_calls, session_shares, events, sessions CASCADE`,
  );
  await db.execute(
    sql`UPDATE tool_call_progress SET applied_through = 0 WHERE id = 1`,
  );
});

async function session(
  options: {
    createdBy?: string;
    owner?: string;
    agent?: boolean;
    share?: "private" | "workspace";
  } = {},
): Promise<string> {
  const id = crypto.randomUUID();
  const ownerId = options.owner ?? OWNER;
  await db.insert(sessions).values({
    id,
    ownerId,
    workspaceId: WORKSPACE,
    title: `title ${id.slice(0, 4)}`,
    repoUrl: "https://example.invalid/app.git",
    branch: "main",
    createdByUserId: options.createdBy ?? ME,
    ...(options.agent
      ? { agentReleaseId: RELEASE, ...sessionPinColumns() }
      : {}),
  });
  if (options.share) await share(id, options.share, ownerId);
  return id;
}

async function share(
  sessionId: string,
  scope: "private" | "workspace",
  ownerId = OWNER,
) {
  await db
    .insert(sessionShares)
    .values({ sessionId, ownerId, workspaceId: WORKSPACE, scope })
    .onConflictDoUpdate({ target: sessionShares.sessionId, set: { scope } });
}

let sequence = 0;
async function insert(
  sessionId: string,
  type: string,
  occurredAt: Date | null,
  payload: Record<string, unknown>,
  createdAt = T0,
) {
  sequence += 1;
  await db.insert(events).values({
    sessionId,
    type,
    payload,
    attemptId: "att-1",
    sourceSequence: sequence,
    occurredAt,
    createdAt,
  });
}

const use = (
  sessionId: string,
  id: string,
  occurredAt: Date | null = T0,
  createdAt = T0,
) =>
  insert(
    sessionId,
    "tool_use",
    occurredAt,
    {
      type: "assistant",
      tool_call: { id, name: "Bash", input: {} },
    },
    createdAt,
  );

const result = (
  sessionId: string,
  data: { tool_call_id?: unknown; is_error?: boolean | null },
  occurredAt: Date | null,
) =>
  insert(sessionId, "tool_result", occurredAt, {
    type: "tool_result",
    tool_result: {
      tool_call_id: data.tool_call_id,
      is_error: data.is_error === undefined ? false : data.is_error,
      text: "done",
    },
  });

async function page(
  options: {
    filter?: UsageSummaryFilter;
    sort?: "recent" | "slowest";
    outcome?: "ok" | "failed" | "unknown";
    limit?: number;
    cursor?: string;
    viewer?: SessionViewer;
  } = {},
) {
  await projectToolCalls(db, {
    batchSize: 1000,
    budgetMs: 60_000,
    marginSeconds: 0,
  });
  return toolCallPage(
    db,
    options.filter ?? installation,
    {
      period: { since: SINCE },
      until: UNTIL,
      name: "Bash",
      sort: options.sort ?? "recent",
      ...(options.outcome === undefined ? {} : { outcome: options.outcome }),
      limit: options.limit ?? 20,
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      ownerId: OWNER,
      viewer: options.viewer ?? myView,
    },
    { servedTitle },
  );
}

// Every page from the first, by next_cursor.
async function walk(sort: "recent" | "slowest", limit: number) {
  const rows: (number | null)[][] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 20; i += 1) {
    const next = await page({
      sort,
      limit,
      ...(cursor === undefined ? {} : { cursor }),
    });
    rows.push(
      next.calls.map((call) =>
        sort === "recent" ? call.occurredAt.getTime() : call.durationMs,
      ),
    );
    if (next.nextCursor === null) return rows;
    cursor = next.nextCursor;
  }
  throw new Error("no last page");
}

describe("toolCallPage", () => {
  test("a call without a result is unknown and untimed; a non-boolean is_error is unknown but timed", async () => {
    const s = await session({ agent: true });
    await use(s, "tu-open", at(0));
    await use(s, "tu-odd", at(10));
    await result(s, { tool_call_id: "tu-odd", is_error: null }, at(410));
    await use(s, "tu-bad", at(20));
    await result(s, { tool_call_id: "tu-bad", is_error: true }, at(120));
    await use(s, "tu-late", null);
    await result(s, { tool_call_id: "tu-late" }, at(500));
    const { calls } = await page();
    expect(
      calls.map((call) => [call.outcome, call.durationMs, call.agent]),
    ).toEqual([
      ["failed", 100, "Bot"],
      ["unknown", 400, "Bot"],
      // No occurred_at: shown at its stored time, T0 like tu-open, and
      // untimed; the later event goes first.
      ["ok", null, "Bot"],
      ["unknown", null, "Bot"],
    ]);
    const bare = await session();
    await use(bare, "tu-1", at(30));
    expect((await page()).calls[0]?.agent).toBeNull();
  });

  // Keeps an agent the reader may not use from being named by their old calls.
  test("a call of an agent the reader may no longer use is listed without its name", async () => {
    await use(await session({ agent: true }), "tu-1");
    expect((await page()).calls).toMatchObject([
      { agent: "Bot", agentHidden: false },
    ]);
    await db
      .insert(agentUsage)
      .values({ agentId: AGENT, workspaceId: WORKSPACE, scope: "private" });
    expect((await page()).calls).toMatchObject([
      { agent: null, agentHidden: true },
    ]);
    await db.delete(agentUsage).where(eq(agentUsage.agentId, AGENT));
  });

  test("a call of a session the caller may not read is left out, page and cursor alike, and counted in the days", async () => {
    const mine = await session({ share: "private" });
    const theirs = await session({ createdBy: OTHER, share: "private" });
    const elsewhere = await session({
      createdBy: OTHER,
      owner: "owner-b",
      share: "workspace",
    });
    await use(mine, "tu-1", at(30));
    await use(theirs, "tu-1", at(20));
    await use(elsewhere, "tu-1", at(10));
    const shown = async () =>
      (await page()).calls.map((call) => [call.sessionId, call.title]);
    const title = async (id: string) =>
      (
        await db
          .select({ title: sessions.title })
          .from(sessions)
          .where(sql`${sessions.id} = ${id}`)
      )[0]?.title ?? null;
    // Another owner's session, workspace-wide there, is still not listed here.
    expect(await shown()).toEqual([[mine, await title(mine)]]);
    expect((await page({ limit: 1 })).nextCursor).toBeNull();
    const days = await toolCallDays(db, installation, {
      name: "Bash",
      since: SINCE,
      until: UNTIL,
    });
    expect(days).toEqual([{ date: "2026-10-20", calls: 3, failed: 0 }]);
    await share(theirs, "workspace");
    expect(await shown()).toEqual([
      [mine, await title(mine)],
      [theirs, await title(theirs)],
    ]);
  });

  test("a call of a session the cleanup of unused sessions hid is left out until the session is restored", async () => {
    const hidden = await session({ share: "workspace" });
    await use(hidden, "tu-1", at(10));
    const title = `title ${hidden.slice(0, 4)}`;
    const shown = async () =>
      (await page()).calls.map((call) => [call.sessionId, call.title]);
    expect(await shown()).toEqual([[hidden, title]]);
    for (const state of ["deleted", "purging", "purged"] as const) {
      await seedSessionCleanup(db as unknown as Database, {
        sessionId: hidden,
        workspaceId: WORKSPACE,
        state,
      });
      expect(await shown(), state).toEqual([]);
    }
    await seedSessionCleanup(db as unknown as Database, {
      sessionId: hidden,
      workspaceId: WORKSPACE,
      state: "restored",
    });
    expect(await shown()).toEqual([[hidden, title]]);
  });

  test("scope=me lists the caller's sessions only", async () => {
    const mine = await session();
    const theirs = await session({ createdBy: OTHER });
    await use(mine, "tu-1", at(10));
    await use(theirs, "tu-1", at(20));
    const { calls } = await page({ filter: me });
    expect(calls.map((call) => call.sessionId)).toEqual([mine]);
  });

  test("pages through calls at one time with no row missed or repeated", async () => {
    // A session per call, so tied rows can be told apart by session id.
    const tied: string[] = [];
    for (let i = 0; i < 7; i += 1) {
      const s = await session();
      await use(s, `tu-${i}`, at(0));
      tied.push(s);
    }
    const later = await session();
    await use(later, "tu-later", at(5));
    const pages = await walk("recent", 3);
    expect(pages.map((p) => p.length)).toEqual([3, 3, 2]);
    expect(pages.flat()).toEqual([
      at(5).getTime(),
      ...Array(7).fill(at(0).getTime()),
    ]);
    const sessions: (string | null)[] = [];
    let cursor: string | undefined;
    do {
      const next = await page({
        limit: 3,
        ...(cursor === undefined ? {} : { cursor }),
      });
      sessions.push(...next.calls.map((call) => call.sessionId));
      cursor = next.nextCursor ?? undefined;
    } while (cursor !== undefined);
    // Ties go to the later event first, and each session was written in turn.
    expect(sessions).toEqual([later, ...[...tied].reverse()]);
  });

  test("slowest pages the longest first, ties by the later event, untimed calls last", async () => {
    const s = await session();
    for (const [id, ms] of [
      ["tu-a", 300],
      ["tu-b", 300],
      ["tu-c", null],
      ["tu-d", 100],
      ["tu-e", null],
      ["tu-f", 300],
    ] as const) {
      await use(s, id, at(0));
      if (ms !== null) await result(s, { tool_call_id: id }, at(ms));
    }
    const pages = await walk("slowest", 2);
    expect(pages).toEqual([
      [300, 300],
      [300, 100],
      [null, null],
    ]);
  });

  test("outcome pages only the calls that ended so, still of the sessions the caller may read", async () => {
    const mine = await session();
    const hidden = await session({ createdBy: OTHER, share: "private" });
    const calls: [string, string, boolean | null][] = [
      [mine, "tu-ok", false],
      [mine, "tu-fail-1", true],
      [hidden, "tu-hidden", true],
      [mine, "tu-odd", null],
      [mine, "tu-fail-2", true],
    ];
    for (const [index, [id, call, isError]] of calls.entries()) {
      await use(id, call, at(index * 100));
      await result(
        id,
        { tool_call_id: call, is_error: isError },
        at(index * 100 + 10 * (index + 1)),
      );
    }
    const listed = async (options: Parameters<typeof page>[0]) => {
      const { calls: rows, nextCursor } = await page(options);
      return { ms: rows.map((row) => row.durationMs), nextCursor };
    };
    expect((await listed({ outcome: "failed" })).ms).toEqual([50, 20]);
    expect((await listed({ outcome: "ok" })).ms).toEqual([10]);
    expect((await listed({ outcome: "unknown" })).ms).toEqual([40]);
    const first = await listed({ outcome: "failed", limit: 1 });
    expect(first.ms).toEqual([50]);
    expect(
      await listed({
        outcome: "failed",
        limit: 1,
        cursor: first.nextCursor ?? "",
      }),
    ).toEqual({ ms: [20], nextCursor: null });
  });

  test("a cursor from the other sort, or no cursor at all, is refused", async () => {
    const s = await session();
    await use(s, "tu-1", at(0));
    await use(s, "tu-2", at(1));
    const first = await page({ limit: 1 });
    expect(first.nextCursor).not.toBeNull();
    for (const cursor of [
      first.nextCursor ?? "",
      "not-a-cursor",
      Buffer.from(
        JSON.stringify({ sort: "slowest", ms: -1, id: 1, ord: 1 }),
      ).toString("base64url"),
    ]) {
      await expect(page({ sort: "slowest", cursor })).rejects.toBeInstanceOf(
        InvalidCursorError,
      );
    }
    const forged = Buffer.from(
      JSON.stringify({
        sort: "recent",
        at: "2026-13-40 00:00:00+00",
        id: 1,
        ord: 1,
      }),
    ).toString("base64url");
    await expect(page({ cursor: forged })).rejects.toBeInstanceOf(
      InvalidCursorError,
    );
    // Past a Postgres integer: refused here, not a cast error from the query.
    const huge = Buffer.from(
      JSON.stringify({
        sort: "recent",
        at: "2026-10-20 00:00:00+00",
        id: 1,
        ord: 2_147_483_648,
      }),
    ).toString("base64url");
    await expect(page({ cursor: huge })).rejects.toBeInstanceOf(
      InvalidCursorError,
    );
  });
});

describe("toolCallDays", () => {
  test("every UTC date the period touches, zeros included, whole days and ends alike", async () => {
    const s = await session();
    const day = (iso: string) => new Date(iso);
    await use(s, "tu-1", null, day("2026-10-20T23:00:00Z"));
    await use(s, "tu-2", null, day("2026-10-22T01:00:00Z"));
    await use(s, "tu-3", null, day("2026-10-22T13:00:00Z"));
    await use(s, "tu-4", null, day("2026-10-23T05:00:00Z"));
    await projectToolCalls(db, {
      batchSize: 1000,
      budgetMs: 60_000,
      marginSeconds: 0,
    });
    const days = (
      since: string,
      until: string,
      filter: UsageSummaryFilter = installation,
    ) =>
      toolCallDays(db, filter, {
        name: "Bash",
        since: day(since),
        until: day(until),
      });
    expect(await days("2026-10-20T12:00:00Z", "2026-10-23T06:00:00Z")).toEqual([
      { date: "2026-10-20", calls: 1, failed: 0 },
      { date: "2026-10-21", calls: 0, failed: 0 },
      { date: "2026-10-22", calls: 2, failed: 0 },
      { date: "2026-10-23", calls: 1, failed: 0 },
    ]);
    // until at midnight touches no part of that date.
    expect(await days("2026-10-21T00:00:00Z", "2026-10-23T00:00:00Z")).toEqual([
      { date: "2026-10-21", calls: 0, failed: 0 },
      { date: "2026-10-22", calls: 2, failed: 0 },
    ]);
    expect(
      await days("2026-10-22T02:00:00Z", "2026-10-22T14:00:00Z", {
        kind: "user",
        ownerId: OWNER,
        userId: OTHER,
      }),
    ).toEqual([{ date: "2026-10-22", calls: 0, failed: 0 }]);
  });
});

describe("toolCallHours", () => {
  test("every UTC hour the period touches, zeros included, ends cut to the minute, in the caller's scope", async () => {
    const s = await session();
    const at = (time: string) => new Date(`2026-10-22T${time}Z`);
    await use(s, "tu-before", null, at("09:29:00"));
    await use(s, "tu-first", null, at("09:30:00"));
    await use(s, "tu-late", null, at("11:59:59"));
    await use(s, "tu-until", null, at("12:00:00"));
    await use(
      await session({ createdBy: OTHER }),
      "tu-other",
      null,
      at("11:00:00"),
    );
    await projectToolCalls(db, {
      batchSize: 1000,
      budgetMs: 60_000,
      marginSeconds: 0,
    });
    const period = { since: at("09:30:00"), until: at("12:00:00") };
    const read = async (
      filter: UsageSummaryFilter,
      more: { name?: string; agentId?: string } = {},
    ) =>
      (await toolCallHours(db, filter, { ...period, ...more })).map((hour) => [
        hour.since.toISOString(),
        hour.calls,
      ]);
    const hours = (...calls: number[]) =>
      calls.map((n, index) => [
        new Date(at("09:00:00").getTime() + index * 3_600_000).toISOString(),
        n,
      ]);
    // `until` on the hour touches no part of it.
    expect(await read(installation)).toEqual(hours(1, 0, 2));
    expect(await read(installation, { name: "Bash" })).toEqual(hours(1, 0, 2));
    expect(await read(installation, { name: "Read" })).toEqual(hours(0, 0, 0));
    expect(await read(installation, { agentId: AGENT })).toEqual(
      hours(0, 0, 0),
    );
    expect(await read(me)).toEqual(hours(1, 0, 1));
  });
});

describe("toolCallDays without a name", () => {
  // Both ends are part days, read from tool_calls; 10-20 is whole, read from
  // tool_call_days.
  const PERIOD = {
    since: new Date("2026-10-19T12:00:00Z"),
    until: new Date("2026-10-21T12:00:00Z"),
  };
  const HEAD = new Date("2026-10-19T18:00:00Z");
  const TAIL = new Date("2026-10-21T06:00:00Z");

  async function call(
    sessionId: string,
    id: string,
    name: string,
    createdAt = T0,
    failed?: boolean,
  ) {
    await insert(
      sessionId,
      "tool_use",
      createdAt,
      { type: "assistant", tool_call: { id, name, input: {} } },
      createdAt,
    );
    if (failed === undefined) return;
    await insert(
      sessionId,
      "tool_result",
      new Date(createdAt.getTime() + 100),
      {
        type: "tool_result",
        tool_result: { tool_call_id: id, is_error: failed, text: "done" },
      },
      createdAt,
    );
  }

  const project = () =>
    projectToolCalls(db, {
      batchSize: 1000,
      budgetMs: 60_000,
      marginSeconds: 0,
    });

  const sum = (rows: readonly { calls: number; failed: number }[]) => ({
    calls: rows.reduce((total, row) => total + row.calls, 0),
    failed: rows.reduce((total, row) => total + row.failed, 0),
  });

  test("every tool's calls and failures per date sum to every tool row, those past the listed 200 too", async () => {
    const s = await session();
    await call(s, "b-head", "Bash", HEAD, true);
    await call(s, "b-day", "Bash", T0, true);
    await call(s, "b-tail", "Bash", TAIL, false);
    // 201 tools of one call each: with Bash first, two fall past the 200
    // a tools response lists.
    for (let i = 0; i <= 200; i += 1) {
      await call(s, `t-${i}`, `tool-${String(i).padStart(3, "0")}`);
    }
    await project();
    const days = await toolCallDays(db, installation, PERIOD);
    expect(days).toEqual([
      { date: "2026-10-19", calls: 1, failed: 1 },
      { date: "2026-10-20", calls: 202, failed: 1 },
      { date: "2026-10-21", calls: 1, failed: 0 },
    ]);
    const reader = createPostgresUsageReader(db);
    const listed = await reader.usageTools(
      installation,
      { period: PERIOD },
      200,
    );
    const every = await reader.usageTools(
      installation,
      { period: PERIOD },
      1000,
    );
    expect(listed).toHaveLength(200);
    expect(every).toHaveLength(202);
    expect(sum(days)).toEqual(sum(every));
    // By the hour the same calls, of any tool, failures too.
    expect(sum(await toolCallHours(db, installation, PERIOD))).toEqual(
      sum(every),
    );
    expect(sum(listed).calls).toBe(sum(every).calls - 2);
    expect(
      await reader.usageToolDays(installation, { period: PERIOD }),
    ).toEqual(days);
  });

  test("follows agent_id and the caller's scope; another owner's sessions count only for the installation", async () => {
    const agentSession = await session({ agent: true });
    const plain = await session();
    const theirs = await session({ createdBy: OTHER });
    const elsewhere = await session({ owner: "owner-b" });
    await call(agentSession, "a-day", "Bash", T0, true);
    await call(agentSession, "a-tail", "Read", TAIL, true);
    await call(plain, "p-day", "Read", T0);
    await call(plain, "p-tail", "Edit", TAIL, true);
    await call(theirs, "o-day", "Bash", T0, true);
    await call(elsewhere, "e-day", "Bash", T0, true);
    await call(elsewhere, "e-tail", "Bash", TAIL);
    await project();
    const read = async (filter: UsageSummaryFilter, agentId?: string) =>
      (
        await toolCallDays(db, filter, {
          ...PERIOD,
          ...(agentId === undefined ? {} : { agentId }),
        })
      ).map((row) => [row.date, row.calls, row.failed]);
    expect(await read(installation)).toEqual([
      ["2026-10-19", 0, 0],
      ["2026-10-20", 4, 3],
      ["2026-10-21", 3, 2],
    ]);
    expect(await read(installation, AGENT)).toEqual([
      ["2026-10-19", 0, 0],
      ["2026-10-20", 1, 1],
      ["2026-10-21", 1, 1],
    ]);
    expect(await read(me)).toEqual([
      ["2026-10-19", 0, 0],
      ["2026-10-20", 2, 1],
      ["2026-10-21", 2, 2],
    ]);
    expect(await read(me, AGENT)).toEqual(await read(installation, AGENT));
    // My user id under another owner reads none of this owner's calls.
    expect(
      await read({ kind: "user", ownerId: "owner-b", userId: ME }),
    ).toEqual([
      ["2026-10-19", 0, 0],
      ["2026-10-20", 1, 1],
      ["2026-10-21", 1, 0],
    ]);
  });
});
