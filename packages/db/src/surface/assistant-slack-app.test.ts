import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  AGENT_CHARACTER_KIND_VALUES,
  type AgentCharacter,
  missingSlackFeatures,
  SLACK_ASSISTANT_SETTING,
  SLACK_FEATURES,
  slackAppPermissions,
  type UserLocale,
} from "@werft-ai/contracts";
import { SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { characterFor, newCharacter } from "../agents/agent-character.ts";
import { nameAssistants } from "../agents/assistant.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agents, slackApps, users, workspaces } from "../schema.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { idOf, person } from "../testing/people.ts";
import { createPostgresSlackAppApprovalStore } from "./slack-app-approvals.ts";
import { createPostgresSlackAppStore } from "./slack-apps.ts";
import { appsToApprove, askedScopesOf } from "./slack-scope-asks.ts";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let agent: Awaited<ReturnType<typeof dmTalkWorld>>;
const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");
const store = () => createPostgresSlackAppStore(db, key);

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db, { kind: "assistant" });
  agent = await dmTalkWorld(db);
}, 60_000);

afterAll(() => client.close());

const nameNow = async ({ agentId }: typeof world) =>
  (
    await db
      .select({ name: agents.name })
      .from(agents)
      .where(eq(agents.id, agentId))
  )[0]?.name;

async function ownedBy(locale: UserLocale | null) {
  const userId = idOf(await person(db, world.workspaceId, "owner"));
  await db.update(users).set({ locale }).where(eq(users.id, userId));
  await db
    .update(workspaces)
    .set({ primaryOwnerUserId: userId })
    .where(eq(workspaces.id, world.workspaceId));
  return userId;
}

test("[보안] the assistant's app is known for its own, and only its few permissions are asked for", async () => {
  const [own, other] = await Promise.all(
    [world, agent].map(({ workspaceId, slackAppId }) =>
      store().find(workspaceId, slackAppId),
    ),
  );
  expect(own?.featureSettings).toEqual([SLACK_ASSISTANT_SETTING]);
  expect(other?.featureSettings).not.toContain(SLACK_ASSISTANT_SETTING);
  const listed = async (only?: "assistant") =>
    (await store().listAgentAppsForManifestCheck(only)).map(
      ({ slackAppId }) => slackAppId,
    );
  expect(await listed("assistant")).toEqual([world.slackAppId]);
  expect((await listed()).sort()).toEqual(
    [world.slackAppId, agent.slackAppId].sort(),
  );
});

test("among the apps to approve the assistant's shows no team, and an agent's its own", async () => {
  const teams = async ({ workspaceId }: typeof world) =>
    (
      await createPostgresSlackAppApprovalStore(db).listApprovals(
        workspaceId,
        null,
      )
    )?.map(({ teamName }) => teamName);
  expect(await teams(world)).toEqual([null]);
  expect(await teams(agent)).toEqual([expect.any(String)]);
});

test("an app of the assistant's that holds them waits for no approval of what agents' apps ask", async () => {
  const { botScopes } = slackAppPermissions({
    featureSettings: [SLACK_ASSISTANT_SETTING],
  });
  const waiting = async (of: typeof world) => {
    await db
      .update(slackApps)
      .set({ botScopes })
      .where(eq(slackApps.id, of.slackAppId));
    return appsToApprove(db, SLACK_FEATURES, askedScopesOf(SLACK_FEATURES), {
      workspaceId: of.workspaceId,
      userId: randomUUID(),
      role: "owner",
    });
  };
  expect(await waiting(world)).toBe(0);
  expect(await waiting(agent)).toBe(1);
  const own = await store().find(world.workspaceId, world.slackAppId);
  expect(own && missingSlackFeatures(own)).toEqual([]);
});

test("a new agent is not given the assistant's face, before there is an assistant too", async () => {
  // The id that is given a lifebuoy where nobody wears one.
  const start = AGENT_CHARACTER_KIND_VALUES.indexOf("lifebuoy")
    .toString(16)
    .padStart(8, "0");
  const agentId = `${start}${randomUUID().slice(8)}`;
  expect(characterFor(agentId).kind).toBe("lifebuoy");
  const given = (character?: AgentCharacter) =>
    newCharacter(db, { workspaceId: agent.workspaceId, character }, agentId);
  expect((await given()).characterKind).not.toBe("lifebuoy");
  // A person may still choose it.
  expect(await given({ kind: "lifebuoy", color: "orange" })).toEqual({
    characterKind: "lifebuoy",
    characterColor: "orange",
  });
});

test("the workspace's notice app tells of the assistant while it is on, and of no other workspace's", async () => {
  const told = async ({ workspaceId }: typeof world) =>
    (await store().linkAppNaming(workspaceId))?.assistantOn;
  expect([await told(world), await told(agent)]).toEqual([true, false]);
  const set = (status: "active" | "paused") =>
    db.update(agents).set({ status }).where(eq(agents.id, world.agentId));
  await set("paused");
  expect(await told(world)).toBe(false);
  await set("active");
});

test("the assistant is named in the primary owner's language, as it changes and as the owner does", async () => {
  const named = async () => {
    const changed = await nameAssistants(db);
    const words = await store().manifestAgent(world.workspaceId, world.agentId);
    return [changed, await nameNow(world), words?.assistant?.language];
  };
  const first = await ownedBy("ko");
  expect(await named()).toEqual([1, "Werft 비서", "ko"]);
  expect(await named()).toEqual([0, "Werft 비서", "ko"]);
  await db.update(users).set({ locale: "ja" }).where(eq(users.id, first));
  expect(await named()).toEqual([1, "Werft アシスタント", "ja"]);
  // One who chose no language reads English.
  await ownedBy(null);
  expect(await named()).toEqual([1, "Werft Assistant", "en"]);
  expect(await nameNow(agent)).toBe("agent");
  expect(
    (await store().manifestAgent(agent.workspaceId, agent.agentId))?.assistant,
  ).toBeUndefined();
});
