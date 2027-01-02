import { isDeepStrictEqual } from "node:util";
import {
  normalizeSessionTitle,
  type Routine,
  type RoutineCardPress,
  type RoutineSchedule,
  type RoutineScheduleInput,
} from "@werft-ai/contracts";
import {
  type Caller,
  NOT_FOUND,
  reasonCodeOf,
  SessionServiceError,
} from "../access-control/index.ts";
import {
  type RoutineAsked,
  type RoutineCard,
  type RoutineCardAsk,
  type RoutineCardChanges,
  RoutineCardMovedError,
  type RoutineCardStore,
  type RoutineCardTarget,
  type RoutineWords,
  routineCardAfter,
} from "./ports/routine-card-store.ts";
import type { RoutineStore } from "./ports/routine-store.ts";
import { readRoutineSchedule } from "./routine-schedule.ts";
import type { RoutineService } from "./routine-service.ts";

/** What a person asks an agent to do to a routine, in words. */
export type RoutineRequest = Pick<RoutineCardAsk, "place"> &
  (
    | {
        act: "make";
        agentId: string;
        words: Omit<RoutineWords, "schedule" | "timeZone"> & {
          schedule: Routine["schedule"];
          timeZone: string;
        };
        target: RoutineCardTarget;
      }
    | {
        act: "change";
        routineId: string;
        changes: Partial<
          Pick<RoutineWords, "name" | "instructions"> & {
            schedule: Routine["schedule"];
            timeZone: string;
            /** Its results go to the agent's talk with this team from then on. */
            talkTeamId: string;
          }
        >;
      }
    | { act: "stop" | "run_now" | "resume"; routineId: string }
  );

/** Why nothing was put up or done for a request. */
export type RoutineRequestRefusal =
  /** The person may not: not what the console lets them do. */
  | "no_right"
  /** They may, were they known to be in its private channel. */
  | "not_channel_member"
  | "not_found"
  | "already_stopped"
  | "already_on"
  /** Its one run is past, or the new times never come. */
  | "no_run_left"
  | "bad_time"
  /** The change asked for is how it is already. */
  | "nothing_to_change"
  /** A run of it is open, or none may open now. */
  | "running"
  | "not_runnable"
  /** It was in the talk of a team that manages the agent no more. */
  | "place_needed"
  /** It may say what a package update does, where a guest reads it. */
  | "holds_update"
  | "unavailable";

const asWritten = (schedule: RoutineSchedule | Routine["schedule"]) =>
  schedule as RoutineScheduleInput;

const placeOf = (target: RoutineCardTarget) =>
  "talkTeamId" in target
    ? { talk_team_id: target.talkTeamId }
    : { binding_id: target.bindingId };

/** What the console refused the person with; anything else is thrown on. */
export const routineRefusalOf = (error: unknown): RoutineRequestRefusal => {
  if (!(error instanceof SessionServiceError)) throw error;
  const reason = reasonCodeOf(error.details);
  if (reason === "not_channel_member") return "not_channel_member";
  if (reason === "no_run_left") return "no_run_left";
  if (reason === "bad_time_zone" || reason === "bad_date") return "bad_time";
  if (reason === "previous_run_open") return "running";
  switch (error.code) {
    case "FORBIDDEN":
      return "no_right";
    case "NOT_FOUND":
      return "not_found";
    case "BAD_REQUEST":
      return "bad_time";
    case "AGENT_NOT_RUNNABLE":
      return "not_runnable";
    default:
      return "unavailable";
  }
};

/**
 * What an agent does to a routine for a person who asked in words. A card
 * goes up only for someone the console would let do it, and whoever presses
 * it is judged there again, by the console's own rules and through its own
 * calls: neither the card nor who asked for it gives anyone a right. Ask only
 * of a routine the place was told of: why it is refused says that it is there.
 */
