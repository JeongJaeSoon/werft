import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import {
  AUTHORIZATION_ACTION_VALUES,
  type AuthorizationAction,
  type AuthorizationResource,
  actionAppliesTo,
  type Principal,
  SESSION_SCOPE_VALUES,
  scopesForRole,
  type TeamMemberRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  type ApprovalPlace,
  type AuthorizationPolicy,
  callerFor,
  type IdentityReader,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agentReleases, agents } from "../schema.ts";
import { idOf, person } from "../testing/people.ts";
import { databasePolicy } from "../testing/policy.ts";
import { queuedSession } from "../testing/sessions.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import { createDatabaseAgentAuthority } from "./agent-authority.ts";
import { createDatabaseIdentityReader } from "./identity-reader.ts";
import { createPostgresSessionShareStore } from "./session-shares.ts";

/**
 * What the policy, on stored people, answers each of them for every action in
 * every place, held to a record of the answers before a team's managers were
 * told from its members (`people.json`): each answer is the recorded one, but
 * for the changes written here by hand.
 */

const GOLDEN = join(
  import.meta.dir,
  "../../../../tests/fixtures/golden/decisions/people.json",
);

const OWNER: WorkspaceRole = "owner";
const TEAM_MANAGER: TeamMemberRole = "manager";

/** Everyone but the first two is a member of the workspace. */
const PEOPLE = [
  "primary_owner",
  "owner",
  // Named the agent's manager, in none of its teams.
  "named_manager",
  "managing_team_manager",
  "managing_team_member",
  "additional_team_manager",
  "additional_team_member",
  // Of the team that keeps the agents no team was named for.
  "holding_team_manager",
  "holding_team_member",
  // In a team the agent lists as its users.
  "agent_member",
  "outsider",
] as const;
type Person = (typeof PEOPLE)[number];

/** Keys, which act as their maker or as their agent. */
const KEYS = {
  agent_key: null,
  managing_team_manager_key: "managing_team_manager",
  managing_team_member_key: "managing_team_member",
} as const satisfies Record<string, Person | null>;
type KeyName = keyof typeof KEYS;
type Asker = Person | KeyName;
const ASKERS: readonly Asker[] = [
  ...PEOPLE,
  ...(Object.keys(KEYS) as KeyName[]),
];
const isKey = (asker: Asker): asker is KeyName => asker in KEYS;

const AGENTS = ["assigned", "unpublished", "held"] as const;
type Agent = (typeof AGENTS)[number];

const PLACES = [
  "private_session",
  "public_channel",
  "private_channel",
  "dm",
  "console",
  "api",
  "scheduled",
] as const satisfies readonly ApprovalPlace[];

const STARTERS = ["person", "key"] as const;

let client: PGlite;
let db: Database;
const workspaceId = randomUUID();
const ids = {} as Record<Person, string>;
const teamIds = {} as Record<"managing" | "additional", string>;
const agentIds = {} as Record<Agent, string>;
const sessionIds = {} as Record<
  Agent,
  Record<(typeof STARTERS)[number], string>
>;

