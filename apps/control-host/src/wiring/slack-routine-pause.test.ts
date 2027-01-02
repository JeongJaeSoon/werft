import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { Database } from "@werft-ai/db";
import type { LinkedSubject } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { slackRoutinePauser } from "./slack-routine-pause.ts";

let client: PGlite;
let pressed: Parameters<ReturnType<typeof slackRoutinePauser>["pause"]>[0];

beforeEach(async () => {
  client = await migratedPGlite();
  pressed = {
    workspaceId: crypto.randomUUID(),
    agentId: crypto.randomUUID(),
    channelId: "C1",
    routineId: crypto.randomUUID(),
    appId: "A1",
    slackAppId: "app",
    teamId: "T1",
    slackUserId: "U1",
    threadTs: "1700000000.000100",
    messageTs: "1700000000.000100",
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
}, 60_000);

afterEach(async () => {
  await client.close();
});

const pauser = (deps: Partial<Parameters<typeof slackRoutinePauser>[0]> = {}) =>
  slackRoutinePauser({
    db: drizzle(client) as unknown as Database,
    // The app has none to ask Slack with, so nobody is confirmed.
    secrets: () => ({ get: async () => null }) as never,
    ...deps,
  } as Parameters<typeof slackRoutinePauser>[0]);

test("[Pause] on an ended routine's run notice answers that it runs no more", async () => {
  // Answered from the routine alone: nothing else is asked.
  expect(await pauser().pause(pressed)).toBe("already_paused");
});

test("[Turn back on] is answered from the routine and its presser's link before anything moves", async () => {
  const routineState = (state: string) =>
    client.query(
      `UPDATE routines SET state = $1,
         paused_reason = CASE WHEN $1 = 'paused' THEN 'person' END,
         deleted_at = CASE WHEN $1 = 'deleted' THEN now() END`,
      [state],
    );
  for (const [state, answer] of [
    ["ended", "refused"],
    ["on", "already_on"],
    ["deleted", "deleted"],
  ] as const) {
    await routineState(state);
    expect(await pauser().resume(pressed)).toBe(answer);
  }

  await routineState("paused");
  for (const [elsewhere, answer] of [
    [{ routineId: crypto.randomUUID() }, "over"],
    [{ agentId: crypto.randomUUID() }, "over"],
    [{ channelId: "C2" }, "unavailable"],
  ] as const) {
    expect(await pauser().resume({ ...pressed, ...elsewhere })).toBe(answer);
  }
  const from = (subject: { status: string; workspaceId?: string }) =>
    pauser({
      links: { resolveLinkedSubject: async () => subject as LinkedSubject },
    }).resume(pressed);
  const { workspaceId } = pressed;
  expect(await from({ status: "unlinked" })).toBe("unlinked");
  // Linked, but to a member of another workspace.
  expect(
    await from({ status: "linked", workspaceId: crypto.randomUUID() }),
  ).toBe("unlinked");
  for (const status of ["stale", "revoked", "disabled"]) {
    expect(await from({ status, workspaceId })).toBe("inactive");
  }
  // The agent's app has no bot token to ask Slack who pressed.
  expect(await from({ status: "linked", workspaceId })).toBe("unavailable");
});