export function createRoutineCards(deps: {
  cards: RoutineCardStore;
  routines: Pick<RoutineStore, "find">;
  /** The console's routines, saving through the store given. */
  consoleOver(store: RoutineStore): RoutineService;
  console: Pick<RoutineService, "get" | "preview">;
}) {
  const { cards } = deps;

  /** The routine, if the person may do `act` to it; else why not. */
  async function judged(
    caller: Caller,
    routineId: string,
    act: Exclude<RoutineCardAsk["act"], "make">,
  ) {
    const record = await deps.routines.find(caller.ownerId, routineId);
    if (record === null || record.state === "deleted") return null;
    // Whoever made it stops it, though they no longer see its agent.
    const userId = caller.actor?.userId ?? null;
    if (
      act === "stop" &&
      userId !== null &&
      userId === record.createdByUserId
    ) {
      return record.state === "on" ? record : "already_stopped";
    }
    const got = await deps.console
      .get(caller, routineId, { limit: 1 })
      .catch((error: unknown) => {
        // They were told of it where they asked: what they may not see is its
        // agent.
        if (routineRefusalOf(error) === "not_found") return null;
        throw error;
      });
    if (got === null) return "no_right";
    const { allowed, state } = got.routine;
    const can = act === "stop" ? "pause" : act === "resume" ? act : "edit";
    if (allowed?.[can] !== true) {
      return can !== "pause" && allowed?.outside_channel?.includes(can)
        ? "not_channel_member"
        : "no_right";
    }
    if (state === "ended") return "no_run_left";
    if (act === "stop" && state === "paused") return "already_stopped";
    if (act === "resume") {
      if (state === "on") return "already_on";
      if (got.routine.talk?.team === null) return "place_needed";
    }
    return record;
  }

  /**
   * Judges where results are to go as a routine made there is. A talk that is
   * not theirs is refused as one they may not use, there or not.
   */
  async function previewed(
    caller: Caller,
    agentId: string,
    target: RoutineCardTarget,
    times: {
      schedule: RoutineSchedule | Routine["schedule"];
      timeZone: string;
    },
  ) {
    try {
      await deps.console.preview(caller, agentId, {
        ...placeOf(target),
        schedule: asWritten(times.schedule),
        time_zone: times.timeZone,
      });
      return null;
    } catch (error) {
      const reason = routineRefusalOf(error);
      return "talkTeamId" in target && reason === "not_found"
        ? "no_right"
        : reason;
    }
  }

  /** Whether the console lets the person make one in the agent's talk with its team. */
  const makesInTalk = async (
    caller: Caller,
    agentId: string,
    talkTeamId: string | null,
    times: Parameters<typeof previewed>[3],
  ): Promise<boolean> =>
    talkTeamId !== null &&
    (await previewed(
      caller,
      agentId,
      { talkTeamId, runTokenMax: null },
      times,
    )) === null;

  /** Puts up what was asked for as a card; nothing else changes. */
  async function offer(
    caller: Caller,
    request: RoutineRequest,
  ): Promise<
    | { outcome: "shown"; edited: boolean; card: RoutineCard }
    | { outcome: "refused"; reason: RoutineRequestRefusal }
  > {
    const refused = (reason: RoutineRequestRefusal) =>
      ({ outcome: "refused", reason }) as const;
    const shown = async (ask: RoutineCardAsk) =>
      ({ outcome: "shown", ...(await cards.put(ask)) }) as const;
    const { place } = request;
    const { ownerId: workspaceId } = caller;
    try {
      if (request.act === "make") {
        const { agentId, words, target } = request;
        const kept = await previewed(caller, agentId, target, words);
        if (kept !== null) return refused(kept);
        const read = readRoutineSchedule(words.schedule, words.timeZone);
        if ("problem" in read) return refused("bad_time");
        if (await cards.holdsUpdate(place)) return refused("holds_update");
        return await shown({
          workspaceId,
          agentId,
          place,
          act: "make",
          words: {
            name: normalizeSessionTitle(words.name),
            instructions: words.instructions,
            ...read,
          },
          target,
        });
      }
      const routine = await judged(caller, request.routineId, request.act);
      if (routine === null) return refused("not_found");
      if (typeof routine === "string") return refused(routine);
      const card = { workspaceId, agentId: routine.agentId, place, routine };
      if (request.act !== "change") {
        return await shown({ ...card, act: request.act });
      }
      const { instructions, schedule, timeZone, talkTeamId } = request.changes;
      const name =
        request.changes.name && normalizeSessionTitle(request.changes.name);
      const read = readRoutineSchedule(
        schedule ?? asWritten(routine.schedule),
        timeZone ?? routine.timeZone,
      );
      if ("problem" in read) return refused("bad_time");
      const moves =
        talkTeamId !== undefined && talkTeamId !== routine.talk?.teamId;
      if (moves) {
        if (routine.kind !== "task") return refused("no_right");
        const kept = await previewed(
          caller,
          routine.agentId,
          { talkTeamId, runTokenMax: null },
          read,
        );
        if (kept !== null) return refused(kept);
      }
      const changes: RoutineCardChanges = {
        ...(moves && { talkTeamId }),
        ...(name && name !== routine.name && { name }),
        ...(instructions !== undefined &&
          instructions !== routine.instructions && { instructions }),
        ...(!isDeepStrictEqual(read.schedule, routine.schedule) && {
          schedule: read.schedule,
        }),
        ...(read.timeZone !== routine.timeZone && { timeZone: read.timeZone }),
      };
      if (Object.keys(changes).length === 0) {
        return refused("nothing_to_change");
      }
      if (
        (changes.name !== undefined || changes.instructions !== undefined) &&
        !routine.closedToGuests &&
        (await cards.holdsUpdate(place))
      ) {
        return refused("holds_update");
      }
      return await shown({ ...card, act: "change", changes });
    } catch (error) {
      return refused(routineRefusalOf(error));
    }
  }

  /** Does it at once, for the one person who said so in their own words. */
  async function doNow(
    caller: Caller,
    act: "stop" | "run_now",
    routineId: string,
    asked: Pick<RoutineAsked, "agentId" | "place">,
  ): Promise<
    { outcome: "done" } | { outcome: "refused"; reason: RoutineRequestRefusal }
  > {
    try {
      const routine = await judged(caller, routineId, act);
      if (routine === null) return { outcome: "refused", reason: "not_found" };
      if (typeof routine === "string") {
        return { outcome: "refused", reason: routine };
      }
      const service = deps.consoleOver(
        cards.routinesAsked({ how: "said", ...asked }),
      );
      if (act === "run_now") await service.runNow(caller, routineId);
      else await service.pause(caller, routineId);
      return { outcome: "done" };
    } catch (error) {
      return { outcome: "refused", reason: routineRefusalOf(error) };
    }
  }

  /**
   * Has the console do what the card says, as whoever presses it; what it says
   * of a routine on again that posts nothing in its channel.
   */
  async function act(
    caller: Caller,
    card: RoutineCard,
    service: RoutineService,
  ): Promise<{ unposted?: true | undefined } | undefined> {
    const after = routineCardAfter(card);
    if (card.act === "make") {
      const { target } = card;
      if (target === null) throw new Error("routine card: nowhere to make it");
      await service.create(caller, card.agentId, {
        idempotencyKey: `routine-card:${card.id}`,
        body: {
          ...placeOf(target),
          name: after.name,
          instructions: after.instructions,
          schedule: asWritten(after.schedule),
          time_zone: after.timeZone,
          thread_ts: "talkTeamId" in target ? null : target.threadTs,
          run_token_max: target.runTokenMax,
          kind: "task",
          sources: null,
        },
      });
      return;
    }
    const { routineId, revision } = card;
    if (routineId === null || revision === null) {
      throw new Error("routine card: no routine");
    }
    switch (card.act) {
      case "change":
        await service.edit(caller, routineId, {
          name: after.name,
          instructions: after.instructions,
          schedule: asWritten(after.schedule),
          time_zone: after.timeZone,
          ...(card.changes.talkTeamId !== undefined && {
            talk_team_id: card.changes.talkTeamId,
          }),
          revision,
        });
        return;
      case "stop":
        await service.pause(caller, routineId);
        return;
      case "resume":
        return service.resume(caller, routineId);
      case "run_now":
        await service.runNow(caller, routineId);
    }
  }

  const held = async (workspaceId: string, cardId: string) => {
    const card = await cards.find(workspaceId, cardId);
    if (card === null) throw NOT_FOUND();
    return card;
  };

  /**
   * Presses the card as it was shown, `version`. What the console refuses the
   * presser is thrown as it is thrown there, and the card stays.
   */
  async function press(
    caller: Caller,
    cardId: string,
    version: number,
  ): Promise<{
    outcome: RoutineCardPress;
    card: RoutineCard;
    unposted?: true;
  }> {
    const card = await held(caller.ownerId, cardId);
    const userId = caller.actor?.userId ?? null;
    if (userId === null) throw NOT_FOUND();
    if (card.state !== "open") return { outcome: "over", card };
    if (card.version !== version) return { outcome: "changed", card };
    const store = cards.routinesAsked(
      { how: "button", agentId: card.agentId, place: card.place, cardId },
      { card, userId },
    );
    try {
      const did = await act(caller, card, deps.consoleOver(store));
      return {
        outcome: "done",
        card: await held(caller.ownerId, cardId),
        ...(did?.unposted && { unposted: true }),
      };
    } catch (error) {
      if (error instanceof RoutineCardMovedError) {
        const now = await held(caller.ownerId, cardId);
        if (error.now === "over") return { outcome: "over", card: now };
        return {
          outcome: "changed",
          card: now.version === version ? await shownAnew(now) : now,
        };
      }
      if (
        error instanceof SessionServiceError &&
        reasonCodeOf(error.details) === "routine_changed"
      ) {
        return { outcome: "changed", card: await shownAnew(card) };
      }
      throw error;
    }
  }

  async function shownAnew(card: RoutineCard): Promise<RoutineCard> {
    if (card.routineId === null) return card;
    const routine = await deps.routines.find(card.workspaceId, card.routineId);
    if (routine === null || routine.state === "deleted") throw NOT_FOUND();
    return cards.refresh(card, routine);
  }

  return { makesInTalk, offer, doNow, press };
}

export type RoutineCards = ReturnType<typeof createRoutineCards>;
