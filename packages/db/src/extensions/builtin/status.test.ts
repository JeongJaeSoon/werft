import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { type SessionId, TOLD_ERRORS_MAX } from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import {
  SecretKey,
  type SessionViewer,
  type StatusAsk,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationStore } from "../../conversations/conversation-store.ts";
import { conversationSessionSourceParticipation } from "../../conversations/session-source-participation.ts";
import { sessionAddressesTold } from "../../conversations/told-addresses.ts";
import { createPostgresSessionReader } from "../../entry/sessions.ts";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import { onTurnOfOutsidersKey } from "../../sessions/attempt-requesters.ts";
import {
  insertEgressBundleEntries,
  placedBundle,
} from "../../sessions/egress-destinations.ts";
import { sessionStatusReads } from "../../sessions/status-reads.ts";
import { toldPerson } from "../../testing/asking-session.ts";
import { testWorkerGateway } from "../../testing/gateway.ts";
import { CATALOG } from "../../testing/litellm-catalog.ts";
import { idOf, newWorkspaceAdmin } from "../../testing/people.ts";
import { claimedSession } from "../../testing/sessions.ts";
import { openWaitsOf } from "../../waits/index.ts";
import {
  createApiConnection,
  putApiConnectionKey,
} from "../api-connections/api-connections.ts";
import { NO_CREDENTIAL_ROUTES } from "../api-connections/requests.ts";
import { listeningChannels } from "./connected-apps.ts";
import { createPostgresWerftStatusStore } from "./status.ts";

let client: PGlite;
let db: Database;
const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

const store = () =>
  createPostgresWerftStatusStore(db, {
    routesOf: async () => NO_CREDENTIAL_ROUTES,
    minReleaseAgeDays: async () => 7,
    waits: (ask) => openWaitsOf(db, ask),
    session: {
      ...sessionStatusReads(db, conversationSessionSourceParticipation),
      addressesTold: sessionAddressesTold(db),
    },
  });

/** A session under way, and `get_status` asked in it. */
async function asked() {
  const owner = await newWorkspaceAdmin(db);
  const { scope } = await claimedSession(
    db,
    testWorkerGateway(db as never, CATALOG),
    owner,
  );
  const [session] = await db
    .select({ agentId: schema.agentReleases.agentId })
    .from(schema.sessions)
    .innerJoin(
      schema.agentReleases,
      eq(schema.agentReleases.id, schema.sessions.agentReleaseId),
    )
    .where(eq(schema.sessions.id, scope.session_id));
  const ask: StatusAsk = {
    workspaceId: owner.ownerId,
    agentId: session?.agentId ?? "",
    sessionId: scope.session_id,
    topicId: null,
    alone: null,
    outsiders: false,
    opens: true,
  };
  const told = async (
    error: ReturnType<typeof agentError>,
    names: string[],
    at = new Date(),
  ) => {
    const [row] = await db
      .insert(schema.toldErrors)
      .values({
        sessionId: scope.session_id,
        attemptId: scope.attempt_id,
        digest: randomBytes(32),
        error,
        names,
        at,
      })
      .returning({ id: schema.toldErrors.id });
    return `e_${row?.id.slice(0, 8)}`;
  };
  return { ask, told, attemptId: scope.attempt_id };
}

const refused = (host: string) =>
  agentError("ADDRESS_NOT_ALLOWED", { fill: { host } });

async function allow(
  { workspaceId, agentId }: StatusAsk,
  host: string,
  port = 443,
) {
  await db.transaction(async (tx) => {
    const bundleId = await placedBundle(tx, workspaceId, agentId);
    await insertEgressBundleEntries(tx, [
      {
        id: randomUUID(),
        bundleId,
        workspaceId,
        host,
        port,
        network: "public",
      },
    ]);
  });
}

