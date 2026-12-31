import type {
  PersonRoutinePausedReason,
  PersonRoutineRunReason,
  PersonRoutineState,
  RequesterAuth,
  RoutineSchedule,
  RoutineTimeZone,
  SessionId,
  TurnStatus,
  UserId,
} from "@werft-ai/contracts";
import type { WordsField } from "../hidden-words.ts";
import type { RoutineTick } from "../routine-tick.ts";
import type {
  RoutineAudit,
  RoutineRunState,
  RoutineSkipCount,
} from "./routine-store.ts";

// Times are epoch ms, read on the database's clock.

/** One person with the assistant: whose routines a read or a change is of. */
export type RoutinePerson = {
  workspaceId: string;
  agentId: string;
  userId: UserId;
};

export type PersonRoutineRecord = RoutinePerson & {
  id: string;
  name: string;
  instructions: string;
  /**
   * They hold a part the person was shown hidden, as in a draft the assistant
   * wrote.
   */
  hiddenFromWriter: boolean;
  /** As `hiddenFromWriter`, of the name. */
  nameHiddenFromWriter: boolean;
  schedule: RoutineSchedule;
  timeZone: RoutineTimeZone;
  state: PersonRoutineState;
  pausedReason: PersonRoutinePausedReason | null;
  /** Null on a draft, and once no run is left. */
  nextRunAt: number | null;
  consecutiveMisses: number;
  /** The routine a draft takes the place of once it is started. */
  replacesId: string | null;
  /** Counts the saves of its name, instructions and schedule. */
  revision: number;
  createdAt: number;
};

export type PersonRoutineRunRecord = {
  id: string;
  routineId: string;
  scheduledAt: number;
  state: RoutineRunState;
  /** Set on every `skipped` and `failed` run. */
  reason: PersonRoutineRunReason | null;
  /** Scheduled times a `server_down` record covers; 0 on every other row. */
  missedCount: number;
  sessionId: SessionId | null;
  endedAt: number | null;
};

/** What a person writes of a routine. */
export type PersonRoutineWords = Pick<
  PersonRoutineRecord,
  | "name"
  | "nameHiddenFromWriter"
  | "instructions"
  | "hiddenFromWriter"
  | "schedule"
  | "timeZone"
>;

/** A routine as its person reads it, with its latest run. */
export type PersonRoutineRead = {
  routine: PersonRoutineRecord;
  lastRun: PersonRoutineRunRecord | null;
};

/** What the scheduler holds of a routine whose time has come: no words. */
export type DuePersonRoutine = RoutinePerson & { id: string };

/** A run still `open`, with what opens it and what ends it. */
export type OpenPersonRoutineRun = {
  routine: PersonRoutineRecord;
  /** Null once the routine has none, which no run opens without. */
  askedOn: RequesterAuth | null;
  run: PersonRoutineRunRecord;
  /**
   * The statuses of the run's own turn and those that carried it on, oldest
   * first; empty with no session. What the person writes in the run's thread
   * is not among them.
   */
  turns: TurnStatus[];
};

/** What refused a change of a routine. */
export type PersonRoutineRefusal =
  /** The person has no such routine. */
  | "not_found"
  /** Another save came first. */
  | "moved"
  /** Its state takes no such change. */
  | "state"
  /** The one asking is not signed in themselves, so the words are nobody's. */
  | "not_in_person";

export type PersonRoutineChange =
  | { routine: PersonRoutineRecord; receiptId: string | null }
  | { refused: PersonRoutineRefusal };

export interface PersonRoutineStore {
  /**
   * The one way a routine's name and instructions are read for someone: the
   * person's own, not deleted, newest first. Nobody else's are named.
   */
  ofPerson(person: RoutinePerson): Promise<PersonRoutineRead[]>;
  /** One of them; null for another's, as for one never there. */
  find(
    person: RoutinePerson,
    routineId: string,
  ): Promise<PersonRoutineRead | null>;
  /**
   * Makes a routine its person wrote, `on` from `nextRunAt`. Once per id: the
   * same id again answers the routine as it is.
   */
  create(
    person: RoutinePerson,
    input: PersonRoutineWords & { id: string; nextRunAt: number | null },
    audit: RoutineAudit,
  ): Promise<PersonRoutineChange>;
  /**
   * Keeps what the assistant wrote as a draft, which no pass runs. It goes with
   * the messages it came of, and with those of the draft it is written over.
   */
  draft(
    person: RoutinePerson,
    input: PersonRoutineWords & {
      id: string;
      replacesId: string | null;
      overId?: string | null;
    },
  ): Promise<PersonRoutineRecord>;
  /**
   * Starts a draft as `revision` shows it, or turns a paused one on again.
   * The instructions are the person's word from then on; the routine a draft
   * takes the place of is deleted with it.
   */
  start(
    person: RoutinePerson,
    routineId: string,
    from: { revision: number; nextRunAt: number },
    audit: RoutineAudit,
  ): Promise<PersonRoutineChange>;
  /** Saves what the person wrote over what it was. */
  save(
    person: RoutinePerson,
    routineId: string,
    save: PersonRoutineWords & { revision: number; nextRunAt: number | null },
    audit: RoutineAudit,
  ): Promise<PersonRoutineChange>;
  /** Keeps that a save was refused as `RoutineStore.saveRefused` does. */
  saveRefused(
    person: RoutinePerson,
    routineId: string,
    uncovered: readonly WordsField[],
    audit: RoutineAudit,
  ): Promise<void>;
  /** Changes when it runs and nothing it says. */
  reschedule(
    person: RoutinePerson,
    routineId: string,
    times: Pick<PersonRoutineRecord, "schedule" | "timeZone" | "nextRunAt">,
    audit: RoutineAudit,
  ): Promise<PersonRoutineChange>;
  pause(
    person: RoutinePerson,
    routineId: string,
    audit: RoutineAudit,
  ): Promise<PersonRoutineChange>;
  remove(
    person: RoutinePerson,
    routineId: string,
    audit: RoutineAudit,
  ): Promise<PersonRoutineChange>;

  /** The routines whose next time has come, earliest first. */
  due(limit: number): Promise<DuePersonRoutine[]>;
  /**
   * Holds the routine if it is still due and no other pass holds it, and in
   * the same transaction records what `decide` says: at most one run per
   * scheduled time, the next time, and the misses in a row with the stop they
   * call for. Null when it is not due any more.
   */
  claim(
    routineId: string,
    decide: (claimed: {
      routine: PersonRoutineRecord;
      nowMs: number;
      previousRunOpen: boolean;
    }) => RoutineTick,
  ): Promise<{ run: PersonRoutineRunRecord | null } | null>;
  /** Stops it, as its person cannot use the assistant now. */
  pauseUnable(routineId: string): Promise<void>;
  openRuns(
    limit: number,
    after?: PersonRoutineRunRecord,
  ): Promise<OpenPersonRoutineRun[]>;
  /** What did not run between the last run that opened and this one. */
  skipsBefore(run: PersonRoutineRunRecord): Promise<RoutineSkipCount[]>;
  /** Notes the session an open run works in, once. */
  attachSession(runId: string, sessionId: SessionId): Promise<void>;
  /**
   * Ends an open run and counts it. One that failed or was skipped keeps
   * `reason`; the routine is paused once enough in a row did.
   */
  finishRun(
    runId: string,
    end:
      | { state: "ended" }
      | { state: "failed" | "skipped"; reason: PersonRoutineRunReason },
  ): Promise<void>;
  /** Whether a budget refused a model call of the run's session. */
  budgetRefused(sessionId: SessionId): Promise<boolean>;
}
