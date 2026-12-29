import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  BOT_SCOPES,
  missingSlackFeatures,
  SLACK_FEATURES,
} from "@werft-ai/contracts";
import { type Caller, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentAdmins,
  agentIdentities,
  agents,
  memberships,
  receipts,
  secretValues,
  slackApps,
  slackInstallations,
  slackInstallStates,
  users,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { idOf, joinTeam, person } from "../testing/people.ts";
import { createPostgresSlackAppApprovalStore } from "./slack-app-approvals.ts";
import { createPostgresSlackAppStore } from "./slack-apps.ts";

let client: PGlite;
let db: Database;
let workspaceId: string;
let admin: Caller;
const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(() => client.close());

const newWorkspace = async () => {
  const id = randomUUID();
  await db
    .insert(workspaces)
    .values({ id, slug: `ws-${id.slice(0, 8)}`, name: "ws" });
  return id;
};
beforeEach(async () => {
  workspaceId = await newWorkspace();
  admin = await person(db, workspaceId, "owner");
});

const approvals = () => createPostgresSlackAppApprovalStore(db);
const apps = () => createPostgresSlackAppStore(db, key);
const actorOf = (principal: Caller) => ({
  principal,
  action: "binding.manage" as const,
});

/** An agent, run by `administeredBy` when given, with its Slack app. */
async function agentApp(
  name: string,
  options: {
    administeredBy?: Caller;
    state?: "created" | "deleting";
    identity?: "active" | "revoked" | "none";
    in?: string;
  } = {},
) {
  const {
    state = "created",
    identity = "active",
    in: ws = workspaceId,
  } = options;
  const agentId = randomUUID();
  await fixtureAgent(
    db,
    {
      id: agentId,
      workspaceId: ws,
      managingTeamId: await fixtureTeam(db, ws),
      slug: `a-${agentId.slice(0, 8)}`,
      name,
    },
    options.administeredBy && { userId: idOf(options.administeredBy) },
  );
  const slackAppId = randomUUID();
  const appId = `A${slackAppId.slice(0, 8).toUpperCase()}`;
  await db.insert(slackApps).values({
    id: slackAppId,
    workspaceId: ws,
    kind: "agent",
    agentId,
    state,
    appId,
    clientId: `1.${slackAppId.slice(0, 8)}`,
    redirectUrl: "https://example.invalid/slack/callback",
    botScopes: ["chat:write"],
  });
  if (identity !== "none") {
    const installationId = randomUUID();
    await db
      .insert(slackInstallations)
      .values({ id: installationId, workspaceId: ws, appId, teamId: "T1" });
    await db.insert(agentIdentities).values({
      id: randomUUID(),
      workspaceId: ws,
      agentId,
      provider: "slack_bot",
      installationId,
      externalPrincipalId: "U1",
      credentialRef: `slack_app:${slackAppId}/slack_bot_token`,
      status: identity,
      ...(identity === "revoked" ? { revokedAt: new Date() } : {}),
    });
  }
  return { agentId, slackAppId, appId };
}

const names = async (administeredBy: Caller | null) =>
  (
    await approvals().listApprovals(
      workspaceId,
      administeredBy && idOf(administeredBy),
    )
  )
    ?.map((app) => app.agent.name)
    .sort() ?? null;

test("only installed apps of the workspace's live agents are listed", async () => {
  // Not null, which would say that the reader may approve nothing.
  expect(await names(null)).toEqual([]);
  const { agentId } = await agentApp("archived");
  await db
    .update(agents)
    .set({
      status: "archived",
      deletedAt: new Date(),
      deletedBy: idOf(admin),
    })
    .where(eq(agents.id, agentId));
  await agentApp("installed");
  await agentApp("not installed", { identity: "none" });
  await agentApp("uninstalled", { identity: "revoked" });
  await agentApp("closing", { state: "deleting" });
  await agentApp("elsewhere", { in: await newWorkspace() });
  expect(await names(null)).toEqual(["installed"]);
});

test("someone who is not a workspace owner is listed the agents they administer, and null without any", async () => {
  const member = await person(db, workspaceId, "member");
  const nobody = await person(db, workspaceId, "member");
  await agentApp("theirs", { administeredBy: member });
  await agentApp("someone else's");
  expect(await names(member)).toEqual(["theirs"]);
  expect(await names(nobody)).toBeNull();

  // An agent without an app still makes them its owner.
  await agentApp("no app", { administeredBy: nobody, identity: "none" });
  expect(await names(nobody)).toEqual([]);

  // A member disabled since keeps the row that made them owner, not the right.
  await db
    .update(memberships)
    .set({ disabledAt: new Date() })
    .where(eq(memberships.userId, idOf(member)));
  expect(await names(member)).toBeNull();
});

test("of the agent's managing team, who manages it is listed its app and who is only in it is not", async () => {
  await agentApp("theirs");
  const team = await fixtureTeam(db, workspaceId);
  const lead = await person(db, workspaceId, "member");
  const mate = await person(db, workspaceId, "member");
  await joinTeam(db, admin, team, lead, "manager");
  await joinTeam(db, admin, team, mate);
  expect(await names(lead)).toEqual(["theirs"]);
  expect(await names(mate)).toBeNull();
});

test("an app that lacks the channel search alone waits for approval only while its workspace and its agent both have the search on", async () => {
  const { agentId, slackAppId } = await agentApp("notes");
  const search: readonly string[] = SLACK_FEATURES.channel_search.scopes;
  await db
    .update(slackApps)
    .set({ botScopes: BOT_SCOPES.filter((scope) => !search.includes(scope)) })
    .where(eq(slackApps.id, slackAppId));
  const missing = async (workspaceOn: boolean, agentOn: boolean) => {
    await db
      .update(workspaces)
      .set({ settings: { channel_search: workspaceOn } })
      .where(eq(workspaces.id, workspaceId));
    await db
      .update(agents)
      .set({ channelSearchOff: !agentOn })
      .where(eq(agents.id, agentId));
    const [app] = (await approvals().listApprovals(workspaceId, null)) ?? [];
    if (app === undefined) throw new Error("the app is not listed");
    return missingSlackFeatures(app);
  };
  expect(await missing(true, true)).toEqual([
    { feature: "channel_search", scopes: [...search] },
  ]);
  expect(await missing(true, false)).toEqual([]);
  expect(await missing(false, true)).toEqual([]);
  expect(await missing(false, false)).toEqual([]);
});

test("an app comes with its team, its last turn a person called and who approved it", async () => {
  const { agentId, slackAppId } = await agentApp("notes");
  const at = new Date("2026-12-01T00:00:00Z");
  await db
    .update(slackApps)
    .set({
      approvalStartedAt: at,
      approvalStartedBy: idOf(admin),
      approvedAt: at,
      // Their account is gone.
      approvedBy: randomUUID(),
    })
    .where(eq(slackApps.id, slackAppId));
  const read = async () =>
    (await approvals().listApprovals(workspaceId, null))?.[0];
  expect(await read()).toEqual({
    slackAppId,
    agent: { id: agentId, name: "notes" },
    teamName: "fixture team",
    botScopes: ["chat:write"],
    featureSettings: ["channel_search"],
    lastUsedAt: null,
    lastStarted: { at, by: { userId: idOf(admin), displayName: "owner" } },
    lastApproved: { at, by: null },
  });

  await client.exec("SET session_replication_role = replica");
  for (const [origin, day] of [
    ["m2", "2026-12-02"],
    ["m2", "2026-12-03"],
    // A routine runs by itself: no one talked to the agent.
    ["routine_run", "2026-12-04"],
  ]) {
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id, sources, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'running', 'user', $7, '{}', $8)`,
      [
        randomUUID(),
        workspaceId,
        agentId,
        randomUUID(),
        randomUUID(),
        origin,
        randomUUID(),
        `${day}T00:00:00Z`,
      ],
    );
  }
  await client.exec("SET session_replication_role = origin");
  expect((await read())?.lastUsedAt).toEqual(new Date("2026-12-03T00:00:00Z"));
});

/** What a start writes for the app, made ready to call. */
const startInput = (
  app: { agentId: string; slackAppId: string },
  by: Caller,
) => ({
  actor: actorOf(by),
  stateHash: new Uint8Array(randomBytes(32)),
  state: {
    workspaceId,
    agentId: app.agentId,
    slackAppId: app.slackAppId,
    actorUserId: idOf(by),
    teamId: "T1",
    redirectUrl: "https://example.invalid/slack/callback",
    returnTo: "approvals" as const,
    expiresAt: new Date(Date.now() + 600_000),
  },
  now: new Date(),
  scopes: ["chat:write", "reactions:write"],
});
const tokenInput = (app: { slackAppId: string }, by: Caller) => ({
  actor: actorOf(by),
  workspaceId,
  slackAppId: app.slackAppId,
  scopes: ["chat:write"],
  botToken: randomUUID(),
});

const appRow = async (id: string) => {
  const [row] = await db.select().from(slackApps).where(eq(slackApps.id, id));
  if (!row) throw new Error("no app");
  return row;
};
const receiptsOf = (operation: string) =>
  db
    .select({ result: receipts.result, actor: receipts.actor })
    .from(receipts)
    .where(
      and(
        eq(receipts.ownerId, workspaceId),
        eq(receipts.operation, operation as never),
      ),
    );
const statesLeft = () =>
  db
    .select({ returnTo: slackInstallStates.returnTo })
    .from(slackInstallStates)
    .where(eq(slackInstallStates.workspaceId, workspaceId));

test("a start keeps the link's state, marks the app and writes a receipt with the scopes asked for", async () => {
  const app = await agentApp("notes");
  const input = startInput(app, admin);
  expect(await approvals().startApproval(input)).toBe("started");
  expect(await statesLeft()).toEqual([{ returnTo: "approvals" }]);
  expect(await appRow(app.slackAppId)).toMatchObject({
    approvalStartedBy: idOf(admin),
    approvalStartedAt: expect.any(Date),
    approvedAt: null,
  });
  const written = await receiptsOf("start_slack_app_approval");
  expect(written).toMatchObject([
    {
      result: {
        slack_app_id: app.slackAppId,
        app_id: app.appId,
        agent_id: app.agentId,
        scopes: input.scopes,
      },
      actor: { actor_user_id: idOf(admin) },
    },
  ]);
});

test("two people storing a token for the same app both count, and the later one is the approver", async () => {
  const second = await person(db, workspaceId, "owner");
  const app = await agentApp("notes");
  for (const by of [admin, second]) {
    expect(await apps().storeBotToken(tokenInput(app, by))).toMatchObject({
      outcome: "stored",
      app: { botScopes: ["chat:write"] },
    });
  }
  expect((await appRow(app.slackAppId)).approvedBy).toBe(idOf(second));
  const written = await receiptsOf("approve_slack_app");
  expect(written).toHaveLength(2);
});

test("a start or a token from someone who lost the right, or for an app no longer there, writes nothing", async () => {
  const member = await person(db, workspaceId, "member");
  const theirs = await agentApp("theirs", { administeredBy: member });
  const refused = async (
    app: { agentId: string; slackAppId: string },
    by: Caller,
  ) => [
    await approvals().startApproval(startInput(app, by)),
    (await apps().storeBotToken(tokenInput(app, by))).outcome,
  ];

  // Their caller is as it was; only the manager row is gone.
  const other = await person(db, workspaceId, "member");
  await db
    .update(agentAdmins)
    .set({ userId: idOf(other) })
    .where(eq(agentAdmins.agentId, theirs.agentId));
  expect(await refused(theirs, member)).toEqual(["outranked", "outranked"]);

  await db
    .update(users)
    .set({ disabledAt: new Date() })
    .where(eq(users.id, idOf(member)));
  expect(await refused(theirs, member)).toEqual([
    "actor_inactive",
    "actor_inactive",
  ]);

  const closing = await agentApp("closing", { state: "deleting" });
  expect(await refused(closing, admin)).toEqual(["not_created", "not_created"]);

  expect(await statesLeft()).toEqual([]);
  expect(await receiptsOf("start_slack_app_approval")).toEqual([]);
  expect(await receiptsOf("approve_slack_app")).toEqual([]);
  expect(
    await db
      .select({ id: secretValues.id })
      .from(secretValues)
      .where(eq(secretValues.workspaceId, workspaceId)),
  ).toEqual([]);
  expect(await appRow(theirs.slackAppId)).toMatchObject({
    approvalStartedAt: null,
    approvedAt: null,
  });
});
