import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { AUTO_MODE_ALLOW_RULE_LIMITS } from "@werft-ai/contracts";
import { type AutoModeAllowRulePlace, callerFor } from "@werft-ai/platform";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  memberships,
  receipts,
  users,
  workspaces,
} from "../schema.ts";
import {
  agentAutoModeAllowRuleChanges,
  sessionAutoModeAllowRules,
} from "../sessions/session-allow-rules.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { type TestWorker, testWorkerGateway } from "../testing/gateway.ts";
import {
  claimLaunch,
  queuedSession,
  sampleAppCatalog,
} from "../testing/sessions.ts";
import {
  activatedRelease,
  makeFixtureRelease,
  releaseAgent,
  TEST_MODEL,
  testSpecSource,
} from "../testing/spec-pins.ts";
import {
  autoModeAllowRulesFor,
  createPostgresAutoModeAllowRuleStore,
} from "./auto-mode-allow-rules.ts";

type Workspace = {
  id: string;
  /** Two agents of it, each with a release. */
  agents: [Agent, Agent];
};
type Agent = { id: string; releaseId: string };

let pool: PGlite;
let db: Database;
let store: ReturnType<typeof createPostgresAutoModeAllowRuleStore>;
let first: Workspace;
let second: Workspace;
const ownerId = crypto.randomUUID();
const { total, count } = AUTO_MODE_ALLOW_RULE_LIMITS;

const callerOf = (workspaceId: string) =>
  callerFor(
    userPrincipal(ownerId, workspaceId, "owner"),
    { kind: "web" },
    crypto.randomUUID(),
  );

const by = (place: AutoModeAllowRulePlace) => ({
  ...place,
  actorUserId: ownerId,
  principal: callerOf(place.workspaceId),
});
const workspaceOf = ({ id }: Workspace) => ({
  workspaceId: id,
  agentId: null,
});
const agentOf = (workspace: Workspace, index: 0 | 1) => ({
  workspaceId: workspace.id,
  agentId: workspace.agents[index].id,
});

async function newWorkspace(slug: string): Promise<Workspace> {
  const id = crypto.randomUUID();
  await db.insert(workspaces).values({ id, slug, name: slug, settings: {} });
  const keeperId = crypto.randomUUID();
  await db
    .insert(users)
    .values({ id: keeperId, email: `${slug}@example.com`, displayName: slug });
  // A second owner, so the first can be demoted: a workspace keeps one.
  await db.insert(memberships).values([
    { workspaceId: id, userId: ownerId, role: "owner" },
    { workspaceId: id, userId: keeperId, role: "owner" },
  ]);
  const newAgent = async () => {
    const releaseId = await makeFixtureRelease(db, { workspaceId: id });
    return { id: (await releaseAgent(db, releaseId)).agentId, releaseId };
  };
  return { id, agents: [await newAgent(), await newAgent()] };
}

beforeEach(async () => {
  pool = await migratedPGlite();
  db = drizzle(pool, { schema }) as unknown as Database;
  store = createPostgresAutoModeAllowRuleStore(db);
  await db
    .insert(users)
    .values({ id: ownerId, email: "owner@example.com", displayName: "Ada" });
  first = await newWorkspace("first");
  second = await newWorkspace("second");
});

afterEach(async () => {
  await pool.close();
});

async function added(place: AutoModeAllowRulePlace, text: string) {
  const result = await store.add({ ...by(place), text });
  if (result.outcome !== "saved") throw new Error(JSON.stringify(result));
  return result.rule;
}

const textsIn = async (place: AutoModeAllowRulePlace) =>
  (await store.list(place))?.map((rule) => rule.text);

const receiptsIn = (workspaceId: string) =>
  db
    .select({
      operation: receipts.operation,
      target: receipts.targetRef,
      result: receipts.result,
    })
    .from(receipts)
    .where(eq(receipts.ownerId, workspaceId))
    .orderBy(receipts.createdAt, receipts.id);

/** A rule in each of the six places, named after it. */
async function oneRuleEverywhere() {
  for (const [name, workspace] of [
    ["first", first],
    ["second", second],
  ] as const) {
    await added(agentOf(workspace, 0), `${name} a`);
    await added(agentOf(workspace, 1), `${name} b`);
    await added(workspaceOf(workspace), `${name} all`);
  }
}

