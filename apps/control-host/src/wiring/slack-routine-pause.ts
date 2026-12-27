import {
  closeResumedLine,
  createPostgresRoutineStore,
  createPostgresScheduledWork,
  type Database,
  lookBackStoppedKey,
  resumedRoutineLines,
  routineRunLine,
  routineRunOverAt,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type {
  AgentIdentityStore,
  LinkedAccountStore,
  RoutinePassDeps,
  SecretStore,
  SurfaceBindingStore,
} from "@werft-ai/platform";
import {
  authorizeSlackInput,
  confirmSlackPerson,
  consoleCallerOf,
  type createSlackBotApi,
  type HomeMove,
  type RoutinePauser,
  type RoutinePress,
  type SlackPerson,
  slackBotToken,
  slackCallerOf,
  slackRoutineResumed,
  slackRoutineRunOver,
} from "./chat-slack.ts";
import {
  consoleScheduledWork,
  type ScheduledWorkDeps,
} from "./scheduled-work.ts";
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
 * Edits the lines that say a routine is paused, once it is back on, to say so
 * in place of [Turn back on], wherever it was turned on from. A line Slack did
 * not take the edit of keeps its button, and a press of it edits it again.
 */
export function slackRoutineResumedLines(deps: {
  db: Database;
  secrets: () => SecretStore;
  botApi: Pick<ReturnType<typeof createSlackBotApi>, "updateMessage">;
  logger: Pick<StructuredLogger, "warn">;
  now?: () => Date;
}): (routineId: string) => Promise<void> {
  return async (routineId) => {
    try {
      const at = deps.now?.() ?? new Date();
      for (const line of await resumedRoutineLines(deps.db, routineId)) {
        const botToken = await slackBotToken(
          deps.secrets(),
          line.workspaceId,
          line.slackAppId,
        );
        if (botToken === null) return;
        await deps.botApi.updateMessage(botToken, {
          channelId: line.channelId,
          ts: line.ts,
          ...slackRoutineResumed({
            channelId: line.channelId,
            body: line.body,
            at,
          }),
        });
        await closeResumedLine(deps.db, line.id);
      }
    } catch (error) {
      deps.logger.warn("Paused routine's line not closed", {
        routine_id: routineId,
        error: error instanceof Error ? error.message : "error",
      });
    }
  };
}

/**
 * What a press of [Pause] or [Turn back on] on a routine's line, or of [Stop]
 * on a look back's, does. A person confirmed as they press moves it as the
 * console lets them, wherever the line is. Anyone else is judged as their
 * message in the routine's own channel would be, from that channel alone, and
 * [Turn back on] is for a linked, active member, judged again on each press.
 */
export function slackRoutinePauser(
  deps: ScheduledWorkDeps & {
    secrets: () => SecretStore;
    botApi: Pick<ReturnType<typeof createSlackBotApi>, "userInfo">;
    agents: AgentIdentityStore;
    links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
    bindings: SurfaceBindingStore;
    consoleOrigin: string | null;
    logger: Pick<StructuredLogger, "warn">;
  },
): RoutinePauser {
  const store = createPostgresRoutineStore(deps.db);
  const work = createPostgresScheduledWork(deps.db);
  const routineOf = async (pressed: RoutinePress) => {
    const routine = await store.find(pressed.workspaceId, pressed.routineId);
    return routine === null ||
      routine.agentId.toLowerCase() !== pressed.agentId.toLowerCase()
      ? null
      : routine;
  };
  type Presser = { person: SlackPerson; botToken: string };
  const presserOf = async (pressed: RoutinePress): Promise<Presser | null> => {
    const botToken = await slackBotToken(
      deps.secrets(),
      pressed.workspaceId,
      pressed.slackAppId,
    );
    return botToken === null
      ? null
      : {
          botToken,
          person: await confirmSlackPerson(
            { slack: deps.botApi, links: deps.links, logger: deps.logger },
            { ...pressed, botToken },
          ),
        };
  };
  // One not confirmed, as their message in the channel would be; null if dropped.
  const slackCaller = async (pressed: RoutinePress, botToken: string) => {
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
  /** `inChannel`: whose press in the routine's own channel shows them there. */
  const move = async (
    pressed: RoutinePress,
    { person, botToken }: Presser,
    act: HomeMove["act"],
    inChannel: string | null,
  ) => {
    const caller =
      person.kind === "confirmed"
        ? consoleCallerOf(person, pressed.workspaceId)
        : await slackCaller(pressed, botToken);
    if (caller === null) return "unavailable";
    const known = async ({ userId }: { userId: string }) =>
      userId === inChannel ? "member" : "unconfirmed";
    return consoleScheduledWork({
      ...deps,
      ...(inChannel === null
        ? {}
        : {
            channelMembers: {
              answerMembership: known,
              cachedMembership: known,
            },
          }),
    }).move(caller, pressed.agentId, { act, id: pressed.routineId });
  };
  return {
    async pause(pressed) {
      const routine = await routineOf(pressed);
      if (routine === null) return "unavailable";
      const here = routine.channelId === pressed.channelId;
      const presser = await presserOf(pressed);
      if (!here && presser?.person.kind !== "confirmed") return "unavailable";
      // A line Slack did not take the edit of still has its [Pause].
      if (await routineRunOverAt(deps.db, routine.id, pressed.messageTs)) {
        return "run_over";
      }
      if (routine.state === "deleted") return "deleted";
      // An ended one opens no more runs either.
      if (routine.state !== "on") return "already_paused";
      if (presser === null) return "unavailable";
      const moved = await move(pressed, presser, "routine_pause", null);
      return moved === "moved"
        ? "paused"
        : // Another press got there first.
          moved === "unchanged"
          ? "already_paused"
          : moved;
    },

    async resume(pressed) {
      const routine = await routineOf(pressed);
      if (routine === null) return "unavailable";
      const here = routine.channelId === pressed.channelId;
      const presser = await presserOf(pressed);
      const confirmed =
        presser?.person.kind === "confirmed" ? presser.person : null;
      if (!here && confirmed === null) return "unavailable";
      if (routine.state === "deleted") return "deleted";
      if (routine.state === "on") {
        void deps.resumed?.(routine.id);
        return "already_on";
      }
      // An ended one has no run left to turn back on to.
      if (routine.state !== "paused") return "refused";
      let userId = confirmed?.userId;
      if (userId === undefined) {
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
        userId = subject.userId;
      }
      if (presser === null) return "unavailable";
      const moved = await move(
        pressed,
        presser,
        "routine_resume",
        here ? userId : null,
      );
      return moved === "moved"
        ? "resumed"
        : // Another press got there first.
          moved === "unchanged"
          ? "already_on"
          : moved;
    },

    async stopLookBack(pressed) {
      const presser = await presserOf(pressed);
      if (presser === null) return "unavailable";
      const { person } = presser;
      if (person.kind !== "confirmed") {
        return person.kind === "unconfirmed" ? "refused" : "unlinked";
      }
      // Read before it ends: its note goes with it.
      const [lookBack] = await work.lookBacks(
        pressed.workspaceId,
        pressed.agentId,
        pressed.routineId,
      );
      if (lookBack === undefined) return "refused";
      const moved = await move(pressed, presser, "follow_up_stop", null);
      // One that ended since says so nowhere twice.
      if (moved === "unchanged") return "refused";
      if (moved !== "moved") return moved;
      await work.say(pressed, lookBack, {
        stopped: { by: pressed.slackUserId, at: new Date() },
        userId: person.userId,
        dedupeKey: lookBackStoppedKey(lookBack.id),
      });
      return "stopped";
    },
  };
}
