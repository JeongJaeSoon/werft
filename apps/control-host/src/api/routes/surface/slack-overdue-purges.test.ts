import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  apiErrorResponseSchema,
  slackOverduePurgesSchema,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { createAuthorizationPolicy } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { fakeWebSessions } from "../../../testing/web-session.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerSlackOverduePurgeRoutes } from "./slack-overdue-purges.ts";

const createApiApp = recordRouteErrors(
  "routes/surface/slack-overdue-purges.test.ts",
);

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const OTHER_WORKSPACE = "019a0000-0000-7000-8000-0000000000b1";
const AGENT = "019a0000-0000-7000-8000-0000000000c1";

const { cookieFor, identity, keyStore, key } = fakeWebSessions(WORKSPACE);

let client: PGlite;
let db: schema.Database;

beforeAll(async () => {
  client = await migratedPGlite();
  // The rows the seeded rows name are not what is under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema: tables }) as unknown as schema.Database;
  await client.exec(`
    INSERT INTO agents (id, workspace_id, slug, name, managing_team_id)
    VALUES ('${AGENT}', '${WORKSPACE}', 'helper', 'Helper',
      '${randomUUID()}')`);
}, 60_000);

afterAll(async () => {
  await client.close();
});

/** An install removed from Slack, with its deadline `dueInDays` from now. */
async function removed(
  options: { workspaceId?: string; dueInDays?: number; agent?: boolean } = {},
) {
  const workspaceId = options.workspaceId ?? WORKSPACE;
  const id = {
    workspaceId,
    appId: `A${randomUUID()}`,
    teamId: `T${randomUUID()}`,
  };
  await schema.registerSlackInstallation(db, id);
  await schema.verifySlackInstallation(db, { ...id, botUserId: "U0BOT" });
  await client.exec(
    `UPDATE slack_installations SET verified_at = now() - interval '1 hour'
     WHERE team_id = '${id.teamId}'`,
  );
  if (options.agent) {
    await client.exec(`
      INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
        client_id, redirect_url)
      VALUES ('${randomUUID()}', '${workspaceId}', 'agent', '${AGENT}',
        'created', '${id.appId}', 'client', 'https://console.example.test/r')`);
  }
  await schema.createPostgresSlackInstallStore(db).revokeInstallation(id);
  await client.exec(
    `UPDATE slack_uninstall_purges p
     SET due_at = now() + interval '${options.dueInDays ?? -1} days'
     FROM slack_installations i
     WHERE i.id = p.installation_id AND i.team_id = '${id.teamId}'`,
  );
  return id.teamId;
}

const app = () =>
  createApiApp({
    identity,
    keyStore,
    registerRoutes: (router) =>
      registerSlackOverduePurgeRoutes(
        router,
        createAuthorizationPolicy({}),
        (workspaceId) =>
          schema.overdueSlackUninstallsOf(db, workspaceId, new Date()),
      ),
  });

async function get(
  headers: Record<string, string>,
  workspaceId: string = WORKSPACE,
) {
  const response = await app().request(
    `/v1/workspaces/${workspaceId}/slack/overdue-purges`,
    { headers },
  );
  return { status: response.status, json: await response.json() };
}

const listed = async () => {
  const response = await get({ Cookie: cookieFor("owner") });
  expect(response.status).toBe(200);
  return slackOverduePurgesSchema.parse(response.json).items;
};

describe("GET /v1/workspaces/{id}/slack/overdue-purges", () => {
  test("lists only this workspace's unfinished deletions past their deadline", async () => {
    await client.exec("DELETE FROM slack_uninstall_purges");
    const named = await removed({ agent: true, dueInDays: -2 });
    const unnamed = await removed();
    await removed({ dueInDays: 2 });
    await removed({ workspaceId: OTHER_WORKSPACE });

    expect(
      (await listed()).map((row) => [row.team_id, row.agent_name]),
    ).toEqual([
      [named, "Helper"],
      [unnamed, null],
    ]);

    await client.exec(
      "UPDATE slack_uninstall_purges SET finished_at = now() WHERE workspace_id = " +
        `'${WORKSPACE}' AND due_at < now() - interval '36 hours'`,
    );
    expect((await listed()).map((row) => row.team_id)).toEqual([unnamed]);
    await client.exec("UPDATE slack_uninstall_purges SET cancelled_at = now()");
    expect(await listed()).toEqual([]);
  });

  test.each([
    ["a member", () => ({ Cookie: cookieFor("member") }), WORKSPACE, 403],
    [
      "an API key",
      () => ({ Authorization: `Bearer ${key.plaintext}` }),
      WORKSPACE,
      403,
    ],
    [
      "another workspace",
      () => ({ Cookie: cookieFor("owner") }),
      OTHER_WORKSPACE,
      404,
    ],
    ["no sign-in", () => ({}), WORKSPACE, 401],
  ])("refuses %s", async (_, headers, workspaceId, status) => {
    const response = await get(
      headers() as Record<string, string>,
      workspaceId,
    );
    expect(response.status).toBe(status);
    apiErrorResponseSchema.parse(response.json);
  });
});
