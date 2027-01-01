import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { agentCardRequestSchema, scopesForRole } from "@werft-ai/contracts";
import type * as schema from "@werft-ai/db";
import {
  agentAdmins,
  agentReleases,
  agents,
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresAgentStore,
  createPostgresDecisionLog,
  memberships,
  memberTeamMembers,
  memberTeams,
  receipts,
  users,
  workspaces,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import {
  type AgentService,
  type AgentStore,
  type Caller,
  callerFor,
  createAgentService,
  createAuthorizationPolicy,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, count, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  TEST_CONNECTION_ID,
  TEST_RUNTIMES,
  testCatalog,
} from "../../../testing/catalog.ts";
import { createApiApp } from "../../app.ts";
import { keyMayCall } from "../../key-routes.ts";
import {
  asPerson,
  bearerFor,
  keyBearerFor,
  testKeyStore,
  withTestPeople,
} from "../../test-support/bearer.ts";
import { registerAgentRoutes } from "./agents.ts";

// The route error table belongs to agents.test.ts; this file drives the same
// handler over the real policy and stores.
const routesOf = (service: AgentService) => {
  const app = createApiApp({
    keyStore: testKeyStore,
    identity: withTestPeople(),
    registerRoutes: (router) => registerAgentRoutes(router, service),
  });
  const request = app.request.bind(app);
  app.request = (input, init, ...rest) => {
    const [sent, sentInit] = asPerson(input, init);
    return request(sent, sentInit, ...rest);
  };
  return app;
};

type Installed = {
  standard: boolean;
  highest: boolean;
  lowest?: "reduced" | "standard" | "highest";
};
const EVERYTHING: Installed = { standard: true, highest: true };
const NOTHING: Installed = { standard: false, highest: false };

let pool: PGlite;
let db: schema.Database;

beforeAll(async () => {
  pool = await migratedPGlite();
  db = drizzle(pool, { schema: tables }) as unknown as schema.Database;
});

afterAll(async () => {
  await pool.close();
});

const card = agentCardRequestSchema.parse({
  role: "데이터 분석가",
  instructions: "표를 읽고 요약한다.",
  model: "claude-sonnet-5",
  capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
});

async function person(workspaceId: string, role: "owner" | "member") {
  const id = crypto.randomUUID();
  await db.insert(users).values({
    id,
    email: `${id}@example.invalid`,
    displayName: role,
  });
  await db.insert(memberships).values({ workspaceId, userId: id, role });
  return callerFor(
    {
      kind: "user",
      id,
      workspace_id: workspaceId,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );
}

const userIdOf = (caller: Caller) => {
  const id = caller.actor?.userId;
  if (!id) throw new Error("a person's caller names its user");
  return id;
};

const serviceFor = (
  installed: Installed,
  store: AgentStore = createPostgresAgentStore(db),
): AgentService =>
  createAgentService({
    authorization: createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
      agents: createDatabaseAgentAuthority(db),
      decisions: createPostgresDecisionLog(db),
    }),
    store,
    catalog: testCatalog(),
    installedIsolation: () => installed,
    runtimes: TEST_RUNTIMES,
  });

/** A workspace, its owner, and an agent that runs a release. */
async function world(installed: Installed = EVERYTHING) {
  const workspaceId = crypto.randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "w" });
  const admin = await person(workspaceId, "owner");
  const teamId = crypto.randomUUID();
  await db
    .insert(memberTeams)
    .values({ id: teamId, workspaceId, name: `team-${teamId}` });
  await db.insert(memberTeamMembers).values({
    id: crypto.randomUUID(),
    workspaceId,
    role: "manager",
    teamId,
    userId: userIdOf(admin),
  });
  const service = serviceFor(installed);
  const created = await service.createAgent(admin, {
    slug: `agent-${crypto.randomUUID().slice(0, 8)}`,
    name: "데이터 분석",
    managing_team_id: teamId,
    card,
  });
  const agentId = created.agent.id;
  const version = created.versions[0];
  if (!version) throw new Error("a new agent has a version");
  const { settings: release } = await service.createRelease(admin, agentId, {
    version_id: version.id,
    connection_id: TEST_CONNECTION_ID,
  });
  await service.activateAgent(admin, agentId, {
    settings_id: release.id,
    expected_revision: -1,
  });
  return { workspaceId, admin, service, agentId };
}

