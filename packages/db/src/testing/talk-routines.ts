// Test fixtures only: routines whose runs go to an agent's talk with its team,
// with the service and the pass over the real stores and policy. The agent has
// no Slack: whatever asks for it fails the test.
import { randomUUID } from "node:crypto";
import {
  type CreateRoutineRequest,
  createRoutineRequestSchema,
  editRoutineRequestSchema,
  type ResumeRoutineRequest,
  type RoutineDetail,
  resumeRoutineRequestSchema,
  routineDetailSchema,
} from "@werft-ai/contracts";
import {
  type Caller,
  createPackageUpdates,
  createRoutineCards,
  createRoutineService,
  runRoutinePass,
  talkRunPlaces,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import {
  createPostgresAgentBudgetStore,
  createPostgresAgentGitHubStore,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresConversationStore,
  createPostgresManagingTeamStore,
  createPostgresPackageSecurityStore,
  createPostgresSessionControl,
  createPostgresSurfaceBindingStore,
  createPostgresTeamTalkReadStore,
  endWriterGoneSession,
  providerRefused,
} from "../index.ts";
import { saveBudgetLimit } from "../limits/budget-accounts.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/index.ts";
import {
  agentIdentities,
  agents,
  memberTeamMembers,
  routines,
  slackInstallations,
} from "../schema.ts";
import { createPostgresRoutineCardStore } from "../surface/routine-cards.ts";
import { acting, idOf, person } from "./people.ts";
import { TEST_CONNECTION_ID, TEST_MODEL } from "./spec-pins.ts";
import { teamTalkScene } from "./team-talk.ts";

const noSlack = (what: string) => async (): Promise<never> => {
  throw new Error(`asked Slack: ${what}`);
};

type Pass = Parameters<typeof runRoutinePass>[0];
type Service = Parameters<typeof createRoutineService>[0];

const MINUTE = 60_000;

export async function talkRoutineScene(db: Database) {
  const scene = await teamTalkScene(db);
  const { workspaceId, agentId, authorization, work } = scene;
  await db
    .delete(agentIdentities)
    .where(eq(agentIdentities.installationId, scene.installationId));
  await db
    .delete(slackInstallations)
    .where(eq(slackInstallations.id, scene.installationId));
  const budget = (costUsd: number) =>
    saveBudgetLimit(
      db,
      workspaceId,
      { kind: "agent", agentId },
      {
        costUsd,
      },
    );
  await budget(100);

  const store = createPostgresRoutineStore(db);
  const teams = createPostgresTeamTalkReadStore(db);
  const talkPlaceOf = talkRunPlaces({
    holdOf: store.holdOf,
    // The fixture's release is no card the agent store reads.
    agents: {
      get: async () => {
        const [agent] = await db
          .select({ status: agents.status })
          .from(agents)
          .where(eq(agents.id, agentId));
        return {
          agent: { ...agent, without_manager: false },
          active_settings: {
            id: scene.releaseId,
            connection_id: TEST_CONNECTION_ID,
            runtime_config_snapshot: { model: TEST_MODEL },
          },
        } as never;
      },
    },
    budgets: createPostgresAgentBudgetStore(db),
    providerRefused: (call) => providerRefused(db, call),
    talkStanding: store.talkStanding,
    conversations: createPostgresConversationStore(db),
  });
  const packageUpdates = createPackageUpdates(
    createPostgresPackageSecurityStore(db),
  );
  const serviceOver = (over: Service["store"]) =>
    createRoutineService({
      authorization,
      store: over,
      bindings: createPostgresSurfaceBindingStore(db),
      github: createPostgresAgentGitHubStore(db),
      workspaceMcp: createPostgresAgentWorkspaceMcpStore(db),
      threads: { find: noSlack("a thread") },
      budgets: createPostgresAgentBudgetStore(db),
      members: {
        answerMembership: noSlack("who is in a channel"),
        cachedMembership: noSlack("who is in a channel"),
        forOneRead: () => ({
          cachedMembership: noSlack("a channel's members"),
        }),
      },
      channelNames: async () => new Set<string>(),
      sharingOf: noSlack("who shares a channel"),
      guestsIn: noSlack("a channel's guests"),
      watchChannel: noSlack("a channel to watch"),
      runs: {
        placeOf: noSlack("a run's channel"),
        talkPlaceOf,
        watched: noSlack("places to look at"),
        packageUpdates,
      },
      teamTalk: teams.teamTalk,
    } as Service);
  const service = serviceOver(store);

  const body = (
    over: Partial<Record<keyof CreateRoutineRequest, unknown>> = {},
  ) =>
    createRoutineRequestSchema.parse({
      name: "morning report",
      instructions: "sum up yesterday",
      schedule: { kind: "daily", time: "09:00" },
      time_zone: "UTC",
      thread_ts: null,
      run_token_max: null,
      kind: "task",
      sources: null,
      ...over,
    });
  const teamId = async () => {
    const [agent] = await db
      .select({ id: agents.managingTeamId })
      .from(agents)
      .where(eq(agents.id, agentId));
    return agent?.id as string;
  };

  return {
    ...scene,
    store,
    service,
    /** What is asked of a routine in words, and the card that goes up for it. */
    cards: createRoutineCards({
      cards: createPostgresRoutineCardStore(db),
      routines: store,
      consoleOver: serviceOver,
      console: service,
    }),
    teamId,
    budget,
    body,
    /** A daily routine `who` makes in the agent's talk with its team now. */
    async routine(
      who: Caller,
      over: Partial<Record<keyof CreateRoutineRequest, unknown>> = {},
    ): Promise<string> {
      const { response } = await service.create(who, agentId, {
        idempotencyKey: randomUUID(),
        body: body({ talk_team_id: await teamId(), ...over }),
      });
      return response.routine.id;
    },
    detail: async (who: Caller, id: string): Promise<RoutineDetail> =>
      routineDetailSchema.parse(await service.get(who, id, { limit: 50 })),
    resume: (who: Caller, id: string, to: ResumeRoutineRequest = {}) =>
      service.resume(who, id, resumeRoutineRequestSchema.parse(to)),
    edit: async (who: Caller, id: string, over: Record<string, unknown>) => {
      const now = await store.find(workspaceId, id);
      return service.edit(
        who,
        id,
        editRoutineRequestSchema.parse({
          name: now?.name,
          instructions: now?.instructions,
          schedule: now?.schedule,
          time_zone: now?.timeZone,
          revision: now?.revision,
          ...over,
        }),
      );
    },
    /** The routine's next time came a minute ago. */
    due: (id: string, minutesAgo = 1) =>
      db
        .update(routines)
        .set({ talkNextRunAt: new Date(Date.now() - minutesAgo * MINUTE) })
        .where(eq(routines.id, id)),
    /** One pass over every routine there is, as the scheduler runs it. */
    async pass(over: Partial<Pass> = {}) {
      const logged: string[] = [];
      const note = (message: string, fields?: Record<string, unknown>) => {
        logged.push(
          `${message}: ${String(fields?.error ?? fields?.reason ?? "")}`,
        );
      };
      const result = await runRoutinePass(
        {
          store,
          talkPlaceOf,
          packageUpdates,
          readFor: async () => null,
          carriedAuthors: async () => [],
          sessions: { createSession: work.createSession },
          endWriterGoneSession: (sessionId) =>
            endWriterGoneSession(
              db,
              createPostgresSessionControl(db),
              sessionId,
            ),
          turns: { latest: async () => null },
          judgeLookAroundRuns: async () => {},
          postLookAroundProposals: async () => {},
          postDigests: async () => {},
          logger: { info() {}, warn: note },
          ...Object.fromEntries(
            [
              "watched",
              "endSourceDeletedSession",
              "placeOf",
              "notice",
              "serverDown",
              "codeChannelHeld",
              "pausedMissed",
              "budgetShort",
              "dropUnopenedLink",
            ].map((name) => [name, noSlack(name)]),
          ),
          ...over,
        } as Pass,
        { limit: 50, deadline: Date.now() + 60_000 },
      );
      return { ...result, logged };
    },
    /** The agent goes to `to`, as an owner names it in the settings. */
    async goesTo(to: string) {
      const owner = await person(db, workspaceId, "owner");
      const set = await createPostgresManagingTeamStore(db).set({
        actor: acting(owner),
        receiptId: randomUUID(),
        agentId,
        teamId: to,
        keep: {},
      });
      if (set.outcome !== "set") throw new Error(JSON.stringify(set));
    },
    leaves: (who: Caller) =>
      db
        .update(memberTeamMembers)
        .set({ removedAt: new Date() })
        .where(eq(memberTeamMembers.userId, idOf(who))),
  };
}
