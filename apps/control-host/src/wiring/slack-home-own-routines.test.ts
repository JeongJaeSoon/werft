import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  parseUserId,
  type RoutineLocalTime,
  type RoutineTimeZone,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import {
  makeFixtureRelease,
  releaseAgent,
} from "@werft-ai/db/testing/spec-pins";
import { StructuredLogger } from "@werft-ai/observability";
import { SecretKey } from "@werft-ai/platform";
import { ruleFileFinder } from "@werft-ai/testkit/company-rules";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { slackSessionServices } from "../slack/session-services.ts";
import {
  type ProposalPressStage,
  proposalPressStage,
} from "../testing/proposal-press.ts";
import { maskingRuleReader } from "./masking-rules.ts";
import { hasAssistantIn } from "./scheduled-work.ts";
import { slackHome } from "./slack-home.ts";

let client: PGlite;
let db: Database;
let stage: ProposalPressStage;
let home: ReturnType<typeof slackHome>;
let assistantId: string;
type Person = Awaited<ReturnType<ProposalPressStage["member"]>>;
let me: Person;
let other: Person;
let owner: Person;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  stage = await proposalPressStage(db);
  me = await stage.member();
  other = await stage.member();
  owner = await stage.member();
  await client.query(
    "UPDATE memberships SET role = 'owner' WHERE user_id = $1",
    [owner.userId],
  );
  const release = await makeFixtureRelease(db, {
    workspaceId: stage.workspaceId,
    assistant: true,
    card: { capabilities: { mcp: null } },
  });
  assistantId = (await releaseAgent(db, release)).agentId;
  const logger = new StructuredLogger({ sinks: [] });
  const services = slackSessionServices({
    db,
    pool: { connect: () => Promise.reject(new Error("no pool")) },
    environment: {},
    logger,
    secretKey: SecretKey.fromHex(
      Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"),
      "TEST_KEY",
    ),
    fetch: Object.assign(
      () => Promise.reject(new Error("Slack does not answer")),
      { preconnect: () => {} },
    ),
    catalog: { repositories: {}, connections: {} } as never,
  });
  home = slackHome({
    db,
    authorization: services.authorization,
    sessions: services.sessions,
    channelMembers: services.channelMembers,
    startChannels: {
      named: async () => ({ name: null, is_private: false }),
      botName: async () => null,
    },
    githubOAuth: { client: async () => null },
    consoleOrigin: null,
    logger,
  });
}, 60_000);
afterAll(() => client.close());

const confirmed = ({ userId }: Person) => ({
  kind: "confirmed" as const,
  userId,
  role: userId === owner.userId ? ("owner" as const) : ("member" as const),
});
const at = (person: Person, agentId = assistantId) => ({
  workspaceId: stage.workspaceId,
  agentId,
  slackAppId: stage.slackAppId,
  appId: stage.appId,
  teamId: "T0PRESS",
  slackUserId: person.slackUserId,
});
const shownTo = async (person: Person, agentId?: string) =>
  (await home.work(confirmed(person), at(person, agentId))).scheduled;

test("[보안] the assistant's tab lists and pauses a person's own routines, and nobody else's", async () => {
  const userId = parseUserId(me.userId);
  const made = await schema.createPostgresPersonRoutineStore(db).create(
    { workspaceId: stage.workspaceId, agentId: assistantId, userId },
    {
      id: randomUUID(),
      name: "Quiet list",
      instructions: "The words.",
      hiddenFromWriter: false,
      nameHiddenFromWriter: false,
      schedule: { kind: "daily", time: "09:00" as RoutineLocalTime },
      timeZone: "Asia/Seoul" as RoutineTimeZone,
      nextRunAt: Date.now() + 86_400_000,
    },
    {
      principal: {
        ownerId: stage.workspaceId,
        actor: {
          principal: { kind: "user", id: userId },
          userId,
          workspaceId: stage.workspaceId,
          apiKeyId: null,
          webSessionId: randomUUID() as never,
        },
      },
      receiptId: randomUUID(),
    },
  );
  if ("refused" in made) throw new Error(made.refused);
  const { id } = made.routine;

  const row = {
    kind: "routine",
    id,
    name: "Quiet list",
    channelId: null,
    paused: false,
    may: { pause: true, resume: false },
  };
  expect(await shownTo(me)).toMatchObject([row]);
  expect(await shownTo(me, stage.agentId)).toEqual([]);
  // One the assistant named with a part hidden from them stays so here.
  await client.query(
    "INSERT INTO masking_rules (id, workspace_id, name, regex, blocks_push) VALUES ($1, $2, 'List', 'list', false)",
    [randomUUID(), stage.workspaceId],
  );
  const finds = spyOn(maskingRuleReader, "find").mockImplementation(
    ruleFileFinder.find,
  );
  await client.query(
    "INSERT INTO masking_rule_sets (workspace_id) VALUES ($1)",
    [stage.workspaceId],
  );
  expect(await shownTo(me)).toMatchObject([row]);
  const hiddenFromThem = (hidden: boolean) =>
    client.query("UPDATE person_routines SET name_hidden_from_writer = $1", [
      hidden,
    ]);
  await hiddenFromThem(true);
  expect(await shownTo(me)).toMatchObject([
    { ...row, name: "Quiet [Hidden value: List]" },
  ]);
  await hiddenFromThem(false);
  finds.mockRestore();
  for (const [agentId, ofAssistant] of [
    [assistantId, true],
    [stage.agentId, false],
  ] as const) {
    expect(await home.work(confirmed(me), at(me, agentId))).toMatchObject({
      ofAssistant,
    });
  }
  for (const person of [other, owner]) {
    expect(await shownTo(person)).toEqual([]);
    expect(
      await home.move(confirmed(person), at(person), {
        act: "routine_pause",
        id,
      }),
    ).toBe("refused");
  }
  expect(await shownTo(me)).toMatchObject([row]);
  const pause = () =>
    home.move(confirmed(me), at(me), { act: "routine_pause", id });
  expect(await pause()).toBe("moved");
  expect(await pause()).toBe("unchanged");
  expect(await shownTo(me)).toMatchObject([{ ...row, paused: true }]);
}, 30_000);

test("a person is sent to the assistant only while they may use it", async () => {
  const has = () => hasAssistantIn(db)(stage.workspaceId, me.userId);
  const openTo = (scope: string) =>
    client.query(
      `INSERT INTO agent_usage (agent_id, workspace_id, scope) VALUES ($1, $2, $3)
       ON CONFLICT (agent_id) DO UPDATE SET scope = excluded.scope`,
      [assistantId, stage.workspaceId, scope],
    );
  await openTo("workspace");
  expect(await has()).toBe(true);
  await openTo("private");
  expect(await has()).toBe(false);
});
