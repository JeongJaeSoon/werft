import type {
  PersonRoutineRead,
  PersonRoutineStore,
  RoutinePerson,
} from "./person-routine-store.ts";
import type { RoutineAudit } from "./routine-store.ts";

/** The person whose own message the running turn answers. */
export type AskingPerson = {
  person: RoutinePerson;
  /** Their routines, in the call's own transaction. */
  store: PersonRoutineStore;
  /** The audit of one change they asked for. */
  audit(): RoutineAudit;
};

/** Whose routines a call from the assistant's session is about. */
export interface AssistantRoutineCalls {
  availableTo(sessionId: string): Promise<boolean>;
  /** Those of the person the session is for; none in any other session. */
  ofSession(sessionId: string): Promise<PersonRoutineRead[]>;
  /**
   * `make` for the person who asked for the attempt's running turn
   * themselves, in one transaction. Null, with nothing made, when nobody
   * did: a routine's run, a turn a wait woke, an attempt that lost its
   * session.
   */
  asked<T>(
    call: { sessionId: string; attemptId: string },
    make: (asking: AskingPerson) => Promise<T>,
  ): Promise<T | null>;
}
