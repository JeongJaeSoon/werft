import {
  type Caller,
  NOT_FOUND,
  type ReadingPolicy,
  requirePermitted,
  SessionServiceError,
  wouldAllow,
} from "../access-control/index.ts";
import type { TeamTalkReadStore } from "../conversations/ports/team-talk-read-store.ts";
import type {
  RoutineRecord,
  RoutineRight,
  RoutineTeam,
  TalkRoutinePlace,
  TalkRoutineRecord,
} from "./ports/routine-store.ts";
import { badRequest } from "./routine-times.ts";

// What a caller may do with the routines of an agent's talk with its team.
// The talk is theirs to read and write while they are inside the agent; to
// anyone else neither it nor a routine in it is there.

export type TalkTeam = { id: string; name: string };

export function talkRoutineRules(deps: {
  authorization: ReadingPolicy;
  teamTalk: TeamTalkReadStore["teamTalk"];
  isGuest(caller: Caller, agentId: string): Promise<boolean>;
}) {
  const { authorization } = deps;

  const work = (agentId: string) =>
    ({ kind: "session", id: null, agent_id: agentId }) as const;

  /** The team whose talk the person is in now; null for one in none. */
  const teamOf = async (
    caller: Caller,
    agentId: string,
    userId: string | null,
  ): Promise<TalkTeam | null> => {
    if (userId === null) return null;
    const talk = await deps.teamTalk({
      workspaceId: caller.ownerId,
      agentId,
      userId,
    });
    return talk?.inside && !(await deps.isGuest(caller, agentId))
      ? talk.team
      : null;
  };

  return {
    teamOf,

    /**
     * The talk of the team `teamId` with the agent, as the place of a routine
     * the person puts there. One they are not in answers as one that is not.
     */
    async placeIn(
      caller: Caller,
      agentId: string,
      teamId: string,
      userId: string | null,
    ): Promise<TalkRoutinePlace> {
      const team = await teamOf(caller, agentId, userId);
      if (userId === null || team?.id !== teamId.toLowerCase()) {
        throw NOT_FOUND();
      }
      await requirePermitted(
        authorization,
        caller,
        "session.submit",
        work(agentId),
      );
      return {
        installationId: null,
        channelId: null,
        threadTs: null,
        talk: { teamId: team.id, byUserId: userId },
      };
    },

    /** Only a task runs in a talk: a look-around proposes in its channel. */
    requireTask(routine: Pick<RoutineRecord, "kind">) {
      if (routine.kind !== "task") {
        throw badRequest(
          "look_around_in_talk",
          "A look-around routine is made in a Slack channel",
        );
      }
    },

    /** What the caller does to routines there, asked once for a list. */
    async allowedIn(
      caller: Caller,
      agentId: string,
      userId: string | null,
      can: { resume: boolean; pause: boolean; manage: boolean; read: boolean },
    ) {
      const team = await teamOf(caller, agentId, userId);
      const submits =
        team !== null &&
        (await wouldAllow(
          authorization,
          caller,
          "session.submit",
          work(agentId),
        ));
      return (
        routine: TalkRoutineRecord,
        { maker, earlier }: { maker: boolean; earlier: boolean },
      ) => {
        const ended = routine.state === "ended";
        const resume =
          !ended &&
          team !== null &&
          (can.resume ||
            (team.id === routine.talk.teamId && submits && maker && !earlier));
        const edit = can.read && resume;
        return {
          pause: !ended && (can.pause || maker || submits),
          resume,
          delete: can.manage || maker,
          save_instructions: edit,
          edit,
        };
      };
    },

    /**
     * Who turns one on again, edits it or runs it: someone in the agent's
     * talk now who may turn on its routines, or its maker while the talk it
     * is in is open to them. `closed`: it is in an earlier team's talk.
     */
    async requireToResume(
      caller: Caller,
      routine: TalkRoutineRecord,
      team: RoutineTeam,
      userId: string | null,
    ): Promise<{ right: RoutineRight; closed: boolean }> {
      const { agentId, talk } = routine;
      const now = await teamOf(caller, agentId, userId);
      if (now === null) throw NOT_FOUND();
      const closed = now.id !== talk.teamId;
      const agent = { kind: "agent", id: agentId } as const;
      if (
        !closed &&
        userId === routine.createdByUserId &&
        !team.madeForEarlier &&
        !(await wouldAllow(authorization, caller, "routine.resume", agent))
      ) {
        await requirePermitted(
          authorization,
          caller,
          "session.submit",
          work(agentId),
        );
        return { right: "session.submit", closed };
      }
      await requirePermitted(authorization, caller, "routine.resume", agent);
      return { right: "routine.resume", closed };
    },
  };
}

/** A routine of an earlier team's talk goes on only where someone says. */
export const PLACE_NEEDED = () =>
  new SessionServiceError(
    "REVISION_CONFLICT",
    "Another team manages the agent now: choose where the routine's results go",
    undefined,
    { reason_code: "routine_place_needed" },
  );
