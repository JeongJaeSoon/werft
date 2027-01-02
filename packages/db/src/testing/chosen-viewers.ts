// Test fixtures only: a Slack channel, five people who may use its agent, and
// a session of the channel for each way it can be shared, asked about through
// the real policy and list while the channel turns private and public. Run by
// chosen-viewers.test.ts on PGlite and by its integration twin on PostgreSQL.
import { randomUUID } from "node:crypto";
import type { SessionShareScope } from "@werft-ai/contracts";
import {
  type ChannelKindNow,
  createAuthorizationPolicy,
  viewerFor,
} from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresSessionReader,
  createPostgresSessionShareStore,
  createPostgresSurfaceBindingStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { fixtureTeam } from "./fixture-team.ts";
import { idOf, person } from "./people.ts";
import { makeFixtureRelease, TEST_MODEL } from "./spec-pins.ts";

const CAST = ["starter", "picked", "teammate", "manager", "other"] as const;
export type Viewer = (typeof CAST)[number];
export const EVERYONE: readonly Viewer[] = CAST;

export async function chosenViewers(db: Database) {
  const ws = randomUUID();
  const releaseId = await makeFixtureRelease(db, {
    workspaceId: ws,
    model: TEST_MODEL,
  });
  const [release] = await db
    .select({ agentId: schema.agentReleases.agentId })
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, releaseId));
  const agentId = release?.agentId as string;
  const callers = {
    starter: await person(db, ws, "member"),
    picked: await person(db, ws, "member"),
    teammate: await person(db, ws, "member"),
    manager: await person(db, ws, "member"),
    other: await person(db, ws, "member"),
  };
  const teamId = randomUUID();
  await db
    .insert(schema.memberTeams)
    .values({ id: teamId, workspaceId: ws, name: "chosen" });
  for (const [team, who] of [
    [teamId, "teammate"],
    [await fixtureTeam(db, ws), "manager"],
  ] as const) {
    await db.insert(schema.memberTeamMembers).values({
      id: randomUUID(),
      workspaceId: ws,
      teamId: team,
      userId: idOf(callers[who]),
    });
  }
  await db
    .insert(schema.agentUsage)
    .values({ agentId, workspaceId: ws, scope: "workspace" })
    .onConflictDoUpdate({
      target: schema.agentUsage.agentId,
      set: { scope: "workspace" },
    });

  const place = {
    workspaceId: ws,
    agentId,
    installationId: randomUUID(),
    teamId: `T${agentId.slice(0, 8).toUpperCase()}`,
    channelId: "C0CHOSEN",
  };
  await db.insert(schema.slackInstallations).values({
    id: place.installationId,
    workspaceId: ws,
    appId: `A${agentId.slice(0, 8).toUpperCase()}`,
    teamId: place.teamId,
  });
  const bindingId = randomUUID();
  await db.insert(schema.surfaceBindings).values({
    id: bindingId,
    workspaceId: ws,
    agentId,
    surface: "slack",
    installationId: place.installationId,
    externalSurfaceId: place.channelId,
    surfaceKind: "public_channel",
    mode: "on",
    ceilingActions: [],
    ceilingDisclosure: "full",
  });
  await db.insert(schema.channelContexts).values({
    id: randomUUID(),
    workspaceId: ws,
    teamId: place.teamId,
    channelId: place.channelId,
  });
  const conversationId = randomUUID();
  await db.insert(schema.conversations).values({
    id: conversationId,
    workspaceId: ws,
    agentId,
    kind: "channel",
    teamId: place.teamId,
    channelId: place.channelId,
  });

  const shares = createPostgresSessionShareStore(db);
  const share = (
    sessionId: string,
    scope: Exclude<SessionShareScope, "private_channel">,
    named: Viewer = "picked",
    on: Database = db,
  ) =>
    createPostgresSessionShareStore(on).set({
      principal: callers.starter,
      ownerId: ws,
      workspaceId: ws,
      sessionId,
      scope,
      userIds: scope === "people" ? [idOf(callers[named])] : [],
      teamIds: scope === "team" ? [teamId] : [],
      updatedBy: idOf(callers.starter),
      receiptId: randomUUID(),
    });
  let threads = 0;
  /** A session of a thread of the channel; `parent` null as an old one's is. */
  const session = async (parent: string | null = conversationId) => {
    const id = randomUUID();
    threads += 1;
    await db.insert(schema.sessions).values({
      id,
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      createdByUserId: idOf(callers.starter),
      parentConversationId: parent,
      agentReleaseId: releaseId,
      // A live session needs a spec pin; no decision reads the status.
      status: "stopped",
    });
    await db.insert(schema.sessionLinks).values({
      id: randomUUID(),
      workspaceId: ws,
      ownerId: ws,
      sessionId: id,
      installationId: place.installationId,
      surfaceBindingId: bindingId,
      surfaceRef: `${place.channelId}:${threads}.1`,
      channelId: place.channelId,
      threadId: `${threads}.1`,
      openedByTs: `${threads}.1`,
      agentId,
      releaseId,
    });
    return id;
  };
  const sessions = {
    people: await session(),
    team: await session(),
    following: await session(),
    mine: await session(),
  };
  await share(sessions.people, "people");
  await share(sessions.team, "team");
  await share(sessions.mine, "private");

  const present = new Set<string>(CAST.map((who) => idOf(callers[who])));
  const membership = async ({ userId }: { userId: string }) =>
    present.has(userId) ? ("member" as const) : ("not_member" as const);
  const channelMembers = {
    isMember: async ({ userId }: { userId: string }) => present.has(userId),
    membership,
    cachedMembership: membership,
    answerMembership: membership,
  };
  const policy = createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(db),
    agents: createDatabaseAgentAuthority(db),
    sessions: shares,
    channelMembers,
  });

  const decides = async (
    who: Viewer,
    action: "session.read" | "session.approve",
    sessionId: string,
    requestId?: string,
  ) => {
    const { subject, requestId: request_id } = callers[who];
    const { outcome } = await policy.authorize({
      subject,
      action,
      resource: {
        kind: "session",
        id: sessionId,
        owner_scope: ws,
        ...(requestId && { pending_request_id: requestId }),
      },
      request_id,
    });
    return outcome === "allow";
  };

  return {
    ws,
    place,
    conversationId,
    callers,
    sessions,
    session,
    share,
    shares,
    decides,

    /** Who opens each session; the list of each person has to say the same. */
    async seen() {
      const table: Record<keyof typeof sessions, Viewer[]> = {
        people: [],
        team: [],
        following: [],
        mine: [],
      };
      for (const who of CAST) {
        const { viewer } = await viewerFor(policy, callers[who]);
        const { items } = await createPostgresSessionReader(db).listSessions(
          ws,
          { limit: 50 },
          viewer,
        );
        const listed = new Set<string>(items.map(({ id }) => id));
        for (const [name, id] of Object.entries(sessions)) {
          const opens = await decides(who, "session.read", id);
          if (opens !== listed.has(id)) {
            throw new Error(`${who}'s list and ${name}'s detail disagree`);
          }
          if (opens) table[name as keyof typeof sessions].push(who);
        }
      }
      return table;
    },

    turn: (kind: ChannelKindNow) =>
      createPostgresSurfaceBindingStore(db).channelKindChanged(
        place,
        async () => kind,
        {
          ref: { event_id: randomUUID() },
          reason: "slack_channel_converted",
          by: "slack_event",
          noInstall: () => false,
        },
      ),

    leavesChannel: (who: Viewer) => present.delete(idOf(callers[who])),
    joinsChannel: (who: Viewer) => present.add(idOf(callers[who])),
    onTeam: (who: Viewer, on: boolean) =>
      db
        .update(schema.memberTeamMembers)
        .set({ removedAt: on ? null : new Date() })
        .where(
          and(
            eq(schema.memberTeamMembers.teamId, teamId),
            eq(schema.memberTeamMembers.userId, idOf(callers[who])),
          ),
        ),
  };
}

