import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  createSlackAppService,
  createSlackBotApi,
  createSlackConfigApi,
  createSlackConfigTokens,
  createSlackEventsService,
  createSlackInstallService,
  createSlackLinkAppService,
  createSlackSigningSecrets,
  createSlackSystemAppApi,
  createSlackSystemAppService,
  slackBotToken,
} from "@werft-ai/chat-slack";
import { openSlackEventsGate } from "@werft-ai/chat-slack/testing/slack";
import { scopesForRole } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  agentReleases,
  agents,
  agentVersions,
  type Database,
  memberships,
  slackApps,
  users,
  workspaces,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "@werft-ai/db/testing/spec-pins";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  SecretKey,
  searchPasses,
} from "@werft-ai/platform";
import { refusal } from "@werft-ai/platform/testing/refusal";
import { startFakeSlackApi } from "@werft-ai/testkit/fakes/slack";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";

const CONSOLE = "https://werft.example.invalid";
const EVENTS = "https://events.example.invalid";
const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");
const authorization = createAuthorizationPolicy({});

// Two Slack workspaces, each with apps of its own: a token of one is told
// that an app of the other is not there.
const first = startFakeSlackApi({ teamId: "T0FIRST", userId: "U0FIRST" });
const second = startFakeSlackApi({ teamId: "T0SECOND", userId: "U0SECOND" });
type Slack = typeof first;
type Api = ReturnType<typeof createSlackConfigApi>;

let db: Database;
let close = async () => {};

beforeAll(async () => {
  const client = await migratedPGlite();
  db = drizzle(client, { schema: tables }) as unknown as Database;
  close = () => client.close();
}, 60_000);

afterAll(async () => {
  await Promise.all([close(), first.stop(), second.stop()]);
});