const patchAs = (
  service: AgentService,
  who: Caller,
  agentId: string,
  body: unknown,
) => {
  const routes = routesOf({
    ...service,
    updateAgent: (_key, id, request) => service.updateAgent(who, id, request),
  } as AgentService);
  return routes.request(`/v1/agents/${agentId}`, {
    method: "PATCH",
    headers: {
      Authorization: bearerFor(who.ownerId),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
};

const rowOf = async (agentId: string) => {
  const [row] = await db
    .select({
      level: agents.securityLevel,
      docker: agents.dockerPolicy,
      name: agents.name,
      release: agents.activeReleaseId,
      revision: agents.activationRevision,
    })
    .from(agents)
    .where(eq(agents.id, agentId));
  if (!row) throw new Error("agent row missing");
  return row;
};

const updates = async (workspaceId: string) =>
  (
    await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, workspaceId),
          eq(receipts.operation, "update_agent"),
        ),
      )
      .orderBy(receipts.createdAt)
  ).map((row) => row.result);

const releasesOf = async (agentId: string) =>
  (
    await db
      .select({ n: count() })
      .from(agentReleases)
      .where(eq(agentReleases.agentId, agentId))
  )[0]?.n;

const errorOf = async (response: Response) =>
  (
    (await response.json()) as {
      error: {
        code: string;
        details?: { field?: string; reason_code?: string };
      };
    }
  ).error;

