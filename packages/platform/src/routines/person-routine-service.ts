import {
  type CreatePersonRoutineRequest,
  type DeletePersonRoutineResponse,
  type EditPersonRoutineRequest,
  type ListPersonRoutinesResponse,
  normalizeSessionTitle,
  type PersonRoutine,
  type PersonRoutineResponse,
  parseUserId,
  type StartPersonRoutineRequest,
} from "@werft-ai/contracts";
import type { CheckedForWorkspace } from "@werft-ai/system";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type { AssistantStore } from "../agents/ports/assistant-store.ts";
import { hiddenWords, type WordsShown } from "./hidden-words.ts";
import type {
  PersonRoutineChange,
  PersonRoutineRead,
  PersonRoutineRecord,
  PersonRoutineRefusal,
  PersonRoutineRunRecord,
  PersonRoutineStore,
  RoutinePerson,
} from "./ports/person-routine-store.ts";
import {
  badRequest,
  nextRunOf,
  STATE_REFUSED,
  scheduleOf,
} from "./routine-times.ts";

const iso = (ms: number) => new Date(ms).toISOString();

const viewOf = (
  routine: PersonRoutineRecord,
  words: WordsShown,
  lastRun: PersonRoutineRunRecord | null,
): PersonRoutine => ({
  id: routine.id,
  ...words,
  schedule: routine.schedule as PersonRoutine["schedule"],
  time_zone: routine.timeZone,
  state: routine.state,
  paused_reason: routine.pausedReason,
  // A paused routine keeps its next time, but will not run then.
  next_run_at:
    routine.state !== "on" || routine.nextRunAt === null
      ? null
      : iso(routine.nextRunAt),
  replaces_id: routine.replacesId,
  revision: routine.revision,
  created_at: iso(routine.createdAt),
  last_run: lastRun && {
    scheduled_at: iso(lastRun.scheduledAt),
    state: lastRun.state,
    reason: lastRun.reason,
    missed_count: lastRun.missedCount,
    session_id: lastRun.sessionId,
  },
});

const refusalOf = (refused: PersonRoutineRefusal): SessionServiceError => {
  switch (refused) {
    case "not_found":
      return NOT_FOUND();
    case "moved":
      return new SessionServiceError(
        "REVISION_CONFLICT",
        "The routine was saved since you read it: read it again",
        undefined,
        { reason_code: "routine_changed" },
      );
    case "state":
      return badRequest("routine_state", STATE_REFUSED);
    case "not_in_person":
      return new SessionServiceError(
        "FORBIDDEN",
        "Only the person themselves, signed in, gives a routine its words",
      );
  }
};

/**
 * The signed-in person's own routines with the assistant. Every read and
 * change is by their id, so another's is none here whoever asks, a workspace
 * owner too. One who may no longer use the assistant still reads, stops and
 * deletes theirs, and neither makes, edits nor starts one.
 */
