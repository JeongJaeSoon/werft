import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { LookAroundSource } from "@werft-ai/contracts";
import {
  type LookAroundPlaceRead,
  lookAroundJudge,
  type SurfaceOutboxBody,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { createPostgresLookAroundReads } from "../routines/look-around-reads.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import { projectToolCalls } from "../sessions/tool-calls.ts";
import {
  type RoutineWorld,
  RUN_READER,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import { cancelWorkspacePosts } from "./channel-stop.ts";
import {
  createPostgresLookAroundPosts,
  lookAroundPostKey,
  lookAroundProposalKey,
} from "./look-around-posts.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

const HOUR = 3_600_000;
const ISSUES: LookAroundSource = {
  id: randomUUID(),
  kind: "issues",
  repositoryId: "r1",
};
const TRACKER: LookAroundSource = {
  id: randomUUID(),
  kind: "connector",
  serverId: randomUUID(),
};
const PAST: LookAroundSource = { id: randomUUID(), kind: "past_tasks" };

describe("which places a look-around run read, and what its channel is told", () => {
  let client: PGlite;
  let db: Database;
  let world: RoutineWorld;
  /** The places no longer the agent's to read. */
  let off: string[];
  let made = 0;

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    world = await routineWorld(db);
    off = [];
  }, 60_000);
  afterEach(async () => {
    await client.close();
  });

  const lookAround = (sources: LookAroundSource[] = [ISSUES]) =>
    createPostgresRoutineStore(db).create(
      routineInput(world, {
        name: "morning rounds",
        kind: "look_around",
        sources,
        nextRunAt: Date.now() - 20 * HOUR,
      }),
    );

  /** The routine's next run, over a minute ago unless told, in `session`. */
  async function run(
    routineId: string,
    over: {
      state?: "ended" | "failed" | "skipped";
      reason?: string;
      endedAgo?: string;
    } = {},
  ) {
    made += 1;
    const id = randomUUID();
    const { state = "ended", reason = null, endedAgo = "1 minute" } = over;
    await client.query(
      `INSERT INTO routine_runs (id, routine_id, scheduled_at, state, reason,
         session_id, turn_sequence, ended_at)
       VALUES ($1, $2, now() - interval '1 day' + $3 * interval '1 minute',
         $4, $5, $6, 1, now() - $7::interval)`,
      [
        id,
        routineId,
        made,
        state,
        reason,
        state === "skipped" ? null : world.sessionId,
        endedAgo,
      ],
    );
    return id;
  }

  // The rows' own keys lead to a worker's attempt and an event, not needed here.
  const recorded = async (statement: string, values: unknown[]) => {
    await client.query("SET session_replication_role = replica");
    await client.query(statement, values);
    await client.query("SET session_replication_role = origin");
  };
  const asked = (path: string, status: number, ago = "2 minutes") =>
    recorded(
      `INSERT INTO egress_requests (id, workspace_id, agent_id, session_id,
         attempt_id, method, host, port, path, status, end_reason, allowed_at,
         ended_at)
       VALUES (gen_random_uuid(), $1, $2, $3, 'att', 'GET', 'api.github.com',
         443, $4, $5, 'done', now() - $6::interval, now())`,
      [world.workspaceId, world.agentId, world.sessionId, path, status, ago],
    );
  const called = (name: string, outcome: string) =>
    recorded(
      `INSERT INTO tool_calls (use_event_id, ord, session_id, attempt_key,
         name, at, created_at, outcome)
       VALUES (1, 1, $1, 'att', $2, now() - interval '2 minutes',
         now() - interval '2 minutes', $3)`,
      [world.sessionId, name, outcome],
    );

  const judge = () =>
    lookAroundJudge({
      store: createPostgresLookAroundReads(db),
      watched: async () => (off.length > 0 ? { unreadable: off } : []),
      catalog: {
        repositories: { r1: { url: "https://github.com/acme/app.git" } },
      } as never,
      workspaceMcp: {
        list: async () =>
          [{ serverId: TRACKER.serverId, name: "tracker" }] as never,
      },
      logger: {
        warn: (message, fields) => {
          throw new Error(`${message}: ${JSON.stringify(fields)}`);
        },
      },
    })(50);
  const post = () => createPostgresLookAroundPosts(db)(50);
  const readsOf = async (runId: string) =>
    (
      await client.query<{ place_reads: LookAroundPlaceRead[] | null }>(
        "SELECT place_reads FROM routine_runs WHERE id = $1",
        [runId],
      )
    ).rows[0]?.place_reads?.map(({ unread }) => unread);
  const said = async () =>
    (
      await client.query<{ dedupe_key: string; body: SurfaceOutboxBody }>(
        "SELECT dedupe_key, body FROM slack_outbox WHERE kind LIKE 'look_around_%' ORDER BY seq",
      )
    ).rows;

  async function proposal(runId: string) {
    const id = randomUUID();
    await client.query(
      `INSERT INTO task_proposals (id, workspace_id, agent_id, source_kind,
         routine_run_id, target_key, draft, state, opened_at, expires_at)
       VALUES ($1, $2, $3, 'look_around', $4, $5, $6, 'open', now(),
         now() + interval '1 day')`,
      [
        id,
        world.workspaceId,
        world.agentId,
        runId,
        `issue:${id}`,
        { goal: "fix it", doneWhen: "done", repository: null, offer: "fix it" },
      ],
    );
    return id;
  }

  test("a refused read is told once in a post of its own: which and why to members, and only that there are some to anyone else", async () => {
    const { id } = await lookAround();
    await asked("/repos/acme/app/issues?state=*", 403);
    const first = await run(id);
    await judge();
    await post();
    await post();
    expect(await readsOf(first)).toEqual(["refused"]);
    const [told, ...more] = await said();
    expect(more).toEqual([]);
    expect(told).toEqual({
      dedupe_key: `look_around_unread:${first}`,
      body: {
        tells: "look_around.unread",
        text: "The look-around 'morning rounds' couldn't look at some places. See its runs in the console.",
        for_members:
          "The look-around 'morning rounds' couldn't look at: issues and pull requests of acme/app (GitHub refused the read).",
        locale: "en",
        look: "notice",
      },
    });
    const second = await run(id);
    await judge();
    await post();
    expect(await readsOf(second)).toEqual(["refused"]);
    expect(await said()).toHaveLength(1);
  });

  test("[보안] a routine told of a package update says it to members alone, in the agent's home channel, though its run had no session", async () => {
    await client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
         installation_id, external_surface_id, surface_kind, mode, home,
         ceiling_actions, ceiling_disclosure)
       VALUES (gen_random_uuid(), $1, $2, 'slack', $3, 'C0HOME',
         'public_channel', 'on', true, '{}', 'summary')`,
      [world.workspaceId, world.agentId, world.installationId],
    );
    off = [ISSUES.id];
    const told = await lookAround();
    await client.query(
      "UPDATE routines SET told_updates = $2::jsonb WHERE id = $1",
      [
        told.id,
        JSON.stringify([
          { work_id: randomUUID(), channel_ids: [], told_words: true },
        ]),
      ],
    );
    const own = await lookAround();
    const skipped = { state: "skipped", reason: "source_unreadable" } as const;
    const runs = [await run(told.id, skipped), await run(own.id, skipped)];
    await judge();
    await post();
    const { rows } = await client.query(
      `SELECT dedupe_key, channel_id, body ? 'members_only' AS alone
       FROM slack_outbox ORDER BY channel_id`,
    );
    expect(rows).toEqual([
      {
        dedupe_key: `look_around_unread:${runs[0]}`,
        channel_id: "C0HOME",
        alone: true,
      },
      {
        dedupe_key: `look_around_unread:${runs[1]}`,
        channel_id: "C1",
        alone: false,
      },
    ]);
  });

  test("what the card the routine was started from said is not said again", async () => {
    const { id } = await lookAround();
    await recorded(
      `INSERT INTO routine_proposals (id, workspace_id, agent_id,
         conversation_id, topic_id, turn_id, installation_id, channel_id, draft,
         state, expires_at, started_by_user_id, started_at, routine_id)
       VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), gen_random_uuid(),
         gen_random_uuid(), $3, 'C1', $4, 'started', now() + interval '1 day',
         gen_random_uuid(), now(), $5)`,
      [
        world.workspaceId,
        world.agentId,
        world.installationId,
        {
          sources: [
            {
              kind: "issues",
              repositoryId: "r1",
              name: "acme/app",
              unread: { lacks: ["Issues"] },
            },
          ],
        },
        id,
      ],
    );
    await asked("/repos/acme/app/issues", 403);
    const first = await run(id);
    await judge();
    await post();
    expect(await readsOf(first)).toEqual(["refused"]);
    expect(await said()).toEqual([]);
  });

  test("a run's proposal waits to be judged, and says it in its own line", async () => {
    const { id } = await lookAround([ISSUES, TRACKER]);
    await asked("/repos/acme/app/issues", 200);
    await called("mcp__tracker__list", "failed");
    const runId = await run(id);
    const proposed = await proposal(runId);
    await post();
    expect(await said()).toEqual([]);
    await judge();
    await post();
    await post();
    expect(await readsOf(runId)).toEqual([null, "failed"]);
    const rows = await said();
    expect(rows.map(({ dedupe_key }) => dedupe_key)).toEqual([
      lookAroundProposalKey(proposed),
    ]);
    expect(rows[0]?.body.foot).toEqual({
      text: "Some places were not looked at this time. See this run in the console.",
      for_members:
        "Not looked at this time: workspace MCP server tracker (reading it failed).",
    });
  });

  test.each([
    ["a post of its own", 0],
    ["the last line of a card", 1],
    ["the last line of the post over several", 2],
  ])(
    "[보안] a channel it did not read goes unnamed on the row, beside what the send names it from: %s",
    async (_, proposals) => {
      const channel: LookAroundSource = {
        id: randomUUID(),
        kind: "channel",
        channelId: "C1",
      };
      const { id } = await lookAround([channel]);
      const runId = await run(id);
      await client.query(
        `INSERT INTO look_around_channels (run_id, source_id, channel_id,
           channel_name, state, reason)
         VALUES ($1, $2, 'C1', 'dev', 'skipped', 'channel_off')`,
        [runId, channel.id],
      );
      for (let n = 0; n < proposals; n += 1) await proposal(runId);
      await judge();
      await post();
      const [{ body } = { body: null }] = await said();
      const line = proposals === 0 ? body : body?.foot;
      expect(line?.for_members).toContain(
        "a Slack channel (the agent is turned off there)",
      );
      expect(line?.for_members).not.toContain("dev");
      expect(body?.look_around_news).toEqual({
        unread: [
          {
            kind: "channel",
            name: "#dev",
            channelId: "C1",
            reason: "channel_off",
          },
        ],
        readable: [],
        ...(proposals === 0 && { routine: "morning rounds" }),
      });
    },
  );

  test("of several proposals only the post over them says it, and one posted before it was judged leaves it to a post of its own", async () => {
    const { id } = await lookAround();
    await asked("/repos/acme/app/issues", 403);
    const runId = await run(id);
    await proposal(runId);
    await proposal(runId);
    await judge();
    await post();
    await client.query(
      "UPDATE slack_outbox SET status = 'sent', slack_ts = '100.000200'",
    );
    await post();
    const rows = await said();
    expect(rows.map(({ body }) => body.foot !== undefined)).toEqual([
      true,
      false,
      false,
    ]);
    expect(rows[0]?.dedupe_key).toBe(lookAroundPostKey(runId));

    const other = await lookAround();
    const late = await run(other.id, { endedAgo: "3 minutes" });
    await proposal(late);
    await post();
    await asked("/repos/acme/app/issues", 403, "4 minutes");
    await judge();
    await post();
    expect((await said()).slice(3).map(({ body }) => body.foot)).toEqual([
      undefined,
      undefined,
    ]);
    expect((await said()).at(-1)?.dedupe_key).toBe(
      `look_around_unread:${late}`,
    );
  });

  test("a place that nothing was asked for is on each run's record, and told once on the second run in a row", async () => {
    const { id } = await lookAround();
    const first = await run(id);
    await judge();
    await post();
    expect(await said()).toEqual([]);
    const second = await run(id);
    await judge();
    await post();
    await run(id);
    await judge();
    await post();
    expect(await readsOf(first)).toEqual(["not_read"]);
    expect((await said()).map(({ dedupe_key }) => dedupe_key)).toEqual([
      `look_around_unread:${second}`,
    ]);
    const page = await createPostgresRoutineStore(db).runPage(id, {
      viewer: RUN_READER,
      size: 10,
    });
    expect(
      page.runs.map(({ placeReads }) => placeReads?.map((one) => one.unread)),
    ).toEqual([["not_read"], ["not_read"], ["not_read"]]);
  });

  describe("whether the next run opens though nothing changed", () => {
    const marks = [{ sourceId: ISSUES.id, mark: "same" }];
    const opens = async (routineId: string) =>
      (await createPostgresRoutineStore(db).lastMarks(routineId)) === null;
    const marked = async (
      routineId: string,
      over: Parameters<typeof run>[1] = {},
    ) => {
      const runId = await run(routineId, over);
      await client.query("UPDATE routine_runs SET marks = $2 WHERE id = $1", [
        runId,
        JSON.stringify(marks),
      ]);
      return runId;
    };
    /** How the posts not sent yet went. */
    const ended = (status: string, code: string | null = null) =>
      client.query(
        `UPDATE slack_outbox SET status = $1, error_code = $2,
           slack_ts = CASE $1 WHEN 'sent' THEN '100.000' || (100 + seq) END
         WHERE status = 'pending'`,
        [status, code],
      );
    const next = async (routineId: string) => {
      const runId = await marked(routineId);
      await judge();
      await post();
      return runId;
    };

    describe.each([
      ["a post of its own", 0],
      ["the last line of a card", 1],
      ["the last line of the post over several", 2],
    ])("told in %s", (_, proposals) => {
      /** Two runs that asked nothing of the place, the second telling it. */
      const told = async () => {
        const { id } = await lookAround();
        await next(id);
        const second = await marked(id);
        for (let n = 0; n < proposals; n += 1) await proposal(second);
        await judge();
        await post();
        expect(await said()).toHaveLength(1);
        expect(await opens(id)).toBe(true);
        return id;
      };

      test.each([
        ["failed", () => ended("failed", "slack_unavailable")],
        ["voided", () => ended("voided_by_delete")],
        [
          "cancelled by a stop",
          () => cancelWorkspacePosts(db, world.workspaceId),
        ],
      ])(
        "one that %s opens the next run and is told again, until one is up",
        async (_, ends) => {
          const id = await told();
          for (const posts of [2, 3]) {
            await ends();
            await post();
            expect(await said()).toHaveLength(posts - 1);
            expect(await opens(id)).toBe(true);
            const again = await next(id);
            const lines = await said();
            expect(lines).toHaveLength(posts);
            expect(lines.at(-1)?.dedupe_key).toBe(
              `look_around_unread:${again}`,
            );
            expect(await opens(id)).toBe(true);
          }
          await ended("sent");
          expect(await opens(id)).toBe(false);
          await next(id);
          expect(await said()).toHaveLength(3);
          expect(await opens(id)).toBe(false);
        },
      );

      test.each([
        ["not sent yet", "pending", null],
        ["that may be up", "uncertain", null],
        ["Slack took without naming it", "failed", "missing_ts"],
      ])(
        "one %s opens the next run, and is told no more",
        async (_, status, code) => {
          const id = await told();
          await ended(status, code);
          for (let n = 0; n < 2; n += 1) {
            await next(id);
            expect(await said()).toHaveLength(1);
            expect(await opens(id)).toBe(true);
          }
          // As it is known in the end.
          await client.query(
            `UPDATE slack_outbox SET status = 'sent', error_code = NULL,
                 slack_ts = '100.000200'`,
          );
          expect(await opens(id)).toBe(false);
        },
      );

      test("one that failed only after the next run was judged is told again by the one after", async () => {
        const id = await told();
        await next(id);
        await ended("failed", "slack_unavailable");
        await next(id);
        expect(await said()).toHaveLength(2);
      });
    });

    test("a card that is up without the line does not stand for the post that did not go up", async () => {
      const { id } = await lookAround();
      await next(id);
      await proposal(await marked(id));
      // Posted once its wait for the run to be judged was over.
      const wait = "UPDATE routine_runs SET ended_at = now() - $1::interval";
      await client.query(wait, ["3 minutes"]);
      await post();
      await ended("sent");
      await judge();
      await post();
      expect(await said()).toHaveLength(2);
      await ended("failed", "slack_unavailable");
      expect(await opens(id)).toBe(true);
      await next(id);
      expect(await said()).toHaveLength(3);
    });

    test("one with nowhere to go up is told again once it is too old to, and then in one post", async () => {
      const { id } = await lookAround();
      const late: string[] = [];
      for (let n = 0; n < 4; n += 1) {
        late.push(await marked(id));
        await judge();
        expect(await opens(id)).toBe(true);
      }
      await client.query(
        "UPDATE routine_runs SET ended_at = now() - interval '25 hours' WHERE id = ANY($1::uuid[])",
        [late],
      );
      const last = await next(id);
      expect((await said()).map(({ dedupe_key }) => dedupe_key)).toEqual([
        `look_around_unread:${last}`,
      ]);
    });

    test("after a run that asked nothing of a place it does until the channel is told so, once, on the second; after one that read it, it does not", async () => {
      const { id } = await lookAround();
      const seen: [boolean, number][] = [];
      for (let n = 0; n < 3; n += 1) {
        const runId = await marked(id);
        // Not judged yet.
        expect(await opens(id)).toBe(true);
        await judge();
        await post();
        await ended("sent");
        expect(await readsOf(runId)).toEqual(["not_read"]);
        seen.push([await opens(id), (await said()).length]);
      }
      expect(seen).toEqual([
        [true, 0],
        [false, 1],
        [false, 1],
      ]);
      await asked("/repos/acme/app/issues", 200);
      await marked(id);
      await judge();
      expect(await createPostgresRoutineStore(db).lastMarks(id)).toEqual(marks);
    });

    test.each([
      ["refused", "/repos/acme/app/issues", 403],
      ["failed", "/repos/acme/app/issues", 502],
      ["not found, whatever is asked there", "/repos/acme/app/issues/7", 404],
      ["known by a search alone", "/search/issues?q=*", 200],
    ])(
      "it does after every run whose place is %s, told or not",
      async (_, path, status) => {
        const { id } = await lookAround();
        await asked(path, status);
        for (let n = 0; n < 3; n += 1) {
          await marked(id);
          await judge();
          await post();
          expect(await opens(id)).toBe(true);
        }
      },
    );

    test("a place told of as not read does not keep it closed when another was refused, or when it was itself told of as refused", async () => {
      const code: LookAroundSource = {
        id: randomUUID(),
        kind: "code",
        repositoryId: "r1",
      };
      const mixed = await lookAround([ISSUES, code]);
      const alone = await lookAround();
      await asked("/repos/acme/app/contents/README.md", 403);
      for (let n = 0; n < 2; n += 1) {
        await marked(mixed.id);
        await marked(alone.id);
        await judge();
      }
      await post();
      await ended("sent");
      expect(await opens(alone.id)).toBe(false);
      expect(await opens(mixed.id)).toBe(true);

      await client.query("DELETE FROM egress_requests");
      const refused = await lookAround();
      await asked("/repos/acme/app/issues", 403);
      await marked(refused.id);
      await judge();
      await client.query("DELETE FROM egress_requests");
      for (let n = 0; n < 2; n += 1) {
        const runId = await marked(refused.id);
        await judge();
        expect(await readsOf(runId)).toEqual(["not_read"]);
        expect(await opens(refused.id)).toBe(true);
      }
    });

    test("one place of two not read, or not known to be read, opens it", async () => {
      const { id } = await lookAround([ISSUES, TRACKER]);
      await asked("/repos/acme/app/issues", 200);
      await called("mcp__tracker__list", "unknown");
      const runId = await marked(id);
      await judge();
      expect(await readsOf(runId)).toEqual([null, undefined]);
      expect(await opens(id)).toBe(true);
    });

    test("a run from before runs were judged opens none; one that should have been judged and was not does", async () => {
      const { id } = await lookAround();
      await marked(id, { endedAgo: "3 hours" });
      await judge();
      expect(await opens(id)).toBe(false);
      await asked("/repos/acme/app/issues", 200);
      await marked(id);
      await judge();
      expect(await opens(id)).toBe(false);
      await marked(id, { endedAgo: "2 hours" });
      await judge();
      expect(await opens(id)).toBe(true);
    });
  });

  test("a repository that only ever answers 404 to what is asked of it is told once, on the second run in a row", async () => {
    const code: LookAroundSource = {
      id: randomUUID(),
      kind: "code",
      repositoryId: "r1",
    };
    const { id } = await lookAround([code]);
    await asked("/repos/acme/app/contents/README.md", 404);
    await asked("/repos/acme/app/git/trees/main", 404);
    const told: number[] = [];
    for (let n = 0; n < 3; n += 1) {
      const runId = await run(id);
      await judge();
      await post();
      expect(await readsOf(runId)).toEqual([undefined]);
      told.push((await said()).length);
    }
    expect(told).toEqual([0, 1, 1]);
    // One of them read since, whatever else is gone.
    await asked("/repos/acme/app/contents/src", 200);
    const read = await run(id);
    await judge();
    expect(await readsOf(read)).toEqual([null]);
  });

  test("a repository the session worked in or attached is code read, and a GitHub read Werft refused, of a place not known, is told on the second run in a row", async () => {
    const code: LookAroundSource = {
      id: randomUUID(),
      kind: "code",
      repositoryId: "r1",
    };
    const { id } = await lookAround([code, ISSUES]);
    await recorded(
      `INSERT INTO session_repository_attachments (session_id, repository_id,
         attempt_id, branch, status, git_commit, receipt_id, settled_at)
       VALUES ($1, 'r1', 'att', 'main', 'attached', 'abc', gen_random_uuid(),
         now())`,
      [world.sessionId],
    );
    await recorded(
      `INSERT INTO egress_denials (id, session_id, attempt_id, host, port,
         created_at, connection_reason, method)
       VALUES (gen_random_uuid(), $1, 'att', 'api.github.com', 443,
         now() - interval '2 minutes', 'github_unavailable', 'GET')`,
      [world.sessionId],
    );
    const runId = await run(id);
    await judge();
    await post();
    expect(await readsOf(runId)).toEqual([null, undefined]);
    expect(await said()).toEqual([]);
    const second = await run(id);
    await judge();
    await post();
    expect(await readsOf(second)).toEqual([null, undefined]);
    expect((await said()).map(({ body }) => body.for_members)).toEqual([
      "The look-around 'morning rounds' couldn't look at: issues and pull requests of acme/app (it could not be read, or was not read, this time).",
    ]);
  });

  /** The engine's events of one call of the server's tool that answered. */
  const answered = async () => {
    const at = new Date(Date.now() - 120_000);
    const of = (type: string, payload: object) => ({
      sessionId: world.sessionId,
      attemptId: null,
      sourceSequence: null,
      occurredAt: at,
      createdAt: at,
      type,
      payload: { type, ...payload },
    });
    await db.insert(schema.events).values([
      of("tool_use", {
        tool_call: { id: "t1", name: "mcp__tracker__list", input: {} },
      }),
      of("tool_result", {
        tool_result: { tool_call_id: "t1", is_error: false, text: "x" },
      }),
    ] as never);
  };
  const project = async () => {
    await client.query(
      "UPDATE neutral_field_progress SET filled_through = 9223372036854775807 WHERE id = 1",
    );
    await projectToolCalls(db, { batchSize: 1000, budgetMs: 5000 });
  };

  test("a run waits to be judged until its tool calls are on record", async () => {
    const { id } = await lookAround([TRACKER]);
    await answered();
    const runId = await run(id);
    await judge();
    expect(await readsOf(runId)).toBeUndefined();
    await project();
    await judge();
    expect(await readsOf(runId)).toEqual([null]);
  });

  test.each([1, 2, 3, 4, 5, 6])(
    "tool calls that come on record as the run is judged, after its query %d, are not missed",
    async (query) => {
      const { id } = await lookAround([TRACKER]);
      await answered();
      const runId = await run(id);
      let queries = 0;
      const between = new Proxy(db, {
        get(target, key) {
          if (key !== "execute") return Reflect.get(target, key);
          return async (statement: Parameters<Database["execute"]>[0]) => {
            const rows = await target.execute(statement);
            queries += 1;
            if (queries === query) await project();
            return rows;
          };
        },
      });
      const { tools, toolRecords } =
        await createPostgresLookAroundReads(between).evidence(runId);
      expect(queries).toBe(6);
      expect(tools.length > 0 || toolRecords === "coming").toBe(true);
    },
  );

  test("a run whose tool calls are not on record in time tells nothing of the server, and is not counted", async () => {
    const { id } = await lookAround([TRACKER, ISSUES]);
    await asked("/repos/acme/app/issues", 200);
    const earlier = await run(id);
    await judge();
    await answered();
    const late = await run(id, { endedAgo: "110 seconds" });
    await judge();
    await post();
    expect(await readsOf(earlier)).toEqual(["not_read", null]);
    expect(await readsOf(late)).toEqual([undefined, null]);
    expect(await said()).toEqual([]);
  });

  test("[보안] a run that watched another channel tells it in the home channel, to members alone", async () => {
    await client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
         installation_id, external_surface_id, surface_kind, mode, home,
         listen, ceiling_actions, ceiling_disclosure, status)
       VALUES (gen_random_uuid(), $1, $2, 'slack', $3, 'C0HOME',
         'public_channel', 'on', true, 'mention', '{}', 'full', 'ready')`,
      [world.workspaceId, world.agentId, world.installationId],
    );
    const other: LookAroundSource = {
      id: randomUUID(),
      kind: "channel",
      channelId: "C2",
    };
    const { id } = await lookAround([ISSUES, other]);
    await asked("/repos/acme/app/issues", 403);
    const runId = await run(id);
    await client.query(
      `INSERT INTO look_around_channels (run_id, source_id, channel_id, state,
         reason) VALUES ($1, $2, 'C2', 'skipped', 'private_channel')`,
      [runId, other.id],
    );
    await judge();
    await post();
    const { rows } = await client.query(
      "SELECT channel_id, body -> 'members_only' AS members_only FROM slack_outbox WHERE dedupe_key = $1",
      [`look_around_unread:${runId}`],
    );
    expect(rows).toEqual([{ channel_id: "C0HOME", members_only: true }]);

    // Those it read, and its routine's own, are all public or it is not told.
    const known = (channelId: string, kind: string | null) =>
      client.query(
        `UPDATE surface_bindings SET surface_kind = $2, status =
           CASE WHEN $2::text IS NULL THEN 'pending_approval' ELSE 'ready' END
         WHERE external_surface_id = $1`,
        [channelId, kind],
      );
    await client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
         installation_id, external_surface_id, surface_kind, mode, home,
         listen, ceiling_actions, ceiling_disclosure, status)
       VALUES (gen_random_uuid(), $1, $2, 'slack', $3, 'C2',
         'public_channel', 'on', false, 'mention', '{}', 'full', 'ready')`,
      [world.workspaceId, world.agentId, world.installationId],
    );
    await client.query(
      `UPDATE look_around_channels SET state = 'read', reason = NULL,
         turn_id = gen_random_uuid() WHERE run_id = $1`,
      [runId],
    );
    const outbox = createPostgresSlackOutboxStore(db);
    const claim = () => outbox.claim({ limit: 10, leaseMs: 30_000 });
    for (const channelId of ["C1", "C2"]) {
      for (const kind of ["private_channel", null]) {
        await client.query("DELETE FROM slack_outbox");
        await known(channelId, kind);
        await post();
        expect(await said()).toEqual([]);
        await known(channelId, "public_channel");
        await post();
        expect(await said()).toHaveLength(1);
        await known(channelId, kind);
        expect(await claim()).toEqual([]);
        await known(channelId, "public_channel");
        const [row] = await claim();
        if (row === undefined) throw new Error("not claimed");
        await known(channelId, kind);
        expect(await outbox.beginSend(row)).toBe(false);
        await known(channelId, "public_channel");
        expect(await outbox.beginSend(row)).toBeTruthy();
      }
    }
  });

  test("a run that did not open names the place taken from the agent alone, and past tasks are told of once", async () => {
    const { id } = await lookAround([ISSUES, PAST]);
    off = [ISSUES.id];
    const skipped = await run(id, {
      state: "skipped",
      reason: "source_unreadable",
    });
    await judge();
    await post();
    expect(await readsOf(skipped)).toEqual(["turned_off", undefined]);
    expect((await said())[0]?.body.for_members).toContain(
      "(turned off or removed in the agent's settings)",
    );
    off = [];
    await asked("/repos/acme/app/issues", 200);
    await called("mcp__werft__find_work", "failed");
    await run(id);
    await judge();
    await post();
    expect((await said())[1]?.body.for_members).toBe(
      "The look-around 'morning rounds' couldn't look at: this agent's past tasks (reading it failed).",
    );
    await run(id);
    await judge();
    await post();
    expect(await said()).toHaveLength(2);
  });

  test("a channel is told of by the name it was last read by, and one that is private or not known not to be by none", async () => {
    const channel = (channelId: string): LookAroundSource => ({
      id: randomUUID(),
      kind: "channel",
      channelId,
    });
    const places = [channel("C0SECRET"), channel("C0LATE"), channel("C0LEFT")];
    const { id } = await lookAround(places);
    await client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
         installation_id, external_surface_id, surface_kind, mode, home,
         listen, ceiling_actions, ceiling_disclosure, status)
       VALUES (gen_random_uuid(), $1, $2, 'slack', $3, 'C0HOME',
         'public_channel', 'on', true, 'mention', '{}', 'full', 'ready')`,
      [world.workspaceId, world.agentId, world.installationId],
    );
    const watched = async (reasons: (string | null)[]) => {
      const runId = await run(id);
      for (const [n, place] of places.entries()) {
        const reason = reasons[n] ?? null;
        await client.query(
          `INSERT INTO look_around_channels (run_id, source_id, channel_id,
             channel_name, state, reason, turn_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            runId,
            place.id,
            place.kind === "channel" ? place.channelId : null,
            reason === null ? `name-${n}` : null,
            reason === null ? "read" : "skipped",
            reason,
            reason === null ? randomUUID() : null,
          ],
        );
      }
      await judge();
      await post();
    };
    await watched([null, null, null]);
    expect(await said()).toEqual([]);
    await watched(["private_channel", "unavailable", "not_in_channel"]);
    const [told] = await said();
    expect(told?.body.for_members).toBe(
      "The look-around 'morning rounds' couldn't look at: a Slack channel (it is private, or the agent cannot see it), a Slack channel (it could not be read in time), a Slack channel (the agent is not in it).",
    );
    // The name goes beside the line, for the post to use if it still may.
    expect(JSON.stringify(told?.body.look_around_news)).toContain("name-2");
    expect(JSON.stringify(told)).not.toMatch(/name-[01]|C0SECRET|C0LATE/);
  });

  test("runs started one after another by hand are each judged, however many, and what the first could not read is told; so is one that began over a day ago", async () => {
    const { id } = await lookAround();
    await asked("/repos/acme/app/issues", 403, "10 minutes");
    const ids: string[] = [];
    for (let ago = 6; ago > 0; ago -= 1) {
      ids.push(await run(id, { endedAgo: `${ago} minutes` }));
    }
    await judge();
    await post();
    expect(await Promise.all(ids.map(readsOf))).toEqual(
      ids.map(() => ["refused"]),
    );
    expect((await said()).map(({ dedupe_key }) => dedupe_key)).toEqual([
      `look_around_unread:${ids[0]}`,
    ]);

    const slow = await lookAround();
    const long = await run(slow.id);
    await client.query(
      "UPDATE routine_runs SET scheduled_at = now() - interval '2 days' WHERE id = $1",
      [long],
    );
    await judge();
    expect(await readsOf(long)).toEqual(["refused"]);
  });

  test("a run just over, long over, failed or of a deleted routine is not judged, nor does a request after its end count", async () => {
    const { id } = await lookAround();
    const ids = [
      await run(id, { endedAgo: "2 hours" }),
      await run(id, { state: "failed", reason: "failed" }),
      await run(id, { endedAgo: "5 seconds" }),
    ];
    await judge();
    expect(await Promise.all(ids.map(readsOf))).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    await asked("/repos/acme/app/issues", 200, "10 seconds");
    const over = await run(id);
    await judge();
    expect(await readsOf(over)).toEqual(["not_read"]);

    const gone = await lookAround();
    const last = await run(gone.id);
    await createPostgresRoutineStore(db).remove(gone.id);
    await judge();
    await post();
    expect(await readsOf(last)).toBeUndefined();
    expect(await said()).toEqual([]);
  });
});