async function team(
  name: string,
  people: Partial<Record<Person, string>>,
  holds = false,
): Promise<string> {
  const teamId = randomUUID();
  await db.execute(
    sql`INSERT INTO member_teams (id, workspace_id, name, holds_unassigned) VALUES (${teamId}, ${workspaceId}, ${name}, ${holds})`,
  );
  // Its manager first: a team of people always has one.
  for (const [who, role] of Object.entries(people)) {
    await db.execute(
      sql`INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role) VALUES (${randomUUID()}, ${workspaceId}, ${teamId}, ${ids[who as Person]}, ${role})`,
    );
  }
  return teamId;
}

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await db.execute(
    sql`INSERT INTO workspaces (id, slug, name) VALUES (${workspaceId}, 'decisions', 'decisions')`,
  );
  for (const who of PEOPLE) {
    ids[who] = idOf(await person(db, workspaceId, roleOf(who)));
  }
  await db.execute(
    sql`UPDATE workspaces SET primary_owner_user_id = ${ids.primary_owner} WHERE id = ${workspaceId}`,
  );
  const managing = await team("managing", {
    managing_team_manager: TEAM_MANAGER,
    managing_team_member: "member",
  });
  const additional = await team("additional", {
    additional_team_manager: TEAM_MANAGER,
    additional_team_member: "member",
  });
  const holding = await team(
    "holding",
    { holding_team_manager: TEAM_MANAGER, holding_team_member: "member" },
    true,
  );
  const using = await team("using", { agent_member: TEAM_MANAGER });
  Object.assign(teamIds, { managing, additional });
  for (const name of AGENTS) {
    const releaseId = await makeFixtureRelease(db, { workspaceId });
    const [release] = await db
      .select({ agentId: agentReleases.agentId })
      .from(agentReleases)
      .where(eq(agentReleases.id, releaseId));
    const agentId = release?.agentId ?? "";
    agentIds[name] = agentId;
    await db
      .update(agents)
      .set({
        managingTeamId: name === "held" ? holding : managing,
        activeReleaseId: releaseId,
      })
      .where(eq(agents.id, agentId));
    if (name !== "held") {
      await db.execute(
        sql`INSERT INTO agent_admins (workspace_id, agent_id, user_id) VALUES (${workspaceId}, ${agentId}, ${ids.named_manager})`,
      );
      await db.execute(
        sql`INSERT INTO agent_admin_teams (workspace_id, agent_id, team_id) VALUES (${workspaceId}, ${agentId}, ${additional})`,
      );
    }
    // Someone none of the agent's relations names.
    const starter = await person(db, workspaceId, "member");
    const session = () =>
      queuedSession(db, {
        principal: starter,
        callerSubject: starter.subject,
        agentReleaseId: releaseId,
        repository: "none",
      });
    const [byPerson, byKey] = [await session(), await session()];
    sessionIds[name] = { person: byPerson, key: byKey };
    await db.execute(
      sql`UPDATE sessions SET created_by_user_id = NULL WHERE id = ${byKey}`,
    );
    // Only now: the starter is not one of those it is private to.
    await db.execute(
      sql`INSERT INTO agent_usage (agent_id, workspace_id, scope) VALUES (${agentId}, ${workspaceId}, 'private') ON CONFLICT (agent_id) DO UPDATE SET scope = 'private'`,
    );
    await db.execute(
      sql`INSERT INTO agent_usage_targets (id, agent_id, workspace_id, team_id) VALUES (${randomUUID()}, ${agentId}, ${workspaceId}, ${using})`,
    );
    if (name === "unpublished") {
      await db.execute(
        sql`UPDATE agents SET active_release_id = NULL, activation_revision = -1 WHERE id = ${agentId}`,
      );
    }
  }
}, 120_000);
afterAll(() => client.close());

const roleOf = (who: Person): WorkspaceRole =>
  who === "primary_owner" || who === "owner" ? OWNER : "member";
const makerOf = (asker: Asker): Person | null =>
  isKey(asker) ? KEYS[asker] : null;

function subjectOf(asker: Asker) {
  const maker = makerOf(asker);
  const principal: Principal = isKey(asker)
    ? {
        kind: "api_key",
        id: asker,
        owner_id: workspaceId,
        workspace_id: workspaceId,
        scopes: [...SESSION_SCOPE_VALUES],
      }
    : {
        kind: "user",
        id: ids[asker],
        workspace_id: workspaceId,
        role: roleOf(asker),
        scopes: [...scopesForRole(roleOf(asker))],
      };
  return callerFor(
    principal,
    { kind: isKey(asker) ? "api" : "web" },
    "request",
    { creatorId: maker === null ? null : ids[maker] },
  ).subject;
}

const CHANNEL = { conversationId: randomUUID(), channelId: "G0PRIVATE" };
type World = {
  agent: Agent;
  /** Set where the place is a private channel: whether they are in it. */
  inChannel?: boolean;
  requestPlace?: ApprovalPlace;
};

