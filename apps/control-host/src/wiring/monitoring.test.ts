import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type {
  ConversationRuntimeId,
  ConversationTopicId,
  ConversationTurnId,
  ConversationTurnLeaseId,
} from "@werft-ai/contracts";
import type { Database, OpenMonitoringRecord } from "@werft-ai/db";
import { createPostgresConversationStore } from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  type FollowUpWorld,
  followUpPlace,
  followUpSession,
  followUpThread,
  followUpTurn,
  followUpWorld,
} from "@werft-ai/db/testing/follow-ups";
import { idOf, person } from "@werft-ai/db/testing/people";
import type { ConversationRuntimeToken } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { conversationTurnLane } from "../ingest/conversation-lane.ts";
import type { WordsPlace } from "../ingest/ports.ts";
import {
  connectMonitoring,
  engineTelemetryClaim,
  startMonitoring,
} from "./monitoring.ts";

test("a worker is told what its engine is to send as it stands now, and nothing for another engine, without a way in or while none is connected", () => {
  const sends = {
    signals: ["logs", "metrics"],
    includeContent: true,
    metrics: "delta",
  } as const;
  let connected: typeof sends | null = null;
  const engine = {
    kind: "claude_agent_sdk",
    pipeline: { sends: () => connected },
  };
  const url = "http://api:4319";
  const claim = engineTelemetryClaim(engine, url);
  expect(claim(engine.kind)).toBeUndefined();
  connected = sends;
  const told = {
    ingest_url: url,
    signals: ["logs", "metrics"],
    include_content: true,
    metrics: "delta",
  } as const;
  expect(claim(engine.kind)).toEqual({ ...told, signals: [...told.signals] });
  expect(claim()).toEqual({ ...told, signals: [...told.signals] });
  expect(claim("codex_sdk")).toBeUndefined();
  expect(engineTelemetryClaim(engine, undefined)()).toBeUndefined();
  expect(engineTelemetryClaim(undefined, url)("codex_sdk")).toBeUndefined();
  expect(engineTelemetryClaim(undefined, url)()).toBeUndefined();
});

/** Where the ingest listener says an engine's words in the turn were said. */
async function placeOf(
  turnId: ConversationTurnId,
  world: FollowUpWorld,
): Promise<WordsPlace> {
  const lease = {
    turnId,
    runtimeId: randomUUID() as ConversationRuntimeId,
    leaseId: randomUUID() as ConversationTurnLeaseId,
  };
  const grant = await conversationTurnLane({
    turns: {
      holdOf: async () => ({
        ...world,
        turnId,
        held: true,
        lostForMs: 0,
        leaseExpired: false,
        traceContext: null,
      }),
    },
    graceMs: 0,
  })(lease, {} as ConversationRuntimeToken);
  if (!("engine" in grant) || !grant.engine) throw new Error("not granted");
  return grant.engine.place;
}

test("[보안] an engine's words leave by what the database says of their place", async () => {
  const client = await migratedPGlite();
  const db = drizzle(client, { schema }) as unknown as Database;
  const world = await followUpWorld(db);
  const { workspaceId, agentId } = world;
  await followUpPlace(db, world);
  const threadTs = "1740000001.000100";
  const mine = await followUpSession(db, world, "1740000002.000100");
  await db.insert(schema.sessionShares).values({
    sessionId: mine,
    ownerId: workspaceId,
    workspaceId,
    scope: "private",
    revision: 1,
  });
  const dm = await createPostgresConversationStore(db).findOrCreateConversation(
    {
      kind: "dm",
      workspaceId,
      agentId,
      personUserId: idOf(await person(db, workspaceId, "member")),
    },
  );
  const inDm = { ...world, conversationId: dm.id };
  const dmTopic = randomUUID() as ConversationTopicId;
  await db.insert(schema.conversationTopics).values({
    id: dmTopic,
    workspaceId,
    agentId,
    conversationId: dm.id,
    conversationKind: "dm",
  });
  const places = {
    "an open session": {
      kind: "session",
      id: await followUpSession(db, world, threadTs),
    },
    "a session of its starter's": { kind: "session", id: mine },
    "an open thread": await placeOf(
      await followUpTurn(db, world, await followUpThread(db, world, threadTs)),
      world,
    ),
    "a DM": await placeOf(await followUpTurn(db, inDm, dmTopic), inDm),
  } satisfies Record<string, WordsPlace>;

  const connection: OpenMonitoringRecord = {
    target: { destination: "custom", endpoint: "http://collector.corp:4318" },
    signals: [{ signal: "logs", lastSentAt: null, failure: null }],
    includeContent: true,
    environmentUrl: null,
    hasCredential: false,
    credential: null,
    revision: 1,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
  const sent: string[] = [];
  const monitoring = startMonitoring(
    {},
    {
      serviceName: "werft-api",
      sampler: { kind: "always_off", ratio: 0 },
      ingest: { url: undefined, port: 0, fencedGraceSec: 0 },
    },
  );
  const { engine } = monitoring;
  if (!engine) throw new Error("no installed engine writes any");
  const started = Promise.withResolvers<void>();
  const connected = connectMonitoring({
    db,
    databaseUrl: "postgres://127.0.0.1:1/none",
    monitoring: {
      ...monitoring,
      engine: {
        ...engine,
        pipeline: {
          ...engine.pipeline,
          // Only what it is connected to and the sending are made up.
          start: (deps) =>
            engine.pipeline
              .start({
                ...deps,
                store: {
                  ...deps.store,
                  open: async () => connection,
                  recordOutcome: async () => {},
                },
                deliver: async (_to, _signal, body) => {
                  sent.push(new TextDecoder().decode(body));
                  return { ok: true };
                },
              })
              .then(started.resolve, started.reject),
        },
      },
    },
    secretKey: null,
    authorization: {} as Parameters<
      typeof connectMonitoring
    >[0]["authorization"],
    installationConfig: {} as Parameters<
      typeof connectMonitoring
    >[0]["installationConfig"],
    network: async () => ({ problem: "unreachable" }),
    own: async () => null,
    ownFamilies: () => [],
  });
  try {
    await started.promise;
    const line = (body: string) => ({
      resource: {},
      atMs: 1,
      severity: { number: 9, text: "info" },
      body,
      attributes: {},
    });
    for (const [name, place] of Object.entries(places))
      engine.pipeline.log({
        place,
        bare: line(`<figures of ${name}>`),
        worded: () => line(`<words of ${name}>`),
      });
  } finally {
    await connected.close();
    await client.close();
  }
  expect(sent.join("").match(/<[^>]+>/g)).toEqual([
    "<words of an open session>",
    "<figures of a session of its starter's>",
    "<words of an open thread>",
    "<figures of a DM>",
  ]);
}, 60_000);
