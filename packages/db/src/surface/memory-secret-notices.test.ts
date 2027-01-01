import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type Caller,
  type MemoryFolderKey,
  memorySecretLines,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import { eq, lt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { memoryFoldersOf } from "../memory/index.ts";
import { scanMemorySecrets } from "../memory/secret-scans.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agents,
  linkedAccounts,
  memoryDocuments,
  memorySecretScans,
  slackApps,
  slackMemberNotices,
  systemNotices,
} from "../schema.ts";
import { joinFixtureTeam, lowerFixtureTeam } from "../testing/fixture-team.ts";
import { type OldRevision, oldMemoryScene } from "../testing/old-memory.ts";
import { idOf, person } from "../testing/people.ts";
import { createPostgresMemberNoticeStore } from "./member-notices.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "./slack-installations.ts";
import { createPostgresSystemNoticeStore } from "./system-notices.ts";

const APP = { appId: "A0OWN", teamId: "T1" };
const RULES = "rules-1";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});
afterEach(() => client.close());

const token = (another = 0) => fakeSecret("github-pat", another);

async function scene() {
  const s = await oldMemoryScene(client, db);
  await db.insert(slackApps).values({
    id: randomUUID(),
    workspaceId: s.workspaceId,
    kind: "link",
    state: "created",
    appId: APP.appId,
    clientId: "1.own",
    redirectUrl: "https://console.example.invalid/callback",
  });
  await registerSlackInstallation(db, { ...APP, workspaceId: s.workspaceId });
  await verifySlackInstallation(db, { ...APP, botUserId: "B0OWN" });

  const names = new Map<string, string>();
  /** The private channels each person is in now, as the console reads them. */
  const channelsOf = new Map<string, string[]>();
  /** Who no longer sees the agent. */
  const without = new Set<string>();
  /** What happens once while it is found out who sees what. */
  const meanwhile: (() => Promise<unknown>)[] = [];
  const someone = async (
    name: string,
    role: "owner" | "member",
    { linked = true, inTeam = false } = {},
  ): Promise<Caller> => {
    const caller = await person(db, s.workspaceId, role);
    const userId = idOf(caller);
    names.set(userId, name);
    if (inTeam) await joinFixtureTeam(db, s.workspaceId, userId);
    if (linked) {
      await db.insert(linkedAccounts).values({
        id: randomUUID(),
        workspaceId: s.workspaceId,
        userId,
        provider: "slack",
        externalTenant: APP.teamId,
        externalUserId: `U0${name.toUpperCase()}`,
        verifiedVia: "slack_oidc",
        verifiedAt: new Date(),
      });
    }
    return caller;
  };
  const put = async (
    key: MemoryFolderKey | null,
    path: string,
    ...revisions: OldRevision[]
  ) => {
    const id = await s.file(path, ...revisions);
    if (key === null) return id;
    const [folder] = await memoryFoldersOf(db, s, [key]);
    if (folder === undefined) throw new Error("no folder");
    await db
      .update(memoryDocuments)
      .set({ scope: "folder", folderId: folder.id })
      .where(eq(memoryDocuments.id, id));
    return id;
  };
  const store = createPostgresMemberNoticeStore(db, undefined, {
    rules: RULES,
    viewerOf: async (_workspaceId, userId) => {
      await meanwhile.pop()?.();
      return {
        userId,
        apiKeyId: null,
        agentIds: without.has(userId) ? [] : [s.agentId],
        privateChannels: channelsOf.get(userId) ?? [],
      };
    },
  });
  const scan = (linesOf: (body: string) => number[] = memorySecretLines) =>
    scanMemorySecrets(db, {
      rules: RULES,
      budgetMs: 60_000,
      pageSize: 100,
      linesOf,
    });
  /** What everybody is sent now, by their name. */
  const sent = async () => {
    await store.collectMemorySecrets();
    const all: Record<string, string[]> = {};
    for (;;) {
      const claim = await store.claim();
      if (claim === null) return all;
      if (claim.kind !== "memory_secrets_found") throw new Error(claim.kind);
      const [row] = await db
        .select({ userId: slackMemberNotices.userId })
        .from(slackMemberNotices)
        .where(eq(slackMemberNotices.id, claim.id));
      const { files, more } = claim.facts;
      const name = names.get(row?.userId ?? "") ?? "?";
      all[name] = [
        ...(all[name] ?? []),
        ...files.map(({ name, lines }) => `${name} ${lines.join(",")}`),
        ...(more > 0 ? [`+${more}`] : []),
      ].sort();
      await store.settle(claim, { status: "sent", slackTs: "1.1" });
    }
  };
  /** What the person's notices in the console say, a list of files for each. */
  const inConsole = async (who: Caller) => {
    const userId = idOf(who);
    const all = await createPostgresSystemNoticeStore(db).list(
      { workspaceId: s.workspaceId, userId },
      {
        userId,
        apiKeyId: null,
        agentIds: [s.agentId],
        privateChannels: channelsOf.get(userId) ?? [],
      },
    );
    return all.flatMap(({ notice }) =>
      notice.kind === "memory_secrets_found"
        ? [
            notice.facts.files
              .map(({ name, lines }) => `${name} ${lines}`)
              .sort(),
          ]
        : [],
    );
  };
  const tomorrow = () =>
    db.update(memorySecretScans).set({ tellAfter: new Date(0) });
  const notices = () => db.$count(slackMemberNotices);
  return {
    ...s,
    store,
    someone,
    put,
    scan,
    sent,
    inConsole,
    tomorrow,
    notices,
    channelsOf,
    without,
    meanwhile,
  };
}

