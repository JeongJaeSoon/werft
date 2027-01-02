import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  type ListMembersResponse,
  type TeamDetail,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { idOf, joinTeam, newTeam, person } from "@werft-ai/db/testing/people";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  type Caller,
  createAuthorizationPolicy,
  createInviteService,
  createTeamService,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { assembledSource } from "../testing/assembled-source.ts";
import { fakeWebSessions } from "../testing/web-session.ts";
import { apiRoute, createApiApp } from "./app.ts";
import { REQUEST_DEADLINE_MS } from "./deadline.ts";
import type { HandWrittenRouteId } from "./old-routes.ts";
import { type ApiOperationId, buildOpenApiDocument } from "./openapi.ts";
import {
  PHOTO_READ_MS,
  type PhotoVersions,
  personPaths,
  visitAnswerObjects,
} from "./person-photos.ts";
import { registerMemberRoutes } from "./routes/access-control/members.ts";
import { registerTeamRoutes } from "./routes/access-control/teams.ts";

/**
 * Every other name an answer holds, by what it is. A key is `field` anywhere,
 * `parent.field` of the object it is in, or `operationId.field` for the answer
 * itself and its `items`, `groups` and `rows`.
 */
const NOT_A_PERSON_WITH_A_PHOTO = {
  "people named without saying who they are, so no id is told either": [
    "account.name",
    "api_keys.created_by_name",
    "awaiting_budget.owners",
    "departure.by_name",
    "listen_changed.by_name",
    "additional_teams.manager_names",
    "managing_team.manager_names",
    "progress.waits_on_name",
    "owners.display_name",
  ],
  "a person named inside a notice's sentence, which has an icon and no face": [
    "person.name",
    "person.user",
  ],
  "a line or a link of a notice": ["lines.label", "links.label", "open.label"],
  "the person whose keys the path asks for": ["member.display_name"],
  "someone who is no longer an active member": ["inactive_targets.name"],
  "an account outside Werft": [
    "comment.author",
    "external_tenant_name",
    "external_user_name",
    "login",
    "pins.author",
    "pins.reviewer",
    "review.author",
  ],
  "a Slack app or bot": [
    "getSlackAppBots.name",
    "getSlackSystemApp.app_name",
    "putSlackAppBots.name",
    "requester.name",
  ],
  "an agent or its settings": [
    "active_settings.label",
    "assigned_agents.name",
    "agent.name",
    "agent_name",
    "agents.label",
    "agents.name",
    "agents_left_without_manager.name",
    "agents_without_manager.name",
    "assistant.name",
    "by_agent.name",
    "giver.name",
    "listAssignedAgents.name",
    "listAgentBudgets.name",
    "listAgentSettingsHistory.label",
    "listAgents.name",
    "listShadowDayResults.name",
    "listUsableAgents.name",
    "readDmAgent.name",
    "receiver.name",
    "replaced_by.name",
    "settings.label",
    "settings_history.label",
    "stays_open_to.name",
    "unused_for.name",
    "updates.name",
    "used_by.name",
  ],
  "a team, a workspace or a permission group": [
    "additional_teams.name",
    "checkInvite.workspace_name",
    "getTeam.name",
    "listMyTeams.name",
    "listTeams.name",
    "managing_team.name",
    "managing_team_name",
    "renameWorkspace.name",
    "roles.name",
    "team.name",
    "team_name",
    "teams.name",
    "workspace.name",
  ],
  "a Slack channel or topic": [
    "card.channel_name",
    "channel.name",
    "channels.name",
    "emergency_stop_channel.name",
    "history.name",
    "listRoutineCards.channel_name",
    "lookupSlackChannels.name",
    "looked_at.name",
    "managing_slack_channel.name",
    "place.channel_name",
    "place.name",
    "search.name",
    "searchSlackChannels.name",
    "searchTeamSlackChannels.name",
    "slack_channel.name",
  ],
  "an MCP server, a connection or a tool": [
    "account.owner",
    "account_notices.server_name",
    "calls.name",
    "completeAgentMcpOAuth.name",
    "completePersonalMcpOAuth.name",
    "completeWorkspaceMcpOAuth.name",
    "connectWorkspaceMcpServer.name",
    "connection.name",
    "connection_name",
    "connections.name",
    "createWorkspaceMcpServer.name",
    "disconnectAgentMcp.name",
    "env_name",
    "listAgentWorkspaceMcpServers.name",
    "listPersonalMcpConnections.name",
    "listSessionTurnToolCalls.name",
    "listWorkspaceMcpServers.name",
    "mcp_servers.name",
    "param_name",
    "posts.server_names",
    "putAgentMcpServiceAccount.name",
    "putAgentMcpToken.name",
    "putAgentWorkspaceMcpServers.name",
    "putAgentWorkspaceMcpTools.name",
    "putPersonalMcpBearerToken.name",
    "putWorkspaceMcpBearerToken.name",
    "putWorkspaceMcpOAuthClient.name",
    "putWorkspaceMcpServiceAccount.name",
    "refreshAgentMcpTools.name",
    "refreshPersonalMcpTools.name",
    "refreshWorkspaceMcpTools.name",
    "server.name",
    "session_allow.tool_name",
    "token_revocations.server_name",
    "tools.name",
    "tools_off.name",
    "turnOnPersonalMcpTools.name",
    "unlisted_tools_off.name",
    "yours.server_name",
  ],
  "a skill or what holds one": [
    "deleteAgentSkillAttachment.name",
    "deleteWorkspaceSkillAttachment.name",
    "extensions.name",
    "from.name",
    "listAgentSkills.name",
    "listSkills.name",
    "plugins.name",
    "previous_approved.name",
    "putAgentSkillAttachment.name",
    "putWorkspaceSkillAttachment.name",
    "revertSkill.name",
    "skill_name",
    "skills.name",
    "source_name",
    "to.name",
    "version.name",
    "versions.name",
  ],
  "a GitHub App or repository": [
    "apps.name",
    "candidates.name",
    "full_name",
    "getRepositoryEnvironment.name",
    "github_app.name",
    "github_apps.name",
    "repositories.name",
    "webhook_update.name",
  ],
  "a package of a public registry": [
    "blocked.name",
    "getPackageBlock.name",
    "getPackageInstall.name",
    "getRepositoryUpdate.name",
    "listPackageAlerts.name",
    "listPackageBlocks.name",
    "listPackageInstalls.name",
    "listRepositoryUpdates.name",
    "package.name",
    "packages.name",
  ],
  "an API key or a secret": [
    "api_keys.name",
    "key.name",
    "key_revocation.name",
    "listApiKeys.name",
    "listMemberApiKeys.name",
    "secrets.name",
  ],
  "a way to sign in": [
    "cause.name",
    "linkable.display_name",
    "provider.display_name",
    "provider_display_name",
    "providers.display_name",
  ],
  "a routine or an achievement": [
    "after.name",
    "before.name",
    "by_category.name",
    "by_type.name",
    "category.name",
    "category_name",
    "listAchievementCategories.name",
    "listAchievementTypes.name",
    "listAgentRoutines.name",
    "readDmTalk.name",
    "routine.name",
    "routine_source.name",
    "routines.name",
    "stopped_routines.name",
    "type.name",
    "type_name",
  ],
  "a file or a folder": [
    "blocked_files.name",
    "files.name",
    "folder.name",
    "folders.name",
    "getMemoryFile.name",
    "getMemoryUnplacedFile.name",
    "unread_files.name",
    "uploadFile.name",
  ],
  "the product name of an engine": ["engines.name"],
  "a model, a figure or a choice": [
    "details.name",
    "env.name",
    "findings.name",
    "getUsageOutcomes.name",
    "models.display_name",
    "notices.name",
    "options.label",
    "unusable_names",
  ],
};