/** The policy as the control host composes it, what a channel is aside. */
function policyOf(asker: Asker, world: World): AuthorizationPolicy {
  const agentId = agentIds[world.agent];
  const stored = createDatabaseIdentityReader(db);
  const maker = makerOf(asker);
  const identity: IdentityReader = {
    async reread(subject) {
      if (subject.principal.kind !== "api_key") return stored.reread(subject);
      return {
        status: "ok",
        principal: subject.principal,
        ...(maker === null
          ? { keyAgentId: agentId }
          : { keyCreator: { userId: ids[maker], role: roleOf(maker) } }),
      };
    },
  };
  const authority = createDatabaseAgentAuthority(db);
  const sessions = createPostgresSessionShareStore(db);
  const membership = async () =>
    world.inChannel === true ? ("member" as const) : ("not_member" as const);
  const place = world.requestPlace;
  return databasePolicy(db, {
    identity,
    agents: {
      ...authority,
      agentOf: async (at, resource) =>
        resource.kind === "surface_binding"
          ? agentId
          : authority.agentOf(at, resource),
    },
    sessions: {
      ...sessions,
      frozen: async () => true,
      ...(place && {
        requestPlace: async () => ({
          workspaceId,
          agentId,
          place,
          requesterUserId: randomUUID(),
          holderUserId: randomUUID(),
          channels:
            place === "private_channel" ? [{ ...CHANNEL, agentId }] : [],
        }),
      }),
    },
    conversations: {
      placeOf: async () => ({
        kind: "channel",
        agentId,
        channelId: CHANNEL.channelId,
        private: world.inChannel !== undefined,
      }),
      privatePlaces: async () => [],
      publicPlaces: async () => [],
      slackLinked: async () => true,
      isMember: async () => world.inChannel === true,
      archived: async () => false,
      listening: async () => "mention",
    },
    bindings: {
      // The policy reads these three columns alone.
      findBinding: async () =>
        ({
          agentId,
          channelId: CHANNEL.channelId,
          channelKind: "private_channel",
        }) as never,
    },
    channelMembers: {
      isMember: async () => world.inChannel === true,
      membership,
      cachedMembership: membership,
      answerMembership: membership,
    },
  });
}

type Target = Omit<AuthorizationResource, "owner_scope">;
/** Each reason given, and the askers it was given to. */
type Answers = Record<string, string>;

async function answers(
  action: AuthorizationAction,
  resource: Target,
  world: World,
): Promise<Answers> {
  const told: Answers = {};
  for (const asker of ASKERS) {
    const { reason_code } = await policyOf(asker, world).authorize({
      subject: {
        ...subjectOf(asker),
        ...(action === "session.audit_read" && {
          justification: "Reviewing an incident",
          justification_category: "security_incident",
          justification_reference: "INC-1",
        }),
      },
      action,
      resource: { ...resource, owner_scope: workspaceId },
      request_id: "request",
    });
    const others = told[reason_code];
    told[reason_code] = others === undefined ? asker : `${others} ${asker}`;
  }
  return told;
}

async function results(): Promise<Record<string, Answers>> {
  const all: Record<string, Answers> = {};
  const applying = (kind: AuthorizationResource["kind"]) =>
    AUTHORIZATION_ACTION_VALUES.filter((action) =>
      actionAppliesTo(action, kind),
    );
  for (const action of applying("workspace")) {
    all[`workspace: ${action}`] = await answers(
      action,
      { kind: "workspace", id: workspaceId },
      { agent: "assigned" },
    );
  }
  for (const [name, teamId] of Object.entries(teamIds)) {
    for (const action of applying("team")) {
      all[`${name} team: ${action}`] = await answers(
        action,
        { kind: "team", id: teamId },
        { agent: "assigned" },
      );
    }
  }
  for (const agent of AGENTS) {
    for (const action of applying("agent")) {
      all[`${agent} agent: ${action}`] = await answers(
        action,
        { kind: "agent", id: agentIds[agent] },
        { agent },
      );
    }
    for (const starter of STARTERS) {
      const at = `${agent} agent's session by a ${starter}`;
      const session = { kind: "session", id: sessionIds[agent][starter] };
      const target = session as Target;
      for (const action of applying("session")) {
        all[`${at}: ${action}`] = await answers(action, target, { agent });
      }
      all[`${at}: session.submit to GitHub`] = await answers(
        "session.submit",
        { ...target, github_write: true },
        { agent },
      );
    }
    for (const place of PLACES) {
      for (const inChannel of place === "private_channel"
        ? [true, false]
        : [undefined]) {
        const at = inChannel === false ? `${place}, not in it` : place;
        all[`${agent} agent's request in ${at}: session.approve`] =
          await answers(
            "session.approve",
            {
              kind: "session",
              id: sessionIds[agent].person,
              pending_request_id: "req_1",
            },
            {
              agent,
              requestPlace: place,
              ...(inChannel !== undefined && { inChannel }),
            },
          );
      }
    }
    const binding = { kind: "surface_binding", id: randomUUID() } as const;
    for (const action of applying("surface_binding")) {
      all[`${agent} agent's channel: ${action}`] = await answers(
        action,
        binding,
        { agent, inChannel: true },
      );
    }
    all[`${agent} agent's channel changed: session.submit`] = await answers(
      "session.submit",
      { ...binding, channel_change: "listening" },
      { agent },
    );
    all[`${agent} agent's routine in its channel: session.submit`] =
      await answers(
        "session.submit",
        { ...binding, channel_change: "routine" },
        { agent },
      );
    for (const action of applying("conversation")) {
      for (const [where, inChannel] of [
        ["public channel", undefined],
        ["private channel", true],
        ["private channel, not in it", false],
      ] as const) {
        all[`${agent} agent's ${where}: ${action}`] = await answers(
          action,
          { kind: "conversation", id: randomUUID() },
          { agent, ...(inChannel !== undefined && { inChannel }) },
        );
      }
    }
  }
  return all;
}