test("each folder's lines are told to those who may change its files, one notice a person", async () => {
  const s = await scene();
  const owner = await s.someone("owner", "owner");
  const lead = await s.someone("lead", "member", { inTeam: true });
  const plain = await s.someone("plain", "member");
  await s.someone("apart", "owner", { linked: false });
  const room = await s.channel("C0ROOM", {
    kind: "channel",
    slackTeamId: "T1",
    channelId: "C0ROOM",
  });
  const shared = await s.channel("C0OUT", {
    kind: "shared_channel",
    slackTeamId: "T1",
    channelId: "C0OUT",
  });
  for (const one of [owner, lead]) s.channelsOf.set(idOf(one), [room, shared]);
  const gone = await s.someone("gone", "member");
  s.without.add(idOf(gone));
  const slack = { slackTeamId: "T1" };
  const body = `- one\n- ${token()}\n`;
  await s.put({ kind: "everyone" }, "all.md", { body });
  await s.put({ kind: "team", teamId: s.team }, "team.md", { body });
  await s.put(null, "unplaced.md", { body });
  await s.put({ kind: "channel", ...slack, channelId: "C0ROOM" }, "room.md", {
    body,
  });
  await s.put(
    { kind: "shared_channel", ...slack, channelId: "C0OUT" },
    "out.md",
    { body },
  );
  await s.put({ kind: "person", userId: idOf(plain) }, "own.md", { body });
  await s.put({ kind: "person", userId: idOf(gone) }, "gone.md", { body });
  await s.scan();
  const told = await s.sent();
  expect(told).toEqual({
    lead: ["all.md 2", "out.md 2", "room.md 2", "team.md 2", "unplaced.md 2"],
    owner: ["out.md 2", "room.md 2"],
    plain: ["own.md 2"],
  });
  // No value, in what is kept of the notices either.
  expect(
    JSON.stringify(await db.select().from(slackMemberNotices)),
  ).not.toContain(token());

  await s.tomorrow();
  expect(await s.sent()).toEqual({});
});

test("the owners are told where no manager of the agent can be, and nobody of a channel none of them is in", async () => {
  const s = await scene();
  await s.someone("owner", "owner");
  await s.someone("lead", "member", { inTeam: true, linked: false });
  await s.channel("C0ROOM", {
    kind: "channel",
    slackTeamId: "T1",
    channelId: "C0ROOM",
  });
  const body = `- ${token()}\n`;
  await s.put({ kind: "team", teamId: s.team }, "team.md", { body });
  const unknown = await s.put(
    { kind: "channel", slackTeamId: "T1", channelId: "C0ROOM" },
    "room.md",
    { body },
  );
  await s.scan();
  expect(await s.sent()).toEqual({ owner: ["team.md 1"] });
  // Who is in the channel is not known yet: asked again before the day is over.
  const soon = await db
    .select({ id: memorySecretScans.documentId })
    .from(memorySecretScans)
    .where(lt(memorySecretScans.tellAfter, new Date(Date.now() + 3_600_000)));
  expect(soon).toEqual([{ id: unknown }]);
  await s.tomorrow();
  expect(await s.sent()).toEqual({});
  expect(await s.notices()).toBe(1);
});

