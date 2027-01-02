import {
  createPostgresRoutineStore,
  createPostgresScheduledWork,
  lookBackStoppedKey,
  routineRunOverAt,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type {
  AgentIdentityStore,
  LinkedAccountStore,
  SecretStore,
  SurfaceBindingReads,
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
} from "./chat-slack.ts";
import {
  consoleScheduledWork,
  type ScheduledWorkDeps,
} from "./scheduled-work.ts";
import { slackConnectUrl } from "./slack-shared.ts";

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
    bindings: SurfaceBindingStore & SurfaceBindingReads;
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
    const members = { answerMembership: known, cachedMembership: known };
    return consoleScheduledWork({
      ...deps,
      ...(inChannel === null
        ? {}
        : { channelMembers: { ...members, forOneRead: () => members } }),
    }).move(caller, pressed.agentId, { act, id: pressed.routineId });
  };
  /** Away from the routine's channel, only a person confirmed presses. */
  const barredElsewhere = (presser: Presser | null) => {
    switch (presser?.person.kind) {
      case "confirmed":
        return null;
      case "unlinked":
      case "stale":
        return "unlinked";
      case "outsider":
        return "refused";
      default:
        return "unavailable";
    }
  };
  return {
    async pause(pressed) {
      const routine = await routineOf(pressed);
      if (routine === null) return "over";
      const here = routine.channelId === pressed.channelId;
      const presser = await presserOf(pressed);
      const barred = here ? null : barredElsewhere(presser);
      if (barred !== null) return barred;
      // A line Slack did not take the edit of still has its [Pause].
      if (await routineRunOverAt(deps.db, routine.id, pressed.messageTs)) {
        return "run_over";
      }
      if (routine.state === "deleted") return "deleted";
      // An ended one opens no more runs either.
      if (routine.state !== "on") return "already_paused";
      if (presser === null) return "unavailable";
      const moved = await move(pressed, presser, "routine_pause", null);
      if (moved === "refused" || moved === "unavailable") return moved;
      // Another press got there first.
      return moved === "unchanged" ? "already_paused" : "paused";
    },

    async resume(pressed) {
      const routine = await routineOf(pressed);
      if (routine === null) return "over";
      const here = routine.channelId === pressed.channelId;
      const presser = await presserOf(pressed);
      const confirmed =
        presser?.person.kind === "confirmed" ? presser.person : null;
      const barred = here ? null : barredElsewhere(presser);
      if (barred !== null) return barred;
      if (routine.state === "deleted") return "deleted";
      if (routine.state === "on") return "already_on";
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
      if (moved === "moved") return "resumed";
      if (moved === "moved_unposted") return "resumed_unposted";
      // Another press got there first.
      return moved === "unchanged" ? "already_on" : moved;
    },

    async stopLookBack(pressed) {
      const presser = await presserOf(pressed);
      const barred = barredElsewhere(presser);
      if (barred !== null) return barred;
      if (presser?.person.kind !== "confirmed") return "unavailable";
      const { person } = presser;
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
      if (moved === "refused" || moved === "unavailable") return moved;
      const stopped = { by: pressed.slackUserId, at: new Date() };
      try {
        await work.say(
          pressed,
          { ...lookBack, stopped },
          {
            userId: person.userId,
            dedupeKey: lookBackStoppedKey(lookBack.id),
          },
        );
      } catch (error) {
        deps.logger.warn("Stopped reminder's line not written", {
          workspace_id: pressed.workspaceId,
          agent_id: pressed.agentId,
          follow_up_id: lookBack.id,
          error,
        });
        return "stopped_untold";
      }
      return "stopped";
    },
  };
}
