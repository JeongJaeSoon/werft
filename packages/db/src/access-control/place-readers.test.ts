import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { MemoryAudience, SessionViewer } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { idOf, person } from "../testing/people.ts";
import { makeFixtureRelease, releaseAgent } from "../testing/spec-pins.ts";
import { sessionToldTo } from "./place-readers.ts";
import { sessionVisibleTo } from "./session-shares.ts";

const TEAM = "T0PLACE";
const HERE = { slackTeamId: TEAM, channelId: "C0HERE" };
const ELSEWHERE = { slackTeamId: TEAM, channelId: "C0ELSEWHERE" };
const PRIVATE = { slackTeamId: TEAM, channelId: "C0PRIVATE" };
const OTHER_PRIVATE = { slackTeamId: TEAM, channelId: "C0PRIVATE2" };

type Agent = {
  id: string;
  release: string;
  installationId: string;
  conversations: Map<string, string>;
};

// What an agent may tell of its other work, by who reads what it says there.
describe("work is told only where all who read may see it", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  let team: string;
  let asker: string;
  /** Everyone may use the one, and its managing team alone the other. */
  let open: Agent;
  let limited: Agent;

  async function agent(limitedToTeam: boolean): Promise<Agent> {
    const release = await makeFixtureRelease(db, { workspaceId: ws });
    const { agentId } = await releaseAgent(db, release);
    await db
      .insert(schema.agentTeamPeriods)
      .values({
        agentId,
        workspaceId: ws,
        teamId: team,
        startedAt: sql`'-infinity'`,
        endedAt: sql`'infinity'`,
      } as never)
      .onConflictDoNothing();
    if (limitedToTeam) {
      await db
        .insert(schema.agentUsage)
        .values({ agentId, workspaceId: ws, scope: "private" })
        .onConflictDoUpdate({
          target: schema.agentUsage.agentId,
          set: { scope: "private" },
        });
    }
    // Each agent speaks through its own Slack app.
    const installationId = randomUUID();
    await db.insert(schema.slackInstallations).values({
      id: installationId,
      workspaceId: ws,
      appId: `A0${agentId.slice(0, 8).toUpperCase()}`,
      teamId: TEAM,
      botUserId: `U0${agentId.slice(0, 8).toUpperCase()}`,
      status: "verified",
      verifiedAt: new Date(),
    });
    const conversations = new Map<string, string>();
    for (const { channelId } of [HERE, ELSEWHERE, PRIVATE, OTHER_PRIVATE]) {
      const conversationId = randomUUID();
      conversations.set(channelId, conversationId);
      await db.insert(schema.surfaceBindings).values({
        id: randomUUID(),
        workspaceId: ws,
        agentId,
        surface: "slack",
        installationId,
        externalSurfaceId: channelId,
        surfaceKind: channelId.startsWith("C0PRIVATE")
          ? "private_channel"
          : "public_channel",
        mode: "on",
        listen: "free",
        status: "ready",
        ceilingActions: [],
        ceilingDisclosure: "summary",
        externalSharedAt: new Date(),
      });
      await db.insert(schema.conversations).values({
        id: conversationId,
        workspaceId: ws,
        agentId,
        kind: "channel",
        teamId: TEAM,
        channelId,
      } as never);
    }
    return { id: agentId, release, installationId, conversations };
  }

  /** Work of `of`, asked for in a channel or, with none, on the web. */
  async function work(
    of: Agent,
    at: { channelId: string } | null,
    share?: "private" | "people" | "team" | "workspace" | "private_channel",
    from?: { session: string | null; agent: Agent },
  ): Promise<string> {
    const id = randomUUID();
    await db.insert(schema.sessions).values({
      id,
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      agentReleaseId: of.release,
      // Handed work is under its giver's conversation.
      parentConversationId:
        at === null
          ? null
          : (from?.agent ?? of).conversations.get(at.channelId),
      createdByUserId: asker,
      handedFromSessionId: from?.session ?? null,
      handedByAgentId: from?.agent.id ?? null,
    } as never);
    if (share !== undefined) {
      await db
        .insert(schema.sessionShares)
        .values({ sessionId: id, ownerId: ws, workspaceId: ws, scope: share });
    }
    return id;
  }

  /** Which of `named` are told in `audiences`, by name. */
  async function told(
    of: Agent,
    named: Record<string, string>,
    audiences: MemoryAudience[],
    viewers: SessionViewer[] = [],
  ) {
    const rows = await db
      .select({ id: schema.sessions.id })
      .from(schema.sessions)
      .where(
        sessionToldTo(
          db,
          { workspaceId: ws, agentId: of.id },
          audiences,
          viewers,
        ),
      );
    const ids = new Set(rows.map(({ id }) => id as string));
    return Object.keys(named).filter((name) => ids.has(named[name] as string));
  }

  const viewer = (
    userId: string,
    agents: Agent[],
    channels: string[] = [],
  ): SessionViewer => ({
    userId,
    apiKeyId: null,
    keyAgentId: null,
    agentIds: agents.map(({ id }) => id),
    privateChannels: channels,
  });

  beforeAll(async () => {
    client = await migratedPGlite();
    await client.exec("SET session_replication_role = replica");
    db = drizzle(client, { schema }) as unknown as Database;
    await makeFixtureRelease(db, { workspaceId: ws });
    team = await fixtureTeam(db, ws);
    asker = idOf(await person(db, ws, "member"));
    open = await agent(false);
    limited = await agent(true);
  }, 60_000);

  afterAll(() => client.close());

  const everyKind = async (of: Agent) => ({
    here: await work(of, HERE),
    elsewhere: await work(of, ELSEWHERE),
    narrowed: await work(of, HERE, "private"),
    people: await work(of, HERE, "people"),
    team: await work(of, HERE, "team"),
    private: await work(of, PRIVATE, "private_channel"),
    otherPrivate: await work(of, OTHER_PRIVATE, "private_channel"),
    // Kept to its channel's members, though the channel is public by now.
    members: await work(of, HERE, "private_channel"),
    narrowedPrivate: await work(of, PRIVATE, "private"),
    // Its share row never came: the door alone says it is a private channel's.
    unmarked: await work(of, PRIVATE),
    web: await work(of, null),
    webOnlyMe: await work(of, null, "private"),
  });

  test("by the audience, of an agent everyone may use and of one only some may", async () => {
    const ofOpen = await everyKind(open);
    const ofLimited = await everyKind(limited);
    for (const [name, audience, whenOpen, whenLimited] of [
      [
        "a public channel",
        { kind: "workspace", ...HERE },
        ["here", "elsewhere"],
        ["here"],
      ],
      [
        "everyone, at no channel",
        { kind: "workspace" },
        ["here", "elsewhere"],
        [],
      ],
      [
        "a private channel",
        { kind: "channel", ...PRIVATE },
        ["here", "elsewhere", "private", "unmarked"],
        ["private", "unmarked"],
      ],
      [
        "the managing team",
        { kind: "managing_team", teamId: team },
        ["here", "elsewhere", "web"],
        ["here", "elsewhere", "web"],
      ],
      [
        "a team that does not manage it",
        { kind: "managing_team", teamId: randomUUID() },
        ["here", "elsewhere"],
        ["here", "elsewhere"],
      ],
      ["people who are not known", { kind: "unknown" }, [], []],
      [
        "one person who did not ask",
        { kind: "person", userId: asker, teamId: null },
        [],
        [],
      ],
      [
        "the assistant's person, who did not ask",
        { kind: "assistant", userId: asker },
        [],
        [],
      ],
    ] as [string, MemoryAudience, string[], string[]][]) {
      expect([name, await told(open, ofOpen, [audience])]).toEqual([
        name,
        whenOpen,
      ]);
      expect([name, await told(limited, ofLimited, [audience])]).toEqual([
        name,
        whenLimited,
      ]);
    }
    expect(await told(open, ofOpen, [])).toEqual([]);
  });

  test("where someone from outside is, nothing", async () => {
    const named = await everyKind(open);
    expect(
      await told(open, named, [
        { kind: "shared_channel", ...HERE } as MemoryAudience,
      ]),
    ).toEqual([]);
  });

  test("in two places, what may be told in both", async () => {
    const named = await everyKind(open);
    expect(
      await told(open, named, [
        { kind: "channel", ...PRIVATE },
        { kind: "workspace", ...HERE },
      ]),
    ).toEqual(["here", "elsewhere"]);
  });

  test("to a person alone, what the console lists to them", async () => {
    const named = {
      ...(await everyKind(open)),
      ...Object.fromEntries(
        Object.entries(await everyKind(limited)).map(([name, id]) => [
          `limited ${name}`,
          id,
        ]),
      ),
    };
    const someone = idOf(await person(db, ws, "member"));
    for (const who of [
      viewer(asker, [open, limited]),
      viewer(someone, [open]),
      viewer(someone, [open], [open.conversations.get("C0PRIVATE") as string]),
      viewer(someone, []),
    ]) {
      const listed = await db
        .select({ id: schema.sessions.id })
        .from(schema.sessions)
        .where(
          and(eq(schema.sessions.workspaceId, ws), sessionVisibleTo(db, who)),
        );
      const ids = new Set(listed.map(({ id }) => id as string));
      const userId = who.userId as string;
      for (const audience of [
        { kind: "person", userId, teamId: null },
        { kind: "assistant", userId },
      ] as const) {
        expect(await told(open, named, [audience], [who])).toEqual(
          Object.entries(named)
            .filter(([, id]) => ids.has(id))
            .map(([name]) => name),
        );
      }
    }
  });

  test("an asker who may not see it closes it to the rest of the place", async () => {
    const named = await everyKind(open);
    const place: MemoryAudience[] = [{ kind: "workspace", ...HERE }];
    const outside = viewer(idOf(await person(db, ws, "member")), []);
    expect(await told(open, named, place, [viewer(asker, [open])])).toEqual([
      "here",
      "elsewhere",
    ]);
    expect(
      await told(open, named, place, [viewer(asker, [open]), outside]),
    ).toEqual([]);
  });

  test("handed work goes by both agents, and by the work it came from", async () => {
    const place: MemoryAudience[] = [{ kind: "workspace", ...HERE }];
    const seen = { session: await work(open, HERE), agent: open };
    const narrowed = {
      session: await work(open, HERE, "private"),
      agent: open,
    };
    expect(
      await told(
        open,
        {
          "of work told here": await work(open, HERE, undefined, seen),
          "of narrowed work": await work(open, HERE, undefined, narrowed),
        },
        place,
      ),
    ).toEqual(["of work told here"]);
    expect(
      await told(
        limited,
        {
          "by an agent only some may use": await work(
            limited,
            HERE,
            undefined,
            seen,
          ),
        },
        place,
      ),
    ).toEqual([]);
  });

  test("handed work is told only to those who may use the agent it came from too, wherever that handed it on", async () => {
    const handed: Record<string, string> = {};
    for (const [name, agent] of Object.entries({ open, limited })) {
      for (const [from, session] of [
        ["session", await work(agent, HERE)],
        ["conversation", null],
      ] as const) {
        const giver = { session, agent };
        handed[`${name} ${from}`] = await work(open, HERE, undefined, giver);
      }
    }
    const byOpen = ["open session", "open conversation"];
    for (const audience of [
      { kind: "workspace", ...HERE },
      { kind: "workspace", ...ELSEWHERE },
      { kind: "workspace" },
      { kind: "channel", ...PRIVATE },
      { kind: "members" },
      { kind: "managing_team", teamId: team },
      { kind: "managing_team", teamId: randomUUID() },
    ] as MemoryAudience[]) {
      expect([audience, await told(open, handed, [audience])]).toEqual([
        audience,
        byOpen,
      ]);
    }
    const someone = idOf(await person(db, ws, "member"));
    for (const [agents, seen] of [
      [[open], byOpen],
      [[open, limited], Object.keys(handed)],
    ] as const) {
      expect(
        await told(
          open,
          handed,
          [{ kind: "person", userId: someone, teamId: null }],
          [viewer(someone, [...agents])],
        ),
      ).toEqual([...seen]);
    }
  });

  test("private work moved to a code channel is told in neither channel", async () => {
    const id = await work(open, PRIVATE, "private_channel");
    const place: MemoryAudience[] = [{ kind: "channel", ...PRIVATE }];
    expect(await told(open, { moved: id }, place)).toEqual(["moved"]);
    await db.insert(schema.codeChannels).values({
      id: randomUUID(),
      workspaceId: ws,
      agentId: open.id,
      sessionId: id,
      installationId: open.installationId,
      originLinkId: randomUUID(),
      originChannelId: PRIVATE.channelId,
      originThreadTs: "1.000001",
      originPrivate: true,
      requestedSlackUserId: "U0PLACE",
      locale: "ko",
      state: "open",
      channelId: "C0CODE",
      conversationId: randomUUID(),
      linkId: randomUUID(),
      openedAt: new Date(),
    } as never);
    expect(await told(open, { moved: id }, place)).toEqual([]);
  });
});