/** `place: action` → who is answered → the reason. */
type Cells = Record<string, Partial<Record<Asker, string>>>;
const cellsOf = (all: Record<string, Answers>): Cells =>
  Object.fromEntries(
    Object.entries(all).map(([at, told]) => [
      at,
      Object.fromEntries(
        Object.entries(told).flatMap(([code, who]) =>
          who.split(" ").map((one) => [one, code]),
        ),
      ),
    ]),
  );

// An action split off another one was answered as that one was.
const SPLIT: Partial<Record<AuthorizationAction, AuthorizationAction>> = {
  "agent.emergency_resume": "agent.emergency_stop",
  "routine.pause": "routine.manage",
};
const MEMBERS = ["managing_team_member", "additional_team_member"] as const;
/** What a member of an agent's team who does not manage it does no more. */
const MEMBERS_LOSE = [
  "agent.manage",
  "agent.managers.manage",
  "agent.usage.manage",
  "agent.emergency_resume",
  "binding.manage",
  "binding.approve",
  "api_key.manage",
  "egress_request.create",
  "routine.manage",
  "routine.resume",
] as const satisfies readonly AuthorizationAction[];

/** The recorded answers, with what changed since written into them. */
function expected(recorded: Cells): Cells {
  const cells = structuredClone(recorded);
  for (const agent of AGENTS) {
    for (const [action, was] of Object.entries(SPLIT)) {
      cells[`${agent} agent: ${action}`] = structuredClone(
        cells[`${agent} agent: ${was}`] ?? {},
      );
    }
    // A routine made there was answered as any change of the channel.
    cells[`${agent} agent's routine in its channel: session.submit`] =
      structuredClone(
        cells[`${agent} agent's channel changed: session.submit`] ?? {},
      );
  }
  // Every team was its workspace's owners' to change, and everyone in it
  // named its channel.
  const ofOwners = cells["workspace: team.manage"] ?? {};
  for (const team of ["managing", "additional"] as const) {
    cells[`${team} team: team.members.manage`] = { ...ofOwners };
    cells[`${team} team: team.channel.manage`] = {
      ...ofOwners,
      [`${team}_team_manager`]: "ok",
      [`${team}_team_member`]: "ok",
    };
  }
  return cells;
}

function change(
  cells: Cells,
  at: string,
  who: Asker,
  from: string,
  to: string,
) {
  expect([at, who, cells[at]?.[who]]).toEqual([at, who, from]);
  cells[at] = { ...cells[at], [who]: to };
}

test("every person is answered as recorded, but for what is written here, for every action in every place", async () => {
  const before = expected(cellsOf(JSON.parse(readFileSync(GOLDEN, "utf8"))));
  const after = structuredClone(before);
  for (const agent of ["assigned", "unpublished"] as const) {
    for (const who of MEMBERS) {
      for (const action of MEMBERS_LOSE) {
        change(after, `${agent} agent: ${action}`, who, "ok", "role");
      }
      for (const action of ["binding.manage", "binding.approve"] as const) {
        change(after, `${agent} agent's channel: ${action}`, who, "ok", "role");
      }
    }
  }
  for (const team of ["managing", "additional"] as const) {
    change(
      after,
      `${team} team: team.members.manage`,
      `${team}_team_manager`,
      "role",
      "ok",
    );
  }
  // A routine of an agent with no managing team waits for one, unless its
  // maker stops it: `madeBy` in the routine service.
  change(
    after,
    "held agent's routine in its channel: session.submit",
    "holding_team_member",
    "ok",
    "agent_unassigned",
  );
  change(
    after,
    "held agent: routine.pause",
    "holding_team_member",
    "role",
    "agent_unassigned",
  );
  const got = cellsOf(await results());
  expect(got).toEqual(after);

  // Nobody else may do more than before.
  const wider = Object.entries(got).flatMap(([at, told]) =>
    ASKERS.filter(
      (who) => told[who] === "ok" && before[at]?.[who] !== "ok",
    ).map((who) => `${at}: ${who}`),
  );
  expect(wider).toEqual([
    "managing team: team.members.manage: managing_team_manager",
    "additional team: team.members.manage: additional_team_manager",
  ]);
}, 600_000);
