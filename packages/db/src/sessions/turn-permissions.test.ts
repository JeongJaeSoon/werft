import { expect, test } from "bun:test";
import { emptyPermissionPolicy } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresPermissionStore } from "../access-control/permission-store.ts";
import {
  createPostgresSessionUnitOfWork,
  interruptRevokedTurns,
} from "../index.ts";
import * as schema from "../schema.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import {
  allowGuests,
  linkSlackAccount,
  withGuestUseOpen,
} from "../testing/linked-slack.ts";
import { acting, idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import {
  claimLaunch,
  queuedSession,
  sampleAppCatalog,
  sendInput,
} from "../testing/sessions.ts";
import {
  slackAcceptanceStage,
  slackStart,
} from "../testing/slack-acceptance.ts";
import { fixtureRelease, TEST_MODEL } from "../testing/spec-pins.ts";

test("a team denial interrupts only its requester's running turn once, even after a missed notification", async () => {
  const client = await migratedPGlite();
  try {
    const db = drizzle(client, { schema });
    const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
    const workspaceId = crypto.randomUUID();
    await db
      .insert(schema.workspaces)
      .values({ id: workspaceId, slug: "test", name: "Test" });
    const admin = await person(db, workspaceId, "admin");
    const member = await person(db, workspaceId, "member");
    const operators = await fixtureTeam(db, workspaceId);
    for (const caller of [member, admin])
      await joinTeam(db, admin, operators, caller);
    const team = await newTeam(db, admin);
    const agentReleaseId = await fixtureRelease(db, workspaceId);
    const run = async (principal: typeof member) => {
      const sessionId = await queuedSession(db, { principal, agentReleaseId });
      const { worker } = await claimLaunch(db, gateway, sessionId);
      expect(
        (await gateway.nextInput(worker.principal, worker.scope)).input,
      ).not.toBeNull();
      return sessionId;
    };
    const first = await run(member);
    await run(admin);
    const store = createPostgresPermissionStore(db);
    await store.replace(acting(admin), {
      revision: 0,
      policy: {
        ...emptyPermissionPolicy(workspaceId),
        assignments: [
          {
            target: { kind: "team", id: team },
            roles: [],
            groups: [],
            permissions: [{ action: "session.submit", effect: "deny" }],
          },
          {
            target: { kind: "user", id: idOf(admin) },
            roles: [],
            groups: [],
            permissions: [{ action: "session.control", effect: "deny" }],
          },
        ],
      },
    });
    expect(await interruptRevokedTurns(db, workspaceId)).toBe(0);
    await joinTeam(db, admin, team, member);
    expect(await interruptRevokedTurns(db, crypto.randomUUID())).toBe(0);
    expect(await interruptRevokedTurns(db)).toBe(1);
    expect(await interruptRevokedTurns(db, workspaceId)).toBe(0);
    const { controlIntents } = schema;
    expect(
      await db
        .select({
          session: controlIntents.sessionId,
          kind: controlIntents.kind,
        })
        .from(controlIntents),
    ).toEqual([{ session: first, kind: "interrupt" }]);
  } finally {
    await client.close();
  }
}, 60000);

test.each([1, 2])(
  "a queued Slack input tied to revision 1 is rechecked at handoff against link revision %i",
  async (revision) => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema });
      const stage = await slackAcceptanceStage(db);
      const accepted = await createPostgresSessionUnitOfWork(
        db,
      ).acceptInputAtomic(slackStart(stage));
      if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
      const sessionId = accepted.response.session_id;
      const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
      const { worker } = await claimLaunch(db, gateway, sessionId);
      const { linkedAccounts, turns } = schema;
      await db
        .update(linkedAccounts)
        .set({ revision })
        .where(eq(linkedAccounts.id, stage.linkedAccountId));
      const { input } = await gateway.nextInput(worker.principal, worker.scope);
      if (revision === 1) {
        expect(input?.message).toBe("write the notes");
      } else {
        expect(input).toBeNull();
        expect(
          await db
            .select({ reason: turns.terminalReason })
            .from(turns)
            .where(eq(turns.sessionId, sessionId)),
        ).toEqual([{ reason: "permission_revoked" }]);
      }
    } finally {
      await client.close();
    }
  },
  60000,
);

