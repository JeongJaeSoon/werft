import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { auditEventSchema } from "@werft-ai/contracts";
import { callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  authzDecisions,
  memberships,
  receipts,
  sessions,
  users,
  workspaces,
} from "../schema.ts";
import { routineInput, routineWorld } from "../testing/routines.ts";
import { makeFixtureRelease, sessionPinColumns } from "../testing/spec-pins.ts";
import { createPostgresAuditLogReader } from "./audit-events.ts";
import { createPostgresDecisionLog } from "./authz-decisions.ts";

describe("audit log reader: one agent's rows and MCP calls", () => {
  let client: PGlite;
  let db: Database;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterAll(async () => {
    await client.close();
  });

  async function workspace() {
    const id = randomUUID();
    await db
      .insert(workspaces)
      .values({ id, slug: `ws-${id.slice(0, 8)}`, name: "Acme" });
    return id;
  }

  async function decision(
    ownerId: string,
    agentId: string | null,
    fields: Partial<typeof authzDecisions.$inferInsert> = {},
  ) {
    const id = randomUUID();
    await db.insert(authzDecisions).values({
      id,
      ownerId,
      principalKind: "user",
      principalId: randomUUID(),
      agentId,
      surface: { kind: "web" },
      action: "agent.manage",
      resourceKind: "agent",
      resourceId: agentId,
      outcome: "allow",
      reasonCode: "ok",
      policyVersion: "m17",
      requestId: `req-${id}`,
      ...fields,
    });
    return id;
  }

  async function receipt(
    ownerId: string,
    fields: Partial<typeof receipts.$inferInsert>,
  ) {
    const id = randomUUID();
    await db.insert(receipts).values({
      id,
      ownerId,
      operation: "update_agent",
      targetRef: { resource: { kind: "agent", id: randomUUID() } },
      status: "succeeded",
      actor: null,
      requestId: null,
      ...fields,
    });
    return id;
  }

  test("an egress destination receipt says it was a block when its row was one", async () => {
    const ownerId = await workspace();
    const written = (operation: string, result: Record<string, unknown>) =>
      receipt(ownerId, {
        operation,
        targetRef: { resource: { kind: "workspace", id: ownerId } },
        result,
      });
    const added = await written("allow_egress_destination", { kind: "block" });
    const removed = await written("remove_egress_destination", {
      kind: "block",
    });
    const allowed = await written("allow_egress_destination", {});
    const other = await written("update_agent", { kind: "block" });

    const page = await createPostgresAuditLogReader(db).page(
      ownerId,
      {},
      undefined,
      10,
    );
    const marked = new Map(page.items.map((row) => [row.id, row.egress_block]));
    expect(
      [added, removed, allowed, other].map((id) => marked.get(id)),
    ).toEqual([true, true, undefined, undefined]);
    expect(page.items.some((row) => "renamed" in row)).toBe(false);
  });

  test("a revoked token's receipt says its server and end, and only what no one asked for is automatic", async () => {
    const ownerId = await workspace();
    const written = (
      operation: string,
      result: Record<string, unknown>,
      actor: (typeof receipts.$inferInsert)["actor"] = null,
    ) =>
      receipt(ownerId, {
        operation,
        targetRef: { resource: { kind: "workspace", id: ownerId } },
        result,
        actor,
      });
    const person = { ...byAgent(randomUUID()), agent_id: null };
    const ended = { server_id: randomUUID(), subject: "workspace" };
    const ids = [
      await written("revoke_mcp_token", {
        ...ended,
        name: "linear",
        outcome: "gave_up",
      }),
      // The server's row was gone.
      await written("revoke_mcp_token", {
        ...ended,
        name: "",
        outcome: "revoked",
      }),
      await written("register_extension", { by: "env_import" }),
      await written("register_extension", { by: "env_import" }, person),
      // Who did it is not on record.
      await written("revoke_execution", { outcome: "stopped" }),
      // A command on the server, under each name it goes by.
      await written("reset_password", { issued_by: "operator_cli" }),
      await written("set_primary_owner", { via: "operator_cli" }),
      await written("register_extension", { by: "operator_cli" }),
      await written("reset_password", { issued_by: "operator_cli" }, person),
    ];
    const { items } = await createPostgresAuditLogReader(db).page(
      ownerId,
      {},
      undefined,
      10,
    );
    const rows = new Map(items.map((row) => [row.id, row]));
    for (const row of items) auditEventSchema.parse(row);
    expect(ids.map((id) => rows.get(id)?.token_revocation)).toEqual([
      { server: "linear", outcome: "gave_up" },
      { server: null, outcome: "revoked" },
      ...Array(7).fill(undefined),
    ]);
    expect(ids.map((id) => rows.get(id)?.automatic)).toEqual([
      true,
      true,
      true,
      ...Array(6).fill(undefined),
    ]);
    expect(ids.map((id) => rows.get(id)?.operator)).toEqual([
      ...Array(5).fill(undefined),
      true,
      true,
      true,
      undefined,
    ]);
  });

  test.each([
    ["the workspace's", "workspace", true],
    ["an agent's", `agent:${randomUUID()}`, true],
    ["a person's", `user:${randomUUID()}`, false],
    ["nobody's on record", undefined, false],
    ["nobody's, said as null", null, false],
    ["an agent's with no id", "agent:", false],
    ["of a kind not known", `team:${randomUUID()}`, false],
    ["that only begins like the workspace's", "workspace:1", false],
    ["that only ends like an agent's", `my agent:${randomUUID()}`, false],
  ])(
    "a revoked token's row names the server only of a shared connection: %s",
    async (_, subject, named) => {
      const ownerId = await workspace();
      await receipt(ownerId, {
        operation: "revoke_mcp_token",
        targetRef: { resource: { kind: "workspace", id: ownerId } },
        result: { subject, name: "linear", outcome: "revoked" },
        actor: null,
      });
      const { items } = await createPostgresAuditLogReader(db).page(
        ownerId,
        {},
        undefined,
        10,
      );
      expect(items.map((row) => row.token_revocation)).toEqual([
        { server: named ? "linear" : null, outcome: "revoked" },
      ]);
    },
  );

  const own = (operation: string, result: Record<string, unknown> = {}) =>
    [operation, result] as const;
  const from = (kind: string, user: string | null = null) => ({
    kind,
    user_id: user,
  });
  const synced = (kind: string, user: string | null = null) => ({
    by: "sync",
    git: { trigger: from(kind, user) },
  });

  test("what a check someone asked for wrote is that person's, in the list, its count and its filter", async () => {
    const ownerId = await workspace();
    const person = randomUUID();
    const other = randomUUID();
    const write = (
      [operation, result]: ReturnType<typeof own>,
      actor: (typeof receipts.$inferInsert)["actor"] = null,
    ) =>
      receipt(ownerId, {
        operation,
        targetRef: { resource: { kind: "workspace", id: ownerId } },
        result,
        actor,
      });
    const theirs = [
      await write(own("register_extension", synced("manual", person))),
      // Whatever the kind says: someone asked.
      await write(own("register_extension", synced("daily", person))),
      await write(
        own("approve_extension", {
          by: "sync",
          trigger: from("manual", person),
        }),
      ),
      await write(
        own("set_skill_repository_switch", {
          by: "sync",
          trigger: from("ref", person),
        }),
      ),
    ];
    const signedIn = {
      ...byAgent(randomUUID()),
      agent_id: null,
      actor_user_id: other,
    };
    const notTheirs = [
      await write(own("register_extension", synced("webhook"))),
      // Who acted is on record, and is not who asked for a check.
      await write(own("approve_extension", synced("manual", person)), signedIn),
      await write(own("approve_extension", synced("manual", person)), {
        ...signedIn,
        actor_user_id: null,
      }),
      // Not a check's receipt.
      await write(own("update_agent", { trigger: from("manual", person) })),
    ];
    const reader = createPostgresAuditLogReader(db);
    const { items } = await reader.page(ownerId, {}, undefined, 20);
    for (const row of items) auditEventSchema.parse(row);
    const rows = new Map(items.map((row) => [row.id, row]));
    expect(
      [...theirs, ...notTheirs].map((id) => [
        rows.get(id)?.actor.user_id,
        rows.get(id)?.automatic,
      ]),
    ).toEqual([
      ...theirs.map(() => [person, undefined]),
      [null, true],
      [other, undefined],
      [null, undefined],
      [null, undefined],
    ]);
    const filter = { actor_user_id: person };
    const kept = await reader.page(ownerId, filter, undefined, 20);
    expect(kept.items.map((row) => row.id).sort()).toEqual([...theirs].sort());
    expect(await reader.count(ownerId, filter, 100)).toEqual({
      decision: 0,
      receipt: theirs.length,
    });
  });

  describe("who a receipt without an actor is from", () => {
    const marked = async (
      [operation, result]: ReturnType<typeof own>,
      actor: (typeof receipts.$inferInsert)["actor"] = null,
    ) => {
      const ownerId = await workspace();
      await receipt(ownerId, {
        operation,
        targetRef: { resource: { kind: "workspace", id: ownerId } },
        result,
        actor,
      });
      const { items } = await createPostgresAuditLogReader(db).page(
        ownerId,
        {},
        undefined,
        10,
      );
      return items[0]?.automatic;
    };
    const named = (cases: readonly ReturnType<typeof own>[]) =>
      cases.map((one) => [`${one[0]} ${JSON.stringify(one[1])}`, one] as const);

    // A booked deletion still says who booked it, and that is not who ran it.
    const booked = { scheduled_by: randomUUID() };
    test.each(
      named([
        own("adjust_unknown_budget"),
        own("archive_deleted_code_channel"),
        own("create_egress_ca"),
        own("defer_inactive_session"),
        own("delete_conversation", booked),
        own("delete_departed_memory"),
        own("delete_inactive_session"),
        own("delete_memory_again"),
        own("enroll_conversation_runtime_token"),
        own("expire_conversation_runtime_token"),
        own("finish_disable_member"),
        own("lock_login"),
        own("note_slack_deactivation"),
        own("purge_inactive_session"),
        own("read_workspace_mcp_tools"),
        own("refuse_egress"),
        own("release_conversation_deletions"),
        own("revoke_egress_token"),
        own("revoke_mcp_token"),
        own("rotate_egress_ca"),
        own("register_extension", synced("webhook")),
        own("register_extension", synced("daily")),
        own("approve_extension", { by: "sync", trigger: from("webhook") }),
        own("set_skill_repository_switch", {
          by: "sync",
          trigger: from("push"),
        }),
        own("set_skill_repository_switch", {
          by: "sync",
          trigger: from("daily"),
        }),
        own("register_extension", { by: "env_import" }),
        own("resolve_unknown_budget", { by: "reconciler" }),
        own("set_conversation_rollout", { by: "shadow_day" }),
        own("set_conversation_rollout", { by: "answers_when_called" }),
        own("share_session", { by: "scheduled_check" }),
        own("share_session", { by: "slack_answer" }),
        own("share_session", { by: "slack_event" }),
        own("block_member", { via: "slack" }),
        own("disable_member", { via: "slack" }),
        own("disconnect_slack_system_app", { via: "slack" }),
        own("unblock_member", { via: "slack" }),
        own("block_member", { via: "login_provider" }),
        own("disable_member", { via: "login_provider" }),
        own("enable_member", { via: "login_provider" }),
        own("unblock_member", { via: "login_provider" }),
        own("set_primary_owner", { via: "upgrade" }),
        own("add_team_member", { reason_code: "team_without_manager" }),
        own("set_team_member_role", { reason_code: "team_without_manager" }),
        own("set_repository_github_app", { pinned_by: "claim" }),
        own("connect_monitoring", { from_environment: true }),
      ]),
    )("%s is the platform's, unless it names someone", async (_, one) => {
      expect(await marked(one)).toBe(true);
      const person = { ...byAgent(randomUUID()), agent_id: null };
      expect(await marked(one, person)).toBeUndefined();
    });

    test.each(
      named([
        own("append_message"),
        own("close"),
        own("connect_monitoring", { from_environment: false }),
        own("delete_slack_app"),
        own("disable_member", { via: "manager" }),
        own("disconnect_slack_system_app"),
        own("enable_member"),
        own("interject_look_around"),
        own("interrupt"),
        own("issue_password_reset", { by: "operator_cli" }),
        own("pause"),
        own("register_extension"),
        own("register_extension", { by: "sync" }),
        own("register_extension", synced("manual")),
        own("register_extension", { ...synced("daily"), by: "someone" }),
        own("approve_extension", { by: "sync" }),
        own("set_skill_repository_switch", { by: "sync" }),
        own("resolve_unknown_budget", { by: "operator_cli" }),
        own("revoke_execution"),
        own("set_password_login", { by: "operator_cli" }),
        own("set_primary_owner", { via: "operator_cli" }),
        own("set_repository_github_app", { pinned_by: "operator" }),
        own("stop_archived_code_channel"),
        own("unblock_member", { via: "password_reset" }),
        own("unlink_company_account", { via: "login_provider" }),
        // A mark of another operation tells nothing here.
        own("update_agent", { via: "slack" }),
      ]),
    )("%s does not say", async (_, one) => {
      expect(await marked(one)).toBeUndefined();
    });
  });

  test("a member turned off or on at another service's word says whose, in rows from before the service's name was kept too; the list, the count and the filter by person agree", async () => {
    const ownerId = await workspace();
    const reader = createPostgresAuditLogReader(db);
    const person = randomUUID();
    const turned = (
      operation: string,
      result: Record<string, unknown>,
      actor: (typeof receipts.$inferInsert)["actor"] = null,
    ) =>
      receipt(ownerId, {
        operation,
        targetRef: { user_id: person, workspace_id: ownerId },
        result,
        actor,
      });
    const company = { via: "login_provider", provider_id: randomUUID() };
    const causes = new Map([
      [
        await turned("disable_member", { via: "slack" }),
        { kind: "slack", name: null },
      ],
      [
        await turned("enable_member", { ...company, provider_name: "Okta" }),
        { kind: "login_provider", name: "Okta" },
      ],
      [
        await turned("block_member", company),
        { kind: "login_provider", name: null },
      ],
      // Nobody else's word: a person's own act, and the platform's upgrade.
      [
        await turned(
          "disable_member",
          { via: "slack" },
          {
            principal: { kind: "user", id: person },
            actor_user_id: person,
            agent_id: null,
          },
        ),
        undefined,
      ],
      [await turned("set_primary_owner", { via: "upgrade" }), undefined],
    ] as const);
    const { items } = await reader.page(ownerId, {}, undefined, 10);
    expect(new Map(items.map(({ id, cause }) => [id, cause]))).toEqual(causes);
    expect((await reader.count(ownerId, {}, 10)).receipt).toBe(causes.size);
    // Whose account it was did not do it.
    const own = { actor_user_id: person };
    const theirs = await reader.page(ownerId, own, undefined, 10);
    expect(theirs.items.map(({ cause }) => cause)).toEqual([undefined]);
    expect((await reader.count(ownerId, own, 10)).receipt).toBe(1);
  });

  test("a receipt of a request that was authorized again names the first one of it, and no other receipt names any", async () => {
    const [ownerId, other] = [await workspace(), await workspace()];
    const sessionId = randomUUID();
    const exchange = randomUUID();
    const start = Date.now() - 60 * 60_000;
    const call = (
      second: number,
      exchangeId?: string,
      over: { owner?: string; session?: string } = {},
    ) =>
      receipt(over.owner ?? ownerId, {
        operation: "call_mcp",
        status: "accepted",
        targetRef: {
          session_id: over.session ?? sessionId,
          turn_id: "1",
          request_id: null,
        },
        result: {
          server_id: "linear",
          tool: "create_issue",
          ...(exchangeId && { exchange_id: exchangeId }),
        },
        createdAt: new Date(start + second * 1000),
      });
    // Before the first one, and another workspace's or session's.
    await call(1, exchange, { owner: other });
    const elsewhere = await call(2, exchange, { session: randomUUID() });
    const first = await call(10, exchange);
    const again = await call(20, exchange);
    const third = await call(70, exchange);
    const alike = await call(30, randomUUID());
    const old = [await call(40), await call(50)];
    const { items } = await createPostgresAuditLogReader(db).page(
      ownerId,
      {},
      undefined,
      20,
    );
    const named = new Map(items.map((row) => [row.id, row.recheck_of]));
    expect(named).toEqual(
      new Map<string, string | undefined>([
        [elsewhere, undefined],
        [first, undefined],
        [again, first],
        [third, first],
        [alike, undefined],
        ...old.map((id) => [id, undefined] as const),
      ]),
    );
  });

  const byAgent = (agentId: string) => ({
    principal: { kind: "user" as const, id: randomUUID() },
    actor_user_id: null,
    agent_id: agentId,
  });

  // An MCP call as the egress proxy records it for a session nobody created.
  const mcpCall = (agentId: string, tool?: string) => ({
    operation: "call_mcp",
    status: "accepted" as const,
    targetRef: { session_id: randomUUID(), turn_id: "1", request_id: null },
    result: {
      attempt_id: randomUUID(),
      agent_id: agentId,
      server_id: "linear",
      ...(tool === undefined ? {} : { tool }),
    },
  });

  // Another session receipt whose result names the session's agent.
  const sessionReceipt = (operation: string, agentId: string) => ({
    operation,
    targetRef: { session_id: randomUUID(), turn_id: "1", request_id: null },
    result: { agent_id: agentId, release_id: randomUUID() },
  });

  // An agent and a session of its release: a push names the session alone.
  async function agentSession(ownerId: string) {
    const releaseId = await makeFixtureRelease(db, { workspaceId: ownerId });
    const [release] = await db
      .select({ agentId: agentReleases.agentId })
      .from(agentReleases)
      .where(eq(agentReleases.id, releaseId));
    const sessionId = randomUUID();
    await db.insert(sessions).values({
      id: sessionId,
      ownerId,
      workspaceId: ownerId,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      agentReleaseId: releaseId,
      ...sessionPinColumns(),
    });
    return { agentId: release?.agentId as string, sessionId };
  }

  const push = (sessionId: string) => ({
    operation: "push",
    targetRef: {
      session_id: sessionId,
      turn_id: null,
      request_id: randomUUID(),
    },
    result: { push_request_id: randomUUID(), approved_by: null },
  });

  const reader = () => createPostgresAuditLogReader(db);

  test("agent_id keeps that agent's decisions, receipts and actorless session receipts, and nothing of another agent", async () => {
    const ownerId = await workspace();
    const { agentId: mine, sessionId: mySession } = await agentSession(ownerId);
    const { agentId: other, sessionId: otherSession } =
      await agentSession(ownerId);
    const kept = [
      await decision(ownerId, mine),
      await receipt(ownerId, { actor: byAgent(mine) }),
      await receipt(ownerId, mcpCall(mine, "create_issue")),
      ...(await Promise.all(
        [
          "fetch_github_package",
          "fetch_package",
          "mint_github_token",
          "dispatch_workflow",
          "rerun_workflow",
          "review_pull_request",
          "merge_pull_request",
          "attach_repository",
        ].map((operation) => receipt(ownerId, sessionReceipt(operation, mine))),
      )),
      await receipt(ownerId, push(mySession)),
    ].sort();
    await decision(ownerId, other);
    await decision(ownerId, null);
    await receipt(ownerId, { actor: byAgent(other) });
    await receipt(ownerId, mcpCall(other, "create_issue"));
    // A person's list holds the call that names them, and no actorless one.
    const person = randomUUID();
    const theirs = await receipt(ownerId, {
      ...mcpCall(other, "create_issue"),
      actor: {
        principal: { kind: "user", id: person },
        actor_user_id: person,
        agent_id: other,
      },
    });
    const { items } = await reader().page(
      ownerId,
      { actor_user_id: person },
      undefined,
      50,
    );
    expect(items.map((row) => row.id)).toEqual([theirs]);
    await receipt(ownerId, sessionReceipt("fetch_package", other));
    await receipt(ownerId, push(otherSession));
    // A result naming the agent speaks for it only on what its session did.
    await receipt(ownerId, { result: { agent_id: mine } });
    // Another workspace's decision and call naming the same agent; a push here
    // naming a session of another workspace's agent.
    const elsewhere = await workspace();
    await decision(elsewhere, mine);
    await receipt(elsewhere, mcpCall(mine, "create_issue"));
    const { agentId: foreign, sessionId: foreignSession } =
      await agentSession(elsewhere);
    await receipt(ownerId, push(foreignSession));
    expect(
      (await reader().page(ownerId, { agent_id: foreign }, undefined, 50))
        .items,
    ).toEqual([]);

    for (const agentId of [mine, mine.toUpperCase()]) {
      const page = await reader().page(
        ownerId,
        { agent_id: agentId },
        undefined,
        50,
      );
      expect(page.items.map((row) => row.id).sort()).toEqual(kept);
      expect(page.items.map((row) => row.actor.agent_id)).toEqual(
        Array.from({ length: 12 }, () => mine),
      );
      expect(await reader().count(ownerId, { agent_id: agentId }, 50)).toEqual({
        decision: 1,
        receipt: 11,
      });
    }
  });

  test("the people named are the workspace's members, disabled ones too, by id and name alone", async () => {
    const [ours, theirs] = [await workspace(), await workspace()];
    const join = async (
      workspaceId: string,
      displayName: string,
      disabledAt: Date | null = null,
      // The list is in joining order, and two joins can share a millisecond.
      createdAt = new Date(),
    ) => {
      const id = randomUUID();
      await db
        .insert(users)
        .values({ id, email: `${id}@example.invalid`, displayName });
      await db.insert(memberships).values({
        workspaceId,
        userId: id,
        role: "member",
        disabledAt,
        createdAt,
      });
      return { user_id: id, display_name: displayName };
    };
    const mina = await join(ours, "Mina", null, new Date(Date.now() - 1000));
    const gone = await join(ours, "Gone", new Date());
    await join(theirs, "Elsewhere");
    expect(await createPostgresAuditLogReader(db).actors(ours)).toEqual([
      mina,
      gone,
    ]);
  });

  test("an MCP call lists its server and tool; a call naming no tool lists the server alone; no other row lists either", async () => {
    const ownerId = await workspace();
    const agentId = randomUUID();
    const call = await receipt(ownerId, mcpCall(agentId, "create_issue"));
    const toolless = await receipt(ownerId, {
      ...mcpCall(agentId),
      status: "failed",
    });
    // A result naming a server is no MCP call unless the operation says so.
    const other = await receipt(ownerId, {
      result: { server_id: "linear", tool: "create_issue" },
    });
    const decided = await decision(ownerId, agentId);

    const page = await reader().page(ownerId, {}, undefined, 50);
    const mcpOf = new Map(page.items.map((row) => [row.id, row.mcp]));
    expect(Object.fromEntries(mcpOf)).toEqual({
      [call]: { server: "linear", tool: "create_issue" },
      [toolless]: { server: "linear", tool: null },
      [other]: null,
      [decided]: null,
    });
  });

  test("a call or a push request of a routine's run carries the routine's id, its name left to who may see it; no other row carries one", async () => {
    const owner = await workspace();
    const routineId = randomUUID();
    const call = mcpCall(randomUUID(), "dispatch_workflow");
    const asCall = (id: string) => ({
      ...call,
      result: { ...call.result, routine_id: id },
    });
    const ids = {
      call: await receipt(owner, asCall(routineId)),
      push: await receipt(owner, {
        operation: "request_push",
        result: { routine_id: routineId },
      }),
      // The routine's own management receipts name it too, but are no call of its run.
      managed: await receipt(owner, {
        operation: "pause_routine",
        result: { routine_id: routineId },
      }),
      person: await receipt(owner, call),
      forged: await receipt(owner, asCall("not-a-uuid")),
    };
    const page = await reader().page(owner, {}, undefined, 50);
    expect(
      Object.fromEntries(
        Object.entries(ids).map(([name, id]) => [
          name,
          page.items.find((row) => row.id === id)?.routine ?? null,
        ]),
      ),
    ).toEqual({
      call: { id: routineId, name: null },
      push: { id: routineId, name: null },
      managed: null,
      person: null,
      forged: null,
    });
  });

  test("a decision under an action name since dropped is still listed, found by it and counted", async () => {
    const ownerId = await workspace();
    for (const action of [
      "agent.restore",
      "credential.bind",
      "variable.workspace.manage",
      "variable.agent.manage",
    ]) {
      const id = await decision(ownerId, randomUUID(), { action });
      const page = await reader().page(ownerId, { action }, undefined, 50);
      expect(
        page.items.map((row) => auditEventSchema.parse(row)),
      ).toMatchObject([{ id, action }]);
    }
    expect(
      (await reader().page(ownerId, {}, undefined, 50)).items,
    ).toHaveLength(4);
    expect(await reader().count(ownerId, {}, 50)).toEqual({
      decision: 4,
      receipt: 0,
    });
  });

  test("an ordinary allow is left out of the list and the count, whatever else is filtered, unless include_ordinary_allows asks for it", async () => {
    const ownerId = await workspace();
    const listed = await decision(ownerId, null);
    const ordinary = randomUUID();
    await db.insert(authzDecisions).values({
      id: ordinary,
      ownerId,
      principalKind: "user",
      principalId: randomUUID(),
      surface: { kind: "api" },
      action: "session.read",
      resourceKind: "session",
      resourceId: randomUUID(),
      outcome: "allow",
      reasonCode: "ok",
      policyVersion: "m17",
      requestId: `req-${ordinary}`,
      ordinaryAllow: true,
    });
    const ids = async (
      filter: Parameters<ReturnType<typeof reader>["page"]>[1],
    ) =>
      (await reader().page(ownerId, filter, undefined, 50)).items
        .map((row) => row.id)
        .sort();
    const both = { include_ordinary_allows: "true" } as const;

    expect(await ids({})).toEqual([listed]);
    expect(await ids({ kind: "decision", outcome: "allow" })).toEqual([listed]);
    expect(await ids({ action: "session.read" })).toEqual([]);
    expect(await reader().count(ownerId, {}, 50)).toEqual({
      decision: 1,
      receipt: 0,
    });

    expect(await ids(both)).toEqual([listed, ordinary].sort());
    expect(await ids({ ...both, action: "session.read" })).toEqual([ordinary]);
    expect(await reader().count(ownerId, both, 50)).toEqual({
      decision: 2,
      receipt: 0,
    });
  });

  test("a read counted by the hour is listed, when the ordinary allows are asked for, as its one row with the count and the last time kept beside it; no other row carries them", async () => {
    const ownerId = await workspace();
    const listed = await decision(ownerId, null);
    const log = createPostgresDecisionLog(db);
    const caller = callerFor(
      {
        kind: "user",
        id: randomUUID(),
        workspace_id: ownerId,
        role: "member",
        scopes: ["sessions:read", "sessions:write"],
      },
      { kind: "api" },
      randomUUID(),
    );
    const sessionId = randomUUID();
    const allowed = (action: "session.read" | "session.submit") => ({
      request: {
        subject: caller.subject,
        action,
        resource: {
          kind: "session" as const,
          id: sessionId,
          owner_scope: ownerId,
        },
        request_id: randomUUID(),
      },
      decision: {
        outcome: "allow" as const,
        reason_code: "ok" as const,
        effective_scopes: [],
        policy_version: "m17",
        decision_id: randomUUID(),
      },
      ordinary: true,
    });
    const first = allowed("session.read");
    const sent = allowed("session.submit");
    for (const one of [first, allowed("session.read"), sent]) {
      await log.record(one);
    }
    await log.record(allowed("session.read"));

    const both = { include_ordinary_allows: "true" } as const;
    const page = await reader().page(ownerId, both, undefined, 50);
    const [times] = (
      await client.query<{ at: string; last_at: string }>(
        `SELECT to_char(d.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
                to_char(r.last_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS last_at
         FROM authz_decisions d JOIN authz_decision_repeats r ON r.decision_id = d.id
         WHERE d.id = $1`,
        [first.decision.decision_id],
      )
    ).rows;
    expect(
      Object.fromEntries(
        page.items.map((row) => [
          row.id,
          { at: row.at, request_id: row.request_id, counted: row.counted },
        ]),
      ),
    ).toMatchObject({
      [first.decision.decision_id]: {
        at: times?.at,
        request_id: first.request.request_id,
        counted: { count: 3, last_at: times?.last_at },
      },
      [sent.decision.decision_id]: { counted: undefined },
      [listed]: { counted: undefined },
    });
    expect(page.items).toHaveLength(3);
    expect((times?.last_at ?? "") > (times?.at ?? "")).toBe(true);
    // Rows, not reads: three reads are one row of the count.
    expect(await reader().count(ownerId, both, 50)).toEqual({
      decision: 3,
      receipt: 0,
    });
    expect(
      (await reader().page(ownerId, {}, undefined, 50)).items.map(
        (row) => row.id,
      ),
    ).toEqual([listed]);
  });

  test("the default list and its count are read off the index of listed rows, which a read that asks for the ordinary allows cannot use", async () => {
    const ownerId = await workspace();
    await decision(ownerId, null);
    const sent: Array<{ query: string; params: unknown[] }> = [];
    const logged = createPostgresAuditLogReader(
      drizzle(client, {
        schema,
        logger: { logQuery: (query, params) => sent.push({ query, params }) },
      }) as unknown as Database,
    );
    const asked = async (filter: Parameters<typeof logged.page>[1]) => {
      sent.length = 0;
      await logged.page(ownerId, filter, undefined, 50);
      await logged.count(ownerId, filter, 50);
      return sent.filter(({ query }) => query.includes('"authz_decisions"'));
    };
    const byDefault = await asked({});
    const withOrdinary = await asked({ include_ordinary_allows: "true" });
    // The page and the count, each.
    expect([byDefault.length, withOrdinary.length]).toEqual([2, 2]);
    // A table this small is scanned whole unless that is ruled out, and the
    // table's other indexes would serve as well as any. Without them, the
    // index of listed rows is taken only when the question's own conditions
    // imply its predicate. Rolled back: the other tests keep their indexes.
    const plansOf = async (questions: typeof byDefault) => {
      const plans: string[] = [];
      await client.exec("BEGIN");
      try {
        await client.exec(
          "DROP INDEX authz_decisions_owner_at_idx; DROP INDEX authz_decisions_at_idx; SET LOCAL enable_seqscan = off",
        );
        for (const { query, params } of questions) {
          const plan = await client.query<{ "QUERY PLAN": string }>(
            `EXPLAIN ${query}`,
            params,
          );
          plans.push(plan.rows.map((line) => line["QUERY PLAN"]).join("\n"));
        }
      } finally {
        await client.exec("ROLLBACK");
      }
      return plans;
    };
    for (const plan of await plansOf(byDefault)) {
      expect(plan).toContain("authz_decisions_listed_idx");
    }
    for (const plan of await plansOf(withOrdinary)) {
      expect(plan).not.toContain("authz_decisions_listed_idx");
    }
  });

  test("audit events carry a decision's justification, and its category filters the pages", async () => {
    const ownerId = await workspace();
    const stated = {
      justification: "Checking a leaked token",
      justificationCategory: "security_incident",
      justificationReference: "SEC-12",
    };
    // A category a newer release wrote is listed as it is stored.
    const ids = await Promise.all(
      [
        stated,
        stated,
        { justificationCategory: "from_a_newer_release" },
        {},
      ].map((fields) => decision(ownerId, null, fields)),
    );
    await receipt(ownerId, {});

    const all = await reader().page(ownerId, {}, undefined, 10);
    const byId = new Map(all.items.map((item) => [item.id, item]));
    expect(byId.get(ids[0] as string)).toMatchObject({
      justification: stated.justification,
      justification_category: "security_incident",
      justification_reference: "SEC-12",
    });
    expect(byId.get(ids[2] as string)?.justification_category).toBe(
      "from_a_newer_release",
    );
    for (const item of all.items.filter(
      (row) => row.id === ids[3] || row.kind === "receipt",
    )) {
      expect(item).toMatchObject({
        justification: null,
        justification_category: null,
        justification_reference: null,
      });
    }

    const filter = { justification_category: "security_incident" };
    const first = await reader().page(ownerId, filter, undefined, 1);
    const second = await reader().page(
      ownerId,
      filter,
      first.next_cursor ?? undefined,
      1,
    );
    expect(second.next_cursor).toBeNull();
    expect([...first.items, ...second.items].map((i) => i.id).sort()).toEqual(
      ids.slice(0, 2).sort(),
    );
    expect(await reader().count(ownerId, filter, 10)).toEqual({
      decision: 2,
      receipt: 0,
    });
  });

  test("an edit of a routine and a run started now, opened or not, say who and when, and never what the routine says", async () => {
    const world = await routineWorld(db);
    const store = createPostgresRoutineStore(db);
    const routine = await store.create(routineInput(world));
    const userId = randomUUID();
    await db
      .insert(users)
      .values({ id: userId, email: `${userId}@x`, displayName: "Kim" });
    const audit = () => ({
      principal: {
        ownerId: world.workspaceId,
        actor: {
          principal: { kind: "user" as const, id: userId },
          userId,
          workspaceId: world.workspaceId,
          apiKeyId: null,
        },
      },
      receiptId: randomUUID(),
    });
    const words = "look at the quiet project";
    await store.saveAudited(
      world.workspaceId,
      routine.id,
      { instructions: words, name: words },
      { ...audit(), operation: "edit_routine", teamChangedAt: null },
    );
    for (const block of [null, null]) {
      await store.runNowAudited(
        world.workspaceId,
        routine.id,
        { block },
        { ...audit(), teamChangedAt: null },
      );
    }
    const page = await reader().page(world.workspaceId, {}, undefined, 50);
    const own = page.items.filter((item) => item.actor.user_id === userId);
    expect(own.map((item) => [item.action, item.outcome]).sort()).toEqual([
      ["edit_routine", "succeeded"],
      ["run_routine", "failed"],
      ["run_routine", "succeeded"],
    ]);
    expect(own.every(({ at }) => at !== "")).toBe(true);
    const { rows } = await client.query(
      "SELECT r::text AS row FROM receipts r WHERE r.owner_id = $1",
      [world.workspaceId],
    );
    expect(JSON.stringify([page, rows])).not.toContain(words);
  });

  test("an audit read of one turn's tool calls lists the turn it opened", async () => {
    const ownerId = await workspace();
    const sessionId = randomUUID();
    const decisionId = randomUUID();
    const record = (
      action: "session.audit_read" | "session.read",
      id: string,
    ) =>
      createPostgresDecisionLog(db).record({
        request: {
          subject: {
            principal: null,
            surface: { kind: "web" },
            justification: "incident",
          },
          action,
          resource: {
            kind: "session",
            id: sessionId,
            owner_scope: ownerId,
            turn_id: 3,
          },
          request_id: randomUUID(),
        },
        decision: {
          outcome: "allow",
          reason_code: "ok",
          effective_scopes: [],
          policy_version: "m17",
          decision_id: id,
        },
      });
    const otherId = randomUUID();
    await record("session.audit_read", decisionId);
    await record("session.read", otherId);

    const page = await reader().page(ownerId, {}, undefined, 10);
    const listed = (id: string) => page.items.find((item) => item.id === id);
    expect(listed(decisionId)).toMatchObject({
      target: { kind: "session", id: sessionId },
      turn_id: 3,
    });
    expect(listed(otherId)).toBeDefined();
    expect(listed(otherId)).not.toHaveProperty("turn_id");
  });
});