/** What every engine has to answer, the channel turned twice. */
export async function chosenViewersThroughTurns(db: Database) {
  const scene = await chosenViewers(db);
  const seen: Record<string, Awaited<ReturnType<typeof scene.seen>>> = {};
  seen["public at first"] = await scene.seen();
  for (const round of ["once", "again"]) {
    await scene.turn("private_channel");
    seen[`private ${round}`] = await scene.seen();
    for (const who of ["starter", "picked", "teammate"] as const) {
      scene.leavesChannel(who);
      seen[`private ${round}, ${who} gone from the channel`] =
        await scene.seen();
      scene.joinsChannel(who);
    }
    await scene.onTeam("teammate", false);
    seen[`private ${round}, the teammate gone from the team`] =
      await scene.seen();
    await scene.onTeam("teammate", true);
    await scene.turn("public_channel");
    seen[`public ${round}`] = await scene.seen();
  }
  return seen;
}

const chosen = {
  people: ["starter", "picked"],
  team: ["starter", "teammate"],
  following: EVERYONE,
  mine: ["starter"],
};
const without = (gone: Viewer) =>
  Object.fromEntries(
    Object.entries(chosen).map(([name, who]) => [
      name,
      who.filter((one) => one !== gone),
    ]),
  );
const whilePrivate = (round: string) => ({
  [`private ${round}`]: chosen,
  [`private ${round}, starter gone from the channel`]: without("starter"),
  [`private ${round}, picked gone from the channel`]: without("picked"),
  [`private ${round}, teammate gone from the channel`]: without("teammate"),
  [`private ${round}, the teammate gone from the team`]: {
    ...chosen,
    team: ["starter"],
  },
  [`public ${round}`]: chosen,
});

export const CHOSEN_VIEWERS_EXPECTED = {
  "public at first": chosen,
  ...whilePrivate("once"),
  ...whilePrivate("again"),
};
