import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { conversationIdSchema } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationAccess } from "../conversations/conversation-access.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { channelBindingKind } from "../surface/channel-scope.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { channelKindOf } from "./conversation-visibility.ts";

const TEAM = "T0KIND";
const ws = randomUUID();
const agentId = randomUUID();

const LIVE_PRIVATE = {
  surfaceKind: "private_channel",
  membership: "awaiting_invite",
} as const;
const JOINED_PUBLIC = {
  surfaceKind: "public_channel",
  membership: "joined",
} as const;
const REVOKED_PRIVATE = {
  surfaceKind: "private_channel",
  membership: "joined",
  revoked: true,
} as const;
const LEFT_PUBLIC = {
  surfaceKind: "public_channel",
  membership: "awaiting_invite",
} as const;
const UNSURE_PUBLIC = {
  surfaceKind: "public_channel",
  membership: null,
} as const;
const REVOKED_PUBLIC = {
  surfaceKind: "public_channel",
  membership: "joined",
  revoked: true,
} as const;
const NO_KIND = { surfaceKind: null, membership: "joined" } as const;

type Binding = {
  surfaceKind: "private_channel" | "public_channel" | null;
  membership: "joined" | "awaiting_invite" | null;
  revoked?: boolean;
};

let client: PGlite;
let db: Database;
let channels = 0;

/** What each reader answers for a channel with these bindings, in this order. */
async function readings(bindings: readonly Binding[]) {
  channels += 1;
  const channelId = `C0KIND${channels}`;
  const installationIds: string[] = [];
  for (const [index, binding] of bindings.entries()) {
    const installationId = randomUUID();
    installationIds.push(installationId);
    await db.insert(schema.slackInstallations).values({
      id: installationId,
      workspaceId: ws,
      appId: `A0KIND${channels}N${index}`,
      teamId: TEAM,
    });
    await db.insert(schema.surfaceBindings).values({
      id: randomUUID(),
      workspaceId: ws,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: channelId,
      surfaceKind: binding.surfaceKind,
      membership: binding.membership,
      mode: "on",
      status: binding.revoked
        ? "revoked"
        : binding.surfaceKind === null
          ? "partial"
          : "ready",
      revokedAt: binding.revoked ? new Date() : null,
      ceilingActions: [],
      ceilingDisclosure: "summary",
    });
  }
  await db.insert(schema.channelContexts).values({
    id: randomUUID(),
    workspaceId: ws,
    teamId: TEAM,
    channelId,
  });
  const id = conversationIdSchema.parse(randomUUID());
  await db.insert(schema.conversations).values({
    id,
    workspaceId: ws,
    agentId,
    kind: "channel",
    teamId: TEAM,
    channelId,
  });
  const [listed] = rowsOf<{ kind: string | null }>(
    await db.execute(
      sql`SELECT ${channelKindOf(sql`c`)} AS kind FROM conversations c WHERE c.id = ${id}::uuid`,
    ),
  );
  const access = createPostgresConversationAccess(db, {
    members: { subject: async () => null },
    channelMembers: { isMember: async () => false },
  });
  const place = await access.placeOf(ws, id);
  const among = async (read: "privatePlaces" | "publicPlaces") =>
    (await access[read](ws, [agentId])).some((at) => at.conversationId === id);
  return {
    amongPrivate: await among("privatePlaces"),
    amongPublic: await among("publicPlaces"),
    listed: listed?.kind ?? null,
    bound: await channelBindingKind(db, {
      workspaceId: ws,
      agentId,
      installationId: installationIds[0] ?? randomUUID(),
      teamId: TEAM,
      channelId,
    }),
    closed: place?.kind === "channel" ? place.private : undefined,
  };
}

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await db
    .insert(schema.workspaces)
    .values({ id: ws, slug: "ws-kind", name: "ws" });
  await fixtureAgent(db, {
    id: agentId,
    workspaceId: ws,
    managingTeamId: await fixtureTeam(db, ws),
    slug: "notes",
    name: "notes",
  });
}, 60_000);

afterAll(() => client.close());

describe("the kind a channel is read with", () => {
  test.each([
    ["live private, joined public", LIVE_PRIVATE, JOINED_PUBLIC, "private"],
    [
      "joined public, revoked private",
      JOINED_PUBLIC,
      REVOKED_PRIVATE,
      "public",
    ],
    ["revoked private, left public", REVOKED_PRIVATE, LEFT_PUBLIC, "private"],
    [
      "revoked private, public of unknown membership",
      REVOKED_PRIVATE,
      UNSURE_PUBLIC,
      "private",
    ],
    [
      "revoked private, revoked public",
      REVOKED_PRIVATE,
      REVOKED_PUBLIC,
      "private",
    ],
    ["left public, no kind", LEFT_PUBLIC, NO_KIND, "public"],
    ["revoked public, no kind", REVOKED_PUBLIC, NO_KIND, "public"],
  ] as const)(
    "%s: every reader answers the first, whichever was written first",
    async (_, first, second, kind) => {
      const answer = {
        listed: `${kind}_channel`,
        bound: `${kind}_channel` as const,
        closed: kind === "private",
        amongPrivate: kind === "private",
        amongPublic: kind === "public",
      };
      expect(await readings([first, second])).toEqual(answer);
      expect(await readings([second, first])).toEqual(answer);
    },
  );

  test("a channel no binding knows the kind of is unknown, and closed", async () => {
    const unknown = {
      listed: null,
      bound: null,
      closed: true,
      amongPrivate: true,
      amongPublic: false,
    };
    expect(await readings([])).toEqual(unknown);
    expect(await readings([NO_KIND])).toEqual(unknown);
  });
});
