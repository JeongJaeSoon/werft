import type { SystemNoticeItem, UserLocale } from "@werft-ai/contracts";
import { drawListedNotice, noticeBand } from "@werft-ai/contracts/notices";
import {
  type AuthorizationPolicy,
  type Caller,
  watchReaderOf,
  watchViewerOf,
} from "../access-control/index.ts";
import type { SystemNoticeStore } from "./ports/system-notice-store.ts";

/** The notices of a signed-in person, as the console draws them. */
export function createSystemNoticeService({
  authorization,
  notices,
}: {
  authorization: AuthorizationPolicy;
  notices: SystemNoticeStore;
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
      return rows.map(({ id, notice, createdAt, readAt }) => {
        const { row, ...drawn } = drawListedNotice(notice, locale);
        return {
          id,
          kind: notice.kind,
          created_at: createdAt.toISOString(),
          read: readAt !== null,
          band: noticeBand(notice.kind),
          ...row,
          ...drawn,
        };
      });
    },

    markRead: (caller: Caller, ids: readonly string[]): Promise<void> =>
      notices.markRead(readerOf(caller), ids),
  };
}
export type SystemNoticeService = ReturnType<typeof createSystemNoticeService>;
