import { slackMcpWaitText, type UserLocale } from "@werft-ai/contracts";
import type { SurfaceOutboxBody } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { agentsHeldBy } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  fromWaits,
  type McpAccountOwner,
  waitGoesOn,
  waitMendedBy,
} from "./connection-wait-rule.ts";
import { managesWorkspace } from "./manages-workspace.ts";

/** What a wait lacks, and the account its person may connect for it now. */
type ConnectionWaitOffer = {
  server: string;
  again: boolean;
  account: McpAccountOwner | undefined;
};

/**
 * What to offer the person of each of the waits `ids` whose work would go on.
 * A role may change while it waits, so what offers to connect an account asks
 * as it is shown.
 */
export async function connectionWaitOffers(
  db: Database,
  ids: readonly string[],
): Promise<ReadonlyMap<string, ConnectionWaitOffer>> {
  const offers = new Map<string, ConnectionWaitOffer>();
  if (ids.length === 0) return offers;
  const rows = rowsOf<
    Omit<ConnectionWaitOffer, "account"> & {
      id: string;
      workspaceId: string;
      userId: string;
      agentId: string;
    } & Record<McpAccountOwner, boolean>
  >(
    await db.execute(sql`
      SELECT w.id, sv.name AS server, w.account IS NOT NULL AS again,
        l.workspace_id AS "workspaceId", w.requester_user_id AS "userId",
        r.agent_id AS "agentId", ${waitMendedBy(db, "own")} AS own,
        ${waitMendedBy(db, "agent")} AS agent,
        ${waitMendedBy(db, "workspace")} AS workspace
      ${fromWaits()} WHERE w.id IN (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}) AND ${waitGoesOn(db)}`),
  );
  for (const row of rows) {
    const accounts = (["own", "agent", "workspace"] as const).filter(
      (account) => row[account],
    );
    offers.set(row.id, {
      server: row.server,
      again: row.again,
      account: await connectableBy(db, row, accounts),
    });
  }
  return offers;
}

/** The first of `accounts` the person may connect now; undefined for none. */
export async function connectableBy(
  db: Database,
  who: { workspaceId: string; userId: string; agentId: string },
  accounts: readonly McpAccountOwner[],
): Promise<McpAccountOwner | undefined> {
  const { workspaceId, userId, agentId } = who;
  if (accounts.includes("own")) return "own";
  if (accounts.length === 0) return undefined;
  if (await managesWorkspace(db, workspaceId, userId)) {
    return accounts.includes("workspace") ? "workspace" : accounts[0];
  }
  // As `agent.manage`: a team's member uses the account, and connects none.
  return accounts.includes("agent") &&
    (await agentsHeldBy(db, workspaceId, userId, [agentId], "manager")).has(
      agentId,
    )
    ? "agent"
    : undefined;
}

/**
 * What a line about work that waits for an account says to a person who can
 * connect `account`, or, with none they can, what it says to anyone. `body` is
 * the line as written, for whichever they were then.
 */
export function saidToConnect<Body extends SurfaceOutboxBody>(
  body: Body,
  wait: { server: string; again: boolean },
  account: McpAccountOwner | undefined,
  locale: UserLocale,
): Omit<Body, "connects" | "over"> &
  Pick<SurfaceOutboxBody, "connects" | "over"> {
  const { connects: _, over, ...rest } = body;
  const plain = over ?? body.text;
  if (account === undefined) return { ...rest, text: plain };
  return {
    ...rest,
    text: slackMcpWaitText(locale, "needed", wait),
    // Once it would not go on by itself any more.
    over: plain,
    connects: { account, again: wait.again, server: wait.server },
  };
}