export function createPersonRoutineService(deps: {
  authorization: AuthorizationPolicy;
  assistants: Pick<AssistantStore, "find">;
  store: PersonRoutineStore;
  /** What the workspace's masking rules hide of what the assistant wrote. */
  checked?: CheckedForWorkspace;
  now?: () => number;
}) {
  const { store } = deps;
  const now = deps.now ?? Date.now;
  const hidden = hiddenWords(deps.checked);

  const ownOf = (routine: PersonRoutineRecord) => ({
    name: !routine.nameHiddenFromWriter,
    instructions: !routine.hiddenFromWriter,
  });

  const shownTo = async ({
    routine,
    lastRun,
  }: PersonRoutineRead): Promise<PersonRoutine> =>
    viewOf(
      routine,
      await hidden.shown(routine.workspaceId, routine, ownOf(routine)),
      lastRun,
    );

  const personOf = async (
    caller: Caller,
    to: "look" | "use",
  ): Promise<RoutinePerson> => {
    // Refuses every key, a member's own too.
    await requirePermitted(deps.authorization, caller, "workspace.read", {
      kind: "workspace",
      id: caller.ownerId,
    });
    const userId = caller.actor?.userId;
    if (!userId) throw ACTOR_INACTIVE();
    const assistant = await deps.assistants.find(caller.ownerId, userId);
    if (assistant === null) throw NOT_FOUND();
    if (to === "use" && !assistant.usable) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "You may not use the assistant of this workspace",
      );
    }
    return {
      workspaceId: caller.ownerId,
      agentId: assistant.agentId,
      userId: parseUserId(userId),
    };
  };

  const auditOf = (caller: Caller) => ({
    principal: caller,
    receiptId: crypto.randomUUID(),
  });

  const answer = async (
    person: RoutinePerson,
    change: PersonRoutineChange,
  ): Promise<PersonRoutineResponse> => {
    if ("refused" in change) throw refusalOf(change.refused);
    const { routine, receiptId } = change;
    const read = await store.find(person, routine.id);
    return {
      routine: await shownTo({ routine, lastRun: read?.lastRun ?? null }),
      receipt_id: receiptId,
    };
  };

  const timesOf = (
    body: Omit<CreatePersonRoutineRequest, "id"> | EditPersonRoutineRequest,
  ) => {
    const times = scheduleOf(body.schedule, body.time_zone);
    return { ...times, nextRunAt: nextRunOf(times, now()) };
  };

  return {
    async list(caller: Caller): Promise<ListPersonRoutinesResponse> {
      const read = await store.ofPerson(await personOf(caller, "look"));
      return {
        routines: await Promise.all(read.map(shownTo)),
      };
    },

    async create(
      caller: Caller,
      body: CreatePersonRoutineRequest,
    ): Promise<PersonRoutineResponse> {
      const person = await personOf(caller, "use");
      return answer(
        person,
        await store.create(
          person,
          {
            ...timesOf(body),
            name: normalizeSessionTitle(body.name),
            nameHiddenFromWriter: false,
            instructions: body.instructions,
            hiddenFromWriter: false,
            id: body.id,
          },
          auditOf(caller),
        ),
      );
    },

    async edit(
      caller: Caller,
      routineId: string,
      body: EditPersonRoutineRequest,
    ): Promise<PersonRoutineResponse> {
      const person = await personOf(caller, "use");
      const times = timesOf(body);
      const read = await store.find(person, routineId);
      if (read === null) throw NOT_FOUND();
      const { routine } = read;
      const { revision } = routine;
      if (body.revision !== revision) throw refusalOf("moved");
      const { name, instructions } = await hidden.kept(
        person.workspaceId,
        routine,
        ownOf(routine),
        body,
        (uncovered) =>
          store.saveRefused(person, routineId, uncovered, auditOf(caller)),
      );
      return answer(
        person,
        await store.save(
          person,
          routineId,
          {
            ...times,
            name: name.text,
            nameHiddenFromWriter: name.hides,
            instructions: instructions.text,
            hiddenFromWriter: instructions.hides,
            revision,
          },
          auditOf(caller),
        ),
      );
    },

    /** Starts a draft as the caller read it, or turns a stopped one on. */
    async start(
      caller: Caller,
      routineId: string,
      { revision }: StartPersonRoutineRequest,
    ): Promise<PersonRoutineResponse> {
      const person = await personOf(caller, "use");
      const read = await store.find(person, routineId);
      if (read === null) throw NOT_FOUND();
      return answer(
        person,
        await store.start(
          person,
          routineId,
          { revision, nextRunAt: nextRunOf(read.routine, now()) },
          auditOf(caller),
        ),
      );
    },

    async pause(
      caller: Caller,
      routineId: string,
    ): Promise<PersonRoutineResponse> {
      const person = await personOf(caller, "look");
      return answer(
        person,
        await store.pause(person, routineId, auditOf(caller)),
      );
    },

    async remove(
      caller: Caller,
      routineId: string,
    ): Promise<DeletePersonRoutineResponse> {
      const person = await personOf(caller, "look");
      const removed = await store.remove(person, routineId, auditOf(caller));
      if ("refused" in removed) throw refusalOf(removed.refused);
      return { receipt_id: removed.receiptId };
    },
  };
}

export type PersonRoutineService = ReturnType<
  typeof createPersonRoutineService
>;