type Schema = {
  type?: string | string[];
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
};
const holdsText = ({ type, items, anyOf = [], oneOf = [] }: Schema): boolean =>
  [type].flat().includes("string") ||
  [items ?? {}, ...anyOf, ...oneOf].some(
    (one) => Object.keys(one).length > 0 && holdsText(one),
  );

const NAMES =
  /names?$|^(label|login|person|people|users?|members?|leads?|admins?|owners?|author|sender|requester|approver|reviewer|creator|assignee)$/;

const web = fakeWebSessions(randomUUID());
const asking = (cookie: string) => ({
  Cookie: cookie,
  [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
  "Content-Type": "application/json",
});

test("every name in an answer has the person's photo beside it, or is listed as no such person", () => {
  const listed = Object.values(NOT_A_PERSON_WITH_A_PHOTO).flat();
  const met = new Set<string>();
  const missing = new Set<string>();
  visitAnswerObjects((operationId, path, properties) => {
    if ("photo_url" in properties) return;
    const beside = (field: string) =>
      `${field.replace(/name$/, "")}photo_url` in properties;
    const parent = path.filter((key) => key !== "*").at(-1);
    const holder =
      parent === undefined || ["items", "groups", "rows"].includes(parent)
        ? operationId
        : parent;
    for (const [field, value] of Object.entries(properties)) {
      if (!NAMES.test(field) || !holdsText(value) || beside(field)) continue;
      const known = listed.filter(
        (key) => key === field || key === `${holder}.${field}`,
      );
      for (const key of known) met.add(key);
      if (known.length === 0) missing.add(`${holder}.${field}`);
    }
  });
  expect([...missing]).toEqual([]);
  expect(listed.filter((key) => !met.has(key))).toEqual([]);
});

describe("each answer that names a person", () => {
  type Named = { operationId: ApiOperationId; method: string; path: string };
  const operations = Object.entries(
    buildOpenApiDocument().paths as Record<
      string,
      Record<string, { operationId: ApiOperationId }>
    >,
  ).flatMap(([path, methods]) =>
    Object.entries(methods).map(
      ([method, { operationId }]): Named => ({ operationId, method, path }),
    ),
  );
  const PEOPLE = operations.filter(({ operationId }) =>
    personPaths().has(operationId),
  );

  /** A body with one person at each path, each list holding one item. */
  const bodyOf = (
    operationId: ApiOperationId,
    person: () => { user_id: string; display_name: string | null },
  ) =>
    (personPaths().get(operationId) ?? []).reduce<unknown>((body, path) => {
      const put = (node: unknown, [key = "", ...rest]: string[]): unknown => {
        if (rest.length === 0) {
          const prefix = key.replace(/photo_url$/, "");
          const { user_id, display_name } = person();
          const named = prefix
            ? { [`${prefix}id`]: user_id, [`${prefix}name`]: display_name }
            : { user_id, display_name };
          return { ...(node as object), ...named };
        }
        if (key === "*") return [put((node as unknown[])?.[0], rest)];
        const record = (node ?? {}) as Record<string, unknown>;
        return { ...record, [key]: put(record[key], rest) };
      };
      return put(body, path.split("."));
    }, undefined);

  const answer = async (
    { operationId, method, path }: Named,
    body: unknown,
    photoVersions: PhotoVersions,
    status = 200,
    requestDeadlineMs = REQUEST_DEADLINE_MS,
  ) => {
    const app = createApiApp({
      requestDeadlineMs,
      identity: web.identity,
      keyStore: web.keyStore,
      logger: new StructuredLogger({ sinks: [new MemoryLogSink()] }),
      hiddenAgentRefs: async () => ({
        agentIds: new Set(),
        releaseIds: new Set(),
      }),
      photoVersions,
      registerRoutes: (router) =>
        apiRoute(router, operationId as HandWrittenRouteId, (context) =>
          context.json(body as object, status as 200),
        ),
    });
    const response = await app.request(
      path.replaceAll(/\{[^}]+\}/g, () => randomUUID()),
      {
        method: method.toUpperCase(),
        headers: asking(web.cookieFor("owner")),
      },
    );
    expect(response.status).toBe(status);
    return response.json();
  };

  test.each(PEOPLE.map((one) => [one.operationId, one] as const))(
    "%s: the photo comes with the name, and neither without it",
    async (_, operation) => {
      const ids: string[] = [];
      const someone = (display_name: string | null) => () => {
        const user_id = randomUUID();
        ids.push(user_id);
        return { user_id, display_name };
      };
      const everyone: PhotoVersions = async (_, userIds) =>
        new Map(userIds.map((id) => [id, "a1"]));
      const text = JSON.stringify(
        await answer(
          operation,
          bodyOf(operation.operationId, someone("Kim")),
          everyone,
        ),
      );
      expect(ids.length).toBeGreaterThan(0);
      for (const id of ids) {
        expect(text).toContain(`photo_url":"/v1/members/${id}/photo?v=a1"`);
      }
      for (const none of [null, ""]) {
        const unnamed = bodyOf(operation.operationId, someone(none));
        expect(await answer(operation, unnamed, everyone)).toEqual(unnamed);
      }
    },
  );

  const [first] = PEOPLE;
  if (!first) throw new Error("no answer names a person");
  const kim = bodyOf(first.operationId, () => ({
    user_id: randomUUID(),
    display_name: "Kim",
  }));

  test("no photo for a person the workspace has no photo of", async () => {
    expect(await answer(first, kim, async () => new Map())).toEqual(kim);
  });

  test("goes out without photos when they cannot be read", async () => {
    expect(
      await answer(first, kim, async () => {
        throw new Error("connection refused");
      }),
    ).toEqual(kim);
  });

  describe("a write that landed, when the photos never come", () => {
    const created = PEOPLE.find(
      ({ operationId }) => operationId === "createApiKey",
    );
    if (!created) throw new Error("a new API key names no person");
    const body = bodyOf(created.operationId, () => ({
      user_id: randomUUID(),
      display_name: "Kim",
    }));
    const never: PhotoVersions = () => new Promise(() => {});

    test("answers as it did, once the photos' own time is up", async () => {
      const started = performance.now();
      expect(await answer(created, body, never, 201)).toEqual(body);
      expect(performance.now() - started).toBeLessThan(PHOTO_READ_MS + 1_000);
    });

    test("answers as it did before a request with less time left runs out", async () => {
      expect(
        await answer(created, body, never, 201, PHOTO_READ_MS - 100),
      ).toEqual(body);
    });
  });

  test("a refusal asks for no photo", async () => {
    let asked = 0;
    const count: PhotoVersions = async () => {
      asked += 1;
      return new Map();
    };
    expect(await answer(first, kim, count, 403)).toEqual(kim);
    expect(asked).toBe(0);
  });
});

