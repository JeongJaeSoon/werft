import { randomUUID } from "node:crypto";
import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import type { Notice } from "@werft-ai/contracts/notices";
import {
  type ADDRESS_DM_TO,
  addressRequestsCancelledDmKey,
  addressRequestsDecidedDmKey,
  surfaceOutboxSaid,
} from "@werft-ai/platform";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { addressAskerTold } from "../access-control/index.ts";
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
  AskedIn,
  CancelledAddressRequest,
  DecidedAddressRequests,
} from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { personNoticeBody } from "./person-notices.ts";
import { keepNotices } from "./system-notices.ts";

type Refused = { state: "refused"; reason: string };

/** One message: to whom, of which of their addresses, asked from where. */
type Telling = {
  userId: string;
  askedIn: AskedIn | null;
  addresses: string[];
  dedupeKey: string;
};

/**
 * Each notice to a person who asked for some of the agent's addresses, in the
 * console and from the agent's app. Left out: one who is no member now or is
 * not told of the agent, and in Slack an agent with no app there and a person
 * with no account linked where it is installed.
 */
async function tellAskers(
  tx: Database,
  input: {
    agentId: string;
    tellings: readonly Telling[];
    tells: keyof typeof ADDRESS_DM_TO;
    settled: { state: "cancelled" | "allowed" } | Refused;
  },
): Promise<void> {
  const askers = [...new Set(input.tellings.map(({ userId }) => userId))];
  if (askers.length === 0) return;
  const noticeOf = ({ addresses, askedIn }: Telling) =>
    ({
      kind: "address_requests_settled",
      facts: {
        agent: { agent: input.agentId },
        addresses,
        ...(askedIn && { asked_in: { session: askedIn.sessionId } }),
        ...input.settled,
      },
    }) satisfies Notice;
  const asker = and(
    eq(agents.id, input.agentId),
    inArray(memberships.userId, askers),
    isNull(users.disabledAt),
    addressAskerTold(tx, {
      workspaceId: sql`${memberships.workspaceId}`,
      userId: sql`${memberships.userId}`,
      agentId: sql`${agents.id}`,
    }),
  );
  const told = await tx
    .select({
      userId: memberships.userId,
      workspaceId: memberships.workspaceId,
    })
    .from(agents)
    .innerJoin(memberships, eq(memberships.workspaceId, agents.workspaceId))
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(asker);
  await keepNotices(
    tx,
    input.tellings.flatMap((telling) =>
      told
        .filter(({ userId }) => userId === telling.userId)
        .map((person) => ({
          ...person,
          sourceKey: telling.dedupeKey,
          notice: noticeOf(telling),
        })),
    ),
  );
  const people = await tx
    .selectDistinctOn([memberships.userId], {
      userId: memberships.userId,
      workspaceId: agents.workspaceId,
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
      ),
    )
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(asker)
    .orderBy(memberships.userId, slackInstallations.id);
  const rows: (typeof slackOutbox.$inferInsert)[] = [];
  for (const telling of input.tellings) {
    const person = people.find(({ userId }) => userId === telling.userId);
    if (person === undefined) continue;
    const { askedIn } = telling;
    const locale = (person.locale as UserLocale | null) ?? DEFAULT_USER_LOCALE;
    rows.push({
      id: randomUUID(),
      workspaceId: person.workspaceId,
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
          ...(await personNoticeBody(
            tx,
            { ...person, locale },
            noticeOf(telling),
          )),
          locale,
          // The console tells no one who only asked.
          under_stop: "goes",
          ...(askedIn !== null && {
            asked_in_session_id: askedIn.sessionId,
            ...(askedIn.memberOf.length > 0 && {
              member_of: {
                user_id: telling.userId,
                channels: askedIn.memberOf.map((channel) => ({
                  agent_id: channel.agentId,
                  channel_id: channel.channelId,
                })),
              },
            }),
          }),
        },
      }),
      dedupeKey: telling.dedupeKey,
    });
  }
  if (rows.length === 0) return;
  await tx.insert(slackOutbox).values(rows);
  await wakeSlack(tx, "outbox");
}

const addressesOf = (asks: readonly { host: string; port: number }[]) =>
  asks.map(({ host, port }) => `${host}:${port}`).sort();

/** Tells whoever asked that a change of the agent's managing team cancelled it. */
export const enqueueAddressRequestsCancelledDms = (
  tx: Database,
  input: {
    workspaceId: string;
    agentId: string;
    changeId: string;
    cancelled: readonly CancelledAddressRequest[];
  },
): Promise<void> => {
  const askers = new Set(input.cancelled.flatMap((ask) => ask.askedBy));
  return tellAskers(tx, {
    agentId: input.agentId,
    tellings: [...askers].map((userId) => ({
      userId,
      askedIn: null,
      addresses: addressesOf(
        input.cancelled.filter((ask) => ask.askedBy.includes(userId)),
      ),
      dedupeKey: addressRequestsCancelledDmKey(
        input.agentId,
        userId,
        input.changeId,
      ),
    })),
    tells: "addresses.cancelled",
    settled: { state: "cancelled" },
  });
};

/**
 * Tells everyone who asked, but whoever decided it, what an owner answered:
 * one message for all they asked from one session, which is what it is held to
 * as it goes.
 */
export async function enqueueAddressRequestsDecidedDms(
  tx: Database,
  { reason, asks }: DecidedAddressRequests,
): Promise<void> {
  for (const agentId of new Set(asks.map((ask) => ask.agentId))) {
    const told = asks
      .filter((ask) => ask.agentId === agentId)
      .flatMap(({ askedBy, ...ask }) =>
        askedBy.map((asker) => ({ ...asker, ...ask })),
      );
    const groups = new Map<string, typeof told>();
    for (const one of told) {
      const key = `${one.userId} ${one.askedIn?.sessionId ?? ""}`;
      groups.set(key, [...(groups.get(key) ?? []), one]);
    }
    await tellAskers(tx, {
      agentId,
      tellings: [...groups.values()].flatMap((ofOne) => {
        const [first] = ofOne;
        const [decisionId] = ofOne.map((ask) => ask.requestId).sort();
        if (first === undefined || decisionId === undefined) return [];
        return {
          userId: first.userId,
          askedIn: first.askedIn,
          addresses: addressesOf(ofOne),
          dedupeKey: addressRequestsDecidedDmKey(
            agentId,
            first.userId,
            decisionId,
          ),
        };
      }),
      tells: "addresses.decided",
      settled:
        reason === null ? { state: "allowed" } : { state: "refused", reason },
    });
  }
}
