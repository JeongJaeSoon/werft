import {
  DEFAULT_USER_LOCALE,
  slackDateTime,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  drawNotice,
  type Notice,
  type NoticePart,
  noticeText,
} from "@werft-ai/contracts/notices";
import type { SurfaceOutboxBody, SurfaceOutboxEntry } from "@werft-ai/platform";
import { and, eq, or } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { conversations, slackInstallations, workspaces } from "../schema.ts";
import {
  byIdAlone,
  noticesNow,
  peopleIn,
  slackAccountsIn,
  surelyOpens,
  untitled,
} from "./notices-now.ts";

// The direct messages of an agent's own app that are a notice to one person.

/** As the outbox reads a row's text, which it escapes. */
function asOutboxText(part: NoticePart): string {
  if ("text" in part) return part.text;
  if ("person" in part) return part.person.name;
  if ("at" in part) return slackDateTime(new Date(part.at));
  return `<#${part.channel}>`;
}

const textOf = (notice: Notice, locale: UserLocale) =>
  noticeText(drawNotice(notice, locale), asOutboxText);

/**
 * What a row that is this notice to the person holds of it. `opens`: they open
 * its session as it is written.
 */
export async function personNoticeBody(
  db: Database,
  to: { workspaceId: string; userId: string; locale: UserLocale },
  notice: Notice,
  opens = false,
): Promise<Required<Pick<SurfaceOutboxBody, "text" | "person_notice">>> {
  const kept = byIdAlone(notice);
  const [now = kept] = await noticesNow(db, to, [kept], async () => opens);
  return {
    text: textOf(untitled(now), to.locale),
    person_notice: { to: to.userId, said: kept },
  };
}

/**
 * The row with its notice as its person may have it now. `asks`: Slack is asked
 * about the members of the row's private channels before it goes, so its session
 * may be named to them. Where a row names its session, its person opened it as
 * the row was taken: they are not told otherwise, only not what it is called
 * unless that is sure. What cannot be read leaves the row its plain text.
 */
export async function withNoticeNow<
  T extends Pick<
    SurfaceOutboxEntry,
    "body" | "installationId" | "sessionId" | "workspaceId"
  >,
>(db: Database, row: T, asks: boolean): Promise<T> {
  const { person_notice: notice, ...body } = row.body;
  if (notice === undefined) return row;
  const reader = { workspaceId: row.workspaceId, userId: notice.to };
  try {
    const channels =
      asks && body.member_of?.user_id === notice.to
        ? body.member_of.channels
        : [];
    const [judged = notice.said] = await noticesNow(
      db,
      reader,
      [notice.said],
      surelyOpens(db, reader, await conversationsOf(db, channels)),
    );
    const now = row.sessionId === null ? judged : opened(judged);
    const [place] = await db
      .select({ name: workspaces.name, teamId: slackInstallations.teamId })
      .from(slackInstallations)
      .innerJoin(workspaces, eq(workspaces.id, slackInstallations.workspaceId))
      .where(eq(slackInstallations.id, row.installationId));
    return {
      ...row,
      body: {
        ...body,
        text: textOf(now, body.locale ?? DEFAULT_USER_LOCALE),
        person_notice: {
          ...notice,
          said: now,
          ...(place && {
            workspace: place.name,
            accounts: await slackAccountsIn(
              db,
              row.workspaceId,
              place.teamId,
              peopleIn([now]),
            ),
          }),
        },
      },
    };
  } catch {
    return { ...row, body };
  }
}

const opened = (notice: Notice): Notice =>
  notice.kind === "session_ended"
    ? {
        ...notice,
        facts: {
          ...notice.facts,
          session: { ...notice.facts.session, opens: true },
        },
      }
    : notice;

async function conversationsOf(
  db: Database,
  channels: NonNullable<SurfaceOutboxBody["member_of"]>["channels"],
): Promise<string[]> {
  if (channels.length === 0) return [];
  const rows = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      or(
        ...channels.map(({ agent_id, channel_id }) =>
          and(
            eq(conversations.agentId, agent_id),
            eq(conversations.channelId, channel_id),
          ),
        ),
      ),
    );
  return rows.map(({ id }) => id);
}