test.each([
  ["guest", false],
  ["external", false],
  ["member", true],
] as const)(
  "a queued Slack input goes by what Slack said of its sender: %s",
  async (slackUserKind, handedOut) => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema });
      const stage = await slackAcceptanceStage(db);
      const accepted = await createPostgresSessionUnitOfWork(
        db,
      ).acceptInputAtomic(slackStart(stage));
      if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
      const sessionId = accepted.response.session_id;
      const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
      const { worker } = await claimLaunch(db, gateway, sessionId);
      const { turns } = schema;
      const [kept] = await db
        .select({ auth: turns.requesterAuth })
        .from(turns)
        .where(eq(turns.sessionId, sessionId));
      expect(kept?.auth).toMatchObject({ method: "slack_link" });
      await db
        .update(turns)
        .set({
          requesterAuth: {
            ...(kept?.auth as Record<string, unknown>),
            slack_user_kind: slackUserKind,
          },
        })
        .where(eq(turns.sessionId, sessionId));
      const { input } = await gateway.nextInput(worker.principal, worker.scope);
      expect(input !== null).toBe(handedOut);
    } finally {
      await client.close();
    }
  },
  60000,
);

test("the guest setting is read again as a queued console turn is handed out, for whoever it holds by then", async () => {
  const client = await migratedPGlite();
  try {
    const db = drizzle(client, { schema });
    const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
    const workspaceId = crypto.randomUUID();
    await db
      .insert(schema.workspaces)
      .values({ id: workspaceId, slug: "test", name: "Test" });
    const agentReleaseId = await fixtureRelease(db, workspaceId);
    const [release] = await db
      .select({ agentId: schema.agentReleases.agentId })
      .from(schema.agentReleases)
      .where(eq(schema.agentReleases.id, agentReleaseId));
    const agentId = release?.agentId as string;
    const admin = await person(db, workspaceId, "admin");
    const teamId = await fixtureTeam(db, workspaceId);
    const handedOut = async (
      kind: Parameters<typeof linkSlackAccount>[1]["kind"],
      enabled: boolean,
      role: "member" | "admin" = "member",
      as?: (
        userId: string,
        link: { id: string; revision: number },
      ) => Partial<typeof schema.turns.$inferInsert>,
    ) => {
      const principal = await person(db, workspaceId, role);
      await joinTeam(db, admin, teamId, principal);
      await allowGuests(db, workspaceId, true);
      const sessionId = await queuedSession(db, { principal, agentReleaseId });
      const { worker } = await claimLaunch(db, gateway, sessionId);
      const userId = idOf(principal);
      await linkSlackAccount(db, { workspaceId, agentId, userId, kind });
      if (as !== undefined) {
        const [link] = await db
          .select()
          .from(schema.linkedAccounts)
          .where(eq(schema.linkedAccounts.userId, userId));
        if (link === undefined) throw new Error("no linked account");
        await db
          .update(schema.turns)
          .set(as(userId, link))
          .where(eq(schema.turns.sessionId, sessionId));
      }
      await allowGuests(db, workspaceId, enabled);
      const { input } = await gateway.nextInput(worker.principal, worker.scope);
      return input !== null;
    };
    await withGuestUseOpen(async () => {
      expect(await handedOut("guest", false)).toBe(false);
      expect(await handedOut("guest", true)).toBe(true);
      expect(await handedOut("external", false)).toBe(false);
      expect(await handedOut("external", true)).toBe(true);
    });
    // As shipped, a stored true counts for nothing.
    expect(await handedOut("guest", true)).toBe(false);
    expect(await handedOut("external", true)).toBe(false);
    expect(await handedOut("external", false, "admin")).toBe(true);
    expect(await handedOut("member", false)).toBe(true);
    // Not a word on them yet: not dropped for it.
    expect(await handedOut("untold", false)).toBe(true);

    // A turn the agent carries a person's request on with goes as theirs.
    const CARRIED = {
      wait: () => ({ wait_id: crypto.randomUUID() }),
      follow_up: () => ({ follow_up_id: crypto.randomUUID() }),
      push_decision: () => ({
        push_request_id: crypto.randomUUID(),
        decision: "approve",
      }),
    };
    type Carried = keyof typeof CARRIED;
    const carrying = (method: Carried) => (userId: string) => {
      const root = {
        requester_kind: "user",
        requester_id: userId,
        requester_auth: {
          method: "web_session",
          web_session_id: crypto.randomUUID(),
        },
        via: [],
      };
      return {
        actorId: null,
        requesterKind: "agent",
        requesterId: agentId,
        requesterAuth: { method, ...CARRIED[method](), root },
      };
    };
    for (const method of Object.keys(CARRIED) as Carried[]) {
      const as = carrying(method);
      expect(await handedOut("guest", true, "member", as)).toBe(false);
      expect(await handedOut("external", true, "member", as)).toBe(false);
      expect(await handedOut("external", true, "admin", as)).toBe(true);
      expect(await handedOut("member", true, "member", as)).toBe(true);
      expect(await handedOut("untold", true, "member", as)).toBe(true);
      expect(
        await withGuestUseOpen(() => handedOut("guest", true, "member", as)),
      ).toBe(true);
    }
    // One asked in Slack goes by what Slack said of them then.
    const fromSlack =
      (slack_user_kind: "guest" | "member") =>
      (userId: string, link: { id: string; revision: number }) => {
        const turn = carrying("push_decision")(userId);
        turn.requesterAuth.root.requester_auth = {
          method: "slack_link",
          installation_id: crypto.randomUUID(),
          linked_account_id: link.id,
          linked_account_revision: link.revision,
          slack_user_kind,
        } as never;
        return turn;
      };
    expect(await handedOut("member", true, "member", fromSlack("guest"))).toBe(
      false,
    );
    expect(await handedOut("member", true, "member", fromSlack("member"))).toBe(
      true,
    );
    // A member's own turn in the session a guest started is the member's.
    const colleague = await person(db, workspaceId, "member");
    await joinTeam(db, admin, teamId, colleague);
    expect(
      await handedOut("guest", true, "member", () => ({
        actorId: idOf(colleague),
        requesterId: idOf(colleague),
      })),
    ).toBe(true);
  } finally {
    await client.close();
  }
}, 60000);

