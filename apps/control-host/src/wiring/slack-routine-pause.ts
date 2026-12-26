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
  type RoutinePress,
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
 * What a press of [Pause] on a routine run's first line, or of [Turn back on]
 * on a paused one's line, does: the presser is judged as their message in
 * that channel would be, and the routine moved through the console's own
 * service, as that person, with its receipt. Only a press from the routine's
 * own channel, on its own agent's app, reaches it. [Turn back on] is for a
 * linked, active member alone, judged again on each press.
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
  // A create through it would answer 503, and no run opens. Only a resume asks
  // whether one is in a private channel, and only of its presser `inChannel`,
  // whose press came from that channel.
  const routinesFor = (inChannel: string | null) =>
    createRoutineService({
      authorization: deps.authorization,
      store,
      bindings: deps.bindings,
      github: createPostgresAgentGitHubStore(deps.db),
      workspaceMcp: createPostgresAgentWorkspaceMcpStore(deps.db),
      threads: { find: async () => "unavailable" },
      members: {
        answerMembership: async ({ userId }) =>
          userId === inChannel ? "member" : "unconfirmed",
        cachedMembership: async () => "unconfirmed",
      },
      channelNames: async () => new Set(),
      sharingOf: async () => null,
      watchChannel: async () => "not_in_channel",
      runs: {
        placeOf: async () => ({ block: "place_unreachable" }),
        watched: async () => ({ unreadable: [] }),
      },
    });
  const routineOf = async (pressed: RoutinePress) => {
    const routine = await store.find(pressed.workspaceId, pressed.routineId);
    return routine === null ||
      routine.agentId.toLowerCase() !== pressed.agentId.toLowerCase() ||
      routine.channelId !== pressed.channelId
      ? null
      : routine;
  };
  // The presser as their message in the channel would be; null if dropped.
  const callerOf = async (pressed: RoutinePress) => {
    const botToken = await slackBotToken(
      deps.secrets(),
      pressed.workspaceId,
      pressed.slackAppId,
    );
    if (botToken === null) return null;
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
    return decision.status === "dropped"
      ? null
      : slackCallerOf(decision, requestId);
  };
  const refusedOn = (error: unknown) => {
    if (
      error instanceof SessionServiceError &&
      (error.code === "FORBIDDEN" || error.code === "NOT_FOUND")
    ) {
      return "refused" as const;
    }
    throw error;
  };
  return {
    async pause(pressed) {
      const routine = await routineOf(pressed);
      if (routine === null) return "unavailable";
      // A line Slack did not take the edit of still has its [Pause].
      if (await routineRunOverAt(deps.db, routine.id, pressed.messageTs)) {
        return "run_over";
      }
      if (routine.state === "deleted") return "deleted";
      // An ended one opens no more runs either.
      if (routine.state !== "on") return "already_paused";
      const caller = await callerOf(pressed);
      if (caller === null) return "unavailable";
      try {
        const moved = await routinesFor(null).pause(caller, routine.id);
        // Another press got there first.
        return moved.receipt_id === null ? "already_paused" : "paused";
      } catch (error) {
        return refusedOn(error);
      }
    },

    async resume(pressed) {
      const routine = await routineOf(pressed);
      if (routine === null) return "unavailable";
      if (routine.state === "deleted") return "deleted";
      if (routine.state === "on") return "already_on";
      // An ended one has no run left to turn back on to.
      if (routine.state !== "paused") return "refused";
      const subject = await deps.links.resolveLinkedSubject({
        provider: "slack",
        externalTenant: pressed.teamId,
        externalUserId: pressed.slackUserId,
      });
      if (
        subject.status === "unlinked" ||
        subject.workspaceId !== pressed.workspaceId
      ) {
        return "unlinked";
      }
      if (subject.status !== "linked") return "inactive";
      const caller = await callerOf(pressed);
      if (caller === null) return "unavailable";
      try {
        const moved = await routinesFor(subject.userId).resume(
          caller,
          routine.id,
        );
        // Another press got there first.
        return moved.receipt_id === null ? "already_on" : "resumed";
      } catch (error) {
        return refusedOn(error);
      }
    },
  };
}
