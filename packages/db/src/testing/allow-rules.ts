// Test fixtures only: auto mode's allow rules as rows, for a test that what
// an owner writes there changes nothing else.
import { randomUUID } from "node:crypto";
import { autoModeAllowRulesFor } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { autoModeAllowRules, users } from "../schema.ts";

/** `text` as a rule of the workspace and as one of the agent, both in force. */
export async function writeAllowRules(
  db: Database,
  place: { workspaceId: string; agentId: string },
  text: string,
): Promise<void> {
  const updatedBy = randomUUID();
  await db.insert(users).values({
    id: updatedBy,
    email: `${updatedBy}@example.com`,
    displayName: "owner",
  });
  const now = new Date();
  await db.insert(autoModeAllowRules).values(
    [null, place.agentId].map((agentId) => ({
      id: randomUUID(),
      workspaceId: place.workspaceId,
      agentId,
      text,
      createdAt: now,
      updatedAt: now,
      updatedBy,
    })),
  );
  const told = await autoModeAllowRulesFor(db, place);
  if (told.length !== 2) throw new Error("the rules are not in force");
}
