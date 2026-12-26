import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentEmergencyStopStore } from "../agents/agent-emergency-stop.ts";
import { createPostgresWorkspaceEmergencyStopStore } from "../agents/workspace-emergency-stop.ts";
import { createPostgresManagingTeamStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  egressAllowRequestAgents,
  egressAllowRequests,
  memberTeams,
  slackOutbox,
  users,
} from "../schema.ts";
import { acting, idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import { type RoutineWorld, routineWorld } from "../testing/routines.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

// Whoever asked for an address hears that a change of the agent's managing
// team cancelled it, whether they manage the agent still or not.

let client: PGlite;
let db: Database;
let world: RoutineWorld;
let admin: Caller;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await routineWorld(db);
  admin = await person(db, world.workspaceId, "admin");
}, 60_000);
afterEach(() => client.close());

/** A member, with a Slack account where the agent's app is unless null. */
async function asker(slackUserId: string | null) {
  const who = await person(db, world.workspaceId, "member");
  if (slackUserId !== null) {
    await client.query(
      "INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, status, verified_via, verified_at) VALUES ($1, $2, $3, 'slack', 'T1', $4, 'active', 'slack_oidc', now())",
      [randomUUID(), world.workspaceId, idOf(who), slackUserId],
    );
  }
  return who;
}

async function asked(who: Caller, host: string, state?: "returned") {
  const id = randomUUID();
  const { workspaceId, agentId } = world;
  await db.insert(egressAllowRequests).values({
    id,
    workspaceId,
    host,
    port: 443,
    state: state ?? "open",
    decidedAt: state ? new Date() : null,
  });
  await db.insert(egressAllowRequestAgents).values({
    requestId: id,
    workspaceId,
    agentId,
    requestedByUserId: idOf(who),
    firstDeniedAt: new Date(),
    lastDeniedAt: new Date(),
    recordedDeniedTurns: 1,
  });
}

/** Hands the agent to a new team, whose name it answers. */
async function handOver() {
  const teamId = await newTeam(db, admin);
  await joinTeam(db, admin, teamId, admin);
  const moved = await createPostgresManagingTeamStore(db).set({
    actor: acting(admin),
    receiptId: randomUUID(),
    agentId: world.agentId,
    teamId,
    keep: {},
  });
  expect(moved.outcome).toBe("set");
  const [team] = await db
    .select({ name: memberTeams.name })
    .from(memberTeams)
    .where(eq(memberTeams.id, teamId));
  return team?.name ?? "";
}

const dms = async () =>
  (await db.select().from(slackOutbox)).filter(
    (row) => row.kind === "agent_admin_dm",
  );

test("each person is told once, in their language, of the addresses they asked for, and not to which team the agent went", async () => {
  const one = await asker("U0ONE");
  const two = await asker("U0TWO");
  await db
    .update(users)
    .set({ locale: "ko" })
    .where(eq(users.id, idOf(two)));
  await asked(one, "a.example.com");
  await asked(one, "b.example.com");
  await asked(two, "c.example.com");
  await asked(two, "decided.example.com", "returned");
  const team = await handOver();
  const rows = await dms();
  const textTo = (channelId: string) =>
    rows
      .filter((row) => row.channelId === channelId)
      .map((row) => row.body.text);
  expect(rows).toHaveLength(2);
  expect(textTo("U0ONE")).toEqual([
    expect.stringMatching(/a\.example\.com:443, b\.example\.com:443$/),
  ]);
  expect(textTo("U0TWO")).toEqual([
    expect.stringMatching(
      /담당 팀이 바뀌어 주소 허용 요청을 취소했습니다: c\.example\.com:443$/,
    ),
  ]);
  expect(JSON.stringify(rows)).not.toContain(team);
  // Neither manages the agent, and both are sent it as the ones who asked.
  const claimed = await createPostgresSlackOutboxStore(db).claim({
    limit: 10,
    leaseMs: 30_000,
  });
  expect(
    claimed
      .filter((claim) => claim.kind === "agent_admin_dm")
      .map((claim) => claim.channelId)
      .sort(),
  ).toEqual(["U0ONE", "U0TWO"]);
});

test.each(["agent", "workspace"] as const)(
  "[보안] an emergency stop of the %s does not keep it from whoever asked",
  async (reach) => {
    await asked(await asker("U0ONE"), "a.example.com");
    const { workspaceId, agentId } = world;
    const by = { principal: admin, workspaceId, reason: "a drill" };
    const { outcome } =
      reach === "agent"
        ? await createPostgresAgentEmergencyStopStore(db).stop({
            ...by,
            agentId,
          })
        : await createPostgresWorkspaceEmergencyStopStore(db).stop({
            ...by,
            actorUserId: idOf(admin),
          });
    expect(outcome).toBe("stopped");
    await handOver();
    const outbox = createPostgresSlackOutboxStore(db);
    const [dm] = await outbox.claim({ limit: 10, leaseMs: 30_000 });
    if (dm === undefined) throw new Error("no message to send");
    expect([dm.kind, dm.channelId]).toEqual(["agent_admin_dm", "U0ONE"]);
    expect(await outbox.beginSend(dm)).not.toBe(false);
  },
);

test("someone with no linked Slack account, or who left the workspace, is left out, and the change goes on", async () => {
  await asked(await asker(null), "a.example.com");
  const left = await asker("U0LEFT");
  await asked(left, "b.example.com");
  await client.query(
    "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
    [idOf(left)],
  );
  await handOver();
  expect(await dms()).toEqual([]);
  expect(
    (await db.select().from(egressAllowRequests)).map((row) => row.state),
  ).toEqual(["cancelled", "cancelled"]);
});

test("a change with no address asked for tells no one", async () => {
  await handOver();
  expect(await dms()).toEqual([]);
});
