import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { agentCardRequestSchema, scopesForRole } from "@werft-ai/contracts";
import {
  type AgentService,
  type Caller,
  callerFor,
  cardContentSha256,
  createAgentService,
  createAuthorizationPolicy,
  deriveReleaseId,
  type ReleaseInstructionsSource,
  resolveAgentRelease,
  type SessionCatalog,
  SessionServiceError,
} from "@werft-ai/platform";
import { savesWhatItSees } from "@werft-ai/platform/testing/agent-saves";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createDatabaseIdentityReader } from "./access-control/identity-reader.ts";
import { createPostgresAgentStore } from "./agents/agents.ts";
import * as schema from "./schema.ts";
import {
  agentGitHubSettings,
  agentReleases,
  agents,
  agentVersions,
  memberships,
  memberTeamMembers,
  memberTeams,
  receipts,
  users,
  workspaces,
} from "./schema.ts";
import {
  TEST_CONNECTION_ID,
  TEST_RUNTIMES,
  testSessionCatalog,
} from "./testing/spec-pins.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const BASE: SessionCatalog = testSessionCatalog({
  models: ["claude-sonnet-5", "claude-opus-5"],
  repositories: {
    app: {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});
const NEWER = "newer";
// Two connections: the test one and `newer`, both offering both models.
const CATALOG: SessionCatalog = {
  ...BASE,
  connections: {
    ...BASE.connections,
    [NEWER]: {
      ...(BASE.connections[
        TEST_CONNECTION_ID
      ] as SessionCatalog["connections"][string]),
      models: ["claude-opus-5", "claude-sonnet-5"],
    },
  },
};

// `tag` only tells two cards apart: it is the text of the card's one rule.
function card(tag: string, model = "claude-sonnet-5") {
  return agentCardRequestSchema.parse({
    rules: [{ id: "r1", text: tag, source: "user" }],
    model,
    capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
  });
}

