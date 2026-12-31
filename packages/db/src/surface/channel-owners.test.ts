import { beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ChannelMembership, ChannelOwners } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  besideAgent,
  HIDING_CHANNEL,
  HIDING_TEAM,
  type HidingWorld,
  hidingWorld,
} from "../testing/hiding.ts";
import { idOf, person } from "../testing/people.ts";
import { createChannelOwners } from "./channel-owners.ts";

const BOTS = { first: "U0FIRST", second: "U0SECOND" } as const;

let db: Database;
let world: HidingWorld;
let owner: string;
let ownersSlack: string;

beforeAll(async () => {
  db = drizzle({ client: await migratedPGlite(), schema }) as Database;
}, 120_000);

// A private channel with one app in it, and an owner who linked their account.
beforeEach(async () => {
  world = await hidingWorld(db, "private_channel");
  owner = idOf(await person(db, world.workspaceId, "owner"));
  ownersSlack = `U${owner.slice(0, 8).toUpperCase()}`;
  await botIs(world, BOTS.first);
  await db.insert(schema.linkedAccounts).values({
    id: randomUUID(),
    workspaceId: world.workspaceId,
    userId: owner,
    provider: "slack",
    externalTenant: HIDING_TEAM,
    externalUserId: ownersSlack,
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
});

const botIs = (app: HidingWorld, botUserId: string) =>
  db.execute(sql`UPDATE slack_installations SET bot_user_id = ${botUserId}
    WHERE id = ${app.installationId}::uuid`);
const bindingIs = (app: HidingWorld, change: SQL) =>
  db.execute(sql`UPDATE surface_bindings SET ${change}
    WHERE id = ${app.bindingId}::uuid`);

/** The answer, where Slack says this of each account: `other` where told of none. */
const owners = (
  told: Record<string, ChannelMembership> = {},
  other: ChannelMembership = "member",
): Promise<ChannelOwners> =>
  createChannelOwners(db, {
    slackMembership: async ({ slackUserId }) => told[slackUserId] ?? other,
  })({
    workspaceId: world.workspaceId,
    teamId: HIDING_TEAM,
    channelId: HIDING_CHANNEL,
  });

test("[보안] an owner counts where Slack finds them, and where it does not say nobody is taken to be away", async () => {
  expect(await owners()).toBe("some");
  expect(await owners({ [ownersSlack]: "not_member" })).toBe("none");
  expect(await owners({ [ownersSlack]: "unconfirmed" })).toBe("unknown");
  // What an app taken out was last told of the channel is not asked for.
  for (const bot of ["not_member", "unconfirmed"] as const) {
    expect(
      await owners({ [BOTS.first]: bot, [ownersSlack]: "not_member" }),
    ).toBe("unknown");
  }
  await bindingIs(world, sql`status = 'left'`);
  expect(await owners({ [ownersSlack]: "not_member" })).toBe("unknown");
});

test.each([
  ["whose account is off", "UPDATE users SET disabled_at = now() WHERE id"],
  [
    "deactivated in the workspace",
    "UPDATE memberships SET disabled_at = now() WHERE user_id",
  ],
  [
    "whose link was revoked",
    `UPDATE linked_accounts SET status = 'revoked', revoked_at = now(),
      revoked_reason = 'unlinked' WHERE user_id`,
  ],
  [
    "linked in another Slack workspace",
    "UPDATE linked_accounts SET external_tenant = 'T0OTHER' WHERE user_id",
  ],
])("an owner %s is none", async (_, change) => {
  await db.execute(sql`${sql.raw(change)} = ${owner}::uuid`);
  expect(await owners()).toBe("none");
});

test("a channel has no owner once every app in it saw it deleted, not where one did", async () => {
  const second = await besideAgent(db, world);
  await botIs(second, BOTS.second);
  await bindingIs(second, sql`surface_kind = 'private_channel'`);
  await bindingIs(world, sql`status = 'gone'`);
  expect(await owners()).toBe("some");
  await bindingIs(second, sql`status = 'gone'`);
  expect(await owners()).toBe("none");
});