test("nobody is told before every file is looked through, then of a line once, wherever it moves to", async () => {
  const s = await scene();
  await s.someone("owner", "owner");
  const id = await s.put({ kind: "everyone" }, "a.md", {
    body: `- one\n- ${token()}\n`,
  });
  await s.scan();
  const late = await s.put({ kind: "everyone" }, "b.md", { body: "- b\n" });
  expect(await s.sent()).toEqual({});
  await s.scan();
  expect(await s.sent()).toEqual({ owner: ["a.md 2"] });

  await s.revise(id, 2, { body: `- zero\n- one\n- ${token()}\n` });
  await s.revise(late, 2, { body: `- ${token(1)}\n` });
  await s.scan();
  expect(await s.sent()).toEqual({ owner: ["b.md 1"] });
});

test("the console lists what was told by ids and lines alone, of the files the person may change as it is read", async () => {
  const s = await scene();
  const owner = await s.someone("owner", "owner", { linked: false });
  const lead = await s.someone("lead", "member", { inTeam: true });
  const body = `- one\n- ${token()}\n`;
  const file = await s.put({ kind: "everyone" }, "all.md", { body });
  await s.put({ kind: "everyone" }, "more.md", { body });
  await s.scan();
  const listed = async (who: Caller, agentIds = [s.agentId]) => {
    const reader = { workspaceId: s.workspaceId, userId: idOf(who) };
    const viewer = { ...reader, apiKeyId: null, agentIds, privateChannels: [] };
    const all = await createPostgresSystemNoticeStore(db).list(reader, viewer);
    return all.flatMap(({ notice }) =>
      notice.kind === "memory_secrets_found"
        ? notice.facts.files.map(({ name, lines }) => `${name} ${lines}`)
        : [],
    );
  };
  expect(await listed(lead)).toEqual([]);
  await s.sent();
  expect((await listed(lead)).sort()).toEqual(["all.md 2", "more.md 2"]);
  expect(await listed(owner)).toEqual([]);

  const kept = await db
    .select()
    .from(systemNotices)
    .where(eq(systemNotices.userId, idOf(lead)));
  expect(kept.map(({ facts }) => facts)).toEqual([
    {
      files: [
        { document_id: expect.any(String), revision: 1, lines: [2] },
        { document_id: expect.any(String), revision: 1, lines: [2] },
      ],
    },
  ]);

  // A file written anew is no longer the one told of.
  await s.revise(file, 2, { body: `- one\n- ${token(1)}\n` });
  await s.scan();
  expect(await listed(lead)).toEqual(["more.md 2"]);
  await lowerFixtureTeam(db, s.workspaceId);
  expect(await listed(lead, [])).toEqual([]);
});

test("who may see the file, and which lines are in it, is asked again as the notice goes out", async () => {
  const s = await scene();
  const owner = await s.someone("owner", "owner");
  const room = await s.channel("C0ROOM", {
    kind: "channel",
    slackTeamId: "T1",
    channelId: "C0ROOM",
  });
  s.channelsOf.set(idOf(owner), [room]);
  const body = `- ${token()}\n`;
  await s.put(
    { kind: "channel", slackTeamId: "T1", channelId: "C0ROOM" },
    "room.md",
    { body },
  );
  const edited = await s.put({ kind: "everyone" }, "a.md", { body });
  await s.put({ kind: "everyone" }, "b.md", { body });
  const rewritten = await s.put({ kind: "everyone" }, "c.md", { body });
  const cleared = await s.put({ kind: "everyone" }, "d.md", { body });
  await s.scan();
  // Two processes find the same lines at once.
  s.meanwhile.push(() => s.store.collectMemorySecrets());
  await s.store.collectMemorySecrets();
  expect(await s.notices()).toBe(1);
  s.channelsOf.clear();
  await db
    .update(memorySecretScans)
    .set({ found: [] })
    .where(eq(memorySecretScans.documentId, cleared));
  await s.revise(edited, 2, { body: "- said otherwise\n" });
  await s.revise(rewritten, 2, { body: `- ${token(1)}\n` });
  await s.scan();
  // The other secret at the same place is told of by a notice of its own.
  expect(await s.sent()).toEqual({ owner: ["b.md 1", "c.md 1"] });

  // The one it could not be told of is no secret kept: back in, they are told.
  s.channelsOf.set(idOf(owner), [room]);
  await s.tomorrow();
  expect(await s.sent()).toEqual({ owner: ["room.md 1"] });
});