describe("PATCH /v1/agents/{id} security_level, over the real policy and stores", () => {
  test("an agent's manager changes it with no release, and the receipt names the level before and after; the same value writes nothing", async () => {
    const { workspaceId, admin, service, agentId } = await world();
    const elsewhere = await world();
    const lead = await person(workspaceId, "member");
    await db.insert(agentAdmins).values({
      workspaceId,
      agentId,
      userId: userIdOf(lead),
    });
    const before = await rowOf(agentId);
    expect(before.level).toBe("standard");
    const releases = await releasesOf(agentId);

    const raised = await patchAs(service, lead, agentId, {
      security_level: "highest",
    });
    expect(raised.status).toBe(200);
    const body = (await raised.json()) as {
      agent: {
        security_level: string;
        active_settings_id: string | null;
        activation_revision: number;
      };
      settings_save: { status: string };
    };
    expect(body.agent).toMatchObject({
      security_level: "highest",
      active_settings_id: before.release,
      activation_revision: before.revision,
    });
    expect(body.settings_save.status).toBe("unchanged");
    expect(await rowOf(agentId)).toEqual({ ...before, level: "highest" });
    // Only this agent's row: another workspace's agent keeps its own.
    expect((await rowOf(elsewhere.agentId)).level).toBe("standard");
    expect(await releasesOf(agentId)).toBe(releases);
    expect(await updates(workspaceId)).toEqual([
      { security_level: "highest", security_level_before: "standard" },
    ]);

    const same = await patchAs(service, lead, agentId, {
      security_level: "highest",
    });
    expect(same.status).toBe(200);
    expect(await updates(workspaceId)).toHaveLength(1);

    // A workspace owner may too.
    const lowered = await patchAs(service, admin, agentId, {
      security_level: "reduced",
    });
    expect(lowered.status).toBe(200);
    expect(await rowOf(agentId)).toEqual({ ...before, level: "reduced" });
    expect(await updates(workspaceId)).toEqual([
      { security_level: "highest", security_level_before: "standard" },
      { security_level: "reduced", security_level_before: "highest" },
    ]);

    // A save that leaves the level unchanged names none in its receipt.
    expect(
      (
        await patchAs(service, admin, agentId, {
          packages_enabled: true,
          security_level: "reduced",
        })
      ).status,
    ).toBe(200);
    expect((await updates(workspaceId)).at(-1)).toEqual({
      packages_enabled: true,
      packages_enabled_before: false,
    });
  });

  test("a member who does not administer the agent, an agent key and another workspace's owner change nothing", async () => {
    const { workspaceId, service, agentId } = await world();
    const member = await person(workspaceId, "member");
    const elsewhere = await world();
    const before = await rowOf(agentId);

    const byMember = await patchAs(service, member, agentId, {
      security_level: "reduced",
    });
    expect(byMember.status).toBe(403);
    // Another workspace's owner does not find the agent at all.
    const other = await world();
    const byOtherAdmin = await patchAs(other.service, other.admin, agentId, {
      security_level: "reduced",
    });
    expect(byOtherAdmin.status).toBe(404);
    expect((await errorOf(byOtherAdmin)).code).toBe("NOT_FOUND");

    const byKey = await routesOf(service).request(`/v1/agents/${agentId}`, {
      method: "PATCH",
      headers: {
        Authorization: keyBearerFor(workspaceId),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ security_level: "reduced" }),
    });
    expect(byKey.status).toBe(403);

    expect(await rowOf(agentId)).toEqual(before);
    expect(await updates(workspaceId)).toEqual([]);
    // The other workspace's own agent is untouched by all of it.
    expect((await rowOf(elsewhere.agentId)).level).toBe("standard");
  });

  test("highest where the installation has no runtime for it is refused whole, with its reason; standard and the level an agent already has are never refused", async () => {
    const { workspaceId, admin, service, agentId } = await world({
      standard: true,
      highest: false,
    });
    const before = await rowOf(agentId);

    const refused = await patchAs(service, admin, agentId, {
      name: "renamed",
      security_level: "highest",
    });
    expect(refused.status).toBe(400);
    expect((await errorOf(refused)).details).toMatchObject({
      field: "security_level",
      reason_code: "isolation_level_unavailable",
    });
    // Nothing of the request was saved, the name included.
    expect(await rowOf(agentId)).toEqual(before);
    expect(await updates(workspaceId)).toEqual([]);

    // Where nothing was prepared, an agent on its default still saves its
    // other fields, and the same value is not a change.
    const bare = await world(NOTHING);
    for (const body of [
      { security_level: "standard" },
      { name: "renamed", security_level: "standard" },
    ]) {
      const kept = await patchAs(bare.service, bare.admin, bare.agentId, body);
      expect(kept.status).toBe(200);
    }
    expect((await rowOf(bare.agentId)).level).toBe("standard");
    // Standard is always a choice, so an agent lowered to reduced goes back
    // to it; only highest, which this installation has none for, is refused.
    const lowered = await patchAs(bare.service, bare.admin, bare.agentId, {
      security_level: "reduced",
    });
    expect(lowered.status).toBe(200);
    const above = await patchAs(bare.service, bare.admin, bare.agentId, {
      security_level: "highest",
    });
    expect(above.status).toBe(400);
    expect((await errorOf(above)).details?.reason_code).toBe(
      "isolation_level_unavailable",
    );
    expect((await rowOf(bare.agentId)).level).toBe("reduced");
    const back = await patchAs(bare.service, bare.admin, bare.agentId, {
      security_level: "standard",
    });
    expect(back.status).toBe(200);
    expect((await rowOf(bare.agentId)).level).toBe("standard");
    expect(
      (await updates(bare.workspaceId)).filter((result) => result !== null),
    ).toEqual([
      { security_level: "reduced", security_level_before: "standard" },
      { security_level: "standard", security_level_before: "reduced" },
    ]);
  });

  test("a level below the installation's lowest is refused whole, with its own reason; the level an agent already has is not", async () => {
    const { workspaceId, admin, service, agentId } = await world({
      ...EVERYTHING,
      lowest: "standard",
    });
    const before = await rowOf(agentId);
    const refused = await patchAs(service, admin, agentId, {
      name: "renamed",
      security_level: "reduced",
    });
    expect(refused.status).toBe(400);
    expect((await errorOf(refused)).details).toMatchObject({
      field: "security_level",
      reason_code: "isolation_level_below_lowest",
    });
    expect(await rowOf(agentId)).toEqual(before);
    expect(await updates(workspaceId)).toEqual([]);

    const kept = await patchAs(service, admin, agentId, {
      name: "renamed",
      security_level: "standard",
    });
    expect(kept.status).toBe(200);
    const raised = await patchAs(service, admin, agentId, {
      security_level: "highest",
    });
    expect(raised.status).toBe(200);
    expect((await rowOf(agentId)).level).toBe("highest");
  });

  test("an agent's page and its save name the levels a save is refused, with the refusal's reason", async () => {
    const { admin, service, agentId } = await world({
      standard: true,
      highest: false,
      lowest: "standard",
    });
    const { unavailable_security_levels: named = [] } = await service.getAgent(
      admin,
      agentId,
    );
    expect(named).toHaveLength(2);
    for (const { level, reason } of named) {
      const refused = await patchAs(service, admin, agentId, {
        security_level: level,
      });
      expect((await errorOf(refused)).details?.reason_code).toBe(reason);
    }
    const saved = await patchAs(service, admin, agentId, { name: "renamed" });
    expect(await saved.json()).toMatchObject({
      unavailable_security_levels: named,
    });
    const free = await world();
    expect(await free.service.getAgent(free.admin, free.agentId)).toMatchObject(
      { unavailable_security_levels: [] },
    );
  });

  test("an agent's page and its save say whether the installation has a gVisor runtime, and standard stays a choice without one", async () => {
    for (const standard of [true, false]) {
      const { admin, service, agentId } = await world({
        standard,
        highest: false,
      });
      const read = await service.getAgent(admin, agentId);
      expect(read.standard_runtime_available).toBe(standard);
      expect(
        read.unavailable_security_levels?.map(({ level }) => level),
      ).toEqual(["highest"]);
      for (const security_level of ["reduced", "standard"]) {
        const saved = await patchAs(service, admin, agentId, {
          security_level,
        });
        expect(saved.status).toBe(200);
        expect(await saved.json()).toMatchObject({
          standard_runtime_available: standard,
        });
      }
    }
  });

  test("the store writes the level only under the workspace that owns the agent", async () => {
    const { workspaceId, admin, agentId } = await world();
    const other = await world();
    const before = await rowOf(agentId);
    const store = createPostgresAgentStore(db);
    const write = (as: Caller, owner: string) =>
      store.update({
        principal: as,
        workspaceId: owner,
        agentId,
        securityLevel: "reduced",
        updatedBy: userIdOf(as),
      });
    // Another workspace's owner naming this agent, and this owner naming
    // another workspace: neither finds it.
    expect(await write(other.admin, other.workspaceId)).toEqual({
      outcome: "not_found",
    });
    expect((await write(admin, other.workspaceId)).outcome).not.toBe("updated");
    expect(await rowOf(agentId)).toEqual(before);
    expect(await updates(workspaceId)).toEqual([]);
    expect((await write(admin, workspaceId)).outcome).toBe("updated");
    expect((await rowOf(agentId)).level).toBe("reduced");
    // The write that landed moved this agent alone.
    expect((await rowOf(other.agentId)).level).toBe("standard");
  });

  test("only highest is judged by its runtime: standard is allowed where only highest is prepared, highest is refused where only standard is", async () => {
    const vmOnly = await world({ standard: false, highest: true });
    const to = (at: typeof vmOnly, security_level: string) =>
      patchAs(at.service, at.admin, at.agentId, { security_level });
    expect((await to(vmOnly, "reduced")).status).toBe(200);
    expect((await to(vmOnly, "standard")).status).toBe(200);
    expect((await to(vmOnly, "highest")).status).toBe(200);

    const runtimeOnly = await world({ standard: true, highest: false });
    expect((await to(runtimeOnly, "reduced")).status).toBe(200);
    expect((await to(runtimeOnly, "standard")).status).toBe(200);
    const refused = await to(runtimeOnly, "highest");
    expect(refused.status).toBe(400);
    expect((await errorOf(refused)).details?.reason_code).toBe(
      "isolation_level_unavailable",
    );
    expect((await rowOf(runtimeOnly.agentId)).level).toBe("standard");
  });

  test("an agent keeps a level the installation has since dropped: sending it again with other fields saves them", async () => {
    const { admin, service, agentId } = await world();
    expect(
      (await patchAs(service, admin, agentId, { security_level: "highest" }))
        .status,
    ).toBe(200);
    const dropped = serviceFor({ standard: true, highest: false });
    const kept = await patchAs(dropped, admin, agentId, {
      name: "kept",
      security_level: "highest",
    });
    expect(kept.status).toBe(200);
    expect(await rowOf(agentId)).toMatchObject({
      level: "highest",
      name: "kept",
    });
  });

  test("the level is judged against the row the save locks: a save that read a level since lowered does not raise it back", async () => {
    const { workspaceId, admin, service, agentId } = await world();
    expect(
      (await patchAs(service, admin, agentId, { security_level: "highest" }))
        .status,
    ).toBe(200);
    // Another save lowered it after this one read the agent; highest has
    // since left the installation.
    expect(
      (await patchAs(service, admin, agentId, { security_level: "reduced" }))
        .status,
    ).toBe(200);
    const real = createPostgresAgentStore(db);
    const readEarlier: AgentStore = {
      ...real,
      get: async (owner, id) => {
        const record = await real.get(owner, id);
        return (
          record && {
            ...record,
            agent: { ...record.agent, security_level: "highest" },
          }
        );
      },
    };
    const late = serviceFor({ standard: true, highest: false }, readEarlier);

    const refused = await patchAs(late, admin, agentId, {
      security_level: "highest",
    });
    expect(refused.status).toBe(400);
    expect((await errorOf(refused)).details?.reason_code).toBe(
      "isolation_level_unavailable",
    );
    expect((await rowOf(agentId)).level).toBe("reduced");
    expect(await updates(workspaceId)).toHaveLength(2);
  });

  test("a level outside the three, or sent null, is a malformed request", async () => {
    const { admin, service, agentId } = await world();
    for (const security_level of ["maximum", "", null, 2]) {
      const response = await patchAs(service, admin, agentId, {
        security_level,
      });
      expect(response.status).toBe(400);
    }
    expect((await rowOf(agentId)).level).toBe("standard");
  });
});