test.each(["submission permission", "session share"])(
  "revoking the first requester's %s after claim cancels only that queued turn and hands out the next person's input",
  async (revoked) => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema });
      const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
      const workspaceId = crypto.randomUUID();
      await db
        .insert(schema.workspaces)
        .values({ id: workspaceId, slug: "test", name: "Test" });
      const admin = await person(db, workspaceId, "admin");
      const first = await person(db, workspaceId, "member");
      const second = await person(db, workspaceId, "member");
      const teamId = await fixtureTeam(db, workspaceId);
      for (const caller of [first, second])
        await joinTeam(db, admin, teamId, caller);
      const sessionId = await queuedSession(db, {
        principal: first,
        agentReleaseId: await fixtureRelease(db, workspaceId),
      });
      await sendInput(db, second, sessionId, "second input");
      const { worker } = await claimLaunch(db, gateway, sessionId);
      if (revoked === "session share") {
        await db
          .update(schema.sessions)
          .set({ createdByUserId: idOf(second) })
          .where(eq(schema.sessions.id, sessionId));
        await db
          .insert(schema.sessionShares)
          .values({
            sessionId,
            ownerId: first.ownerId,
            workspaceId,
            scope: "people",
          })
          .onConflictDoUpdate({
            target: schema.sessionShares.sessionId,
            set: { scope: "people" },
          });
      } else {
        await createPostgresPermissionStore(db).replace(acting(admin), {
          revision: 0,
          policy: {
            ...emptyPermissionPolicy(workspaceId),
            assignments: [
              {
                target: { kind: "user", id: idOf(first) },
                roles: [],
                groups: [],
                permissions: [{ action: "session.submit", effect: "deny" }],
              },
            ],
          },
        });
      }
      const next = () => gateway.nextInput(worker.principal, worker.scope);
      expect((await next()).input).toBeNull();
      const { turns, queueMessages, receipts } = schema;
      expect(
        await db
          .select({
            status: turns.status,
            reason: turns.terminalReason,
            started: turns.startedAt,
          })
          .from(turns)
          .where(eq(turns.sessionId, sessionId))
          .orderBy(asc(turns.sequence)),
      ).toEqual([
        { status: "cancelled", reason: "permission_revoked", started: null },
        { status: "queued", reason: null, started: null },
      ]);
      expect(
        await db
          .select()
          .from(queueMessages)
          .where(eq(queueMessages.sessionId, sessionId)),
      ).toHaveLength(1);
      expect(
        await db
          .select({ error: receipts.error })
          .from(receipts)
          .where(eq(receipts.status, "failed")),
      ).toMatchObject([{ error: { code: "FORBIDDEN" } }]);
      expect((await next()).input).toMatchObject({
        turn_id: "2",
        message: "second input",
      });
    } finally {
      await client.close();
    }
  },
  60000,
);
