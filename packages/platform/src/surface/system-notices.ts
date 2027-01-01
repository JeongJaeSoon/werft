import {
  listSystemNoticesResponseSchema,
  type SystemNoticeItem,
  type UserLocale,
} from "@werft-ai/contracts";
import { drawListedNotice, noticeBand } from "@werft-ai/contracts/notices";
import {
  type AuthorizationPolicy,
  type Caller,
  watchReaderOf,
  watchViewerOf,
} from "../access-control/index.ts";
import type {
  SystemNotice,
  SystemNoticeStore,
} from "./ports/system-notice-store.ts";

const itemSchema = listSystemNoticesResponseSchema.shape.items.element;

function itemOf(
  { id, notice, createdAt, readAt }: SystemNotice,
  locale: UserLocale,
): SystemNoticeItem {
  const { row, ...drawn } = drawListedNotice(notice, locale);
  return {
    id,
    kind: notice.kind,
    created_at: createdAt.toISOString(),
    read: readAt !== null,
    band: noticeBand(notice),
    ...row,
    ...drawn,
  };
}

/** The notices of a signed-in person, as the console draws them. */
export function createSystemNoticeService({
  authorization,
  notices,
  logger,
}: {
  authorization: AuthorizationPolicy;
  notices: SystemNoticeStore;
  logger: { warn(message: string, fields?: Record<string, unknown>): void };
}) {
  const readerOf = (caller: Caller) => ({
    workspaceId: caller.ownerId,
    userId: watchReaderOf(caller),
  });
  return {
    async list(
      caller: Caller,
      locale: UserLocale,
    ): Promise<SystemNoticeItem[]> {
      const rows = await notices.list(
        readerOf(caller),
        await watchViewerOf(authorization, caller),
      );
      // One that cannot be drawn is left out: the others are listed all the same.
      return rows.flatMap((row) => {
        try {
          return itemSchema.parse(itemOf(row, locale));
        } catch {
          // Not the error: it may hold what the notice says.
          logger.warn("System notice not drawn", {
            id: row.id,
            kind: row.notice.kind,
          });
          return [];
        }
      });
    },

    markRead: (caller: Caller, ids: readonly string[]): Promise<void> =>
      notices.markRead(readerOf(caller), ids),
  };
}
export type SystemNoticeService = ReturnType<typeof createSystemNoticeService>;