describe("what was stopped, judged again now", () => {
  test("an address is still shut until it is allowed at the port it was refused at", async () => {
    const { ask, told, attemptId } = await asked();
    const host = "api.example.com";
    const id = await told(refused(host), [host]);
    const stillOf = async () => (await store().stoppedOf(ask, id))?.still;
    expect(await stillOf()).toBe(true);
    await client.query(
      "INSERT INTO egress_denials (id, session_id, attempt_id, turn_id, host, port) VALUES (gen_random_uuid(), $1, $2, NULL, $3, 8443)",
      [ask.sessionId, attemptId, host],
    );
    await allow(ask, host);
    expect(await stillOf()).toBe(true);
    await allow(ask, host, 8443);
    expect(await stillOf()).toBe(false);
  });

  test("packages follow the switch, a release its day, a reserved address never opens, and the rest is not known", async () => {
    const { ask, told } = await asked();
    const day = 86_400_000;
    const ages = (retryAfter: number) =>
      agentError("RELEASE_TOO_NEW", {
        fill: {
          package: "left-pad",
          version: "9.9.9",
          date: "today",
          days: 7,
          from: "later",
          note: "",
        },
        retryAfter: new Date(retryAfter).toISOString(),
      });
    const now = Date.now();
    await told(agentError("PACKAGES_OFF"), []);
    await told(ages(now + day), ["left-pad", "9.9.9"], new Date(now - 1_000));
    await told(ages(now - day), ["left-pad", "9.9.8"], new Date(now - 2_000));
    await told(
      agentError("ADDRESS_RESERVED", { fill: { host: "169.254.169.254" } }),
      ["169.254.169.254"],
      new Date(now - 3_000),
    );
    await told(agentError("PUSH_NOT_ALLOWED"), [], new Date(now - 4_000));
    const read = async () =>
      (await store().stopped(ask)).map(({ still }) => still);
    await db
      .update(schema.agents)
      .set({ packagesEnabled: false })
      .where(eq(schema.agents.id, ask.agentId));
    expect(await read()).toEqual([true, true, false, true, "unknown"]);
    await db
      .update(schema.agents)
      .set({ packagesEnabled: true })
      .where(eq(schema.agents.id, ask.agentId));
    expect((await read())[0]).toBe(false);
  });

  test("[보안] an id of another session is as one nobody was given, and the latest come first, no more than one answer holds", async () => {
    const [mine, theirs] = [await asked(), await asked()];
    const host = "api.example.com";
    const id = await theirs.told(refused(host), [host]);
    expect(await store().stoppedOf(theirs.ask, id)).not.toBeNull();
    expect(await store().stoppedOf(mine.ask, id)).toBeNull();
    expect(await store().stoppedOf(mine.ask, "e_00000000")).toBeNull();
    // In a conversation's thread with no task there is no session to ask of.
    const nowhere = { ...theirs.ask, sessionId: null, topicId: randomUUID() };
    expect(await store().stoppedOf(nowhere, id)).toBeNull();
    expect(await store().stopped(nowhere)).toEqual([]);

    const at = Date.now();
    for (let n = 0; n < TOLD_ERRORS_MAX + 5; n += 1) {
      const name = `h${n}.example.com`;
      await mine.told(refused(name), [name], new Date(at - n * 1_000));
    }
    const stopped = await store().stopped(mine.ask);
    expect(stopped).toHaveLength(20);
    expect(stopped[0]?.error.message).toContain("h0.example.com");
  });

  test("many addresses not reached leave out nothing that was refused, and all come by when", async () => {
    const { ask, told } = await asked();
    const at = Date.now();
    await told(refused("shut.example.com"), ["shut.example.com"], new Date(at));
    for (let n = 1; n <= 25; n += 1) {
      const host = `away${n}.example.com`;
      await told(
        agentError("ADDRESS_NOT_CONNECTED", { fill: { host } }),
        [host],
        new Date(at + n * 1_000),
      );
    }
    const stopped = await store().stopped(ask);
    const codes = stopped.map(({ error }) => error.code);
    expect(codes).toEqual([
      ...Array.from({ length: 20 }, () => "address_not_connected"),
      "address_not_allowed",
    ]);
    expect(stopped[0]?.error.message).toContain("away25.example.com");
  });
});

test("[보안] a secret is told by its name, its variables and where it goes, and never by its value", async () => {
  const { ask } = await asked();
  const value = randomBytes(24).toString("hex");
  const connectionId = randomUUID();
  const envName = `T${randomBytes(6).toString("hex").toUpperCase()}_KEY`;
  await db.transaction(async (tx) => {
    const made = await createApiConnection(tx, {
      id: connectionId,
      workspaceId: ask.workspaceId as never,
      name: "Weather",
      agentId: ask.agentId as never,
      opensHosts: true,
      methods: null,
      pathPatterns: [],
      followsAllowed: false,
      createdByUserId: null,
      hosts: [{ host: "weather.example.com", port: 443 }],
      fields: [
        {
          fieldNo: 1,
          envName,
          placement: "header",
          paramName: "x-key",
          fakePrefix: "",
          fakeLength: null,
        },
      ],
    });
    expect(made.outcome).toBe("created");
  });
  const secret = { name: "Weather", variables: [envName] };
  const addresses = ["weather.example.com:443"];
  expect(await store().secrets(ask)).toEqual([
    { ...secret, addresses, set: false },
  ]);
  const put = await db.transaction((tx) =>
    putApiConnectionKey(tx, key, {
      workspaceId: ask.workspaceId as never,
      connectionId,
      subject: { kind: "agent", agentId: ask.agentId as never },
      values: new Map([[1, value]]),
      setByUserId: null,
    }),
  );
  expect(put.outcome).toBe("stored");
  expect(await store().secrets(ask)).toEqual([
    { ...secret, addresses, set: true },
  ]);

  const all = store();
  const everything = await Promise.all([
    all.connections(ask),
    all.connections({ ...ask, topicId: randomUUID() }),
    all.addresses(ask),
    all.secrets(ask),
    all.packages(ask),
    all.budget(ask),
    all.session(ask),
  ]);
  expect(everything).not.toContain(null);
  expect(JSON.stringify(everything)).not.toContain(value);
});