test("a line that came to be while a notice of the text before was on its way is told, unless the agent is gone", async () => {
  const s = await scene();
  const owner = idOf(await s.someone("owner", "owner"));
  const id = await s.put({ kind: "everyone" }, "a.md", {
    body: `- ${token()}\n`,
  });
  await s.scan();
  await s.store.collectMemorySecrets();
  const claim = await s.store.claim();
  if (claim === null) throw new Error("no notice");
  await s.revise(id, 2, { body: `- ${token(1)}\n` });
  await s.scan();
  await s.store.settle(claim, { status: "sent", slackTs: "1.1" });
  await s.store.collectMemorySecrets();
  expect(await s.notices()).toBe(2);
  await db
    .update(agents)
    .set({ status: "archived", deletedAt: new Date(), deletedBy: owner })
    .where(eq(agents.id, s.agentId));
  expect(await s.sent()).toEqual({});
});

test("a name that may be the secret is not said, and past twenty files the rest are counted", async () => {
  const s = await scene();
  await s.someone("owner", "owner");
  await s.put({ kind: "everyone" }, "named.md", {
    body: `---\nname: a\ndescription: ${token()}\n---\n\n- one\n`,
  });
  await s.put({ kind: "everyone" }, `${token(1)}.md`, {
    body: `- ${token()}\n`,
  });
  await s.scan();
  expect(await s.sent()).toEqual({ owner: ["null 1", "null 3"] });

  for (let at = 0; at < 22; at++) {
    await s.put({ kind: "everyone" }, `${at}.md`, { body: `- ${token()}\n` });
  }
  await s.scan();
  const { owner = [] } = await s.sent();
  expect([owner.length, owner[0]]).toEqual([21, "+2"]);
  await s.tomorrow();
  expect(await s.sent()).toEqual({});
});

test("a notice says no name that looks like a secret, whichever of the lines it is of", async () => {
  const s = await scene();
  await s.someone("owner", "owner");
  const named = (name: string, description = "d") =>
    `---\nname: ${name}\ndescription: ${description}\n---\n\n- ${token(1)}\n`;
  const lookAgain = (linesOf?: (body: string) => number[]) =>
    db
      .update(memorySecretScans)
      .set({ rules: "rules-0" })
      .then(() => s.scan(linesOf));
  const only = (at: number) => (body: string) =>
    memorySecretLines(body).filter((line) => line === at);

  // One line is told of, then the other.
  await s.put({ kind: "everyone" }, "a.md", { body: named("a", token()) });
  await s.scan(only(3));
  expect(await s.sent()).toEqual({ owner: ["null 3"] });
  await lookAgain();
  expect(await s.sent()).toEqual({ owner: ["null 6"] });

  // Rules that do not find it in the text find it in the name or the path.
  await s.put({ kind: "everyone" }, "b.md", { body: named(token()) });
  await s.put({ kind: "everyone" }, `${token()}.md`, { body: named("plain") });
  await s.put({ kind: "everyone" }, "c.md", { body: named("plain") });
  await s.scan(only(6));
  expect(await s.sent()).toEqual({ owner: ["null 6", "null 6", "plain 6"] });
});