describe("where a rule applies", () => {
  test("[보안] an agent is told its workspace's rules and its own, no other agent's and no other workspace's", async () => {
    await oneRuleEverywhere();
    const told = (workspace: Workspace, index: 0 | 1) =>
      autoModeAllowRulesFor(db, agentOf(workspace, index));
    expect([
      await told(first, 0),
      await told(first, 1),
      await told(second, 0),
      await told(second, 1),
    ]).toEqual([
      ["first all", "first a"],
      ["first all", "first b"],
      ["second all", "second a"],
      ["second all", "second b"],
    ]);
    // An agent asked for under a workspace that is not its own.
    expect(
      await autoModeAllowRulesFor(db, {
        workspaceId: second.id,
        agentId: first.agents[0].id,
      }),
    ).toEqual(["second all"]);
  });

  test("[보안] a place lists its own rules, and another workspace's agent is not found", async () => {
    await oneRuleEverywhere();
    expect(await textsIn(workspaceOf(first))).toEqual(["first all"]);
    expect(await textsIn(agentOf(first, 0))).toEqual(["first a"]);
    const crossed = { workspaceId: second.id, agentId: first.agents[0].id };
    expect(await store.list(crossed)).toBeNull();
    expect(await store.add({ ...by(crossed), text: "x" })).toEqual({
      outcome: "not_found",
    });
  });

  test("[보안] a rule is changed through its own place alone", async () => {
    const rule = await added(agentOf(first, 0), "first a");
    for (const place of [
      workspaceOf(first),
      agentOf(first, 1),
      workspaceOf(second),
    ]) {
      const change = { ...by(place), ruleId: rule.id };
      expect([
        await store.edit({ ...change, text: "changed" }),
        await store.remove(change),
      ]).toEqual([{ outcome: "not_found" }, { outcome: "not_found" }]);
    }
    expect(await textsIn(agentOf(first, 0))).toEqual(["first a"]);
  });

  test("[보안] someone no longer an owner changes none", async () => {
    const rule = await added(workspaceOf(first), "kept");
    await db
      .update(memberships)
      .set({ role: "member" })
      .where(
        and(
          eq(memberships.workspaceId, first.id),
          eq(memberships.userId, ownerId),
        ),
      );
    const change = by(workspaceOf(first));
    expect([
      await store.add({ ...change, text: "more" }),
      await store.edit({ ...change, ruleId: rule.id, text: "other" }),
      await store.remove({ ...change, ruleId: rule.id }),
    ]).toEqual(
      Array.from({ length: 3 }, () => ({ outcome: "actor_inactive" })),
    );
    expect(await textsIn(workspaceOf(first))).toEqual(["kept"]);
  });

  test("a rule stays, under its writer's name, once that owner has left", async () => {
    await added(workspaceOf(first), "kept");
    await db
      .update(memberships)
      .set({ disabledAt: new Date() })
      .where(
        and(
          eq(memberships.workspaceId, first.id),
          eq(memberships.userId, ownerId),
        ),
      );
    expect(await autoModeAllowRulesFor(db, agentOf(first, 0))).toEqual([
      "kept",
    ]);
    expect(await store.people(first.id, [ownerId])).toEqual([
      { user_id: ownerId, display_name: "Ada", active: false },
    ]);
  });
});

describe("a change", () => {
  test("keeps the text as written and leaves a receipt with the text before and after", async () => {
    const text = "  Deploys to staging.\n\tNot production. 🚢 ";
    const place = agentOf(first, 0);
    const rule = await added(place, text);
    expect(rule).toMatchObject({ text, updated_by: ownerId });
    const change = { ...by(place), ruleId: rule.id };
    await store.edit({ ...change, text: "Deploys anywhere." });
    // The text it has already: nothing changed, so nothing is recorded.
    expect(
      await store.edit({ ...change, text: "Deploys anywhere." }),
    ).toMatchObject({ outcome: "saved", receiptId: null });
    await store.remove(change);
    expect(await textsIn(place)).toEqual([]);

    const target = { resource: { kind: "agent", id: place.agentId } };
    const of = (
      operation: string,
      text_before: string | null,
      text_after: string | null,
    ) => ({
      operation,
      target: expect.objectContaining(target),
      result: { rule_id: rule.id, text_before, text_after },
    });
    expect(await receiptsIn(first.id)).toEqual([
      of("add_auto_mode_allow_rule", null, text),
      of("edit_auto_mode_allow_rule", text, "Deploys anywhere."),
      of("delete_auto_mode_allow_rule", "Deploys anywhere.", null),
    ] as never);
  });

  test("to an agent's rule is in that agent's change history, newest first, with who made it", async () => {
    const place = agentOf(first, 0);
    const rule = await added(place, "one");
    await store.edit({ ...by(place), ruleId: rule.id, text: "two" });
    await store.remove({ ...by(place), ruleId: rule.id });
    await added(agentOf(first, 1), "another agent's");
    await added(workspaceOf(first), "the workspace's");

    const agentId = first.agents[0].id;
    const changes = await agentAutoModeAllowRuleChanges(db, first.id, agentId);
    expect(
      changes.map(({ receipt_id: _, changed_at: __, ...change }) => change),
    ).toEqual([
      {
        change: "deleted",
        text_before: "two",
        text_after: null,
        changed_by: ownerId,
      },
      {
        change: "edited",
        text_before: "one",
        text_after: "two",
        changed_by: ownerId,
      },
      {
        change: "added",
        text_before: null,
        text_after: "one",
        changed_by: ownerId,
      },
    ]);
    // Asked for under another workspace, there is nothing to read.
    expect(await agentAutoModeAllowRuleChanges(db, second.id, agentId)).toEqual(
      [],
    );
  });
});

