import { randomUUID } from "node:crypto";
import { parseUserId } from "@werft-ai/contracts";
import type { AssistantRoutineCalls, RoutinePerson } from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentReleases, agents, sessions } from "../schema.ts";
import {
  holdAttemptFence,
  isAssistantSession,
  runningTurnAskedInPersonBy,
} from "../sessions/index.ts";
import { createPostgresPersonRoutineStore } from "./person-routine-store.ts";

/** The person a session of the assistant is for; null of any other session. */
async function personOf(
  db: Database,
  sessionId: string,
): Promise<RoutinePerson | null> {
  const [row] = await db
    .select({
      workspaceId: agents.workspaceId,
      agentId: agents.id,
      userId: sessions.createdByUserId,
    })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(and(eq(sessions.id, sessionId), eq(agents.kind, "assistant")));
  return row === undefined || row.userId === null
    ? null
    : { ...row, userId: parseUserId(row.userId) };
}

export function createPostgresAssistantRoutineCalls(
  db: Database,
): AssistantRoutineCalls {
  return {
    availableTo: (sessionId) => isAssistantSession(db, sessionId),

    async ofSession(sessionId) {
      const person = await personOf(db, sessionId);
      return person === null
        ? []
        : createPostgresPersonRoutineStore(db).ofPerson(person);
    },

    asked: (call, make) =>
      db.transaction(async (tx) => {
        if (await holdAttemptFence(tx, call)) return null;
        const person = await personOf(tx, call.sessionId);
        if (person === null) return null;
        const { workspaceId, userId } = person;
        if (!(await runningTurnAskedInPersonBy(tx, call, userId))) return null;
        return make({
          person,
          store: createPostgresPersonRoutineStore(tx),
          audit: () => ({
            principal: {
              ownerId: workspaceId,
              actor: {
                principal: { kind: "user", id: userId },
                userId,
                workspaceId,
                apiKeyId: null,
              },
            },
            receiptId: randomUUID(),
          }),
        });
      }),
  };
}