/** A Werft workspace whose config token can be swapped for another Slack's. */
async function world() {
  const workspaceId = randomUUID();
  const userId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.test`,
    passwordHash: "x",
    displayName: "owner",
  });
  await db.insert(memberships).values({ workspaceId, userId, role: "owner" });
  const caller: Caller = callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: workspaceId,
      role: "owner",
      scopes: [...scopesForRole("owner")],
    },
    { kind: "web" },
    randomUUID(),
  );

  let slack: Slack = first;
  const api = new Proxy({} as Api, {
    get: (_, method: keyof Api) =>
      createSlackConfigApi({ apiUrl: slack.url })[method],
  });
  const tokens = createSlackConfigTokens({
    store: schema.createPostgresSlackConfigTokenStore(db, key),
    api,
  });
  const store = schema.createPostgresSlackAppStore(db, key);
  const secrets = schema.createPostgresSecretStore(db, key);
  const apps = createSlackAppService({
    authorization,
    apps: store,
    tokens,
    api,
    consoleOrigin: CONSOLE,
    eventsPublicUrl: async () => EVENTS,
  });
  const install = createSlackInstallService({
    authorization,
    apps: store,
    states: schema.createPostgresSlackInstallStore(db),
    approvals: schema.createPostgresSlackAppApprovalStore(db),
    manifests: apps,
    secrets,
    tokens,
    identities: schema.createPostgresAgentIdentityStore(db),
    api,
  });
  const link = createSlackLinkAppService({
    authorization,
    apps: store,
    tokens,
    api,
    consoleOrigin: CONSOLE,
  });
  const never = async () => {
    throw new Error("not asked here");
  };
  const system = createSlackSystemAppService({
    authorization,
    store: schema.createPostgresSlackSystemAppStore(db, key),
    apps: store,
    secrets,
    tokens,
    linkApps: link,
    slackApps: apps,
    api: new Proxy({} as Api & ReturnType<typeof createSlackSystemAppApi>, {
      get: (_, method: keyof Api) =>
        ({
          ...createSlackConfigApi({ apiUrl: slack.url }),
          ...createSlackSystemAppApi({ apiUrl: slack.url }),
        })[method],
    }),
    notify: never,
    lastNotice: never,
    icon: async () => null,
    logger: { warn: () => {} },
  });
  const tokenOf = async (team: Slack) => {
    slack = team;
    const stored = await tokens.register(workspaceId, team.issueConfigToken(), {
      principal: caller,
      receiptId: randomUUID(),
    });
    expect(stored.outcome).toBe("stored");
  };
  await tokenOf(first);

  const agentId = randomUUID();
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: `notes-${agentId.slice(0, 8)}`,
    name: "Release notes",
  });
  const versionId = randomUUID();
  await db.insert(agentVersions).values({
    id: versionId,
    agentId,
    versionNo: 1,
    card: {
      role: "Writes the release notes",
      instructions: "i",
      model: "m",
      capabilities: { tools: [], mcp: null, forbidden: [] },
    },
    contentSha256: "0".repeat(64),
  });
  const releaseId = `rel-${randomUUID()}`;
  await db.insert(agentReleases).values({
    id: releaseId,
    agentId,
    versionId,
    cardSha256: "0".repeat(64),
    connectionId: TEST_CONNECTION_ID,
    ...releaseSpecColumns(),
    runtimeConfigSnapshot: {},
    effectiveTools: [],
  });
  await db
    .update(agents)
    .set({ activeReleaseId: releaseId, activationRevision: 1 })
    .where(eq(agents.id, agentId));

  const create = async () => {
    const made = await apps.createAgentApp(caller, agentId, {
      replace_uncertain: false,
    });
    return { id: made.slack_app.id, appId: made.slack_app.app_id ?? "" };
  };
  const finish = async () => {
    const { authorize_url } = await install.start(caller, agentId);
    const { code, state } = slack.authorize(authorize_url);
    return install.complete(caller, {
      agent_id: agentId,
      code,
      state: state ?? "",
    });
  };
  const changeOf = async () =>
    (await apps.getAgentApp(caller, agentId)).slack_app?.token_team_changed;
  const listedChanges = async () =>
    Object.fromEntries(
      (await apps.listMadeApps(caller, workspaceId)).items.map((item) => [
        item.slack_app.kind,
        item.slack_app.token_team_changed,
      ]),
    );
  return {
    workspaceId,
    agentId,
    caller,
    store,
    secrets,
    apps,
    install,
    link,
    startNotices: () =>
      system.start(caller, workspaceId, { replace_uncertain: false }),
    tokenOf,
    create,
    finish,
    changeOf,
    listedChanges,
  };
}
type World = Awaited<ReturnType<typeof world>>;

const CHANGED = { made_in_team_id: "T0FIRST", token_team_id: "T0SECOND" };
const REFUSED = {
  code: "SLACK_INSTALL_REJECTED",
  details: { reason_code: "token_team_changed", ...CHANGED },
};

/** What the events route answers a mention the agent's app sent. */
async function mention(w: World, appId: string) {
  const events = createSlackEventsService({
    gate: openSlackEventsGate,
    signingSecrets: createSlackSigningSecrets({
      apps: w.store,
      secrets: w.secrets,
    }),
    inbox: schema.createPostgresSlackInboundEventStore(db),
    apps: w.store,
    identities: schema.createPostgresAgentIdentityStore(db),
    installs: schema.createPostgresSlackInstallStore(db),
    bindings: schema.createPostgresSurfaceBindingStore(db),
    sourceMarks: schema.createPostgresSlackSourceMarkStore(db),
    mirrorEchoes: { matchMirrorEcho: async () => "no_candidate" },
    people: schema.createPostgresSlackPeopleKindStore(db),
    searchPasses: searchPasses(key),
  });
  const listener = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) =>
      Response.json(
        await events.receive({
          agentId: w.agentId,
          rawBody: new Uint8Array(await request.arrayBuffer()),
          timestamp: request.headers.get("X-Slack-Request-Timestamp"),
          signature: request.headers.get("X-Slack-Signature"),
        }),
      ),
  });
  try {
    const sent = await first.sendEvent({
      url: `http://127.0.0.1:${listener.port}/`,
      appId,
      event: {
        type: "app_mention",
        user: "U0PERSON",
        text: "hello",
        channel: "C0CHAN",
        ts: "1761300000.000100",
      },
    });
    return sent.body;
  } finally {
    await listener.stop(true);
  }
}

