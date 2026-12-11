import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import type { SurfacePromptCard } from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import {
  createPostgresPushRequests,
  pushDeciderKind,
} from "../action/index.ts";
import { conversationSessionSourceParticipation } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { linkedAccounts } from "../schema.ts";
import {
  answerSurfaceOf,
  createPostgresPendingRequests,
} from "../sessions/index.ts";

/**
 * A posted card's request as stored, for its redraw: in the card's own
 * language, with where and by whom it was decided. Null for a key that
 * names no card, or a request outside the owner's sessions.
 */
export async function promptCardOf(
  db: Database,
  row: {
    ownerId: string;
    workspaceId: string;
    teamId: string;
    dedupeKey: string;
    body: unknown;
    sessionId: string;
  },
): Promise<SurfacePromptCard | null> {
  const [prefix, , ...rest] = row.dedupeKey.split(":");
  const requestId = rest.join(":");
  let display: SurfacePromptCard["display"] | null = null;
  let decidedVia: SurfacePromptCard["decidedVia"] = null;
  if (prefix === "push") {
    const push = await createPostgresPushRequests(db).displayOf(
      row.ownerId,
      row.sessionId,
      requestId,
    );
    if (push === null) return null;
    display = { kind: "push", ...push };
    const principal = await pushDeciderKind(db, requestId);
    // A Slack press decides as the installation; anyone else is the web's.
    decidedVia =
      principal === null
        ? null
        : principal === "installation"
          ? "slack"
          : "web";
  } else if (prefix === "prompt") {
    display = await createPostgresPendingRequests(
      db,
      conversationSessionSourceParticipation,
    ).displayOf(row.ownerId, row.sessionId, requestId);
    if (display === null) return null;
    const surface = await answerSurfaceOf(db, requestId, row.sessionId);
    decidedVia =
      surface === null ? null : surface === "slack" ? "slack" : "web";
  }
  if (display === null) return null;
  let deciderSlackUserId: string | null = null;
  if (display.decidedByUserId !== null) {
    const [linked] = await db
      .select({ slackUserId: linkedAccounts.externalUserId })
      .from(linkedAccounts)
      .where(
        and(
          eq(linkedAccounts.workspaceId, row.workspaceId),
          eq(linkedAccounts.userId, display.decidedByUserId),
          eq(linkedAccounts.provider, "slack"),
          eq(linkedAccounts.externalTenant, row.teamId),
          eq(linkedAccounts.status, "active"),
        ),
      )
      .limit(1);
    deciderSlackUserId = linked?.slackUserId ?? null;
  }
  const body = row.body as { locale?: UserLocale; link_url?: string };
  return {
    locale: body.locale ?? DEFAULT_USER_LOCALE,
    linkUrl: body.link_url ?? null,
    decidedVia,
    deciderSlackUserId,
    display,
  };
}
