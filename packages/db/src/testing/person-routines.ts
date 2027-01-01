// Test fixtures only: the routines a person of a DM world sets, signed in on
// the web, over the real store.
import { randomUUID } from "node:crypto";
import { parseUserId, webSessionIdSchema } from "@werft-ai/contracts";
import type {
  PersonRoutineWords,
  RoutineCreateAudit,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { createPostgresPersonRoutineStore } from "../routines/person-routine-store.ts";
import type { dmTalkWorld } from "./dm-talk.ts";
import { dmWork } from "./dm-work.ts";

type World = Awaited<ReturnType<typeof dmTalkWorld>>;
type Dm = Awaited<ReturnType<World["person"]>>;

export const ROUTINE_WORDS: PersonRoutineWords = {
  name: "Today's list",
  instructions: "Gather what is due today.",
  schedule: { kind: "daily", time: "09:00" },
  timeZone: "Asia/Seoul",
} as PersonRoutineWords;

export function personRoutines(db: Database, world: World) {
  const store = createPostgresPersonRoutineStore(db);
  const personOf = (dm: Dm) => ({
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    userId: parseUserId(dm.userId),
  });
  /** `dm`'s person, by a login of their own or by none anybody can name. */
  const auditOf = (dm: Dm, signedIn = true): RoutineCreateAudit => {
    const { caller } = dmWork(db, world).effects(dm);
    return {
      principal: {
        ...caller,
        actor: {
          ...caller.actor,
          webSessionId: signedIn
            ? webSessionIdSchema.parse(randomUUID())
            : undefined,
        },
      } as RoutineCreateAudit["principal"],
      receiptId: randomUUID(),
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
    };
  };
  return {
    store,
    personOf,
    auditOf,

    /** A routine the person wrote, due a second ago unless told otherwise. */
    async made(
      dm: Dm,
      over: Partial<PersonRoutineWords> & { nextRunAt?: number } = {},
    ) {
      const { nextRunAt = Date.now() - 1000, ...words } = over;
      const made = await store.create(
        personOf(dm),
        { ...ROUTINE_WORDS, ...words, id: randomUUID(), nextRunAt },
        auditOf(dm),
      );
      if ("refused" in made) throw new Error(made.refused);
      return made.routine;
    },

    /** The routine's next time comes, `agoMs` ago. */
    async dueAgain(routineId: string, agoMs = 1000) {
      await db.execute(sql`
        UPDATE person_routines
        SET next_run_at = now() - ${agoMs} * interval '1 millisecond'
        WHERE id = ${routineId}::uuid`);
    },
  };
}
