import {
  createPersonRoutineRequestSchema,
  normalizeSessionTitle,
} from "@werft-ai/contracts";
import type { CheckedForWorkspace } from "@werft-ai/system";
import {
  routineNameFor,
  SessionServiceError,
} from "../access-control/index.ts";
import type {
  OwnRoutine,
  OwnRoutineChange,
  OwnRoutines,
} from "../extensions/ports/own-routines.ts";
import { hiddenWords, type WordsField } from "./hidden-words.ts";
import type {
  AskingPerson,
  AssistantRoutineCalls,
} from "./ports/assistant-routine-calls.ts";
import type {
  PersonRoutineChange,
  PersonRoutineRecord,
} from "./ports/person-routine-store.ts";
import { routineScheduleText } from "./routine-schedule.ts";
import { nextRunOf, STATE_REFUSED, scheduleOf } from "./routine-times.ts";

const viewOf = (routine: PersonRoutineRecord, name: string): OwnRoutine => ({
  id: routine.id,
  name,
  instructions: routine.instructions,
  runs: `${routineScheduleText(routine.schedule)} (${routine.timeZone})`,
  state: routine.state,
  next_run_at:
    routine.state !== "on" || routine.nextRunAt === null
      ? null
      : new Date(routine.nextRunAt).toISOString(),
});

const UNKNOWN_MARK =
  "The name or the instructions hold a mark that stands where a value is hidden. Read the routine again and keep that part as it is there, or have the person edit the routine themselves";

const wordsSchema = createPersonRoutineRequestSchema.omit({ id: true });

/**
 * What the assistant may do with its person's routines: read them, write
 * drafts, and change when they run. Words it wrote never run before their
 * person started them, so it neither starts a routine nor edits one that is
 * on.
 */
export function createAssistantRoutines(deps: {
  calls: AssistantRoutineCalls;
  /** Null where the installation has no address of its own set. */
  consoleOrigin?: string | null;
  /** What the workspace's masking rules hide of what the assistant writes. */
  checked?: CheckedForWorkspace;
  now?: () => number;
}): OwnRoutines {
  const now = deps.now ?? Date.now;
  const hidden = hiddenWords(deps.checked);
  // The name as any agent is told a routine's: the marks in it are its hidden
  // parts', which a draft that repeats them keeps.
  const told = async (routine: PersonRoutineRecord) =>
    viewOf(
      routine,
      await routineNameFor(
        deps.checked,
        routine.workspaceId,
        { name: routine.name, nameShownTo: null },
        null,
      ),
    );
  const changeOf = async (
    change: PersonRoutineChange,
  ): Promise<OwnRoutineChange> =>
    "routine" in change
      ? { outcome: "done", routine: await told(change.routine) }
      : change.refused === "not_found"
        ? { outcome: "not_found" }
        : { outcome: "refused", message: STATE_REFUSED };
  const startAt = (agentId: string) =>
    deps.consoleOrigin
      ? {
          startAt: new URL(
            `/dm/${agentId}?view=routines`,
            deps.consoleOrigin,
          ).toString(),
        }
      : {};

  /** One change in a turn the person asked for; what the schedule refuses is said. */
  async function changing(
    call: Parameters<AssistantRoutineCalls["asked"]>[0],
    make: (asking: AskingPerson) => Promise<OwnRoutineChange>,
  ): Promise<OwnRoutineChange> {
    try {
      return (await deps.calls.asked(call, make)) ?? { outcome: "not_asked" };
    } catch (error) {
      if (
        error instanceof SessionServiceError &&
        error.code === "BAD_REQUEST"
      ) {
        return { outcome: "refused", message: error.message };
      }
      throw error;
    }
  }

  return {
    availableTo: (sessionId) => deps.calls.availableTo(sessionId),

    list: async (call) =>
      Promise.all(
        (await deps.calls.ofSession(call.sessionId)).map(({ routine }) =>
          told(routine),
        ),
      ),

    draft: (call, words, replaces) =>
      changing(call, async ({ person, store, audit }) => {
        const read = wordsSchema.safeParse(words);
        if (!read.success) {
          const message = read.error.issues[0]?.message ?? "not taken";
          return { outcome: "refused", message };
        }
        const to = scheduleOf(words.schedule, words.time_zone);
        nextRunOf(to, now());
        const own = await store.ofPerson(person);
        const target = own.find(({ routine }) => routine.id === replaces);
        if (replaces !== null && target === undefined) {
          return { outcome: "not_found" };
        }
        // A draft over a draft is for what the first one was for.
        const isDraft = target?.routine.state === "draft";
        const replacesId = isDraft
          ? (target?.routine.replacesId ?? null)
          : replaces;
        const { workspaceId } = person;
        const over = target?.routine;
        const taken = async (field: WordsField, text: string, own: boolean) => {
          const written = over
            ? await hidden.repeated(workspaceId, field, over[field], text)
            : { text };
          return (
            written &&
            hidden.offered(
              workspaceId,
              written.text,
              over && own ? over[field] : null,
            )
          );
        };
        const name = await taken(
          "name",
          normalizeSessionTitle(words.name),
          over?.nameHiddenFromWriter === false,
        );
        const instructions = await taken(
          "instructions",
          words.instructions,
          over?.hiddenFromWriter === false,
        );
        if (name === null || instructions === null) {
          return { outcome: "refused", message: UNKNOWN_MARK };
        }
        const routine = await store.draft(person, {
          ...to,
          id: crypto.randomUUID(),
          name: name.text,
          nameHiddenFromWriter: name.hides,
          instructions: instructions.text,
          hiddenFromWriter: instructions.hides,
          replacesId,
          overId: isDraft ? replaces : null,
        });
        // One draft at a time waits to take a routine's place.
        for (const { routine: earlier } of own) {
          const replaced =
            earlier.state === "draft" &&
            (earlier.id === replaces ||
              (replacesId !== null && earlier.replacesId === replacesId));
          if (replaced) await store.remove(person, earlier.id, audit());
        }
        return {
          outcome: "done",
          routine: await told(routine),
          ...startAt(person.agentId),
        };
      }),

    reschedule: (call, routineId, times) =>
      changing(call, async ({ person, store, audit }) => {
        const to = scheduleOf(times.schedule, times.time_zone);
        const nextRunAt = nextRunOf(to, now());
        return changeOf(
          await store.reschedule(
            person,
            routineId,
            { ...to, nextRunAt },
            audit(),
          ),
        );
      }),

    pause: (call, routineId) =>
      changing(call, async ({ person, store, audit }) =>
        changeOf(await store.pause(person, routineId, audit())),
      ),
  };
}
