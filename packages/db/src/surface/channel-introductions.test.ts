import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agents,
  channelIntroductions,
  slackInstallations,
  surfaceBindings,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { createPostgresChannelIntroductionStore } from "./channel-introductions.ts";

describe("a channel's one introduction", () => {
  let client: PGlite;
  let db: Database;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  }, 120_000);
  afterAll(async () => {
    await client.close();
  });

  /** An agent whose rollout is on, its Slack install, and one live binding. */
  async function world(
    binding: Partial<typeof surfaceBindings.$inferInsert> = {},
  ) {
    const workspaceId = randomUUID();
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    const agentId = randomUUID();
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `a-${agentId.slice(0, 8)}`,
      name: "agent",
      conversationRollout: "on",
    });
    const installationId = randomUUID();
    await db.insert(slackInstallations).values({
      id: installationId,
      workspaceId,
      appId: `A${installationId.slice(0, 8).toUpperCase()}`,
      teamId: "T1",
      status: "verified",
      botUserId: "UBOT",
      verifiedAt: new Date(),
    });
    const bindingId = randomUUID();
    await db.insert(surfaceBindings).values({
      id: bindingId,
      workspaceId,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: "C0INTRO",
      surfaceKind: "public_channel",
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "summary",
      ...binding,
    });
    const claim = (inviterSlackUserId = "U0PERSON") =>
      createPostgresChannelIntroductionStore(db).claim({
        installationId,
        channelId: "C0INTRO",
        inviterSlackUserId,
      });
    const approved = () =>
      createPostgresChannelIntroductionStore(db).approved(
        installationId,
        "C0INTRO",
      );
    // As the console's save of the channel leaves it, with no inviter yet.
    const awaitJoin = () =>
      db.insert(channelIntroductions).values({
        installationId,
        channelId: "C0INTRO",
        workspaceId,
        agentId,
        state: "awaiting_join",
      });
    const stored = () =>
      db
        .select({
          workspaceId: channelIntroductions.workspaceId,
          agentId: channelIntroductions.agentId,
          inviter: channelIntroductions.inviterSlackUserId,
          state: channelIntroductions.state,
        })
        .from(channelIntroductions)
        .where(eq(channelIntroductions.installationId, installationId));
    const setBinding = (values: Partial<typeof surfaceBindings.$inferInsert>) =>
      db
        .update(surfaceBindings)
        .set(values)
        .where(eq(surfaceBindings.id, bindingId));
    const setRollout = (rollout: "off" | "shadow" | "on") =>
      db
        .update(agents)
        .set({ conversationRollout: rollout })
        .where(eq(agents.id, agentId));
    return {
      workspaceId,
      agentId,
      claim,
      approved,
      awaitJoin,
      stored,
      setBinding,
      setRollout,
    };
  }

  test("a ready channel is queued once, with its inviter: a second invite or a join sent again finds it", async () => {
    const w = await world();
    expect(await w.claim()).toBe("queued");
    expect(await w.claim("U0OTHER")).toBe("introduced_before");
    expect(await w.claim()).toBe("introduced_before");
    expect(await w.stored()).toEqual([
      {
        workspaceId: w.workspaceId,
        agentId: w.agentId,
        inviter: "U0PERSON",
        state: "queued",
      },
    ]);
  });

  test("two claims at once write one introduction", async () => {
    const w = await world();
    const outcomes = await Promise.all([w.claim(), w.claim("U0OTHER")]);
    expect([...outcomes].sort()).toEqual(["introduced_before", "queued"]);
    expect(await w.stored()).toHaveLength(1);
  });

  test("the same channel id under another install is a channel of its own, with one introduction each", async () => {
    const first = await world();
    const second = await world();
    expect(await first.claim()).toBe("queued");
    expect(await second.claim()).toBe("queued");
    expect(await first.claim()).toBe("introduced_before");
    expect(await second.claim("U0OTHER")).toBe("introduced_before");
    expect((await first.stored()).map((row) => row.inviter)).toEqual([
      "U0PERSON",
    ]);
    expect((await second.stored()).map((row) => row.inviter)).toEqual([
      "U0PERSON",
    ]);
    const [firstRow] = await first.stored();
    const [secondRow] = await second.stored();
    expect(firstRow?.workspaceId).not.toBe(secondRow?.workspaceId);
  });

  type BindingValues = Partial<typeof surfaceBindings.$inferInsert>;
  test.each<[string, BindingValues, BindingValues, BindingValues]>([
    [
      "a private channel the bot left",
      { surfaceKind: "private_channel", approvedAt: new Date() },
      { status: "left", approvedAt: null },
      { status: "ready", approvedAt: new Date() },
    ],
    [
      "a public channel the bot left",
      { membership: "joined" },
      { membership: "awaiting_invite" },
      { membership: "joined" },
    ],
  ])(
    "%s and was invited again keeps its one introduction",
    async (_name, binding, left, back) => {
      const w = await world(binding);
      expect(await w.claim()).toBe("queued");
      const written = await w.stored();
      await w.setBinding(left);
      await w.claim("U0OTHER");
      expect(await w.stored()).toEqual(written);
      await w.setBinding(back);
      expect(await w.claim("U0OTHER")).toBe("introduced_before");
      expect(await w.stored()).toEqual(written);
    },
  );

  test("a private channel waiting for approval is held, then queued once approved", async () => {
    const w = await world({
      surfaceKind: "private_channel",
      status: "pending_approval",
    });
    expect(await w.claim()).toBe("awaiting_approval");
    // Not approved yet: it stays held.
    expect(await w.approved()).toBe("awaiting_approval");
    await w.setBinding({ status: "ready", approvedAt: new Date() });
    expect(await w.approved()).toBe("queued");
    expect((await w.stored()).map((row) => row.state)).toEqual(["queued"]);
    // An approval landing again changes nothing.
    expect(await w.approved()).toBe("none");
  });

  test("an approval of a channel that now listens to nothing removes the held introduction, so a later invite writes it again", async () => {
    const w = await world({
      surfaceKind: "private_channel",
      status: "pending_approval",
    });
    expect(await w.claim()).toBe("awaiting_approval");
    await w.setBinding({ status: "ready", listen: "off" });
    expect(await w.approved()).toBe("not_listening");
    expect(await w.stored()).toEqual([]);
    await w.setBinding({ listen: "mention" });
    expect(await w.claim()).toBe("queued");
  });

  test("an approval with no introduction held, as for a channel no person invited, is none", async () => {
    const w = await world({ status: "ready" });
    expect(await w.approved()).toBe("none");
    expect(await w.stored()).toEqual([]);
  });

  test.each<[string, Partial<typeof surfaceBindings.$inferInsert>, string]>([
    ["a channel turned off", { mode: "off" }, "binding_off"],
    ["a channel that listens to nothing", { listen: "off" }, "not_listening"],
    [
      "a private channel the bot left",
      { status: "left", surfaceKind: "private_channel" },
      "not_ready",
    ],
  ])("%s writes nothing", async (_name, binding, skip) => {
    const w = await world(binding);
    expect(await w.claim()).toBe(skip as never);
    expect(await w.stored()).toEqual([]);
  });

  test("the home channel is introduced like any other", async () => {
    const w = await world({ home: true });
    expect(await w.claim()).toBe("queued");
    expect((await w.stored()).map((row) => row.state)).toEqual(["queued"]);
  });

  test("a channel chosen in the console takes the first invite's person and its step, and a second invite finds it", async () => {
    const w = await world();
    await w.awaitJoin();
    expect(await w.claim()).toBe("queued");
    expect(await w.claim("U0OTHER")).toBe("introduced_before");
    expect(await w.stored()).toEqual([
      {
        workspaceId: w.workspaceId,
        agentId: w.agentId,
        inviter: "U0PERSON",
        state: "queued",
      },
    ]);
  });

  test("a private channel chosen in the console is one row: awaiting its join, held for its approval once invited, then queued", async () => {
    const w = await world({
      surfaceKind: "private_channel",
      status: "pending_approval",
    });
    await w.awaitJoin();
    expect((await w.stored()).map((row) => row.state)).toEqual([
      "awaiting_join",
    ]);
    expect(await w.claim()).toBe("awaiting_approval");
    expect((await w.stored()).map((row) => [row.state, row.inviter])).toEqual([
      ["awaiting_approval", "U0PERSON"],
    ]);
    await w.setBinding({ status: "ready", approvedAt: new Date() });
    expect(await w.approved()).toBe("queued");
    expect((await w.stored()).map((row) => row.state)).toEqual(["queued"]);
  });

  test("an invite of a channel chosen in the console that listens to nothing now leaves it awaiting its join", async () => {
    const w = await world({ listen: "off" });
    await w.awaitJoin();
    expect(await w.claim()).toBe("not_listening");
    expect((await w.stored()).map((row) => [row.state, row.inviter])).toEqual([
      ["awaiting_join", null],
    ]);
  });

  test("an agent whose rollout is not on writes nothing, and a claim once it is on is queued", async () => {
    const w = await world();
    await w.setRollout("shadow");
    expect(await w.claim()).toBe("rollout_not_on");
    expect(await w.stored()).toEqual([]);
    await w.setRollout("on");
    expect(await w.claim()).toBe("queued");
  });

  test("a channel whose binding was revoked has no live binding: no_binding, nothing written", async () => {
    const w = await world();
    await w.setBinding({ status: "revoked", revokedAt: new Date() });
    expect(await w.claim()).toBe("no_binding");
    expect(await w.stored()).toEqual([]);
  });
});