describe("the config token moves to another Slack workspace", () => {
  test("an installed app goes on hearing and answering, and says so; installing it again is refused before Slack", async () => {
    const w = await world();
    const made = await w.create();
    await w.finish();
    expect(await w.changeOf()).toBeUndefined();

    await w.tokenOf(second);
    expect(await w.changeOf()).toEqual(CHANGED);
    expect((await w.listedChanges()).agent).toEqual(CHANGED);
    expect(await mention(w, made.appId)).toMatchObject({
      kind: "ack",
      result: "recorded",
    });
    const token = await slackBotToken(w.secrets, w.workspaceId, made.id);
    const posted = first.messages.length;
    await createSlackBotApi({ apiUrl: first.url }).postMessage(token ?? "", {
      channelId: "C0CHAN",
      threadTs: "1761300000.000100",
      text: "still here",
    });
    expect(first.messages).toHaveLength(posted + 1);

    const asked = second.calls.length;
    expect(await refusal(w.install.start(w.caller, w.agentId))).toMatchObject(
      REFUSED,
    );
    expect(
      await refusal(
        w.install.startApproval(w.caller, w.agentId, { return_to: "agent" }),
      ),
    ).toMatchObject(REFUSED);
    expect(second.calls).toHaveLength(asked);
  });

  test("an app not installed yet is refused, until the first workspace's token is put back", async () => {
    const w = await world();
    await w.create();
    await w.tokenOf(second);
    expect(await refusal(w.install.start(w.caller, w.agentId))).toMatchObject(
      REFUSED,
    );

    await w.tokenOf(first);
    expect(await w.changeOf()).toBeUndefined();
    expect((await w.finish()).installation.team_id).toBe("T0FIRST");
  });

  test("deleted and made again, the app is installed in the new workspace", async () => {
    const w = await world();
    const old = await w.create();
    await w.tokenOf(second);
    await w.apps.deleteApp(w.caller, w.workspaceId, old.id);
    await w.create();
    expect(await w.changeOf()).toBeUndefined();
    expect((await w.finish()).installation.team_id).toBe("T0SECOND");
  });

  test("the app people sign in with is only warned of, and is still the one they are sent to", async () => {
    const w = await world();
    const before = await w.link.clientForStart(w.caller);
    await w.tokenOf(second);
    expect((await w.listedChanges()).link).toEqual(CHANGED);
    expect(await w.link.clientForStart(w.caller)).toEqual(before);
  });

  test("the app people sign in with is not installed for notices, until the first workspace's token is put back", async () => {
    const w = await world();
    await w.link.clientForStart(w.caller);
    await w.tokenOf(second);
    const asked = second.calls.length;
    expect(await refusal(w.startNotices())).toMatchObject(REFUSED);
    expect(second.calls).toHaveLength(asked);

    await w.tokenOf(first);
    expect((await w.startNotices()).authorize_url).toContain(
      "https://slack.com/oauth/v2/authorize",
    );
  });

  test("an app made before its workspace was kept is left as it was", async () => {
    const w = await world();
    const made = await w.create();
    await db
      .update(slackApps)
      .set({ createdInTeam: null })
      .where(eq(slackApps.id, made.id));
    await w.tokenOf(second);
    expect(await w.changeOf()).toBeUndefined();
    expect(
      (await w.install.start(w.caller, w.agentId)).authorize_url,
    ).toContain("https://slack.com/oauth/v2/authorize");
  });
});
