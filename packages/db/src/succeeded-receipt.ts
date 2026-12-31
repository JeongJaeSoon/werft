import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ReceiptOperation } from "@werft-ai/contracts";
import {
  type Principal,
  receiptActorOf,
  type SecretAudit,
} from "@werft-ai/platform";
import type { Database } from "./queries.ts";
import { insertPrincipalReceipt, principalReceipt } from "./sessions/index.ts";

/** What a setting's receipt keeps of a save: the values it changed, no others. */
export const changedValues = (
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
): Record<string, unknown> =>
  Object.fromEntries(
    Object.keys(after)
      .filter((name) => !isDeepStrictEqual(before[name], after[name]))
      .flatMap((name) => [
        [`${name}_before`, before[name]],
        [`${name}_after`, after[name]],
      ]),
  );

/**
 * A receipt for an act a rule refused after it was allowed: nothing else was
 * written. `result` holds what the refusal names, never a value.
 */
export async function writeFailedReceipt(
  tx: Database,
  principal: Principal,
  input: {
    id: string;
    operation: ReceiptOperation;
    resource: { kind: string; id: string };
    workspaceId: string;
    result: unknown;
    error: { code: string; message: string };
  },
): Promise<void> {
  await insertPrincipalReceipt(tx, principal, {
    id: input.id,
    ownerId: principal.ownerId,
    actor: receiptActorOf(principal),
    operation: input.operation,
    targetRef: { resource: input.resource, workspace_id: input.workspaceId },
    status: "failed",
    result: input.result,
    error: input.error,
  });
}

/**
 * That a save of a routine was refused, as the words sent would leave a hidden
 * part of its name or its instructions to be seen: which of the two, and no
 * word of either.
 */
export const writeUncoveredReceipt = (
  tx: Database,
  principal: Principal,
  {
    uncovered,
    ...of
  }: Pick<
    Parameters<typeof writeFailedReceipt>[2],
    "id" | "operation" | "resource" | "workspaceId"
  > & { uncovered: readonly ("name" | "instructions")[] },
): Promise<void> =>
  writeFailedReceipt(tx, principal, {
    ...of,
    result: { reason_code: "hidden_part_uncovered", uncovered },
    error: {
      code: "BAD_REQUEST",
      message: "A hidden part would no longer be hidden, so nothing was saved",
    },
  });

/**
 * The receipt row of a change to a workspace's own settings, for a write that
 * inserts it with its other rows: the workspace is its owner and its target.
 */
export function workspaceReceiptRow(
  audit: SecretAudit,
  workspaceId: string,
  operation: ReceiptOperation,
  result: Record<string, unknown>,
) {
  return principalReceipt(audit.principal, {
    id: audit.receiptId,
    ownerId: workspaceId,
    actor: receiptActorOf(audit.principal),
    operation,
    targetRef: {
      resource: { kind: "workspace", id: workspaceId },
      workspace_id: workspaceId,
    },
    status: "succeeded" as const,
    result,
  });
}

/**
 * The receipt of a change a principal made to one resource of a workspace,
 * written in the change's own transaction. Returns the receipt id.
 */
export async function writeSucceededReceipt(
  tx: Database,
  principal: Principal,
  input: {
    id?: string;
    operation: ReceiptOperation;
    resource: { kind: string; id: string };
    workspaceId: string;
    result: unknown;
  },
): Promise<string> {
  const id = input.id ?? randomUUID();
  await insertPrincipalReceipt(tx, principal, {
    id,
    ownerId: principal.ownerId,
    actor: receiptActorOf(principal),
    operation: input.operation,
    targetRef: { resource: input.resource, workspace_id: input.workspaceId },
    status: "succeeded",
    result: input.result,
  });
  return id;
}
