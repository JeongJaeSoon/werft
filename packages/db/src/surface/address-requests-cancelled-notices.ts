import { randomUUID } from "node:crypto";
import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import {
  addressRequestsCancelledDmKey,
  addressRequestsCancelledText,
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
import type { CancelledAddressRequest } from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";

/**
 * Tells each person who asked for an address that a change of the agent's
 * managing team cancelled it: one direct message from the agent's app per
 * person and change. Left out: an agent with no Slack app, a person with no
 * account linked where it is installed, and one no longer in the workspace.
 */
export async function enqueueAddressRequestsCancelledDms(
  tx: Database,
  input: {
    workspaceId: string;
    agentId: string;
    changeId: string;
    cancelled: readonly CancelledAddressRequest[];
  },
): Promise<void> {
  const askers = new Set(
    input.cancelled.flatMap((ask) => ask.requestedByUserId ?? []),
  );
  if (askers.size === 0) return;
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
      ),
    )
    .innerJoin(
      users,
      and(eq(users.id, memberships.userId), isNull(users.disabledAt)),
    )
    .where(
      and(
        eq(agents.id, input.agentId),
        inArray(memberships.userId, [...askers]),
      ),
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
            tells: "addresses.cancelled",
            text: addressRequestsCancelledText(
              locale,
              person.agentName,
              input.cancelled
                .filter((ask) => ask.requestedByUserId === person.userId)
                .map(({ host, port }) => `${host}:${port}`)
                .sort(),
            ),
            locale,
            // The console tells no one who only asked.
            under_stop: "goes",
          },
        }),
        dedupeKey: addressRequestsCancelledDmKey(
          input.agentId,
          person.userId,
          input.changeId,
        ),
      };
    }),
  );
  await wakeSlack(tx, "outbox");
}
