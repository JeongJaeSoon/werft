import { randomUUID } from "node:crypto";
import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import {
  addressRequestsCancelledDmKey,
  addressRequestsCancelledText,
  addressRequestsDecidedDmKey,
  addressRequestsDecidedText,
  surfaceOutboxSaid,
} from "@werft-ai/platform";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agents,
  linkedAccounts,
  memberships,
  slackApps,
  slackInstallations,
  slackOutbox,
  users,
} from "../schema.ts";
import type {
  CancelledAddressRequest,
  DecidedAddressRequests,
} from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";

type Ask = { host: string; port: number; askedBy: readonly string[] };

/**
 * One direct message from the agent's app to each person who asked for some of
 * the addresses, naming theirs. Left out: an agent with no Slack app, a person
 * with no account linked where it is installed, and one who may not sign in to
 * the workspace.
 */
async function tellAskers(
  tx: Database,
  input: {
    workspaceId: string;
    agentId: string;
    asks: readonly Ask[];
    tells: "addresses.cancelled" | "addresses.decided";
    textOf: (locale: UserLocale, agent: string, addresses: string[]) => string;
    keyOf: (userId: string) => string;
  },
): Promise<void> {
  const askers = [...new Set(input.asks.flatMap((ask) => ask.askedBy))];
  if (askers.length === 0) return;
  const people = await tx
    .selectDistinctOn([memberships.userId], {
      userId: memberships.userId,
      agentName: agents.name,
      locale: users.locale,
      slackAppId: slackApps.id,
      installationId: slackInstallations.id,
      slackUserId: linkedAccounts.externalUserId,
    })
    .from(agents)
    .innerJoin(
      slackApps,
      and(
        eq(slackApps.agentId, agents.id),
        eq(slackApps.workspaceId, agents.workspaceId),
        eq(slackApps.kind, "agent"),
        eq(slackApps.state, "created"),
      ),
    )
    .innerJoin(
      slackInstallations,
      and(
        eq(slackInstallations.appId, slackApps.appId),
        eq(slackInstallations.workspaceId, agents.workspaceId),
        eq(slackInstallations.status, "verified"),
      ),
    )
    .innerJoin(
      linkedAccounts,
      and(
        eq(linkedAccounts.workspaceId, agents.workspaceId),
        eq(linkedAccounts.provider, "slack"),
        eq(linkedAccounts.status, "active"),
        eq(linkedAccounts.externalTenant, slackInstallations.teamId),
      ),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.workspaceId, agents.workspaceId),
        eq(memberships.userId, linkedAccounts.userId),
        isNull(memberships.disabledAt),
        isNull(memberships.blockedAt),
      ),
    )
    .innerJoin(
      users,
      and(eq(users.id, memberships.userId), isNull(users.disabledAt)),
    )
    .where(
      and(eq(agents.id, input.agentId), inArray(memberships.userId, askers)),
    )
    .orderBy(memberships.userId, slackInstallations.id);
  if (people.length === 0) return;
  await tx.insert(slackOutbox).values(
    people.map((person) => {
      const locale =
        (person.locale as UserLocale | null) ?? DEFAULT_USER_LOCALE;
      return {
        id: randomUUID(),
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        slackAppId: person.slackAppId,
        installationId: person.installationId,
        channelId: person.slackUserId,
        threadTs: "",
        slackUserId: null,
        sessionId: null,
        sessionLinkId: null,
        ...surfaceOutboxSaid({
          kind: "agent_admin_dm",
          body: {
            tells: input.tells,
            text: input.textOf(
              locale,
              person.agentName,
              input.asks
                .filter((ask) => ask.askedBy.includes(person.userId))
                .map(({ host, port }) => `${host}:${port}`)
                .sort(),
            ),
            locale,
            // The console tells no one who only asked.
            under_stop: "goes",
          },
        }),
        dedupeKey: input.keyOf(person.userId),
      };
    }),
  );
  await wakeSlack(tx, "outbox");
}

/** Tells whoever asked that a change of the agent's managing team cancelled it. */
export const enqueueAddressRequestsCancelledDms = (
  tx: Database,
  input: {
    workspaceId: string;
    agentId: string;
    changeId: string;
    cancelled: readonly CancelledAddressRequest[];
  },
): Promise<void> =>
  tellAskers(tx, {
    workspaceId: input.workspaceId,
    agentId: input.agentId,
    asks: input.cancelled,
    tells: "addresses.cancelled",
    textOf: addressRequestsCancelledText,
    keyOf: (userId) =>
      addressRequestsCancelledDmKey(input.agentId, userId, input.changeId),
  });

/** Tells everyone who asked, but whoever decided it, what an owner answered. */
export async function enqueueAddressRequestsDecidedDms(
  tx: Database,
  { workspaceId, decidedBy, reason, asks }: DecidedAddressRequests,
): Promise<void> {
  for (const agentId of new Set(asks.map((ask) => ask.agentId))) {
    const ofAgent = asks.filter((ask) => ask.agentId === agentId);
    const [decisionId] = ofAgent.map((ask) => ask.requestId).sort();
    await tellAskers(tx, {
      workspaceId,
      agentId,
      asks: ofAgent.map((ask) => ({
        ...ask,
        askedBy: ask.askedBy.filter((userId) => userId !== decidedBy),
      })),
      tells: "addresses.decided",
      textOf: (locale, agent, addresses) =>
        addressRequestsDecidedText(locale, agent, addresses, reason),
      keyOf: (userId) =>
        addressRequestsDecidedDmKey(agentId, userId, decisionId as string),
    });
  }
}
