import { randomUUID } from "node:crypto";
import type { TeamActor } from "@werft-ai/platform";

/** The receipt a write keyed by its request takes. */
export const requestAuditOf = ({
  principal,
  workspaceId,
  userId,
}: TeamActor) => ({
  userId,
  workspaceId,
  receiptId: randomUUID(),
  requestId: principal.requestId ?? randomUUID(),
});
