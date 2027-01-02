// Test fixtures only: an agent's talk with its team, with the service over the
// real stores and policy.
import { randomUUID } from "node:crypto";
import {
  clientMessageIdSchema,
  type ListTeamThreadsResponse,
  listTeamThreadsResponseSchema,
  parseUserId,
  postTeamTalkMessageResponseSchema,
  type ReadTeamTalkResponse,
  readTeamTalkResponseSchema,
  type SessionId,
} from "@werft-ai/contracts";
import {
  type Caller,
  createSessionShareService,
  createTeamTalkService,
  storedStandingOf,
  type WebInputTurnRequest,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { createPostgresLinkedSlackAccountStore } from "../access-control/linked-slack-accounts.ts";
import { createPostgresSessionShareStore } from "../access-control/session-shares.ts";
import { createPostgresConversationAccess } from "../conversations/conversation-access.ts";
import { createPostgresConversationInputStore } from "../conversations/conversation-inputs.ts";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import { createPostgresDirectMessageReadStore } from "../conversations/direct-message-reads.ts";
import { createPostgresDmTalkReadStore } from "../conversations/dm-talk-reads.ts";
import { createPostgresTeamTalkReadStore } from "../conversations/team-talk-reads.ts";
import { createPostgresWebTaskDrafts } from "../conversations/web-task-drafts.ts";
import { createPostgresSessionFleet } from "../index.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  agentUsage,
  memberTeamMembers,
  memberTeams,
} from "../schema.ts";
import { createPostgresMessageFiles } from "../sessions/message-files.ts";
import { dmTalkWorld } from "./dm-talk.ts";
import { dmWork } from "./dm-work.ts";
import { joinFixtureTeam } from "./fixture-team.ts";
import { idOf, person } from "./people.ts";
import { databasePolicy } from "./policy.ts";

/** An agent, its team, and the service over the real stores and policy. */
export async function teamTalkScene(
  db: Database,
  options?: Parameters<typeof dmTalkWorld>[1],
) {
  const world = await dmTalkWorld(db, options);
  const { workspaceId, agentId } = world;
  // Anyone in the workspace may use it: use is not enough for its team's talk.
  await db
    .insert(agentUsage)
    .values({ agentId, workspaceId, scope: "workspace" })
    .onConflictDoNothing();
  const authorization = databasePolicy(db, {
    conversations: createPostgresConversationAccess(db, {
      members: { subject: async () => null },
      channelMembers: { isMember: async () => false },
    }),
    slackGuests: { enabled: async () => true },
    linkedSlack: {
      kindOf: async ({ workspaceId, userId }) =>
        storedStandingOf(
          await createPostgresLinkedSlackAccountStore(db).accountsOf(
            workspaceId,
            userId,
          ),
        ),
    },
  });
  const started: WebInputTurnRequest[] = [];
  const service = createTeamTalkService({
    authorization,
    store: createPostgresDirectMessageReadStore(db),
    talks: createPostgresDmTalkReadStore(db),
    teamTalks: createPostgresTeamTalkReadStore(db),
    postTexts: { texts: async () => new Map() },
    agents: {
      get: async () =>
        ({
          agent: { status: "active", dm_enabled: false },
          active_settings: null,
        }) as never,
    },
    catalog: { connections: {} },
    runtimeKinds: [],
    channelNames: async () => new Set(),
    channels: async (_caller, places) =>
      places.map(() => ({ name: "deploys", is_private: false })),
    fleet: createPostgresSessionFleet(db),
    conversations: createPostgresConversationStore(db),
    inputs: createPostgresConversationInputStore(db),
    files: createPostgresMessageFiles(db),
    turns: {
      start: async (request) => {
        started.push(request);
        return { outcome: "queued" } as never;
      },
    },
    drafts: createPostgresWebTaskDrafts(db, world.secretKey),
  });
  const teammate = async (role: "manager" | "member" = "member") => {
    const caller = await person(db, workspaceId, "member");
    await joinFixtureTeam(db, workspaceId, idOf(caller), role);
    return caller;
  };
  const readAs = async (
    who: Caller,
    query: { limit?: number; cursor?: string } = {},
  ) =>
    readTeamTalkResponseSchema.parse(
      await service.read(who, agentId, { limit: 50, ...query }),
    );
  const threadsAs = async (
    who: Caller,
    query: Partial<Parameters<typeof service.threads>[2]> = {},
  ) =>
    listTeamThreadsResponseSchema.parse(
      await service.threads(who, agentId, { limit: 50, ...query }),
    );
  return {
    ...world,
    work: dmWork(db, world),
    authorization,
    service,
    started,
    teammate,
    readAs,
    threadsAs,
    /** `who`, whose work it is, keeps it to themselves from now on. */
    keepToSelf: (who: Caller, sessionId: string) =>
      createSessionShareService({
        authorization,
        store: createPostgresSessionShareStore(db),
      }).setShare(who, sessionId as SessionId, { scope: "private" }),
    write: (who: Caller) => world.inTeamTalk(parseUserId(idOf(who))),
    postAs: async (who: Caller, body: string, key: string = randomUUID()) =>
      postTeamTalkMessageResponseSchema.parse(
        await service.post(who, agentId, async () => ({
          client_message_id: clientMessageIdSchema.parse(key),
          body,
        })),
      ),
    async anotherTeam(name = `team ${randomUUID()}`) {
      const teamId = randomUUID();
      const lead = await person(db, workspaceId, "member");
      await db.insert(memberTeams).values({ id: teamId, workspaceId, name });
      await db.insert(memberTeamMembers).values({
        id: randomUUID(),
        workspaceId,
        teamId,
        userId: idOf(lead),
        role: "manager",
      });
      return { teamId, lead };
    },
    manage: (teamId: string) =>
      db
        .update(agents)
        .set({ managingTeamId: teamId })
        .where(eq(agents.id, agentId)),
    /** A session of the agent that `who` started outside the talk. */
    async session(who: Caller, shareScope: "workspace" | "private") {
      const dm = await world.person({
        linked: false,
        userId: parseUserId(idOf(who)),
      });
      const { session_id } = await dmWork(db, world).createSession(
        dmWork(db, world).effects(dm).caller,
        {
          idempotencyKey: randomUUID(),
          body: { agent_release_id: world.releaseId, message: "look" },
          ...(shareScope === "private" ? { shareScope } : {}),
        },
      );
      return session_id;
    },
  };
}

/** What a page of the talk says, in a line each: `> ` of an answer, `* ` of a routine's run. */
export const talkLines = ({ items }: ReadTeamTalkResponse) =>
  items.map((item) =>
    item.kind === "message"
      ? item.body
      : item.kind === "answer"
        ? `> ${item.text}`
        : item.kind === "routine_run"
          ? `* ${item.name} ${item.state}${item.reason === null ? "" : ` ${item.reason}`}`
          : `? ${item.asks}`,
  );

export const threadIds = ({ items }: ListTeamThreadsResponse) =>
  items.map(({ session }) => session.id);
