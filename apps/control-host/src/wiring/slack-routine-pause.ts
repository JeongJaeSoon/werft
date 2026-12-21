import {
  createPostgresAgentGitHubStore,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresRoutineStore,
  type Database,
  routineRunLine,
  routineRunOverAt,
} from "@werft-ai/db";
import {
  type AgentIdentityStore,
  type AuthorizationPolicy,
  createRoutineService,
  type LinkedAccountStore,
  type RoutinePassDeps,
  type SecretStore,
  SessionServiceError,
  type SurfaceBindingStore,
} from "@werft-ai/platform";
import {
  authorizeSlackInput,
  type createSlackBotApi,
  type RoutinePauser,
  slackBotToken,
  slackCallerOf,
  slackRoutineRunOver,
} from "./chat-slack.ts";
import { slackConnectUrl } from "./slack-shared.ts";

/**
 * Edits a run's first line, once, to say how the run came out in place of
 * its [Pause].
 */
export function slackRoutineRunCloser(deps: {
  db: Database;
  secrets: () => SecretStore;
  botApi: Pick<ReturnType<typeof createSlackBotApi>, "updateMessage">;
}): RoutinePassDeps["closeNotice"] {
  return async (runId, outcome) => {
    const line = await routineRunLine(deps.db, runId);
    if (line === null) return;
    const botToken = await slackBotToken(
      deps.secrets(),
      line.workspaceId,
      line.slackAppId,
    );
    if (botToken === null) throw new Error("no bot token");
    await deps.botApi.updateMessage(botToken, {
      channelId: line.channelId,
      ts: line.ts,
      ...slackRoutineRunOver({
        channelId: line.channelId,
        body: line.body,
        outcome,
      }),
    });
  };
}

/**
 * What a press of [Pause] on a routine run's first line does: the presser is
 * judged as their message in that channel would be, and the routine paused
 * through the console's own service, as that person, with its receipt. Only
 * a press from the routine's own channel, on its own agent's app, reaches it.
 */
export function slackRoutinePauser(deps: {
  db: Database;
  secrets: () => SecretStore;
  botApi: Pick<ReturnType<typeof createSlackBotApi>, "userInfo">;
  authorization: AuthorizationPolicy;
  agents: AgentIdentityStore;
  links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
  bindings: SurfaceBindingStore;
  consoleOrigin: string | null;
}): RoutinePauser {
  const store = createPostgresRoutineStore(deps.db);
  const routines = createRoutineService({
    authorization: deps.authorization,
    store,
    bindings: deps.bindings,
    github: createPostgresAgentGitHubStore(deps.db),
    workspaceMcp: createPostgresAgentWorkspaceMcpStore(deps.db),
    // Only pause is asked of it; a create through it would answer 503.
    threads: { find: async () => "unavailable" },
    members: {
      answerMembership: async () => "unconfirmed",
      cachedMembership: async () => "unconfirmed",
    },
  });
  return {
    async pause(pressed) {
      const routine = await store.find(pressed.workspaceId, pressed.routineId);
      if (
        routine === null ||
        routine.agentId.toLowerCase() !== pressed.agentId.toLowerCase() ||
        routine.channelId !== pressed.channelId
      ) {
        return "unavailable";
      }
      // A line Slack did not take the edit of still has its [Pause].
      if (await routineRunOverAt(deps.db, routine.id, pressed.messageTs)) {
        return "run_over";
      }
      if (routine.state === "deleted") return "deleted";
      // An ended one opens no more runs either.
      if (routine.state !== "on") return "already_paused";
      const botToken = await slackBotToken(
        deps.secrets(),
        pressed.workspaceId,
        pressed.slackAppId,
      );
      if (botToken === null) return "unavailable";
      const requestId = crypto.randomUUID();
      const decision = await authorizeSlackInput(deps, {
        event: {
          appId: pressed.appId,
          teamId: pressed.teamId,
          agentId: pressed.agentId,
        },
        user: await deps.botApi.userInfo(botToken, pressed.slackUserId),
        action: "session.submit",
        channel: { id: pressed.channelId, dm: false },
        resource: { kind: "surface_binding" },
        requestId,
        connectUrl: slackConnectUrl(deps.consoleOrigin),
      });
      if (decision.status === "dropped") return "unavailable";
      try {
        const moved = await routines.pause(
          slackCallerOf(decision, requestId),
          routine.id,
        );
        // Another press got there first.
        return moved.receipt_id === null ? "already_paused" : "paused";
      } catch (error) {
        if (
          error instanceof SessionServiceError &&
          (error.code === "FORBIDDEN" || error.code === "NOT_FOUND")
        ) {
          return "refused";
        }
        throw error;
      }
    },
  };
}