test("the approvals a person can answer now, and no longer once one is answered or the message it came from is deleted", async () => {
  const { ask, attemptId } = await asked();
  const { ask: other } = await asked();
  const sessionId = ask.sessionId ?? "";
  const [turn] = await db
    .select({ id: schema.turns.id })
    .from(schema.turns)
    .where(eq(schema.turns.sessionId, sessionId));
  if (turn === undefined) throw new Error("no turn");
  const requestId = randomUUID();
  await db
    .update(schema.sessions)
    .set({ status: "running" })
    .where(eq(schema.sessions.id, sessionId));
  await db
    .update(schema.turns)
    .set({ status: "running", attemptId })
    .where(eq(schema.turns.id, turn.id));
  await db.insert(schema.pendingRequests).values({
    requestId,
    sessionId,
    turnId: turn.id,
    attemptId,
    kind: "permission",
    payload: { kind: "permission", tool: "Bash", input: { command: "ls" } },
    inputHash: randomUUID(),
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  const approvals = await store().approvals(ask);
  expect(approvals).toEqual([
    {
      what: "Bash",
      kind: "permission",
      since: expect.any(Date),
      who: expect.any(Array),
    },
  ]);
  expect(approvals[0]?.who).not.toEqual([]);
  // What it would run is not said: its reader may be another than who asked.
  expect(JSON.stringify(approvals)).not.toContain("ls");
  expect(await store().approvals(other)).toEqual([]);
  const deleted = (sourceDeletedAt: Date | null) =>
    db
      .update(schema.sessions)
      .set({ sourceDeletedAt })
      .where(eq(schema.sessions.id, sessionId));
  await deleted(new Date());
  expect(await store().approvals(ask)).toEqual([]);
  await deleted(null);
  expect(await store().approvals(ask)).toHaveLength(1);
  // The message of its turn alone, in a session that began with another.
  const post = { team_id: "T1", channel_id: "C1", ts: "1.000100" };
  await db
    .update(schema.turns)
    .set({ sources: { direct: [post], inherited: [] } })
    .where(eq(schema.turns.id, turn.id));
  const gone = (ts: string) =>
    db.insert(schema.deletedSources).values({
      workspaceId: ask.workspaceId,
      teamId: post.team_id,
      channelId: post.channel_id,
      ts,
      deletedAt: new Date(),
    });
  await gone("1.000200");
  expect(await store().approvals(ask)).toHaveLength(1);
  await gone(post.ts);
  expect(await store().approvals(ask)).toEqual([]);
  await db.delete(schema.deletedSources);
  expect(await store().approvals(ask)).toHaveLength(1);
  await db
    .update(schema.pendingRequests)
    .set({ resolvedAt: new Date() })
    .where(eq(schema.pendingRequests.requestId, requestId));
  expect(await store().approvals(ask)).toEqual([]);
});

test("a wait of the session is told until it ends, and never one of another", async () => {
  const { ask } = await asked();
  const other = await asked();
  for (const of of [ask, other.ask]) {
    await client.query(
      `INSERT INTO agent_waits (id, workspace_id, agent_id, session_id,
         armed_turn_sequence, target_kind, repository_id, pull_request_number,
         note, state, asked_by_kind, asked_by_id, expires_at)
       VALUES (gen_random_uuid(), $1, $2, $3, 1, 'pr_merged', 'gone', 7, $4,
         'waiting', 'slack_user', 'U0ASKER', now() + interval '1 day')`,
      [of.workspaceId, of.agentId, of.sessionId, of === ask ? "mine" : "no"],
    );
  }
  expect((await store().waits(ask)).map(({ note }) => note)).toEqual([
    { text: "mine", by: { sessionId: ask.sessionId as string } },
  ]);
  // One agent's thread does not read another's by its session.
  expect(
    await store().waits({ ...ask, sessionId: other.ask.sessionId }),
  ).toEqual([]);
  await client.query(
    "UPDATE agent_waits SET state = 'ended', ended_at = now(), end_reason = 'restarted'",
  );
  expect(await store().waits(ask)).toEqual([]);
});

test("a server the agent's account is connected to is left out of a session without it, not one to sign in to", async () => {
  const { ask } = await asked();
  for (const [name, subject] of [
    ["agents-own", `agent:${ask.agentId}`],
    ["no-account", null],
  ] as const) {
    const id = randomUUID();
    await db.insert(schema.workspaceMcpServers).values({
      id,
      workspaceId: ask.workspaceId,
      name,
      url: `https://${name}.example.com/mcp`,
      authKind: "bearer",
      network: "public",
    });
    if (subject !== null) {
      await db.insert(schema.workspaceMcpConnections).values({
        serverId: id,
        subject,
        authKind: "bearer",
        state: "active",
        connectedAt: new Date(),
      });
    }
  }
  const told = await store().connections(ask);
  expect(
    told?.mcpServers.map(({ name, state }) => `${name}: ${state}`),
  ).toEqual(["agents-own: left_out", "no-account: sign_in_needed"]);

  // To a turn of an outsider's key neither is named; to a member's, both are.
  const installationId = randomUUID();
  await db.insert(schema.slackInstallations).values({
    id: installationId,
    workspaceId: ask.workspaceId,
    appId: "A0STATUS",
    teamId: "T0ASKING",
    botUserId: "U0BOT",
    status: "verified",
    verifiedAt: new Date(),
  });
  for (const [kind, named] of [
    ["guest", 0],
    ["external", 0],
    ["member", 2],
  ] as const) {
    const maker = await toldPerson(
      db,
      { workspaceId: ask.workspaceId, releaseId: "", installationId },
      kind,
      "member",
    );
    const id = randomUUID();
    await db.insert(schema.apiKeys).values({
      id,
      keyHash: Buffer.from(id),
      ownerId: ask.workspaceId,
      kind: "personal",
      workspaceId: ask.workspaceId,
      createdByUserId: idOf(maker),
      scopes: ["sessions:write"],
    });
    const byKey = { requesterKind: "api_key", requesterId: id } as const;
    // And so with a turn that a wait the key's work set woke.
    const woken = {
      requesterKind: "agent",
      requesterId: ask.agentId,
      requesterAuth: {
        method: "wait",
        wait_id: randomUUID(),
        root: {
          via: [],
          requester_kind: "api_key",
          requester_id: id,
          requester_auth: { method: "service_key" },
        },
      },
    } as const;
    for (const by of [woken, byKey]) {
      const turn = await db
        .update(schema.turns)
        .set({ status: "running", requesterAuth: null, ...by } as Partial<
          typeof schema.turns.$inferInsert
        >)
        .where(eq(schema.turns.sessionId, ask.sessionId ?? ""))
        .returning({ id: schema.turns.id });
      expect(turn).toHaveLength(1);
      expect(await onTurnOfOutsidersKey(db, ask, ask.sessionId as string)).toBe(
        named === 0,
      );
    }
    expect((await store().connections(ask))?.mcpServers).toHaveLength(named);
  }
});

test("the status of an agent of another workspace is as of one that is not there", async () => {
  const [{ ask }, other] = [await asked(), await asked()];
  const astray = { ...ask, workspaceId: other.ask.workspaceId };
  expect(await store().connections(astray)).toBeNull();
  expect(
    await store().connections({ ...astray, topicId: randomUUID() }),
  ).toBeNull();
  expect((await store().addresses(astray)).entries).toEqual([]);
  expect(await store().secrets(astray)).toEqual([]);
  expect(await store().budget(astray)).toBeNull();
});

test("[보안] the channels a call told of are read later by whoever is in each private one now, and by no key", async () => {
  const { ask, attemptId } = await asked();
  const { workspaceId, agentId } = ask;
  const sessionId = ask.sessionId as SessionId;
  const install = randomUUID();
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0TOLD', 'T0TOLD')",
    [install, workspaceId],
  );
  const here = { workspaceId, agentId, install };
  const channel = async (
    id: string,
    kind: string,
    { workspaceId, agentId, install } = here,
  ) => {
    await client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
         installation_id, external_surface_id, surface_kind, mode, listen,
         ceiling_actions, ceiling_disclosure, status)
       VALUES (gen_random_uuid(), $1, $2, 'slack', $3, $4, $5, 'on',
         'mention', '{}', 'full', 'ready')`,
      [workspaceId, agentId, install, id, kind],
    );
    const { id: conversationId } = await createPostgresConversationStore(
      db,
    ).findOrCreateConversation({
      kind: "channel",
      workspaceId,
      agentId,
      teamId: "T0TOLD",
      channelId: id,
    });
    return conversationId;
  };
  await channel("C0OPEN", "public_channel");
  const closed = await channel("C0CLOSED", "private_channel");
  /** What `viewer` reads of a status that told of the channels. */
  const read = async (
    channels: { id: string; private: boolean }[],
    viewer: Partial<SessionViewer> | null,
  ) => {
    await db.delete(schema.events);
    const text = JSON.stringify({
      slack: {
        channels: channels.map(({ id, private: closed }) => ({
          id,
          name: `name-of-${id}`,
          private: closed,
          listen: "mention",
        })),
      },
    });
    await db.insert(schema.events).values({
      sessionId,
      attemptId,
      type: "tool_result",
      sourceSequence: 1,
      payload: { tool_result: { tool_call_id: "c1", text, is_error: false } },
    });
    const page = await createPostgresSessionReader(db).readEvents(
      workspaceId,
      sessionId,
      { limit: 10, maxBytes: 1_000_000 },
      viewer === null
        ? undefined
        : async () => ({
            userId: null,
            apiKeyId: null,
            agentIds: [agentId],
            ...viewer,
          }),
    );
    expect(page?.items).toHaveLength(1);
    const said = JSON.stringify(page?.items);
    return channels
      .filter(({ id }) => said.includes(`name-of-${id}`))
      .map(({ id }) => id);
  };
  const open = { id: "C0OPEN", private: false };
  const shut = { id: "C0CLOSED", private: true };
  const inIt = { userId: randomUUID(), privateChannels: [closed] };
  expect(await read([open, shut], inIt)).toEqual([open.id, shut.id]);
  expect(await read([open, shut], null)).toEqual([open.id, shut.id]);
  expect(await read([open, shut], { userId: randomUUID() })).toEqual([]);
  const key = { apiKeyId: randomUUID(), privateChannels: [closed] };
  expect(await read([open, shut], key)).toEqual([]);
  expect(await read([open], key)).toEqual([open.id]);
  // Made private since it was told of.
  expect(
    await read([{ ...shut, private: false }], { userId: randomUUID() }),
  ).toEqual([]);
  // Of no known kind now: its binding is gone.
  const noKind = { id: "C0NOKIND", private: true };
  await channel(noKind.id, "public_channel");
  await client.query(
    "DELETE FROM surface_bindings WHERE external_surface_id = $1",
    [noKind.id],
  );
  expect(await read([noKind], { userId: randomUUID() })).toEqual([]);
  // Another Werft workspace has the same channel as a public one.
  const { ask: other } = await asked();
  const elsewhere = {
    workspaceId: other.workspaceId,
    agentId: other.agentId,
    install: randomUUID(),
  };
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0OTHER', 'T0TOLD')",
    [elsewhere.install, elsewhere.workspaceId],
  );
  await channel(shut.id, "public_channel", elsewhere);
  expect(await read([shut], { userId: randomUUID() })).toEqual([]);
  expect(await read([shut], inIt)).toEqual([shut.id]);
  // No conversation is of these: as they were called then.
  const unknown = [{ id: "C0GONE", private: true }];
  expect(await read(unknown, inIt)).toEqual([]);
  expect(await read([{ id: "C0NEW", private: false }], key)).toEqual(["C0NEW"]);
});

test("an agent that does not speak first says its every-message channel hears mentions", async () => {
  const { ask } = await asked();
  await db
    .update(schema.agents)
    .set({ proactiveEnabled: false })
    .where(eq(schema.agents.id, ask.agentId));
  const install = randomUUID();
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0QUIET', 'T0QUIET')",
    [install, ask.workspaceId],
  );
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
       installation_id, external_surface_id, surface_kind, mode, listen,
       ceiling_actions, ceiling_disclosure, status)
     VALUES ($1, $2, $3, 'slack', $4, 'C0QUIET', 'public_channel', 'on',
       'free', '{}', 'full', 'ready')`,
    [randomUUID(), ask.workspaceId, ask.agentId, install],
  );
  const channels = await listeningChannels(db, ask.workspaceId, ask.agentId);
  expect(channels.map(({ listen }) => listen)).toEqual(["mention"]);
});
