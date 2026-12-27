// Test fixtures only: a workspace whose own Slack app is installed at a fake
// Slack, with two linked admins to tell things to.
import { randomBytes, randomUUID } from "node:crypto";
import {
  agentIdentities,
  createPostgresLoginMethodStore,
  createPostgresSecretStore,
  type Database,
  linkedAccounts,
  type loginProviders,
  memberships,
  receipts,
  registerSlackInstallation,
  slackApps,
  slackInstallations,
  slackMemberNotices,
  transferPrimaryOwner,
  users,
  verifySlackInstallation,
  webSessions,
  workspaces,
} from "@werft-ai/db";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { SecretKey } from "@werft-ai/platform";
import { startFakeSlackApi } from "@werft-ai/testkit/fakes/slack";
import { eq } from "drizzle-orm";
import { createSlackBotApi, slackBotToken } from "../../wiring/chat-slack.ts";
import { slackMemberNoticeStep } from "../member-notices.ts";

const TEAM = "T0ACME";

export function memberNoticeWorld() {
  const keyHex = randomBytes(32).toString("hex");
  const key = SecretKey.fromHex(keyHex, "TEST_KEY");
  const slack = startFakeSlackApi({ teamId: TEAM });

  /** One pass of the step; `send` stands in for fetch. */
  const step = (
    db: Database,
    send?: (...sent: Parameters<typeof fetch>) => Promise<Response>,
  ) =>
    slackMemberNoticeStep(
      {
        db,
        slack: createSlackBotApi({
          apiUrl: slack.url,
          ...(send === undefined ? {} : { fetch: send as typeof fetch }),
        }),
        botToken: (workspaceId, slackAppId) =>
          slackBotToken(
            createPostgresSecretStore(db, key),
            workspaceId,
            slackAppId,
          ),
        consoleOrigin: "https://werft.example.invalid",
        logger: { info: () => {}, warn: () => {} },
      },
      { limit: 20, deadline: Date.now() + 30_000 },
    );

  async function world(db: Database) {
    const workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "한빛랩" });
    const appId = `A${randomBytes(4).toString("hex").toUpperCase()}`;
    const appRowId = randomUUID();
    await db.insert(slackApps).values({
      id: appRowId,
      workspaceId,
      kind: "link",
      state: "created",
      appId,
      clientId: `1.${appId}`,
      redirectUrl: "https://example.invalid/slack/callback",
      botTokenRef: `slack_app:${appRowId}/slack_bot_token`,
    });
    const bot = randomBytes(16).toString("hex");
    await createPostgresSecretStore(db, key).put(
      {
        workspaceId,
        owner: { kind: "slack_app", id: appRowId },
        purpose: "slack_bot_token",
      },
      bot,
    );
    slack.apps.set(appId, {
      appId,
      clientId: `1.${appId}`,
      clientSecret: randomBytes(8).toString("hex"),
      signingSecret: randomBytes(8).toString("hex"),
      manifest: {},
      botTokens: [bot],
    });
    await registerSlackInstallation(db, { appId, teamId: TEAM, workspaceId });
    await verifySlackInstallation(db, {
      appId,
      teamId: TEAM,
      botUserId: "U0OWNBOT",
    });

    const admin = async (displayName: string) => {
      const id = randomUUID();
      const slackUserId = `U${randomBytes(4).toString("hex").toUpperCase()}`;
      await db.insert(users).values({
        id,
        email: `${id}@example.invalid`,
        passwordHash: "argon2id$placeholder",
        displayName,
        locale: "ko",
      });
      await db
        .insert(memberships)
        .values({ workspaceId, userId: id, role: "admin" });
      await db.insert(linkedAccounts).values({
        id: randomUUID(),
        workspaceId,
        userId: id,
        provider: "slack",
        externalTenant: TEAM,
        externalUserId: slackUserId,
        verifiedVia: "slack_oidc",
        verifiedAt: new Date(),
      });
      return { id, slackUserId };
    };
    const from = await admin("박하린");
    const to = await admin("김도현");
    await db
      .update(workspaces)
      .set({ primaryOwnerUserId: from.id })
      .where(eq(workspaces.id, workspaceId));

    return {
      from,
      to,
      told: (person: { slackUserId: string }) =>
        slack.messages.filter(
          (message) => message.channelId === person.slackUserId,
        ),
      transfer: () =>
        transferPrimaryOwner(db, {
          workspaceId,
          fromUserId: from.id,
          toUserId: to.id,
          proof: { kind: "password", passwordHash: "argon2id$placeholder" },
          requestId: randomUUID(),
        }),
      /** `to` connects an account of theirs at this sign-in service. */
      connectLogin: async (provider: typeof loginProviders.$inferSelect) => {
        const sessionId = randomUUID();
        await db.insert(webSessions).values({
          id: sessionId,
          userId: to.id,
          tokenHash: randomBytes(32),
          expiresAt: new Date(Date.now() + 60_000),
        });
        return createPostgresLoginMethodStore(db).link({
          provider: {
            id: provider.id,
            configRevision: provider.configRevision,
          },
          issuer: provider.issuer,
          subject: randomUUID(),
          vouchedEmail: null,
          userId: to.id,
          sessionId,
          proof: { kind: "password_entered" },
          workspaceId,
          newLoginMethodId: randomUUID(),
          requestId: randomUUID(),
        });
      },
      /** The receipt an admin's revoke of the new owner's key leaves. */
      revokeKey: () =>
        db.insert(receipts).values({
          id: randomUUID(),
          ownerId: workspaceId,
          operation: "revoke_api_key",
          targetRef: { resource: { kind: "api_key", id: randomUUID() } },
          status: "succeeded",
          result: {
            name: "배포 스크립트",
            by_admin: true,
            owner_user_id: to.id,
            reason: "글로 적은 까닭",
          },
          actor: { actor_user_id: from.id, agent_id: null },
        }),
      /** An agent whose installed Slack app lacks what this build asks for. */
      staleAgentApp: async () => {
        const agentId = randomUUID();
        await fixtureAgent(db, {
          id: agentId,
          workspaceId,
          managingTeamId: await fixtureTeam(db, workspaceId),
          slug: `a-${agentId.slice(0, 8)}`,
          name: "문서",
        });
        const id = randomUUID();
        const agentAppId = `A${randomBytes(4).toString("hex").toUpperCase()}`;
        await db.insert(slackApps).values({
          id,
          workspaceId,
          kind: "agent",
          agentId,
          state: "created",
          appId: agentAppId,
          clientId: `1.${agentAppId}`,
          redirectUrl: "https://example.invalid/slack/callback",
          botScopes: ["chat:write"],
        });
        const installationId = randomUUID();
        await db.insert(slackInstallations).values({
          id: installationId,
          workspaceId,
          appId: agentAppId,
          teamId: TEAM,
        });
        await db.insert(agentIdentities).values({
          id: randomUUID(),
          workspaceId,
          agentId,
          provider: "slack_bot",
          installationId,
          externalPrincipalId: "U1",
          credentialRef: `slack_app:${id}/slack_bot_token`,
          status: "active",
        });
      },
      statuses: async () =>
        (
          await db
            .select({ status: slackMemberNotices.status })
            .from(slackMemberNotices)
            .where(eq(slackMemberNotices.workspaceId, workspaceId))
        ).map((row) => row.status),
      installStatus: async () =>
        (
          await db
            .select({ status: slackInstallations.status })
            .from(slackInstallations)
            .where(eq(slackInstallations.workspaceId, workspaceId))
        )[0]?.status,
    };
  }

  return { slack, keyHex, step, world };
}