describe("an agent's character, over the real policy and stores", () => {
  const RED_CRAB = { kind: "crab", color: "red" } as const;
  const create = async (
    { service, admin, agentId }: Awaited<ReturnType<typeof world>>,
    character?: typeof RED_CRAB,
  ) =>
    (
      await service.createAgent(admin, {
        slug: `agent-${crypto.randomUUID().slice(0, 8)}`,
        name: "다른 에이전트",
        managing_team_id: (
          await service.getAgent(admin, agentId)
        ).agent.managing_team_id,
        card,
        ...(character && { character }),
      })
    ).agent;

  test("creation keeps the one chosen, and gives one no other agent has when none is", async () => {
    const here = await world();
    // The agent already there was given one by its id, which may be a crab.
    await here.service.updateAgent(here.admin, here.agentId, {
      character: { kind: "whale", color: "blue" },
    });
    expect((await create(here, RED_CRAB)).character).toEqual(RED_CRAB);
    const given = [];
    for (let at = 0; at < 4; at += 1) given.push(await create(here));
    const { items } = await here.service.listAgents(here.admin, { limit: 50 });
    const kinds = items.map((agent) => agent.character?.kind);
    expect(kinds).toHaveLength(6);
    expect(kinds).not.toContain(undefined);
    expect(new Set(kinds).size).toBe(6);
    // The assistant's, though the workspace has not turned it on.
    expect(kinds).not.toContain("lifebuoy");
    for (const { id, character } of given) {
      expect((await here.service.getAgent(here.admin, id)).agent).toMatchObject(
        { character },
      );
    }
  });

  test("whoever may rename the agent changes it, with no release and a receipt; the same one again writes nothing", async () => {
    const { workspaceId, admin, service, agentId } = await world();
    const lead = await person(workspaceId, "member");
    await db.insert(agentAdmins).values({
      workspaceId,
      agentId,
      userId: userIdOf(lead),
    });
    const before = await rowOf(agentId);
    const { character: first } = (await service.getAgent(admin, agentId)).agent;
    const wanted = { kind: "whale", color: "amber" };
    for (const who of [lead, lead, admin]) {
      const response = await patchAs(service, who, agentId, {
        character: wanted,
      });
      expect(response.status).toBe(200);
      expect((await response.json()).agent.character).toEqual(wanted);
    }
    expect(await rowOf(agentId)).toEqual(before);
    expect(await updates(workspaceId)).toEqual([
      { character: wanted, character_before: first },
    ]);
  });

  test("a change is of that agent alone: the others of the workspace keep theirs", async () => {
    const here = await world();
    for (let at = 0; at < 2; at += 1) await create(here);
    const characters = async () =>
      new Map(
        (await here.service.listAgents(here.admin, { limit: 50 })).items.map(
          ({ id, character }) => [id, character],
        ),
      );
    const expected = await characters();
    expect(expected.size).toBe(3);
    await here.service.updateAgent(here.admin, here.agentId, {
      character: RED_CRAB,
    });
    expect(await characters()).toEqual(expected.set(here.agentId, RED_CRAB));
  });

  test("whoever may not rename the agent may not change it either", async () => {
    const { workspaceId, admin, service, agentId } = await world();
    const member = await person(workspaceId, "member");
    const elsewhere = await world();
    const { character } = (await service.getAgent(admin, agentId)).agent;
    for (const body of [{ name: "새 이름" }, { character: RED_CRAB }]) {
      expect((await patchAs(service, member, agentId, body)).status).toBe(403);
      expect(
        (await patchAs(elsewhere.service, elsewhere.admin, agentId, body))
          .status,
      ).toBe(404);
    }
    expect((await service.getAgent(admin, agentId)).agent.character).toEqual(
      character,
    );
    expect(await updates(workspaceId)).toEqual([]);
  });

  test.each([
    ["a kind not on the list", { kind: "dragon", color: "red" }],
    ["a color not on the list", { kind: "crab", color: "#dd3b3d" }],
    ["no color", { kind: "crab" }],
    ["null", null],
  ])("%s is refused, at creation and later", async (_, character) => {
    const { admin, service, agentId } = await world();
    expect((await patchAs(service, admin, agentId, { character })).status).toBe(
      400,
    );
    const created = await routesOf(service).request("/v1/agents", {
      method: "POST",
      headers: {
        Authorization: bearerFor(admin.ownerId),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        slug: "refused",
        name: "Refused",
        managing_team_id: crypto.randomUUID(),
        card,
        character,
      }),
    });
    expect(created.status).toBe(400);
    expect(await created.text()).toContain("character");
  });
});