describe("the limits", () => {
  test("hold for one place at a time; past one nothing is saved or recorded", async () => {
    const place = workspaceOf(first);
    const long = await added(place, "x".repeat(total - 300));
    await added(place, "y".repeat(300));
    const before = (await receiptsIn(first.id)).length;
    expect(await store.add({ ...by(place), text: "zz" })).toEqual({
      outcome: "refused",
      refusal: { reason_code: "allow_rules_too_long", max: total, over: 2 },
    });
    // An edit counts the rule's new text in place of its old one.
    const change = { ...by(place), ruleId: long.id };
    expect(
      await store.edit({ ...change, text: "x".repeat(total - 299) }),
    ).toEqual({
      outcome: "refused",
      refusal: { reason_code: "allow_rules_too_long", max: total, over: 1 },
    });
    expect((await receiptsIn(first.id)).length).toBe(before);
    expect((await textsIn(place))?.map((text) => text.length)).toEqual([
      total - 300,
      300,
    ]);
    // A full workspace takes nothing from its agents.
    await added(agentOf(first, 0), "z".repeat(1_000));
  });

  test("one rule past the most a place holds is refused, and room made by deleting one is taken", async () => {
    const place = agentOf(first, 0);
    const rules = [];
    for (let index = 0; index < count; index += 1) {
      rules.push(await added(place, `rule ${index}`));
    }
    expect(await store.add({ ...by(place), text: "more" })).toEqual({
      outcome: "refused",
      refusal: { reason_code: "too_many_allow_rules", max: count, over: 1 },
    });
    await store.remove({ ...by(place), ruleId: rules[0]?.id as string });
    await added(place, "more");
    expect((await textsIn(place))?.length).toBe(count);
  });
});

describe("an agent whose model does not run in auto mode", () => {
  test("says so while it is on that model, and its rules stay as they were", async () => {
    const [{ id, releaseId }] = first.agents;
    await added(agentOf(first, 0), "kept");
    const kept = await store.list(agentOf(first, 0));
    const claude = testSpecSource().connection;
    const modes = [await store.inAutoMode(id)];
    for (const [kind, model] of [
      ["litellm", "other-model"],
      ["anthropic", TEST_MODEL],
    ] as const) {
      await activatedRelease(db, releaseId, {
        connection: { ...claude, kind },
        model,
      });
      modes.push(await store.inAutoMode(id));
      expect(await store.list(agentOf(first, 0))).toEqual(kept);
    }
    expect(modes).toEqual([true, false, true]);
  });

  test("is neither in it nor out of it before it has settings in use", async () => {
    const draft = await fixtureAgent(db, {
      id: crypto.randomUUID(),
      workspaceId: first.id,
      managingTeamId: await fixtureTeam(db, first.id),
      slug: "draft",
      name: "draft",
    });
    expect(await store.inAutoMode(draft)).toBeNull();
  });
});

describe("what a session's worker is told", () => {
  async function workerOfAgent(
    workspace: Workspace,
    index: 0 | 1,
  ): Promise<TestWorker> {
    const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
    const sessionId = await queuedSession(db, {
      principal: callerOf(workspace.id),
      agentReleaseId: workspace.agents[index].releaseId,
    });
    return (await claimLaunch(db, gateway, sessionId)).worker;
  }
  const fenceOf = ({ principal }: TestWorker) => {
    if (principal.kind !== "session") throw new Error("no session");
    return {
      sessionId: principal.sessionId,
      attemptId: principal.attemptId,
      leaseEpoch: principal.leaseEpoch,
      executionGeneration: principal.executionGeneration,
      authRevision: principal.authRevision,
    };
  };

  test("[보안] is the rules of its own agent and workspace as they are when asked", async () => {
    await oneRuleEverywhere();
    const running = fenceOf(await workerOfAgent(first, 0));
    const asked = () => sessionAutoModeAllowRules(db, running);
    expect(await asked()).toEqual(["first all", "first a"]);
    expect(
      await sessionAutoModeAllowRules(
        db,
        fenceOf(await workerOfAgent(second, 1)),
      ),
    ).toEqual(["second all", "second b"]);

    const [rule] = (await store.list(workspaceOf(first))) ?? [];
    await store.remove({
      ...by(workspaceOf(first)),
      ruleId: rule?.id as string,
    });
    await added(agentOf(first, 0), "first a, later");
    expect(await asked()).toEqual(["first a", "first a, later"]);
  });

  test("[보안] is nothing once its attempt is over", async () => {
    await oneRuleEverywhere();
    const fence = fenceOf(await workerOfAgent(first, 0));
    await db
      .update(attempts)
      .set({ endedAt: new Date() })
      .where(eq(attempts.id, fence.attemptId));
    expect(await sessionAutoModeAllowRules(db, fence)).toEqual([]);
  });

  test("[보안] is nothing for a fence of an earlier lease", async () => {
    await oneRuleEverywhere();
    const fence = fenceOf(await workerOfAgent(first, 0));
    expect(
      await sessionAutoModeAllowRules(db, {
        ...fence,
        leaseEpoch: fence.leaseEpoch - 1,
      }),
    ).toEqual([]);
  });
});
