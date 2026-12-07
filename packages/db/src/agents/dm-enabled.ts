import { DM_TURNED_OFF_REASON, type WorkspaceRole } from "@werft-ai/contracts";
import type {
  DmSettingsStore,
  Principal,
  SetAgentDmEnabledResult,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  endUnstartedAgentTurns,
  endWaitingDmTries,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { syncDmRowModes, tellDmTurnedOff } from "../surface/index.ts";
import { lockAgentToChange } from "./agents.ts";

/**
 * Writes the agent's one-to-one setting. Each live Slack DM row takes the
 * same mode, so a server of the release before, which reads the row, does as
 * this one does. Turning off ends the agent's DM turns not started yet and
 * tells each of their threads once; one a runtime leased goes on to its
 * answer. Writes no receipt when the value is already the one asked for.
 */
export async function writeDmEnabled(
  tx: Database,
  input: {
    workspaceId: string;
    agentId: string;
    enabled: boolean;
    principal: Principal;
  },
): Promise<{ receiptId: string | null }> {
  // Two saves at once take turns here, each reading what the other wrote.
  const [row] = rowsOf<{ before: boolean }>(
    await tx.execute(sql`
      SELECT dm_enabled AS before FROM agents
      WHERE id = ${input.agentId}::uuid FOR NO KEY UPDATE`),
  );
  if (row === undefined) return { receiptId: null };
  // Also when unchanged: a row a server of the release before turned
  // follows the setting again.
  await syncDmRowModes(tx, input.agentId, input.enabled);
  if (row.before === input.enabled) return { receiptId: null };
  await tx.execute(sql`
    UPDATE agents SET dm_enabled = ${input.enabled}
    WHERE id = ${input.agentId}::uuid`);
  const cancelled = input.enabled
    ? []
    : [
        ...(await endUnstartedAgentTurns(
          tx,
          input.agentId,
          DM_TURNED_OFF_REASON,
          { dmOnly: true },
        )),
        ...(await endWaitingDmTries(tx, input.agentId, DM_TURNED_OFF_REASON)),
      ];
  const untoldThreads = await tellDmTurnedOff(tx, cancelled);
  const receiptId = await writeSucceededReceipt(tx, input.principal, {
    operation: "set_agent_dm_enabled",
    resource: { kind: "agent", id: input.agentId },
    workspaceId: input.workspaceId,
    result: {
      dm_enabled_before: row.before,
      dm_enabled_after: input.enabled,
      cancelled_turns: cancelled.length,
      untold_threads: untoldThreads,
    },
  });
  return { receiptId };
}

/**
 * Saves an agent's one-to-one setting under its row's lock, the acting
 * person's right read again first.
 */
export function setAgentDmEnabled(
  db: Database,
  input: {
    workspaceId: string;
    agentId: string;
    enabled: boolean;
    principal: Principal;
    managerRoles: readonly WorkspaceRole[];
  },
): Promise<SetAgentDmEnabledResult> {
  return db.transaction(async (tx) => {
    const locked = await lockAgentToChange(tx, input, input.agentId);
    if ("outcome" in locked) return locked;
    const { receiptId } = await writeDmEnabled(tx, {
      ...input,
      agentId: locked.agent.id,
    });
    return { outcome: "saved" as const, receiptId };
  });
}

export function createPostgresDmSettingsStore(db: Database): DmSettingsStore {
  return { setDmEnabled: (input) => setAgentDmEnabled(db, input) };
}
