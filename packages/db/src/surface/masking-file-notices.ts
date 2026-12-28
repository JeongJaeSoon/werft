import { and, eq, isNull } from "drizzle-orm";
import { memberships } from "../schema.ts";
import type { TellMaskingFile } from "../secrets/index.ts";
import { enqueueMemberNotice } from "./member-notices.ts";

/** Tells every admin what became of the company's masking rule file. */
export const tellMaskingFile: TellMaskingFile = async (
  tx,
  { workspaceId, kind, repository, commit },
) => {
  const admins = await tx
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        eq(memberships.role, "admin"),
        isNull(memberships.disabledAt),
      ),
    );
  for (const { userId } of admins) {
    await enqueueMemberNotice(tx, {
      workspaceId,
      userId,
      sourceKey: `masking_file:${commit}`,
      kind,
      facts: { repository },
    });
  }
};
