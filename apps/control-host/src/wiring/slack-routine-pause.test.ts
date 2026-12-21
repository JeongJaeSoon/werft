import { expect, test } from "bun:test";
import type { Database } from "@werft-ai/db";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { slackRoutinePauser } from "./slack-routine-pause.ts";

test("[Pause] on an ended routine's run notice answers that it runs no more", async () => {
  const client = await migratedPGlite();
  const pressed = {
    workspaceId: crypto.randomUUID(),
    agentId: crypto.randomUUID(),
    channelId: "C1",
    routineId: crypto.randomUUID(),
  };
  // The agent and install a routine names are not what is under test.
  await client.exec("SET session_replication_role = replica");
  await client.query(
    `INSERT INTO routines (id, workspace_id, agent_id, name, instructions,
       schedule, time_zone, installation_id, channel_id, state)
     VALUES ($1, $2, $3, 'n', 'i', '{"kind":"once"}', 'UTC', $4, 'C1', 'ended')`,
    [
      pressed.routineId,
      pressed.workspaceId,
      pressed.agentId,
      crypto.randomUUID(),
    ],
  );
  // Answered from the routine alone: nothing else is asked.
  const pauser = slackRoutinePauser({
    db: drizzle(client) as unknown as Database,
  } as Parameters<typeof slackRoutinePauser>[0]);
  expect(
    await pauser.pause({
      ...pressed,
      appId: "A1",
      slackAppId: "app",
      teamId: "T1",
      slackUserId: "U1",
      messageTs: "1700000000.000100",
    }),
  ).toBe("already_paused");
  await client.close();
}, 60_000);