describe("whose photo each reader is given, over the real policy and stores", () => {
  const workspaceId = randomUUID();
  let client: PGlite;
  let db: schema.Database;
  let app: ReturnType<typeof createApiApp>;
  let teamId: string;
  let otherTeamId: string;
  const cast = {} as Record<
    "owner" | "member" | "otherMember" | "left" | "stranger",
    Caller
  >;

  const read = async (who: keyof typeof cast, path: string) => {
    const caller = cast[who];
    const role = caller === cast.owner ? "owner" : "member";
    const response = await app.request(path, {
      headers: asking(
        web.cookieFor(role, {
          workspaceId: caller.ownerId,
          userId: idOf(caller),
        }),
      ),
    });
    const text = await response.text();
    return {
      status: response.status,
      body: JSON.parse(text),
      photosOf: (Object.keys(cast) as (keyof typeof cast)[]).filter((one) =>
        text.includes(`/v1/members/${idOf(cast[one])}/photo?v=`),
      ),
    };
  };

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema: tables }) as unknown as schema.Database;
    const elsewhere = randomUUID();
    for (const id of [workspaceId, elsewhere]) {
      await db.insert(schema.workspaces).values({ id, slug: id, name: "w" });
    }
    cast.owner = await person(db, workspaceId, "owner");
    cast.member = await person(db, workspaceId, "member");
    cast.otherMember = await person(db, workspaceId, "member");
    cast.left = await person(db, workspaceId, "member");
    cast.stranger = await person(db, elsewhere, "owner");
    teamId = await newTeam(db, cast.owner);
    otherTeamId = await newTeam(db, cast.owner);
    await joinTeam(db, cast.owner, teamId, cast.member);
    await joinTeam(db, cast.owner, teamId, cast.left);
    await joinTeam(db, cast.owner, otherTeamId, cast.otherMember);
    await db
      .update(schema.memberships)
      .set({ disabledAt: new Date() })
      .where(eq(schema.memberships.userId, idOf(cast.left)));
    for (const who of Object.values(cast)) {
      const loginMethodId = randomUUID();
      await db.insert(schema.loginMethods).values({
        id: loginMethodId,
        userId: idOf(who),
        kind: "password",
      });
      await db.insert(schema.userPhotos).values({
        userId: idOf(who),
        loginMethodId,
        contentType: "image/png",
        bytes: randomBytes(8),
        version: "a1",
      });
    }
    const authorization = createAuthorizationPolicy({
      identity: schema.createDatabaseIdentityReader(db),
      agents: schema.createDatabaseAgentAuthority(db),
    });
    app = createApiApp({
      identity: web.identity,
      keyStore: web.keyStore,
      authorization,
      logger: new StructuredLogger({ sinks: [new MemoryLogSink()] }),
      photoVersions: schema.createPostgresProfileStore(db).photoVersions,
      registerRoutes: (router) => {
        registerTeamRoutes(
          router,
          createTeamService({
            authorization,
            store: schema.createPostgresTeamStore(db),
          }),
          {} as never,
          {} as never,
          {} as never,
        );
        registerMemberRoutes(
          router,
          {} as never,
          createInviteService({
            authorization,
            store: schema.createPostgresInviteStore(db),
          }),
        );
      },
    });
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  test("an owner: everyone of the workspace, in the member list and in a team", async () => {
    const members = await read("owner", "/v1/members");
    expect(members.photosOf).toEqual([
      "owner",
      "member",
      "otherMember",
      "left",
    ]);
    const { items, total } = members.body as ListMembersResponse;
    expect(total).toBe(4);
    expect(items.every((item) => item.photo_url !== undefined)).toBe(true);
    expect((await read("owner", `/v1/teams/${teamId}`)).photosOf).toEqual([
      "member",
      "left",
    ]);
  });

  test("a member: all of their own team, and no member list", async () => {
    const team = await read("member", `/v1/teams/${teamId}`);
    expect(team.photosOf).toEqual(["member", "left"]);
    expect((team.body as TeamDetail).members).toHaveLength(2);
    expect(await read("member", "/v1/members")).toMatchObject({
      status: 403,
      photosOf: [],
    });
  });

  test("another team's member: the active people of a team, whom alone it names", async () => {
    const team = await read("otherMember", `/v1/teams/${teamId}`);
    expect(team.photosOf).toEqual(["member"]);
    expect((team.body as TeamDetail).members).toHaveLength(1);
  });

  test("a guest, whose membership is not of this workspace: no one", async () => {
    for (const path of [`/v1/teams/${teamId}`, "/v1/members"]) {
      const { body, photosOf } = await read("stranger", path);
      expect(JSON.stringify(body)).not.toContain(idOf(cast.member));
      expect(photosOf.filter((who) => who !== "stranger")).toEqual([]);
    }
  });

  test("teams: a member counts every team they are listed, one page or not", async () => {
    const page = await read("member", "/v1/teams?limit=1");
    expect(page.body.items).toHaveLength(1);
    expect(page.body.total).toBe(2);
    expect((await read("stranger", "/v1/teams")).body.total).toBe(0);
  });
});

test("the server hands the photos' versions to its answers", () => {
  const source = assembledSource(join(import.meta.dir, "server.ts"));
  expect(source).toMatch(
    /createApiApp\(\{[^}]*photoVersions: profiles\.photoVersions/,
  );
});