describe("PATCH /v1/agents/{id} docker_policy, over the real policy and stores", () => {
  test("a workspace owner and the agent's manager change it with no release, and the receipt names the value before and after; the same value writes nothing", async () => {
    const { workspaceId, admin, service, agentId } = await world();
    const lead = await person(workspaceId, "member");
    await db.insert(agentAdmins).values({
      workspaceId,
      agentId,
      userId: userIdOf(lead),
    });
    const before = await rowOf(agentId);
    expect(before.docker).toBe("repository");
    const releases = await releasesOf(agentId);

    const blocked = await patchAs(service, lead, agentId, {
      docker_policy: "blocked",
    });
    expect(blocked.status).toBe(200);
    const body = (await blocked.json()) as {
      agent: {
        docker_policy: string;
        active_settings_id: string | null;
        activation_revision: number;
      };
    };
    expect(body.agent).toMatchObject({
      docker_policy: "blocked",
      active_settings_id: before.release,
      activation_revision: before.revision,
    });
    expect(await rowOf(agentId)).toEqual({ ...before, docker: "blocked" });
    expect(await releasesOf(agentId)).toBe(releases);
    expect(await updates(workspaceId)).toEqual([
      { docker_policy: "blocked", docker_policy_before: "repository" },
    ]);

    expect(
      (await patchAs(service, lead, agentId, { docker_policy: "blocked" }))
        .status,
    ).toBe(200);
    expect(await updates(workspaceId)).toHaveLength(1);

    expect(
      (await patchAs(service, admin, agentId, { docker_policy: "repository" }))
        .status,
    ).toBe(200);
    expect(await rowOf(agentId)).toEqual(before);
    expect(await releasesOf(agentId)).toBe(releases);
    expect(await updates(workspaceId)).toEqual([
      { docker_policy: "blocked", docker_policy_before: "repository" },
      { docker_policy: "repository", docker_policy_before: "blocked" },
    ]);
  });

  test("another agent's manager, a plain member, an API key and another workspace's owner change nothing", async () => {
    const { workspaceId, admin, service, agentId } = await world();
    const member = await person(workspaceId, "member");
    const otherAdmin = await person(workspaceId, "member");
    const sibling = await service.createAgent(admin, {
      slug: `agent-${crypto.randomUUID().slice(0, 8)}`,
      name: "다른 에이전트",
      managing_team_id: (await service.getAgent(admin, agentId)).agent
        .managing_team_id,
      card,
    });
    await db.insert(agentAdmins).values({
      workspaceId,
      agentId: sibling.agent.id,
      userId: userIdOf(otherAdmin),
    });
    const elsewhere = await world();
    const before = await rowOf(agentId);

    expect(
      (
        await patchAs(service, otherAdmin, agentId, {
          docker_policy: "blocked",
        })
      ).status,
    ).toBe(403);
    expect(
      (await patchAs(service, member, agentId, { docker_policy: "blocked" }))
        .status,
    ).toBe(403);
    expect(
      (
        await patchAs(elsewhere.service, elsewhere.admin, agentId, {
          docker_policy: "blocked",
        })
      ).status,
    ).toBe(404);
    const byKey = await routesOf(service).request(`/v1/agents/${agentId}`, {
      method: "PATCH",
      headers: {
        Authorization: keyBearerFor(workspaceId),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ docker_policy: "blocked" }),
    });
    expect(byKey.status).toBe(403);
    // Neither kind of API key reaches the route.
    for (const kind of ["personal", "agent"] as const) {
      expect(keyMayCall(kind, "PATCH", `/v1/agents/${agentId}`)).toBe(false);
    }

    expect(await rowOf(agentId)).toEqual(before);
    expect(await updates(workspaceId)).toEqual([]);
    expect((await rowOf(elsewhere.agentId)).docker).toBe("repository");
  });

  test("a value outside the two, sent null, or sent as a boolean is a malformed request", async () => {
    const { admin, service, agentId } = await world();
    for (const docker_policy of ["allowed", "true", "", null, true, 1]) {
      const response = await patchAs(service, admin, agentId, {
        docker_policy,
      });
      expect(response.status).toBe(400);
    }
    expect((await rowOf(agentId)).docker).toBe("repository");
  });
});
