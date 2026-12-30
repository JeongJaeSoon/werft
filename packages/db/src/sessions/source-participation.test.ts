import { describe, expect, test } from "bun:test";
import { conversationSessionSourceParticipation } from "../conversations/index.ts";
import * as bound from "../index.ts";
import type { Database } from "../queries.ts";
import { createPostgresSchedulerStore } from "../scheduler/scheduler-store.ts";
import { createPostgresSessionControl } from "./control-unit-of-work.ts";
import { createPostgresTurnInterrupts } from "./interrupt-control.ts";
import type { ContinuationSources } from "./parked-group.ts";
import { createPostgresPendingRequests } from "./pending-requests.ts";
import { createPostgresSessionReader } from "./postgres-unit-of-work.ts";
import type { DenialSources } from "./request-denial.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";
import type { WorkerSources } from "./worker-sources.ts";
import { createPostgresWorkerUnitOfWork } from "./worker-unit-of-work.ts";

// A database no factory may touch while it refuses: any statement throws.
const untouched = new Proxy({} as Database, {
  get() {
    throw new Error("a statement was sent");
  },
});
const NEEDS = "the session runtime needs its surface's part in sources";
type Part = SessionSourceParticipation & ContinuationSources & DenialSources;
const none = undefined as unknown as Part;
// A part missing one function stands for one put together by hand.
const { directSourceDeletedAt: _d, ...withoutDeletedAt } =
  conversationSessionSourceParticipation;
const partial = withoutDeletedAt as unknown as Part;

describe("a session factory without the surface's part in sources", () => {
  test("the reads, the pending requests, the interrupts, the worker's side and the scheduler refuse before any statement", () => {
    for (const part of [none, partial]) {
      expect(() => createPostgresSessionReader(untouched, part)).toThrow(NEEDS);
      expect(() =>
        createPostgresPendingRequests(untouched, part as never),
      ).toThrow(NEEDS);
    }
    const { withheldTurns: _w, ...withoutWithheld } = {
      ...conversationSessionSourceParticipation,
      handingSessionStopped: () => {},
      remindersStopped: () => {},
      withheldTurns: null,
    };
    expect(() =>
      createPostgresPendingRequests(untouched, withoutWithheld as never),
    ).toThrow("which turns' files are withheld");
    expect(() =>
      createPostgresTurnInterrupts(untouched, none as never),
    ).toThrow(NEEDS);
    // The worker's side also judges a turn's memory access on its place.
    const withoutPlace =
      conversationSessionSourceParticipation as unknown as WorkerSources;
    for (const part of [none as unknown as WorkerSources, withoutPlace]) {
      expect(() => createPostgresWorkerUnitOfWork(untouched, part)).toThrow(
        NEEDS,
      );
      expect(() =>
        createPostgresSchedulerStore(untouched, part, {
          connectForLock: () => {
            throw new Error("no lock");
          },
        } as unknown as Parameters<typeof createPostgresSchedulerStore>[2]),
      ).toThrow(NEEDS);
    }
  });

  test("the worker's side and the scheduler refuse sources without the routines' part, which judges a cut-off turn's routine", () => {
    const { routineOn: _r, ...withoutRoutines } = {
      ...conversationSessionSourceParticipation,
      place: async () => null,
      routineOn: async () => true,
      routineRunTokensDue: async () => () => false,
    };
    const part = withoutRoutines as unknown as WorkerSources;
    const ROUTINES = "the session runtime needs the routines' part in sources";
    expect(() => createPostgresWorkerUnitOfWork(untouched, part)).toThrow(
      ROUTINES,
    );
    expect(() =>
      createPostgresSchedulerStore(untouched, part, {
        connectForLock: () => {
          throw new Error("no lock");
        },
      } as unknown as Parameters<typeof createPostgresSchedulerStore>[2]),
    ).toThrow(ROUTINES);
    // The factories @werft-ai/db exports are given it.
    expect(() =>
      bound.createPostgresSchedulerStore(untouched, {
        connectForLock: () => {
          throw new Error("no lock");
        },
      } as unknown as Parameters<typeof bound.createPostgresSchedulerStore>[1]),
    ).not.toThrow();
  });

  test("the worker's side and the scheduler refuse sources without the routines' part that pauses a run past its routine's tokens", () => {
    const { routineRunTokensDue: _t, ...withoutRunTokens } = {
      ...conversationSessionSourceParticipation,
      place: async () => null,
      routineOn: async () => true,
      routineRunTokensDue: async () => () => false,
    };
    const part = withoutRunTokens as unknown as WorkerSources;
    const ROUTINES = "the session runtime needs the routines' part in sources";
    expect(() => createPostgresWorkerUnitOfWork(untouched, part)).toThrow(
      ROUTINES,
    );
    expect(() =>
      createPostgresSchedulerStore(untouched, part, {
        connectForLock: () => {
          throw new Error("no lock");
        },
      } as unknown as Parameters<typeof createPostgresSchedulerStore>[2]),
    ).toThrow(ROUTINES);
    // With it, the same part goes in.
    expect(() =>
      createPostgresWorkerUnitOfWork(untouched, {
        ...part,
        routineRunTokensDue: async () => () => false,
      }),
    ).not.toThrow();
  });

  test("the owner's controls refuse a part that holds a session but stores no carried-on turn", () => {
    expect(() =>
      createPostgresSessionControl(untouched, {
        sessionHeld: async () => false,
      } as unknown as Parameters<typeof createPostgresSessionControl>[1]),
    ).toThrow("the controls need the part of the surface that holds a session");
  });

  test("the factories @werft-ai/db exports are given the part, and take no statement to be made", () => {
    expect(() => bound.createPostgresSessionReader(untouched)).not.toThrow();
    expect(() => bound.createPostgresPendingRequests(untouched)).not.toThrow();
    expect(() => bound.createPostgresTurnInterrupts(untouched)).not.toThrow();
    expect(() => bound.createPostgresWorkerUnitOfWork(untouched)).not.toThrow();
    expect(() => bound.createPostgresSessionControl(untouched)).not.toThrow();
  });
});