integration("a card save releases on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "agent_save_it" });
    pool = new Pool({ connectionString: database.url, max: 16 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const store = () => createPostgresAgentStore(db);

  function service(
    releaseInstructions?: ReleaseInstructionsSource,
  ): AgentService {
    return savesWhatItSees(
      createAgentService({
        ...(releaseInstructions === undefined ? {} : { releaseInstructions }),
        authorization: createAuthorizationPolicy({
          identity: createDatabaseIdentityReader(db),
        }),
        store: store(),
        catalog: CATALOG,
        repositoryCeiling: async () => ({
          repository_ids: ["app"],
          github_app_repositories: "listed",
        }),
        runtimes: TEST_RUNTIMES,
      }),
    );
  }

  async function owner(): Promise<Caller> {
    const workspaceId = randomUUID();
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "owner",
    });
    await db.insert(memberships).values({ workspaceId, userId, role: "owner" });
    return callerFor(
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
  }

  async function newAgent(
    caller: Caller,
    request: {
      card?: ReturnType<typeof agentCardRequestSchema.parse>;
      connection_id?: string;
    } = {},
  ) {
    const teamId = randomUUID();
    await db.insert(memberTeams).values({
      id: teamId,
      workspaceId: caller.ownerId,
      name: `team-${teamId.slice(0, 8)}`,
    });
    // An agent's managing team keeps an active member.
    await db.insert(memberTeamMembers).values({
      id: randomUUID(),
      workspaceId: caller.ownerId,
      role: "manager",
      teamId,
      userId: caller.actor?.userId ?? "",
    });
    return service().createAgent(caller, {
      slug: `agent-${randomUUID().slice(0, 8)}`,
      name: "재무 분석가",
      managing_team_id: teamId,
      card: request.card ?? card("v1"),
      ...(request.connection_id === undefined
        ? {}
        : { connection_id: request.connection_id }),
    });
  }

  const releaseCount = async (agentId: string) =>
    (
      await db
        .select()
        .from(agentReleases)
        .where(eq(agentReleases.agentId, agentId))
    ).length;
  const versionCount = async (agentId: string) =>
    (
      await db
        .select()
        .from(agentVersions)
        .where(eq(agentVersions.agentId, agentId))
    ).length;

  test("a create with a connection makes the first release and activates it, on the card's model", async () => {
    const caller = await owner();
    const made = await newAgent(caller, {
      card: card("v1", "claude-opus-5"),
      connection_id: TEST_CONNECTION_ID,
    });
    expect(made.settings_save.status).toBe("applied");
    expect(made.agent.active_settings_id).toBe(made.settings_save.settings_id);
    expect(made.draft).toBeNull();
    expect(made.versions.map((v) => v.card.model)).toEqual(["claude-opus-5"]);
    expect(made.active_settings?.connection_id).toBe(TEST_CONNECTION_ID);
    expect(made.active_settings?.runtime_config_snapshot.model).toBe(
      "claude-opus-5",
    );
    expect(made.effective_behavior.applied).toEqual({
      connection_id: TEST_CONNECTION_ID,
      model: "claude-opus-5",
    });
    expect(made.effective_behavior.draft).toBeNull();
  });

  test("a create without a connection stays a draft agent", async () => {
    const caller = await owner();
    const made = await newAgent(caller);
    expect(made.settings_save.status).toBe("unchanged");
    expect(made.agent.active_settings_id).toBeNull();
    expect(made.draft).toBeNull();
    // A card saved with no connection to release on still names its version.
    expect(made.settings_save.version_id).toBe(made.versions[0]?.id as string);
    const edited = await service().updateAgent(caller, made.agent.id, {
      card: card("v2"),
    });
    expect(edited.settings_save.status).toBe("unchanged");
    expect(edited.settings_save.version_id).toBe(
      edited.versions.at(-1)?.id as string,
    );
  });

  test("a release stores its instruction snapshot, and reads back under the id it hashes to", async () => {
    const caller = await owner();
    const made = await newAgent(caller, { connection_id: TEST_CONNECTION_ID });
    const text = "판단 규칙\n";
    const snapshotting = service({
      open: async () => ({
        kind: "tree",
        commit: "f".repeat(40),
        files: ["AGENTS.md"],
        tree: {
          entry: async (path) =>
            path === "AGENTS.md"
              ? { mode: "100644", type: "blob", object: "b" }
              : null,
          size: async () => new TextEncoder().encode(text).length,
          read: async () => text,
        },
      }),
    });
    const { settings: release } = await snapshotting.createRelease(
      caller,
      made.agent.id,
      {
        version_id: made.versions[0]?.id as string,
        connection_id: TEST_CONNECTION_ID,
        repository_id: "app",
      },
    );
    const expected = {
      kind: "text",
      repository_id: "app",
      commit: "f".repeat(40),
      file: "AGENTS.md",
      text,
      bytes: 14,
      truncated: false,
    } as const;
    expect(release.instructions_snapshot).toEqual(expected);
    const read = await store().findRelease(caller.ownerId, release.id);
    if (!read || "unreadable" in read) throw new Error("release not read");
    expect(read.instructions_snapshot).toEqual(expected);
    // jsonb gives the snapshot back in its own key order: the id still holds.
    expect(deriveReleaseId(read)).toBe(release.id);
    const [row] = await db
      .select({
        snapshot: agentReleases.instructionsSnapshot,
        length: agentReleases.instructionsLength,
      })
      .from(agentReleases)
      .where(eq(agentReleases.id, release.id));
    expect(row?.snapshot).toEqual(expected);
    // The length is a column of its own: the strict release schema reads the
    // row it is on, and a release made without a snapshot keeps null.
    expect(row?.length).toBe(text.length);
    expect(read.instructions_length).toBe(text.length);
    const first = await store().findRelease(
      caller.ownerId,
      made.settings_save.settings_id as string,
    );
    if (!first || "unreadable" in first) throw new Error("release not read");
    expect(first.instructions_length).toBeNull();
  });

  test("the same behavior is unchanged, makes no release, and still takes a revision", async () => {
    const caller = await owner();
    const agentsService = service();
    const made = await newAgent(caller, { connection_id: TEST_CONNECTION_ID });
    const again = await agentsService.updateAgent(caller, made.agent.id, {
      card: card("v1"),
    });
    expect(again.settings_save).toEqual({
      status: "unchanged",
      reason: null,
      settings_id: null,
      version_id: made.versions[0]?.id as string,
    });
    expect(await releaseCount(made.agent.id)).toBe(1);
    expect(again.behavior_revision).toBe(made.behavior_revision + 1);
    // Role and instructions reach no run: changing only them is unchanged too.
    const legacy = await agentsService.updateAgent(caller, made.agent.id, {
      card: { ...card("v1"), role: "분석가", instructions: "옛 지시" },
    });
    expect(legacy.settings_save.status).toBe("unchanged");
    expect(await releaseCount(made.agent.id)).toBe(1);
    expect(await versionCount(made.agent.id)).toBe(2);
  });

  test("a changed card releases and records why; going back to old content releases the old version", async () => {
    const caller = await owner();
    const agentsService = service();
    const made = await newAgent(caller, { connection_id: TEST_CONNECTION_ID });
    const second = await agentsService.updateAgent(caller, made.agent.id, {
      card: card("v2"),
    });
    expect(second.settings_save.status).toBe("applied");
    expect(second.settings_save.settings_id).not.toBe(
      made.settings_save.settings_id,
    );
    expect(await releaseCount(made.agent.id)).toBe(2);
    const back = await agentsService.updateAgent(caller, made.agent.id, {
      card: card("v1"),
    });
    // The old content has its version and its release already.
    expect(back.settings_save.status).toBe("applied");
    expect(back.settings_save.settings_id).toBe(made.settings_save.settings_id);
    expect(await versionCount(made.agent.id)).toBe(2);
    expect(await releaseCount(made.agent.id)).toBe(2);
    expect(back.agent.active_settings_id).toBe(made.settings_save.settings_id);
    const reasons = await pool.query(
      `SELECT result->>'reason' AS reason FROM receipts
       WHERE operation = 'activate_agent' AND target_ref->'resource'->>'id' = $1
       ORDER BY created_at`,
      [made.agent.id],
    );
    expect(reasons.rows.map((r) => r.reason)).toEqual([
      "card_saved",
      "card_saved",
      "card_saved",
    ]);
  });

  test("a connection alone re-saves the card on it, on the same model", async () => {
    const caller = await owner();
    const agentsService = service();
    const made = await newAgent(caller, { connection_id: TEST_CONNECTION_ID });
    const moved = await agentsService.updateAgent(caller, made.agent.id, {
      connection_id: NEWER,
    });
    expect(moved.settings_save.status).toBe("applied");
    expect(moved.active_settings?.connection_id).toBe(NEWER);
    expect(moved.active_settings?.runtime_config_snapshot.model).toBe(
      "claude-sonnet-5",
    );
    expect(await versionCount(made.agent.id)).toBe(1);
    const reasons = await pool.query(
      `SELECT result->>'reason' AS reason FROM receipts
       WHERE operation = 'activate_agent' AND target_ref->'resource'->>'id' = $1
       ORDER BY created_at DESC LIMIT 1`,
      [made.agent.id],
    );
    expect(reasons.rows[0]?.reason).toBe("connection_changed");
  });

  test("a refused release keeps the card version and shows as a failed draft until a good save clears it", async () => {
    const caller = await owner();
    const agentsService = service();
    const made = await newAgent(caller, { connection_id: TEST_CONNECTION_ID });
    const refused = await agentsService.updateAgent(caller, made.agent.id, {
      card: card("v2", "gpt-never"),
    });
    expect(refused.settings_save).toEqual({
      status: "failed",
      reason: "model_not_in_connection",
      settings_id: null,
      version_id: refused.versions.at(-1)?.id as string,
    });
    expect(refused.draft?.failure).toBe("model_not_in_connection");
    expect(refused.agent.active_settings_id).toBe(
      made.settings_save.settings_id,
    );
    expect(await versionCount(made.agent.id)).toBe(2);
    expect(refused.effective_behavior.draft?.model).toBe("gpt-never");
    expect(refused.effective_behavior.applied?.model).toBe("claude-sonnet-5");
    // Discarding: the active behavior saved again clears the draft.
    const discarded = await agentsService.updateAgent(caller, made.agent.id, {
      card: card("v1"),
      connection_id: TEST_CONNECTION_ID,
    });
    expect(discarded.settings_save.status).toBe("unchanged");
    expect(discarded.draft).toBeNull();
  });

  test("a save a newer intent replaced cannot activate or write its failure (superseded)", async () => {
    const caller = await owner();
    const agentsService = service();
    const agentsStore = store();
    const made = await newAgent(caller, { connection_id: TEST_CONNECTION_ID });
    // A: a different card, judged and waiting for its release.
    const a = card("A");
    const judged = await agentsStore.update({
      principal: caller,
      workspaceId: caller.ownerId,
      agentId: made.agent.id,
      card: {
        card: a,
        contentSha256: cardContentSha256(a),
      },
      behavior: { connectionId: TEST_CONNECTION_ID },
      updatedBy: caller.actor?.userId ?? "",
    });
    if (judged.outcome !== "updated" || judged.saved === null) {
      throw new Error("expected a pending save");
    }
    expect(judged.saved.status).toBe("pending");
    expect(judged.detail.draft?.version_id).toBe(judged.saved.versionId);
    const release = await agentsService.createRelease(caller, made.agent.id, {
      version_id: judged.saved.versionId,
      connection_id: TEST_CONNECTION_ID,
    });
    // B: the active behavior again, unchanged. It takes the next revision.
    const b = await agentsService.updateAgent(caller, made.agent.id, {
      card: card("v1"),
    });
    expect(b.settings_save.status).toBe("unchanged");
    expect(b.draft).toBeNull();
    const activated = await agentsStore.activate({
      principal: caller,
      workspaceId: caller.ownerId,
      agentId: made.agent.id,
      releaseId: release.settings.id,
      expectedRevision: b.agent.activation_revision,
      approvedBy: caller.actor?.userId ?? "",
      intent: {
        kind: "save",
        behaviorRevision: judged.saved.behaviorRevision,
        draftVersionId: judged.saved.versionId,
      },
    });
    expect(activated.outcome).toBe("superseded");
    expect(
      await agentsStore.recordDraftFailure({
        workspaceId: caller.ownerId,
        agentId: made.agent.id,
        behaviorRevision: judged.saved.behaviorRevision,
        draftVersionId: judged.saved.versionId,
        failure: "too_late",
      }),
    ).toBe(false);
    const now = await agentsService.getAgent(caller, made.agent.id);
    expect(now.agent.active_settings_id).toBe(made.settings_save.settings_id);
    expect(now.draft).toBeNull();
  });

  test("the same content sent twice: the later request wins and the earlier is superseded, though both name the same draft", async () => {
    const caller = await owner();
    const agentsService = service();
    const agentsStore = store();
    const made = await newAgent(caller, { connection_id: TEST_CONNECTION_ID });
    const a = card("same");
    const judge = () =>
      agentsStore.update({
        principal: caller,
        workspaceId: caller.ownerId,
        agentId: made.agent.id,
        card: { card: a, contentSha256: cardContentSha256(a) },
        behavior: { connectionId: TEST_CONNECTION_ID },
        updatedBy: caller.actor?.userId ?? "",
      });
    const first = await judge();
    const second = await judge();
    if (
      first.outcome !== "updated" ||
      second.outcome !== "updated" ||
      !first.saved ||
      !second.saved
    ) {
      throw new Error("expected two pending saves");
    }
    expect(second.saved.versionId).toBe(first.saved.versionId);
    expect(second.saved.behaviorRevision).toBe(
      first.saved.behaviorRevision + 1,
    );
    const release = await agentsService.createRelease(caller, made.agent.id, {
      version_id: first.saved.versionId,
      connection_id: TEST_CONNECTION_ID,
    });
    const activate = (behaviorRevision: number) =>
      agentsStore.activate({
        principal: caller,
        workspaceId: caller.ownerId,
        agentId: made.agent.id,
        releaseId: release.settings.id,
        expectedRevision: made.agent.activation_revision,
        approvedBy: caller.actor?.userId ?? "",
        intent: {
          kind: "save",
          behaviorRevision,
          draftVersionId: first.saved?.versionId ?? "",
        },
      });
    expect((await activate(first.saved.behaviorRevision)).outcome).toBe(
      "superseded",
    );
    expect((await activate(second.saved.behaviorRevision)).outcome).toBe(
      "activated",
    );
  });

  test("of two concurrent saves made to the same agent as seen, one is applied and the other refused", async () => {
    const caller = await owner();
    const agentsService = service();
    const made = await newAgent(caller, { connection_id: TEST_CONNECTION_ID });
    const expected_revisions = {
      behavior_revision: made.behavior_revision,
      activation_revision: made.agent.activation_revision,
    };
    const tags = ["X", "Y"];
    const results = await Promise.allSettled(
      tags.map((tag) =>
        agentsService.updateAgent(caller, made.agent.id, {
          card: card(tag),
          expected_revisions,
        }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const refused = results.find((r) => r.status === "rejected");
    expect(refused?.reason).toMatchObject({
      code: "REVISION_CONFLICT",
      details: { reason_code: "settings_changed" },
    });
    const now = await agentsService.getAgent(caller, made.agent.id);
    expect(now.draft).toBeNull();
    const activeCard = now.versions.find(
      (v) => v.id === now.active_settings?.version_id,
    )?.card;
    expect(activeCard?.rules[0]?.text).toBe(
      tags[results.findIndex((r) => r.status === "fulfilled")] as string,
    );
  });

  test("an agent without a settings row keeps the active release's GitHub pin and repository; one with a row carries neither", async () => {
    const caller = await owner();
    const agentsService = service();
    const made = await newAgent(caller, { connection_id: TEST_CONNECTION_ID });
    const github = {
      repositories: ["app"],
      push_approval: true,
      features: {
        workflows: false,
        actions: false,
        checks: false,
        issues: false,
        review: false,
      },
      actions_allow: [],
    };
    const pinned = await agentsService.createRelease(caller, made.agent.id, {
      version_id: made.versions[0]?.id ?? "",
      connection_id: TEST_CONNECTION_ID,
      repository_id: "app",
      github,
    });
    await agentsService.activateAgent(caller, made.agent.id, {
      settings_id: pinned.settings.id,
      expected_revision: made.agent.activation_revision,
    });
    const saved = await agentsService.updateAgent(caller, made.agent.id, {
      card: card("v2"),
    });
    expect(saved.settings_save.status).toBe("applied");
    expect(saved.active_settings?.id).not.toBe(pinned.settings.id);
    expect(saved.active_settings?.policy_pins.github).toEqual(github);
    expect(saved.active_settings?.repository_id).toBe("app");

    await db.insert(agentGitHubSettings).values({
      agentId: made.agent.id,
      workspaceId: caller.ownerId,
      repositories: ["app"],
      features: github.features,
      actionsAllow: [],
      updatedBy: caller.actor?.userId ?? null,
    });
    const withRow = await agentsService.updateAgent(caller, made.agent.id, {
      card: card("v3"),
    });
    expect(withRow.settings_save.status).toBe("applied");
    expect(withRow.active_settings?.policy_pins.github).toBeUndefined();
    expect(withRow.active_settings?.repository_id).toBeNull();
  });

  // A copy of `from` whose GitHub pin carries what a newer build may write,
  // as the insert-only table keeps it (2373 stack-d5-pin).
  async function newerBuildRelease(from: string, github: unknown) {
    const id = `sha256:${randomUUID().replaceAll("-", "").padEnd(64, "0")}`;
    await db.execute(sql`
      INSERT INTO agent_releases
      SELECT (jsonb_populate_record(r, jsonb_build_object(
        'id', ${id}::text,
        'policy_pins', r.policy_pins || jsonb_build_object('github', ${JSON.stringify(github)}::jsonb),
        'created_at', clock_timestamp()))).*
      FROM agent_releases r WHERE r.id = ${from}`);
    return id;
  }

  const refusalOf = async (work: Promise<unknown>) => {
    const error = await work.then(
      () => null,
      (thrown: unknown) => thrown,
    );
    if (!(error instanceof SessionServiceError)) throw error;
    return { code: error.code, details: error.details };
  };

  test("a release row this build cannot read is named apart; the agent, its other releases and their sessions still read", async () => {
    const caller = await owner();
    const agentsService = service();
    const made = await newAgent(caller, { connection_id: TEST_CONNECTION_ID });
    const active = made.settings_save.settings_id ?? "";
    const pin = {
      repositories: ["app"],
      push_approval: true,
      features: {
        workflows: true,
        actions: false,
        checks: true,
        issues: false,
        review: false,
      },
      actions_allow: [],
    };
    const topKey = await newerBuildRelease(active, {
      ...pin,
      future_top: true,
    });
    const nonBoolean = await newerBuildRelease(active, {
      ...pin,
      features: { ...pin.features, future_switch: "yes" },
    });

    const detail = await agentsService.getAgent(caller, made.agent.id);
    expect(detail.settings_history.map((release) => release.id)).toEqual([
      active,
    ]);
    expect(detail.active_settings?.id).toBe(active);
    expect(detail.unreadable_settings).toEqual([
      { id: topKey, reason_code: "policy_pins_unreadable" },
      { id: nonBoolean, reason_code: "policy_pins_unreadable" },
    ]);
    // Only the release a session names is judged: the active one still starts.
    const resolve = (releaseId: string) =>
      resolveAgentRelease(
        { store: store(), catalog: CATALOG },
        caller.ownerId,
        releaseId,
      );
    expect((await resolve(active)).id).toBe(active);
    const refused = {
      code: "AGENT_SETTINGS_UNAVAILABLE" as const,
      details: {
        reason_code: "settings_unreadable",
        settings_id: topKey,
        unreadable: "policy_pins_unreadable",
      },
    };
    expect(await refusalOf(resolve(topKey))).toEqual(refused);
    expect(
      await refusalOf(
        agentsService.activateAgent(caller, made.agent.id, {
          settings_id: topKey,
          expected_revision: detail.agent.activation_revision,
        }),
      ),
    ).toEqual(refused);
    const after = await agentsService.getAgent(caller, made.agent.id);
    expect(after.agent.active_settings_id).toBe(active);
    expect(after.agent.activation_revision).toBe(
      detail.agent.activation_revision,
    );
    // Another agent's row answers as missing, so nothing tells it is there.
    const other = await newAgent(caller, { connection_id: TEST_CONNECTION_ID });
    expect(
      await refusalOf(
        agentsService.activateAgent(caller, other.agent.id, {
          settings_id: topKey,
          expected_revision: other.agent.activation_revision,
        }),
      ),
    ).toMatchObject({ code: "NOT_FOUND" });
  });

  test("an active release this build cannot read leaves the detail readable and refuses a release that would carry its pin", async () => {
    const caller = await owner();
    const agentsService = service();
    const made = await newAgent(caller, { connection_id: TEST_CONNECTION_ID });
    const unreadable = await newerBuildRelease(
      made.settings_save.settings_id ?? "",
      {
        repositories: ["app"],
        push_approval: true,
        features: {
          workflows: false,
          actions: false,
          checks: false,
          issues: false,
          review: false,
        },
        actions_allow: [],
        future_top: true,
      },
    );
    await db
      .update(agents)
      .set({ activeReleaseId: unreadable })
      .where(eq(agents.id, made.agent.id));

    const detail = await agentsService.getAgent(caller, made.agent.id);
    expect(detail.agent.active_settings_id).toBe(unreadable);
    expect(detail.active_settings).toBeNull();
    expect(detail.unreadable_settings).toEqual([
      { id: unreadable, reason_code: "policy_pins_unreadable" },
    ]);
    const before = await releaseCount(made.agent.id);
    expect(
      await refusalOf(
        agentsService.createRelease(caller, made.agent.id, {
          version_id: made.versions[0]?.id ?? "",
          connection_id: TEST_CONNECTION_ID,
        }),
      ),
    ).toEqual({
      code: "AGENT_SETTINGS_UNAVAILABLE",
      details: {
        reason_code: "settings_unreadable",
        settings_id: unreadable,
        unreadable: "policy_pins_unreadable",
      },
    });
    // Without an active release to read, a card alone has no connection to
    // release on: the version is kept and nothing is released.
    const cardOnly = await agentsService.updateAgent(caller, made.agent.id, {
      card: card("v2"),
    });
    expect(cardOnly.settings_save.status).toBe("unchanged");
    const withConnection = await agentsService.updateAgent(
      caller,
      made.agent.id,
      { card: card("v3"), connection_id: TEST_CONNECTION_ID },
    );
    expect(withConnection.settings_save).toMatchObject({
      status: "failed",
      reason: "settings_unreadable",
    });
    // Kept with the draft under the name the release before reads.
    const read = await agentsService.getAgent(caller, made.agent.id);
    expect(read.draft?.failure).toBe("settings_unreadable");
    const [row] = await db
      .select({ failure: agents.draftFailure })
      .from(agents)
      .where(eq(agents.id, made.agent.id));
    expect(row?.failure).toBe("release_unreadable");
    expect(await releaseCount(made.agent.id)).toBe(before);
  });

  test("a direct activation (a rollback) takes a revision and runs the release it names", async () => {
    const caller = await owner();
    const agentsService = service();
    const made = await newAgent(caller, { connection_id: TEST_CONNECTION_ID });
    const saved = await agentsService.updateAgent(caller, made.agent.id, {
      card: card("v2", "claude-opus-5"),
    });
    expect(saved.settings_save.status).toBe("applied");
    const before = await agentsService.getAgent(caller, made.agent.id);
    await agentsService.activateAgent(caller, made.agent.id, {
      settings_id: made.settings_save.settings_id ?? "",
      expected_revision: before.agent.activation_revision,
    });
    const after = await agentsService.getAgent(caller, made.agent.id);
    expect(after.behavior_revision).toBe(before.behavior_revision + 1);
    expect(after.agent.active_settings_id).toBe(made.settings_save.settings_id);
    expect(after.active_settings?.runtime_config_snapshot.model).toBe(
      "claude-sonnet-5",
    );
    expect(after.draft).toBeNull();
    void agents;
    void receipts;
    void sql;
  });
});