test("a manager with no linked account has it in the console, once, and the owner's message goes out all the same", async () => {
  const s = await scene();
  const owner = await s.someone("owner", "owner");
  const lead = await s.someone("lead", "member", {
    inTeam: true,
    linked: false,
  });
  const apart = await s.someone("apart", "owner", { linked: false });
  await s.channel("C0ROOM", {
    kind: "channel",
    slackTeamId: "T1",
    channelId: "C0ROOM",
  });
  const body = `- ${token()}\n`;
  await s.put({ kind: "everyone" }, "a.md", { body });
  await s.put(
    { kind: "channel", slackTeamId: "T1", channelId: "C0ROOM" },
    "room.md",
    { body },
  );
  // Nobody but the manager may change this one: no message is sent of it.
  const alone = { kind: "person" as const, userId: idOf(lead) };
  const own = await s.put(alone, "own.md", { body });
  await s.scan();
  await s.store.collectMemorySecrets();
  // The message did not go out yet; the console has it at once.
  expect(await s.inConsole(lead)).toEqual([["a.md 1", "own.md 1"]]);
  expect(await s.inConsole(owner)).toEqual([]);
  await s.tomorrow();
  await s.store.collectMemorySecrets();
  expect(await s.inConsole(lead)).toEqual([["a.md 1", "own.md 1"]]);

  const claim = await s.store.claim();
  if (claim === null) throw new Error("no notice");
  await s.store.settle(claim, { status: "sent", slackTs: "1.1" });
  expect(await s.inConsole(owner)).toEqual([["a.md 1"]]);
  // A manager is told, so the other owner is not; and nobody of the channel,
  // as nobody is known to be in it.
  expect(await s.inConsole(apart)).toEqual([]);

  // Its file changed elsewhere, a line no message was sent of is still listed.
  await s.revise(own, 2, { body: `${body}- said\n` });
  await s.scan();
  await s.store.collectMemorySecrets();
  expect(await s.inConsole(lead)).toEqual([["own.md 1"], ["a.md 1"]]);
  // So is the same line of a file that came later.
  await s.put(alone, "late.md", { body });
  await s.scan();
  await s.store.collectMemorySecrets();
  expect(await s.inConsole(lead)).toEqual([
    ["late.md 1"],
    ["own.md 1"],
    ["a.md 1"],
  ]);
});

test("with no app to send by, the console tells those who may change the file, and the app once connected sends it still", async () => {
  const s = await scene();
  const lead = await s.someone("lead", "member", { inTeam: true });
  const plain = await s.someone("plain", "member");
  await db.update(slackApps).set({ state: "deleted" });
  const body = `- ${token()}\n`;
  const file = await s.put({ kind: "everyone" }, "a.md", { body });
  await s.put({ kind: "person", userId: idOf(plain) }, "own.md", { body });
  // Known to be in the channel now, as the console knows it.
  const room = await s.channel("C0ROOM", {
    kind: "channel",
    slackTeamId: "T1",
    channelId: "C0ROOM",
  });
  s.channelsOf.set(idOf(lead), [room]);
  const inRoom = await s.put(
    { kind: "channel", slackTeamId: "T1", channelId: "C0ROOM" },
    "room.md",
    { body },
  );
  await s.scan();
  expect(await s.sent()).toEqual({});
  // Whom Slack reaches in the channel is asked again before the day is over.
  expect(
    await db
      .select({ id: memorySecretScans.documentId })
      .from(memorySecretScans)
      .where(lt(memorySecretScans.tellAfter, new Date(Date.now() + 3_600_000))),
  ).toEqual([{ id: inRoom }]);
  expect(await s.inConsole(lead)).toEqual([["a.md 1", "room.md 1"]]);
  expect(await s.inConsole(plain)).toEqual([["own.md 1"]]);

  // Its file changed elsewhere, the line is still listed.
  await s.revise(file, 2, { body: `${body}- said\n` });
  await s.scan();
  expect(await s.sent()).toEqual({});
  expect(await s.inConsole(lead)).toEqual([["a.md 1"], ["room.md 1"]]);

  // Another line of the same file is a notice of its own.
  await s.revise(file, 3, { body: `${body}- ${token(1)}\n` });
  await s.scan();
  expect(await s.sent()).toEqual({});
  expect(await s.inConsole(lead)).toEqual([["a.md 1,2"], ["room.md 1"]]);

  await db.update(slackApps).set({ state: "created" });
  await s.tomorrow();
  expect(await s.sent()).toEqual({
    lead: ["a.md 1,2", "room.md 1"],
    plain: ["own.md 1"],
  });
  // What it lists already it does not list again.
  expect(await s.inConsole(lead)).toEqual([["a.md 1,2"], ["room.md 1"]]);
  await s.tomorrow();
  expect(await s.sent()).toEqual({});
});

test("lines in no folder that came from a person's own 1:1 alone are told to that person", async () => {
  const s = await scene();
  await s.someone("owner", "owner");
  await s.someone("lead", "member", { inTeam: true });
  await s.someone("other", "member");
  const plain = idOf(await s.someone("plain", "member"));
  const dm = await s.conversation({ personUserId: plain });
  const by = await s.session({ under: dm, by: plain });
  await s.put(null, "own.md", { by, body: `- ${token()}\n` });
  await s.scan();
  expect(await s.sent()).toEqual({ plain: ["own.md 1"] });
  await s.tomorrow();
  expect(await s.sent()).toEqual({});
});
